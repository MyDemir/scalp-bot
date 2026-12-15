'use strict';
/**
 * Long kurulum kaydı (15.12.2026; yalnız kayıt — Telegram'a kart gitmez, derece / short kartı değişmez).
 *
 * Tetik: destek teması (src/supportTouch.js) Günlük VWAP −2σ ya da −3σ bandına ÜSTTEN temas ettiği mum.
 *   Dayanak: H50 (08–13.12.2026) destekler.csv — yalnız günlük VWAP altı bantlar 4/4 dönemde tabanı geçti
 *   (15 dk fark −2σ +6, −3σ +11 puan); Fib, EMA/MA200, swing dip/tepe geçmedi (analiz/h50-long-analiz.md).
 *   Tek hafta: kural değil, H51+ ölçümü için kayıt.
 *
 * L puanı (eşikler H50'den donduruldu, ayar değil; kayıtta longVer):
 *   L_s3    temas −3σ bandında (yoksa −2σ)
 *   L_first coinin son 60 dk'daki ilk long adayı
 *   L_slow  sert düşüşle gelinmedi: son 5 dk içinde (bu mum dahil) dip adayı yok. H50'de ±5 dk ölçülmüştü; canlıda
 *           ileriye bakılmaz (look-ahead yok), bu yüzden yalnız geçmiş 5 dk.
 *   L_bb5   5dk Bollinger %B ≤ −0.22
 *   L_rsi15 15dk RSI ≤ 24.7
 *   LS      = bayrakların toplamı (alan yoksa o bayrak boş ve 0 sayılır)
 *
 * Sonuç: cards tablosuna kind = 'long', price = temas mumunun 1m kapanışı (giriş). cardStore'un mevcut takibi
 * 5/15/30/60 dk en düşük / en yüksek / kapanışı GİRİŞE göre % yazar (yeni tablo ya da kolon yok). Dışa aktarma: uzunlar.csv.
 * Bellek: coin başına 1 sayı (son long adayı zamanı).
 */

const MIN = 60_000;
const LONG_VER = 1;
const LONG_BANDS = { 'Günlük VWAP −2σ': 2, 'Günlük VWAP −3σ': 3 };
const LONG_DEFAULTS = { firstMin: 60, dipMin: 5, bbB5: -0.22, rsi15: 24.7 };
const LONG_FLAGS = ['L_s3', 'L_first', 'L_slow', 'L_bb5', 'L_rsi15'];

const fin = v => typeof v === 'number' && Number.isFinite(v);
const r3 = v => (fin(v) ? +v.toFixed(3) : null);

/** Saf puan: aynı girdi → aynı sonuç. @returns {{LS, L_s3, L_first, L_slow, L_bb5, L_rsi15}} */
function longScore({ sigma, first, dip, bbB5, rsi15 }) {
  const out = {
    L_s3: sigma === 3 ? 1 : 0,
    L_first: first ? 1 : 0,
    L_slow: dip == null ? null : (dip ? 0 : 1),
    L_bb5: fin(bbB5) ? (bbB5 <= LONG_DEFAULTS.bbB5 ? 1 : 0) : null,
    L_rsi15: fin(rsi15) ? (rsi15 <= LONG_DEFAULTS.rsi15 ? 1 : 0) : null,
  };
  return { LS: LONG_FLAGS.reduce((a, k) => a + (out[k] || 0), 0), ...out };
}

/**
 * @param {{dipNear?:(sym, t, winMin)=>boolean}} o  dip defterinin bellekteki adayları (dipLog.hasDipNear)
 */
