'use strict';

/**
 * Arbitraj tablosu (src/arb.js) için borsa uçları ve AYRIŞTIRICILAR — tek yerde.
 *
 * Bilgi amaçlıdır: kartı, Telegram'ı ve veritabanını etkilemez. Yalnız anahtarsız, herkese açık GET istekleri.
 * Alan adları borsaların belgelerinden alındı; geliştirme ortamı borsalara erişemediği için ağdan DOĞRULANMADI.
 * Bu yüzden her ayrıştırıcı alan adı toleranslıdır (birden çok aday alan, string → sayı) ve canlıda bir alan
 * farklı çıkarsa düzeltme yalnız bu dosyada yapılır.
 *
 * Adaptör biçimi:  ADAPTERS[borsa][piyasa] = { instruments(ctx), tickers(ctx) }   piyasa: 'perp' | 'spot'
 *   instruments → [{ symbol, base, ih?, next? }]          (ih = funding aralığı saat, next = sonraki funding ms)
 *   tickers     → Map<symbol, { bid, ask, last, vol, fr, next, ih }>   (vol = 24s USDT hacmi, fr = funding oranı ondalık)
 *   ctx = { json(url), binance, getPremium(), state, now() }   state: borsa+piyasa başına küçük önbellek (hacim, aralık)
 */

const BYBIT = process.env.ARB_BYBIT_BASE_URL || 'https://api.bybit.com';
const OKX = process.env.ARB_OKX_BASE_URL || 'https://www.okx.com';
const GATE = process.env.ARB_GATE_BASE_URL || 'https://api.gateio.ws';
const BINANCE_SPOT = () => process.env.BINANCE_SPOT_BASE_URL || 'https://api.binance.com';

const VOL_EVERY_MS = 5 * 60_000;          // Binance 24s hacmi (perp weight 40, spot weight 80) en fazla 5 dk'da bir
const VOL_MAX_AGE_MS = 30 * 60_000;       // bundan eski hacim kullanılmaz (hacim yok → filtreli görünümde satır çıkmaz)
const BYBIT_MAX_PAGES = 10;

/** string/sayı → sonlu sayı, değilse null */
function num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}
/** İlk dolu sayısal alan (alan adı toleransı) */
function pick(o, keys) {
  if (!o) return null;
  for (const k of keys) { const n = num(o[k]); if (n != null) return n; }
  return null;
}
const str = v => (v == null ? '' : String(v)).trim();
const upper = v => str(v).toUpperCase();
const arr = v => (Array.isArray(v) ? v : []);

/** Gövdede istek sınırı kodu geldiyse hata geri çekilme işaretini taşır (arb.js okur) */
function limitErr(err, isLimit, label) {
  if (isLimit) err.backoff = { limit: true, label };
  return err;
}

/** Bybit zarfı: { retCode: 0, result: { list, nextPageCursor } } */
function bybitResult(body) {
  if (!body || typeof body !== 'object') throw new Error('Bybit: boş yanıt');
  if (body.retCode != null && Number(body.retCode) !== 0) throw limitErr(new Error(`Bybit: ${body.retMsg || 'retCode ' + body.retCode}`), [10006, 10018].includes(Number(body.retCode)), `Bybit retCode ${body.retCode}`);
  return body.result || {};
}
/** OKX zarfı: { code: '0', data: [...] } */
function okxData(body) {
  if (!body || typeof body !== 'object') throw new Error('OKX: boş yanıt');
  if (body.code != null && String(body.code) !== '0') throw limitErr(new Error(`OKX: ${body.msg || 'code ' + body.code}`), String(body.code) === '50011', `OKX code ${body.code}`);
  return arr(body.data);
}
/** Gate: doğrudan dizi; hata { label, message } */
function gateList(body) {
  if (Array.isArray(body)) return body;
  throw new Error(`Gate: ${(body && (body.message || body.label)) || 'beklenmeyen yanıt'}`);
}

/** Binance bookTicker satırları → Map (bid/ask) */
function binanceBook(rows) {
  const out = new Map();
  for (const r of arr(rows)) {
    const sym = upper(r && r.symbol);
    if (sym) out.set(sym, { bid: pick(r, ['bidPrice', 'bid']), ask: pick(r, ['askPrice', 'ask']), last: null, vol: null, fr: null, next: null, ih: null });
  }
  return out;
}
/** 24s hacmi 5 dk'da bir yenilenir; hata olursa eski değer kalır (yaşı VOL_MAX_AGE_MS'yi geçince kullanılmaz) */
async function refreshVol(ctx, load) {
  const st = ctx.state;
  if (st.volAt && ctx.now() - st.volAt < VOL_EVERY_MS) return;
  if (st.volBusy) return;
  st.volBusy = true;
  try {
    const rows = await load();
    const m = new Map();
    for (const r of arr(rows)) {
      const sym = upper(r && r.symbol), qv = pick(r, ['quoteVolume', 'q']);
      if (sym && qv != null) m.set(sym, qv);
    }
    st.vol = m; st.volAt = ctx.now();
  } catch (err) {
    st.volErr = String(err?.message || err);
  } finally { st.volBusy = false; }
}
const volOf = (ctx, sym) => (ctx.state.vol && ctx.now() - (ctx.state.volAt || 0) <= VOL_MAX_AGE_MS ? (ctx.state.vol.get(sym) ?? null) : null);

