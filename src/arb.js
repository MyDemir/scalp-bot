'use strict';

/**
 * Borsalar arası fiyat farkı tablosu (Binance, Bybit, OKX, Gate) — SALT BİLGİ.
 * Telegram mesajı yok, otomatik işlem yok, veritabanı kaydı yok: yalnız bellekte anlık tablo (panel "Arbitraj").
 * Kartı, derece ve tepe kurallarını etkilemez.
 *
 * İki aşama:
 *   1) Eşleme (saatte bir): her borsanın perp ve spot USDT enstrüman listesi çekilir, baz adı kanonik coine
 *      çevrilir (önek çarpanı 1000PEPE → PEPE × 1000; arb.aliases ile elle takma ad, arb.exclude ile dışlama).
 *      Yalnız en az 2 borsada bulunan coinler tutulur.
 *   2) Fiyat (perp 15 sn, spot 30 sn): yalnız eşleşen semboller; her borsadan tek çağrıda tüm semboller.
 *      Hesap snapshot() anında yapılır: normalize fiyat = fiyat / çarpan; normalize orta fiyatların
 *      medyanından arb.maxDeviationPct'ten fazla sapan bacak "şüpheli eşleşme" (aynı ad farklı token olabilir), hesaba girmez.
 *      Fark % = (bid_B − ask_A) / ask_A × 100, en büyük farkı veren yön; komisyon düşülmez. Perp ve spot AYRI.
 *      Funding 8 saate normalize: oran × 100 × 8 / aralık(saat); yıllık = 8s × 3 × 365.
 *      Tahmini net % = fark − komisyon (spot: ucuz + pahalı taker; perp açılış + kapanış: 2 × (ucuz + pahalı)); transfer / slippage hariç.
 *      Açık kalma süresi (openSec): satır minSpreadPct'i geçtiği sürece ilk görülme zamanından beri (yalnız bellekte).
 * Borsa hatası diğerlerini durdurmaz (o borsa "bayat"); veri yaşı > arb.staleSec olan bacak hesaba girmez.
 */

const { ADAPTERS } = require('./arbExchanges');

const DEFAULTS = {
  enabled: true,
  exchanges: ['binance', 'bybit', 'okx', 'gate'],
  perpEveryMs: 15_000,
  spotEveryMs: 30_000,
  minSpreadPct: 0.3,
  minVolUsd: 1_000_000,
  maxDeviationPct: 10,
  staleSec: 60,
  aliases: {},
  exclude: [],
  // Taker komisyonu % (VIP0 tahmini, doğrulanmadı; config.arb.takerFeePct ile ayarlanır)
  takerFeePct: {
    binance: { spot: 0.1, perp: 0.05 },
    bybit: { spot: 0.1, perp: 0.055 },
    okx: { spot: 0.1, perp: 0.05 },
    gate: { spot: 0.2, perp: 0.05 },
  },
};
const MARKETS = ['perp', 'spot'];
const MAP_EVERY_MS = 60 * 60_000;           // enstrüman listeleri saatte bir
const MAP_RETRY_MS = 5 * 60_000;            // bir borsanın listesi hiç alınamadıysa 5 dk sonra yeniden dene
const TIMEOUT_MS = 8_000;                   // her borsa isteği
const BACKLOG_SKIP_MS = 15_000;             // Binance REST kuyruğu bundan doluysa Binance perp fiyatı bu tur atlanır (kart/tohumlama öncelikli)
const UA = 'scalp-bot/1.0 (+market data reader)';
const BACKOFF_MIN_MS = 60_000, BACKOFF_MAX_MS = 1_800_000;   // Retry-After sınırları
const BACKOFF_403_MS = 10 * 60_000, BACKOFF_LIMIT_MS = 2 * 60_000;
const MAX_ROWS = 300;
const MAX_OPEN_KEYS = 2000;                // açık kalma süresi Map'i en fazla bu kadar anahtar (aşılırsa en eski atılır)
const MULT_RE = /^(1000000|100000|10000|1000|1M)(.+)$/;

const r2 = (v, d) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));

/**
 * Baz adı → kanonik coin ve fiyat çarpanı.
 * Takma ad (arb.aliases): anahtar "borsa:BAZ" ya da "BAZ"; değer "COIN" ya da { coin, mult }.
 * @returns {{coin:string, mult:number}}
 */