function createLongSetups({ dipNear = null } = {}) {
  const last = new Map();   // sym → son long adayının t'si

  return {
    /**
     * Bu mumda AÇILAN destek temaslarından (supportTouch.takeOpened) long adayı çıkarır; mum başına en fazla 1 satır
     * (aynı mumda iki bant: derin olan, bands = "2|3"). Dip defteri bu mumu gördükten sonra çağrılmalı.
     * @returns {object[]} cardStore.add satırları (kind 'long')
     */
    fromTouches(sym, opened) {
      const hits = (opened || []).filter(e => LONG_BANDS[e.name]);
      if (!hits.length) return [];
      hits.sort((a, b) => LONG_BANDS[b.name] - LONG_BANDS[a.name]);
      const e = hits[0], t = e.t, sigma = LONG_BANDS[e.name];
      const prev = last.get(sym);
      const first = !(prev != null && t - prev < LONG_DEFAULTS.firstMin * MIN);
      last.set(sym, t);
      let dip = null;
      if (dipNear) { try { dip = Boolean(dipNear(sym, t - LONG_DEFAULTS.dipMin * MIN / 2, LONG_DEFAULTS.dipMin / 2)); } catch { dip = null; } }
      const f = e.feat || {};
      const price = e.close;
      const sc = longScore({ sigma, first, dip, bbB5: f.bbB_5m, rsi15: f.rsi_15m });
      const data = {
        name: e.name, level: e.value, sigma, bands: [...new Set(hits.map(h => LONG_BANDS[h.name]))].sort().join('|'),
        ...sc, dip5: dip == null ? null : dip ? 1 : 0,
        lvDist: fin(price) && e.value > 0 ? r3((price - e.value) / e.value * 100) : null,
        lvTouches: e.lvTouches ?? null, below: e.below ? 1 : 0, wick0: e.wick0 ?? null,
        rsi3: e.rsi?.['3m'] ?? null, rsi5: e.rsi?.['5m'] ?? null, rsi15: e.rsi?.['15m'] ?? null, emaGap: e.emaGap ?? null,
        bbB_5m: f.bbB_5m ?? null, bbB_15m: f.bbB_15m ?? null, rsi_1h: f.rsi_1h ?? null,
        vwD_sig: f.vwD_sig ?? null, funding: f.funding ?? null, btc1h: f.btc1h ?? null, btc15: f.btc15 ?? null,
        breadth20: f.breadth20 ?? null, dumping: f.dumping ?? null, q24h: f.q24h ?? null,
        longVer: LONG_VER,
        buy_1h: f.buy_1h ?? null,   // 15.12.2026: son kapanmış 1s mumun taker alış payı % (H51 izleme; L puanına girmez)
      };
      return [{ id: `${sym}-${t}-L`, kind: 'long', symbol: sym, t, seq: null, price, data }];
    },

    sweep(now = Date.now()) {
      for (const [sym, t] of last) if (t < now - LONG_DEFAULTS.firstMin * MIN) last.delete(sym);
    },
    size: () => last.size,
  };
}

/** uzunlar.csv kolonları (sabit sıra; yeni kolon yalnız sona eklenir; buy_1h 15.12.2026) */
const LONG_WINDOWS = [5, 15, 30, 60];
const LONG_COLS = ['id', 'symbol', 'time', 'price', 'name', 'level', 'sigma', 'bands', 'LS', ...LONG_FLAGS, 'dip5', 'lvDist', 'lvTouches',
  'below', 'wick0', 'rsi3', 'rsi5', 'rsi15', 'emaGap', 'bbB_5m', 'bbB_15m', 'rsi_1h', 'vwD_sig', 'funding', 'btc1h', 'btc15',
  'breadth20', 'dumping', 'q24h',
  ...LONG_WINDOWS.flatMap(w => [`low${w}`, `high${w}`, `close${w}`]), 'partial', 'longVer', 'buy_1h'];

/** cardStore.rowToStat (kind 'long') → uzunlar.csv satırı; sonrası girişe göre % (kazanç/kayıp değil) */
function longRow(r) {
  const o = { id: `${r.symbol}-${r.t}-L`, time: new Date(r.t).toISOString() };
  for (const k of LONG_COLS) if (!(k in o)) o[k] = r[k] ?? null;
  for (const w of LONG_WINDOWS) { const x = r.fwd?.[w]; o[`low${w}`] = r3(x?.low); o[`high${w}`] = r3(x?.high); o[`close${w}`] = r3(x?.close); }
  o.partial = r.partial ? 1 : 0;
  return o;
}

module.exports = { createLongSetups, longScore, longRow, LONG_COLS, LONG_BANDS, LONG_DEFAULTS, LONG_FLAGS, LONG_VER };