const ADAPTERS = {
  binance: {
    perp: {
      async instruments(ctx) {
        const info = await ctx.binance.fetchExchangeInfo();
        const list = arr(info && info.symbols)
          .filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.status === 'TRADING')
          .map(s => ({ symbol: upper(s.symbol), base: upper(s.baseAsset) }));
        // Funding aralığı: /fapi/v1/fundingInfo yalnız aralığı AYARLANMIŞ sembolleri verir (weight 0, saatte bir).
        // Listede olmayan sembol için Binance'in standart aralığı 8 saat varsayılır (tickers içinde ih ?? 8).
        if (ctx.binance.fetchFundingInfo) {
          try {
            const m = new Map();
            for (const r of arr(await ctx.binance.fetchFundingInfo())) {
              const h = pick(r, ['fundingIntervalHours']);
              if (r && r.symbol && h > 0) m.set(upper(r.symbol), h);
            }
            ctx.state.intervals = m;
          } catch (err) { ctx.state.intervalErr = String(err?.message || err); }
        }
        return list;
      },
      async tickers(ctx) {
        await refreshVol(ctx, () => ctx.binance.fetch24hTickers());
        const out = binanceBook(await ctx.binance.fetchBookTickers());
        const prem = ctx.getPremium ? ctx.getPremium() : null;     // infoBot'un 5 dk'da bir çektiği premiumIndex (ek istek yok)
        for (const [sym, t] of out) {
          t.vol = volOf(ctx, sym);
          const p = prem && typeof prem.get === 'function' ? prem.get(sym) : null;
          if (p && Number.isFinite(p.rate)) { t.fr = p.rate; t.next = Number(p.next) || null; }
          t.ih = (ctx.state.intervals && ctx.state.intervals.get(sym)) || 8;   // fundingInfo'da yok → 8 saat (standart)
        }
        return out;
      },
    },
    spot: {
      // Spot exchangeInfo (MB'larca JSON) ÇEKİLMEZ: sembol listesi bookTicker yanıtından (…USDT, bid/ask > 0)
      async instruments(ctx) {
        const rows = await ctx.json(`${BINANCE_SPOT()}/api/v3/ticker/bookTicker`);
        const list = [];
        for (const [sym, t] of binanceBook(rows)) {
          if (sym.endsWith('USDT') && sym.length > 4 && t.bid > 0 && t.ask > 0) list.push({ symbol: sym, base: sym.slice(0, -4) });
        }
        return list;
      },
      async tickers(ctx) {
        await refreshVol(ctx, () => ctx.json(`${BINANCE_SPOT()}/api/v3/ticker/24hr?type=MINI`));
        const out = binanceBook(await ctx.json(`${BINANCE_SPOT()}/api/v3/ticker/bookTicker`));
        for (const [sym, t] of out) t.vol = volOf(ctx, sym);
        return out;
      },
    },
  },

  bybit: {
    perp: {
      instruments: ctx => bybitInstruments(ctx, 'linear'),
      tickers: ctx => bybitTickers(ctx, 'linear'),
    },
    spot: {
      instruments: ctx => bybitInstruments(ctx, 'spot'),
      tickers: ctx => bybitTickers(ctx, 'spot'),
    },
  },

  okx: {
    perp: {
      async instruments(ctx) {
        const rows = okxData(await ctx.json(`${OKX}/api/v5/public/instruments?instType=SWAP`));
        return rows.filter(r => {
          const id = upper(r.instId);
          const settle = upper(r.settleCcy) || id.split('-')[1];
          return id.endsWith('-USDT-SWAP') && settle === 'USDT' && (!r.state || r.state === 'live') && (!r.ctType || r.ctType === 'linear');
        }).map(r => ({ symbol: upper(r.instId), base: upper(r.ctValCcy) || upper(r.instId).split('-')[0] }));
      },
      async tickers(ctx) {
        const out = new Map();
        for (const r of okxData(await ctx.json(`${OKX}/api/v5/market/tickers?instType=SWAP`))) {
          const last = pick(r, ['last', 'lastPx']);
          const baseVol = pick(r, ['volCcy24h']);              // SWAP: volCcy24h BAZ coin cinsinden → last ile çarpılır
          // OKX'te tüm enstrümanlar için tek çağrıda funding yok: enstrüman başına istek açılmaz, funding boş ("—")
          out.set(upper(r.instId), { bid: pick(r, ['bidPx', 'bid']), ask: pick(r, ['askPx', 'ask']), last,
            vol: baseVol != null && last != null ? baseVol * last : null, fr: null, next: null, ih: null });
        }
        return out;
      },
    },
    spot: {
      async instruments(ctx) {
        return okxData(await ctx.json(`${OKX}/api/v5/public/instruments?instType=SPOT`))
          .filter(r => upper(r.quoteCcy) === 'USDT' && (!r.state || r.state === 'live'))
          .map(r => ({ symbol: upper(r.instId), base: upper(r.baseCcy) || upper(r.instId).split('-')[0] }));
      },
      async tickers(ctx) {
        const out = new Map();
        for (const r of okxData(await ctx.json(`${OKX}/api/v5/market/tickers?instType=SPOT`))) {
          // SPOT: volCcy24h KOTASYON (USDT) cinsinden
          out.set(upper(r.instId), { bid: pick(r, ['bidPx', 'bid']), ask: pick(r, ['askPx', 'ask']), last: pick(r, ['last', 'lastPx']),
            vol: pick(r, ['volCcy24h']), fr: null, next: null, ih: null });
        }
        return out;
      },
    },
  },

  gate: {
    perp: {
      async instruments(ctx) {
        return gateList(await ctx.json(`${GATE}/api/v4/futures/usdt/contracts`))
          .filter(r => {
            const [b, q] = upper(r.name).split('_');
            return b && q === 'USDT' && !r.in_delisting && (!r.status || r.status === 'trading');
          })
          .map(r => {
            const sec = pick(r, ['funding_interval']), nx = pick(r, ['funding_next_apply']);
            return { symbol: upper(r.name), base: upper(r.name).split('_')[0], ih: sec > 0 ? sec / 3600 : null, next: nx > 0 ? nx * 1000 : null };
          });
      },
      async tickers(ctx) {
        const out = new Map();
        for (const r of gateList(await ctx.json(`${GATE}/api/v4/futures/usdt/tickers`))) {
          out.set(upper(r.contract || r.name), { bid: pick(r, ['highest_bid', 'bid']), ask: pick(r, ['lowest_ask', 'ask']), last: pick(r, ['last']),
            vol: pick(r, ['volume_24h_quote', 'volume_24h_usd', 'volume_24h_settle']), fr: pick(r, ['funding_rate']), next: null, ih: null });
        }
        return out;   // funding aralığı ve sonraki zaman sözleşme listesinden (instruments: ih, next)
      },
    },
    spot: {
      async instruments(ctx) {
        return gateList(await ctx.json(`${GATE}/api/v4/spot/currency_pairs`))
          .filter(r => upper(r.quote || upper(r.id).split('_')[1]) === 'USDT' && (!r.trade_status || r.trade_status === 'tradable'))
          .map(r => ({ symbol: upper(r.id), base: upper(r.base) || upper(r.id).split('_')[0] }));
      },
      async tickers(ctx) {
        const out = new Map();
        for (const r of gateList(await ctx.json(`${GATE}/api/v4/spot/tickers`))) {
          out.set(upper(r.currency_pair), { bid: pick(r, ['highest_bid', 'bid']), ask: pick(r, ['lowest_ask', 'ask']), last: pick(r, ['last']),
            vol: pick(r, ['quote_volume']), fr: null, next: null, ih: null });
        }
        return out;
      },
    },
  },
};