function canonical(base, ex = '', aliases = {}) {
  const b = String(base || '').toUpperCase();
  const a = aliases[`${ex}:${b}`] ?? aliases[b];
  if (a != null) {
    if (typeof a === 'string') return { coin: a.toUpperCase(), mult: 1 };
    const m = Number(a.mult);
    return { coin: String(a.coin || b).toUpperCase(), mult: m > 0 ? m : 1 };
  }
  const m = MULT_RE.exec(b);
  if (!m) return { coin: b, mult: 1 };
  return { coin: m[2], mult: m[1] === '1M' ? 1e6 : Number(m[1]) };
}

function isExcluded(exclude, ex, base, coin) {
  if (!exclude || !exclude.size) return false;
  return exclude.has(coin) || exclude.has(`${ex}:${base}`) || exclude.has(`${ex}:${coin}`);
}

/**
 * Enstrüman listelerinden eşleme (saf fonksiyon).
 * @param {{[ex:string]: {symbol, base, ih?, next?}[]}} lists  bir piyasanın borsa → liste
 * @returns {{coins: Map<coin, Map<ex, {symbol, mult, ih, next}>>, perExchange: {[ex]: {listed, matched}}}}
 */
function buildMap(lists, { aliases = {}, exclude = [] } = {}) {
  const ex0 = new Set((exclude || []).map(x => String(x).toUpperCase().replace(/^([A-Z]+):/, (_, e) => e.toLowerCase() + ':')));
  const all = new Map();
  const perExchange = {};
  for (const [ex, list] of Object.entries(lists)) {
    if (!Array.isArray(list)) continue;
    perExchange[ex] = { listed: list.length, matched: 0 };
    for (const it of list) {
      const base = String(it.base || '').toUpperCase();
      if (!base || !it.symbol) continue;
      const { coin, mult } = canonical(base, ex, aliases);
      if (!coin || isExcluded(ex0, ex, base, coin)) continue;
      let m = all.get(coin);
      if (!m) all.set(coin, (m = new Map()));
      const prev = m.get(ex);
      if (prev && prev.mult === 1) continue;           // aynı borsada iki sembol: çarpansız olan kalır
      if (prev && mult !== 1) continue;
      m.set(ex, { symbol: it.symbol, mult, ih: it.ih ?? null, next: it.next ?? null });
    }
  }
  for (const [coin, m] of all) {
    if (m.size < 2) { all.delete(coin); continue; }
    for (const ex of m.keys()) perExchange[ex].matched++;
  }
  return { coins: all, perExchange };
}