async function bybitInstruments(ctx, category) {
  const out = [];
  let cursor = '';
  for (let page = 0; page < BYBIT_MAX_PAGES; page++) {
    const res = bybitResult(await ctx.json(`${BYBIT}/v5/market/instruments-info?category=${category}&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`));
    for (const r of arr(res.list)) {
      if (upper(r.quoteCoin) !== 'USDT' || (r.status && r.status !== 'Trading')) continue;
      if (category === 'linear' && r.contractType && r.contractType !== 'LinearPerpetual') continue;
      const fi = pick(r, ['fundingInterval']);              // dakika
      out.push({ symbol: upper(r.symbol), base: upper(r.baseCoin), ih: fi > 0 ? fi / 60 : null });
    }
    cursor = str(res.nextPageCursor);
    if (!cursor || !arr(res.list).length) break;
  }
  return out;
}

async function bybitTickers(ctx, category) {
  const res = bybitResult(await ctx.json(`${BYBIT}/v5/market/tickers?category=${category}`));
  const out = new Map();
  for (const r of arr(res.list)) {
    out.set(upper(r.symbol), {
      bid: pick(r, ['bid1Price', 'bidPrice']), ask: pick(r, ['ask1Price', 'askPrice']), last: pick(r, ['lastPrice']),
      vol: pick(r, ['turnover24h']),                         // USDT cinsinden
      fr: category === 'linear' ? pick(r, ['fundingRate']) : null,
      next: category === 'linear' ? pick(r, ['nextFundingTime']) : null,
      ih: category === 'linear' ? pick(r, ['fundingIntervalHour', 'fundingIntervalHours']) : null,
    });
  }
  return out;
}

module.exports = { ADAPTERS, num, pick, VOL_EVERY_MS, VOL_MAX_AGE_MS };