/** Aralık biliniyorsa geçmişte kalan funding zamanını ileri sar (premium 5 dk'da bir, sözleşme listesi saatte bir gelir) */
function rollNext(next, ih, now) {
  if (!(next > 0)) return null;
  if (!(ih > 0) || next > now) return next;
  const step = ih * 3_600_000;
  return next + Math.ceil((now - next + 1) / step) * step;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/**
 * Bir piyasa için satırlar (saf fonksiyon; canlı ve test aynı kodu kullanır).
 * @param {Map} coins  buildMap().coins
 * @param {{[ex]: {at:number, data:Map}}} prices  borsa → son başarılı fiyat çekimi
 * @returns {{rows: object[], suspicious: object[]}}  rows: filtresiz, fark azalan; satırda _ok (filtreyi geçti mi)
 */
function computeRows(coins, prices, { market, cfg, now }) {
  const rows = [], suspicious = [];
  const staleMs = cfg.staleSec * 1000;
  for (const [coin, m] of coins) {
    const legs = [];
    for (const [ex, inst] of m) {
      const p = prices[ex];
      if (!p || !p.data || now - p.at > staleMs) continue;          // bayat bacak hesaba girmez
      const t = p.data.get(inst.symbol);
      if (!t || !(t.bid > 0) || !(t.ask > 0)) continue;              // NaN / 0 bacak atılır
      const bid = t.bid / inst.mult, ask = t.ask / inst.mult;
      legs.push({ ex, inst, t, bid, ask, mid: (bid + ask) / 2, age: (now - p.at) / 1000 });
    }
    if (legs.length < 2) continue;
    const med = median(legs.map(l => l.mid));
    const ok = [];
    for (const l of legs) {
      const dev = Math.abs(l.mid / med - 1) * 100;
      if (dev > cfg.maxDeviationPct) suspicious.push({ coin, ex: l.ex, market, symbol: l.inst.symbol, devPct: r2(dev, 2) });
      else ok.push(l);
    }
    if (ok.length < 2) continue;
    let best = null;
    for (const a of ok) for (const b of ok) {
      if (a === b) continue;
      const sp = (b.bid - a.ask) / a.ask * 100;
      if (!best || sp > best.sp) best = { a, b, sp };
    }
    const { a, b, sp } = best;
    const va = a.t.vol, vb = b.t.vol;
    const minVol = va > 0 && vb > 0 ? Math.min(va, vb) : null;
    const fee = ex => { const v = Number(cfg.takerFeePct?.[ex]?.[market]); return Number.isFinite(v) && v >= 0 ? v : null; };
    const fa = fee(a.ex), fb = fee(b.ex);
    const row = {
      coin, buyEx: a.ex, buyAsk: a.ask, sellEx: b.ex, sellBid: b.bid, spreadPct: r2(sp, 4),
      netPct: fa != null && fb != null ? r2(sp - (market === 'perp' ? 2 : 1) * (fa + fb), 4) : null,
      minVol: minVol == null ? null : Math.round(minVol), ageSec: Math.round(Math.max(a.age, b.age)),
    };
    if (market === 'perp') {
      const f8 = l => {
        const ih = l.t.ih || l.inst.ih;
        return l.t.fr != null && ih > 0 ? r2(l.t.fr * 100 * 8 / ih, 4) : null;
      };
      const nx = l => rollNext(l.t.next || l.inst.next, l.t.ih || l.inst.ih, now);
      const buy8h = f8(a), sell8h = f8(b);
      const diff8h = buy8h != null && sell8h != null ? r2(sell8h - buy8h, 4) : null;
      const apr = v => (v == null ? null : r2(v * 3 * 365, 2));
      row.funding = { buy8h, sell8h, diff8h, buyNext: nx(a), sellNext: nx(b), buyApr: apr(buy8h), sellApr: apr(sell8h), diffApr: apr(diff8h) };
    }
    row._spreadOk = sp >= cfg.minSpreadPct;            // açık kalma süresi yalnız brüt fark eşiğine bakar
    row._ok = row._spreadOk && minVol != null && minVol >= cfg.minVolUsd;
    rows.push(row);
  }
  rows.sort((x, y) => y.spreadPct - x.spreadPct || (x.coin < y.coin ? -1 : 1));
  return { rows, suspicious };
}

/**
 * @param {{config?:object, binance?:object, getPremium?:Function, fetchFn?:Function, now?:Function, logger?:object}} o
 *   binance: { fetchExchangeInfo, fetchBookTickers, fetch24hTickers, fetchFundingInfo, restBacklogMs? } (src/binanceClient.js)
 */
function createArb({ config = {}, binance = null, getPremium = null, fetchFn = globalThis.fetch, now = Date.now, logger = console } = {}) {
  const cfg = { ...DEFAULTS, ...(config || {}) };
  for (const k of ['perpEveryMs', 'spotEveryMs', 'minSpreadPct', 'minVolUsd', 'maxDeviationPct', 'staleSec']) {
    if (!Number.isFinite(Number(cfg[k]))) cfg[k] = DEFAULTS[k]; else cfg[k] = Number(cfg[k]);
  }
  if (!cfg.aliases || typeof cfg.aliases !== 'object') cfg.aliases = {};
  if (!Array.isArray(cfg.exclude)) cfg.exclude = [];
  const exchanges = (Array.isArray(cfg.exchanges) ? cfg.exchanges : DEFAULTS.exchanges).filter(e => ADAPTERS[e]);

  const stats = { requests: 0, errors: 0, mapRefreshes: 0, perpTicks: 0, spotTicks: 0, skippedBacklog: 0, lastError: null };
  // lists[market][ex] = son başarılı enstrüman listesi; prices[market][ex] = { at, data }; status[market][ex] = { at, error }
  const lists = { perp: {}, spot: {} };
  const prices = { perp: {}, spot: {} };
  const status = { perp: {}, spot: {} };
  const state = { perp: {}, spot: {} };          // adaptör önbellekleri (hacim, funding aralığı)
  const maps = { perp: null, spot: null };
  const suspicious = { perp: [], spot: [] };
  const inflight = new Set();
  const openSince = new Map();                   // `${piyasa}|${coin}|${ucuz}|${pahalı}` → ilk görülme ms (yalnız bellekte)
  let mapAt = 0, updatedAt = null, timers = [], running = false;
  for (const mk of MARKETS) for (const ex of exchanges) { state[mk][ex] = {}; status[mk][ex] = { at: null, error: null }; }

  const backoff = new Map();                     // `${borsa}:${piyasa}` → { until, label }
  async function json(url) {
    stats.requests++;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': UA } });
    if (!res || !res.ok) {
      const err = new Error(`HTTP ${res ? res.status : '?'}`);
      const st = res && res.status;
      if (st === 403 || st === 429) {
        const ra = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : NaN);
        err.backoff = { status: st, label: `HTTP ${st}`, retryAfterMs: Number.isFinite(ra) && ra > 0 ? ra * 1000 : null };
      }
      throw err;
    }
    return res.json();
  }
  function backoffMsOf(b) {
    if (b.retryAfterMs) return Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, b.retryAfterMs));
    return b.status === 403 ? BACKOFF_403_MS : BACKOFF_LIMIT_MS;
  }
  function backoffText(b) {
    const mins = Math.max(1, Math.ceil((b.until - now()) / 60_000));
    return `geri çekildi: ${b.label} (bölge/IP engeli ya da istek sınırı), ${mins} dk sonra yeniden`;
  }
  /** Binance istemcisi zaman aşımı sinyali almaz: 8 sn'de yanıt yoksa hata say (istek kuyrukta bitince yenisi açılır) */
  function withTimeout(p) {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('zaman aşımı (8 sn)')), TIMEOUT_MS); t.unref?.(); })])
      .finally(() => clearTimeout(t));
  }
  const binanceCtx = binance && {
    fetchExchangeInfo: () => { stats.requests++; return binance.fetchExchangeInfo(); },
    fetchBookTickers: () => { stats.requests++; return binance.fetchBookTickers(); },
    fetch24hTickers: () => { stats.requests++; return binance.fetch24hTickers(); },
    fetchFundingInfo: binance.fetchFundingInfo ? () => { stats.requests++; return binance.fetchFundingInfo(); } : null,
  };
  const ctxOf = (ex, mk) => ({ json, binance: binanceCtx, getPremium, state: state[mk][ex], now });

  /** Tek borsa+piyasa işi; aynı iş bitmeden yenisi açılmaz. Hata loglanır, diğerleri sürer. */
  async function job(key, fn, bkKey = null) {
    const bo = bkKey && backoff.get(bkKey);
    if (bo) {
      if (now() < bo.until) { const e = new Error(backoffText(bo)); e.quiet = true; throw e; }
      backoff.delete(bkKey);
    }
    if (inflight.has(key)) return false;
    inflight.add(key);
    const p = Promise.resolve().then(fn);
    p.catch(() => {}).finally(() => inflight.delete(key));
    try { await withTimeout(p); return true; } catch (err) {
      if (bkKey && err && err.backoff) {
        const b = { until: now() + backoffMsOf(err.backoff), label: err.backoff.label };
        backoff.set(bkKey, b);
        err.message = backoffText(b);
      }
      stats.errors++;
      stats.lastError = `${key}: ${err?.message || err}`;
      logger.warn?.(`[ARB] ${stats.lastError}`);
      throw err;
    }
  }

  async function refreshMap() {
    stats.mapRefreshes++;
    await Promise.all(exchanges.flatMap(ex => MARKETS.map(async mk => {
      if (ex === 'binance' && mk === 'perp' && !binanceCtx) return;
      try {
        await job(`liste ${ex}:${mk}`, async () => {
          const list = await ADAPTERS[ex][mk].instruments(ctxOf(ex, mk));
          if (Array.isArray(list) && list.length) lists[mk][ex] = list;
        }, `${ex}:${mk}`);
      } catch (err) {
        // eski liste kalır; geri çekilmedeyse borsa durumu da bunu göstersin
        if (backoff.has(`${ex}:${mk}`)) status[mk][ex] = { at: status[mk][ex]?.at ?? null, error: String(err?.message || err).slice(0, 200) };
      }
    })));
    for (const mk of MARKETS) maps[mk] = buildMap(lists[mk], cfg);
    mapAt = now();
    const c = MARKETS.map(mk => `${mk} ${maps[mk].coins.size}`).join(' · ');
    logger.log?.(`[ARB] eşleme: ${c} coin (en az 2 borsa)`);
  }

  /** Eşiği geçen satırlara openSec yazar; eşik altına düşen / bayatlayan (satırı kalmayan) anahtar silinir */
  function trackOpen(mk, rows, t) {
    const live = new Set();
    for (const r of rows) {
      if (!r._spreadOk) { r.openSec = null; continue; }
      const k = `${mk}|${r.coin}|${r.buyEx}|${r.sellEx}`;
      live.add(k);
      if (!openSince.has(k)) {
        openSince.set(k, t);
        while (openSince.size > MAX_OPEN_KEYS) openSince.delete(openSince.keys().next().value);
      }
      r.openSec = openSince.has(k) ? Math.round((t - openSince.get(k)) / 1000) : 0;
    }
    for (const k of openSince.keys()) if (k.startsWith(mk + '|') && !live.has(k)) openSince.delete(k);
  }

  async function pollPrices(mk) {
    const m = maps[mk];
    if (!m) return;
    stats[mk + 'Ticks']++;
    await Promise.all(exchanges.map(async ex => {
      if (!m.perExchange[ex] || !m.perExchange[ex].matched) return;
      if (ex === 'binance' && mk === 'perp') {
        if (!binanceCtx || !binance.fetchBookTickers) return;
        if (binance.restBacklogMs && binance.restBacklogMs() > BACKLOG_SKIP_MS) { stats.skippedBacklog++; return; }
      }
      try {
        await job(`fiyat ${ex}:${mk}`, async () => {
          const all = await ADAPTERS[ex][mk].tickers(ctxOf(ex, mk));
          // Yalnız eşleşen semboller bellekte tutulur
          const keep = new Map();
          for (const [, inst] of maps[mk].coins) {
            const i = inst.get(ex);
            const t = i && all.get(i.symbol);
            if (t) keep.set(i.symbol, t);
          }
          prices[mk][ex] = { at: now(), data: keep };
          status[mk][ex] = { at: now(), error: null };
        }, `${ex}:${mk}`);
      } catch (err) {
        status[mk][ex] = { at: status[mk][ex]?.at ?? null, error: String(err?.message || err).slice(0, 200) };
      }
    }));
    updatedAt = now();
    const r = computeRows(maps[mk].coins, prices[mk], { market: mk, cfg, now: now() });
    suspicious[mk] = r.suspicious;
    trackOpen(mk, r.rows, now());
  }

  function mapDue() {
    if (!mapAt) return true;
    const t = now() - mapAt;
    if (t >= MAP_EVERY_MS) return true;
    const missing = exchanges.some(ex => MARKETS.some(mk => !lists[mk][ex] && !(ex === 'binance' && mk === 'perp' && !binanceCtx)));
    return missing && t >= MAP_RETRY_MS;
  }

  async function tick(mk) {
    try {
      if (mapDue() && !inflight.has('map')) {
        inflight.add('map');
        try { await refreshMap(); } finally { inflight.delete('map'); }
      }
      await pollPrices(mk);
    } catch (err) { logger.error?.(`[ARB] ${err?.message || err}`); }
  }

  function start() {
    if (running) return;
    running = true;
    const go = mk => () => { tick(mk); };
    timers = [setInterval(go('perp'), cfg.perpEveryMs), setInterval(go('spot'), cfg.spotEveryMs)];
    for (const t of timers) t.unref?.();
    tick('perp').then(() => tick('spot'));
  }
  function stop() { running = false; for (const t of timers) clearInterval(t); timers = []; }

  /** /api/arb yanıtı (ARAYÜZ): { market, updatedAt, exchanges, rows } */
  function snapshot(market, { all = false } = {}) {
    const mk = market === 'spot' ? 'spot' : 'perp';
    const t = now();
    const ex = {};
    for (const e of exchanges) {
      const s = status[mk][e] || {};
      const p = prices[mk][e];
      const age = s.at ? Math.round((t - s.at) / 1000) : null;
      ex[e] = { ok: Boolean(s.at && !s.error && age <= cfg.staleSec), ageSec: age, count: p && p.data ? p.data.size : 0, error: s.error || null };
    }
    let rows = [];
    if (maps[mk]) {
      const r = computeRows(maps[mk].coins, prices[mk], { market: mk, cfg, now: t });
      suspicious[mk] = r.suspicious;
      trackOpen(mk, r.rows, t);
      rows = (all ? r.rows : r.rows.filter(x => x._ok)).slice(0, MAX_ROWS).map(({ _ok, _spreadOk, ...x }) => x);
    }
    return { market: mk, updatedAt, exchanges: ex, rows };
  }

  /** /api/arb/map yanıtı (ARAYÜZ): { updatedAt, perExchange, coins, suspicious } */
  function mapSummary() {
    const perExchange = {};
    for (const e of exchanges) for (const mk of MARKETS) {
      const p = maps[mk] && maps[mk].perExchange[e];
      perExchange[`${e}:${mk}`] = { listed: p ? p.listed : 0, matched: p ? p.matched : 0 };
    }
    return {
      updatedAt: mapAt || null, perExchange,
      coins: { perp: maps.perp ? maps.perp.coins.size : 0, spot: maps.spot ? maps.spot.coins.size : 0 },
      suspicious: [...suspicious.perp, ...suspicious.spot].slice(0, MAX_ROWS),
    };
  }

  return { start, stop, snapshot, mapSummary, stats, _tick: tick, _refreshMap: refreshMap, _pollPrices: pollPrices, _openSince: openSince, cfg };
}

module.exports = { createArb, canonical, buildMap, computeRows, rollNext, DEFAULTS, MAX_ROWS, MAX_OPEN_KEYS };
