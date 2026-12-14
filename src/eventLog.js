'use strict';

/**
 * Tepe defteri — pompadaki HER tepe adayı ve sonucu (düştü / devam / yatay). Kart çıksın çıkmasın.
 * Amaç: bir göstergenin short teyidi olup olmadığını ölçmek için hem düşenleri hem düşmeyip devam edenleri görmek.
 *
 *   Aday     : 1m mumun tepesi son 60 dk'nın en yükseği VE son 4 saatin dibinden ≥ %pumpPct yukarıda (pompa). O dakikada
 *              tüm göstergelerin fotoğrafı alınır. Kayıttaki tepe her zaman gerçek tepedir (daha yüksek tepe → yeni aday).
 *   Sonuç    : adaydan sonraki peakWindowMin (15) dk içinde
 *                düştü — fiyat adayın %dropPct (1.5) altına indi (önce)
 *                devam — fiyat adayın üstüne çıktı (önce; contPct, varsayılan 0) → o mumda yeni aday
 *                yatay — ikisi de olmadı
 *   Kayıt    : "düştü" ve "yatay" hep kaydedilir; "devam" en fazla sampleGapMin (5) dk'da bir (pompa boyunca örnek).
 *   Kart     : o coinde adaydan cardBeforeMin (15) dk önce ile düşüşten (yoksa pencere sonundan) 5 dk sonrası arasında kart.
 *   Sonrası  : tepeye göre 5/15/30/60 dk en düşük / en yüksek / kapanış (takip 60 dk'da biter, 02.12.2026; 240 kolonu yeni satırlarda boş) · düşmeden önce en fazla ne kadar yükseldi
 *              (upBeforeDrop) · −%1/−%2/−%3'e kaç dk'da indi (t1/t2/t3) · ilk tam 5dk mum (teyit mumu): kırmızı mı, yutan mı,
 *              önceki mumun dibini kırdı mı, kapanışı tepeye göre %, kapanışından sonraki 60 dk'nın dibi (%)
 *   Fotoğraf : temel göstergeler + 1m–4h + VWAP seti + tepki seviyesi (marketSnap) + ek özellikler (peakFeatures: CVD, mum
 *              yapısı, hacim, uyumsuzluk, Bollinger, hız, piyasa, zaman, coin geçmişi, büyük resim) + baz + likidasyon +
 *              (canlıda, sonradan eklenir) açık pozisyon, long/short oranları, emir defteri, spot (marketData)
 *   Doğruluk : sameBar (sonuç mumunda hem düşüş hem devam eşiği vardı, 1/0) · cardWhen (en erken kart: önce / arada / sonra;
 *              arada = tepe < kart ≤ düşüş anı (düşüş yoksa pencere sonu)) · contSkipped (önceki kayıttan beri seyreltmeyle atlanan
 *              devam adayı) · rsi15c / rsi1hc / rsi4hc (yalnız kapanmış mumlarla RSI) · cfgMinTFs / cfgRsiMin / cfgDropPct /
 *              cfgContPct (kayıt anındaki ayarlar) · wick_5mc/clv_5mc/wick_15mc/clv_15mc (son KAPANMIŞ
 *              mumdan; wick_5m vb. kısmi) · bar5Pct/bar15Pct (devam eden mumun ilerlemesi 0–100) · volPeakXc (volPeakX, payda
 *              gerçek mum sayısı, tepe mumu hariç) · miss60 (tepeden önceki 60 dk'da eksik 1m mum) · futQ60t/spotQ60/spotShare60t
 *              (futures ve spot 60 dk, ikisi de tepe anında biten aynı aralık) · rsi3c/rsi5c (kapanmış mumlu RSI) · sep3c/sep5c
 *              (son kapanmış mum kapanışı ve kapanmış mumlu EMA21'e göre ayrışma %; sep3/sep5 canlı fiyatlı) · cfgPeakWindowMin/
 *              cfgSampleGapMin/cfgVer (ayarlar, package.json sürümü) · dropC15 (15 dk içinde fiyat GİRİŞ KAPANIŞININ %dropPct altına
 *              indi mi, 1/0; outcome tepe high'ından ölçülür) · lowC15 / closeC60 (15 dk en düşük, 60 dk kapanış; giriş kapanışına göre %)
 *   Dipte    : tepeden sonraki 60 dk'nın en düşüğü — %, dk, en yakın destek ve EMA21 merdiveni
 *
 * Kartı ve tetik kurallarını ETKİLEMEZ. Rapor dili "eşlik eden durum"dur; kazanç/kayıp hesabı yoktur.
 */

const { evaluate, separationPct, gradeAudit } = require('./infoEngine');
const ta = require('./ta');
const { tfIndicators, vwapSet, vwapFeatures, refLevels, nearest, TF_COLS, VWAP_COLS } = require('./marketSnap');
const { maLadder, stopOf } = require('./levelTouch');
const { extraFeatures, quoteVol24h, EXTRA_COLS, EXTRA_AUDIT_COLS } = require('./peakFeatures');
const { setupScore, SETUP_DEFAULTS, SETUP_VER, FLAGS: SETUP_FLAGS } = require('./setupScore');
const { basisPct, ENRICH_COLS, LIQ_COLS } = require('./marketData');
const PKG_VERSION = String(require('../package.json').version ?? '');
// Kayıt / derece davranışı değişince elle artır (tepeler.csv dataVer; cfgVer package.json sürümü kalır). 24.11.2026-2: derece = 1 + sep+h1+r15+atr+macd+stoch+rsi3hi; sepPct2 3. 25.11.2026-3: ⭐ v3 kurulum kartları da kart sayılır (card/cardGrade/cardWhen/cards24h). 30.11.2026-1: v3_stoch5 Stoch hesaplandıysa kesişim yoksa 0 (önceden boş). 01.12.2026-1: derece v3 (gradeVer 3) yeni kolonları. 02.12.2026: derece v3 = v2 formülü aynen + yeni 3 şart (rsiShort 3/5/15dk RSI ≥ 90 · emaBand 3/5/15dk EMA21 %6–10 · vwap günlük VWAP ≥ 1.5σ), kaçak pompa en fazla 2; gradeV2 = yeni 3 şart olmadan (canlıya 2026.12.02-1 ile birlikte çıkar). 2026.12.02-2: derece v4 (gradeVer 4) = sağlanan 10 şartın sayısı n: n ≤ 2 → 1, 3 → 2, 4 → 3, ≥ 5 → 4; kaçak pompa ve direnç yok tavanı v4 derecesine uygulanmaz (gradeV2 kendi tavanlarıyla). 2026.12.09-1: derece v5 (gradeVer 5) = bölge + tetik (5dk EMA21 uzaklığı ≥ 5 / ≥ 8, 1s RSI ≥ 80 / ≥ 85, 1dk/3dk MACD zayıflıyor); g_* hâlâ v4'ün 10 şartı, yalnız kayıt.
// 02.12.2026-1: takip 60 dk'da biter (low/high/close240 boş), tepe sonrası 1dk yolu 15 → 60 dk.
const DATA_VER = '2026.12.09-1';

const MIN = 60_000;
const TROUGH_MIN = 60;      // dip: tepeden sonraki 60 dk'nın en düşüğü
const DEFAULTS = {
  pumpPct: 3, pumpLookbackMin: 240, localHighMin: 60,
  peakWindowMin: 15, dropPct: 1.5, contPct: 0, sampleGapMin: 5, cardBeforeMin: 15, cardAfterMin: 5,
  windows: [5, 15, 30, 60, 240],   // CSV/DB kolonları (240 kolonu kalır, 02.12.2026'dan beri boş)
  trackMin: 60,                    // takip bu dakikada biter, kayıt yazılır (02.12.2026: 240 → 60, kullanıcı kararı)
};
/** Takip edilen pencereler: windows içinden trackMin'e kadar olanlar (artan) */
const trackedWindows = (E = DEFAULTS) => { const w = [...E.windows].sort((a, b) => a - b); const t = w.filter(x => x <= (E.trackMin ?? DEFAULTS.trackMin)); return t.length ? t : w; };

const num = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));

/**
 * Temel göstergelerin düz fotoğrafı.
 * @param {object} snap  evaluate(..., force=true) çıktısı
 */
function features(snap, series, extra = {}) {
  const vol = Object.fromEntries((snap.vol || []).map(v => [v.label, v]));
  const b60 = snap.bursts?.[snap.windows?.[0]]?.p1;
  const c5 = series.col('5m', 'c', false), h5 = series.col('5m', 'h', false), l5 = series.col('5m', 'l', false);
  const atr = ta.atrSeries(h5, l5, c5, 14);
  const price = snap.price;
  const mc = tf => snap.macd?.[tf] ? (snap.macd[tf].cross || (snap.macd[tf].weakening ? 'zayıf' : 'güçlü')) : null;
  return {
    price,
    rsi3: num(snap.rsi?.['3m']?.v, 1), rsi5: num(snap.rsi?.['5m']?.v, 1), rsi15: num(snap.rsi?.['15m']?.v, 1),
    rsi1h: num(snap.conf?.h1, 1), rsi4h: num(snap.conf?.h4, 1),
    hits: snap.hits, rsiOk: Boolean(snap.rsiOk), ok: Boolean(snap.ok), grade: snap.grade ?? 0, score: snap.check?.score ?? null,
    checkOk: snap.check ? snap.check.items.filter(x => x.ok).map(x => x.key).join('|') : '',
    fails: (snap.fails || []).join('|'),
    lvName: snap.level?.name ?? null, lvKind: snap.level?.kind ?? null, lvDist: num(snap.level?.dist, 3), lvZone: snap.level?.zone ?? null,
    discovery: Boolean(snap.discovery),
    sep3: num(snap.sepPct?.['3m']), sep5: num(snap.sepPct?.['5m']), sep15: num(separationPct(series, '15m', price)),
    atr5Pct: atr.length && price > 0 ? num(atr[atr.length - 1] / price * 100, 3) : null,
    ride: snap.ride?.state ?? null,
    neg1: snap.neg?.['1m']?.count ?? 0, neg3: snap.neg?.['3m']?.count ?? 0,
    macd3: mc('3m'), macd5: mc('5m'), macd15: mc('15m'),
    stochK: num(snap.stoch?.k, 1), stochD: num(snap.stoch?.d, 1), stochCross: snap.stoch?.cross ?? null,
    vwapSig: num(snap.vwap?.pos), vwapPct: snap.vwap?.vwap > 0 ? num((price - snap.vwap.vwap) / snap.vwap.vwap * 100) : null,
    vol15x: num(vol['15 dk']?.x), vol15buy: num(vol['15 dk']?.buy, 1), vol60x: num(vol['1 saat']?.x), vol60buy: num(vol['1 saat']?.buy, 1),
    vol240x: num(vol['4 saat']?.x), vol240buy: num(vol['4 saat']?.buy, 1), vol24x: num(vol['24 saat']?.x), vol24buy: num(vol['24 saat']?.buy, 1),
    burstBuy60: b60 ? b60.buy : null, burstSell60: b60 ? b60.sell : null,
    funding: snap.funding ? num(snap.funding.rate * 100, 4) : null, btc1h: num(snap.btc1h), chg15: num(snap.chg),
    hpu4h: Boolean(snap.counter?.hpu), gc1d: snap.counter?.gc?.state ?? null,
    ...extra,
  };
}
const BASE_COLS = Object.keys(features({ price: 1 }, { col: () => [] }));
const PEAK_COLS = ['pumpPct', 'pumpMin', 'pkLv', 'pkLvKind', 'pkLvDist', 'pkLvTouches', 'pkNear'];
const TROUGH_COLS = ['trPct', 'trMin', 'trLv', 'trLvKind', 'trLvDist', 'trLvTouches', 'trNear', 'trEma', 'trFalling'];
const OUTCOME_COLS = ['outcome', 'upBeforeDrop', 't1', 't2', 't3', 'c5Red', 'c5Engulf', 'c5BelowPrev', 'c5ClosePct', 'c5Next60Low'];
// H46 veri doğruluğu kolonları — eski CSV'lerle kıyas bozulmasın diye hep SONA eklenir
const AUDIT_COLS = ['sameBar', 'cardWhen', 'contSkipped', 'rsi15c', 'rsi1hc', 'rsi4hc', 'cfgMinTFs', 'cfgRsiMin', 'cfgDropPct', 'cfgContPct',
  ...EXTRA_AUDIT_COLS, 'spotQ60', 'spotShare60t',
  'rsi3c', 'rsi5c', 'sep3c', 'sep5c', 'cfgPeakWindowMin', 'cfgSampleGapMin', 'cfgVer', 'dropC15', 'lowC15', 'closeC60',
  'incTf', 'inc5', 'inc15', 'lvZoneHiN', 'lvZoneLoN', 'pkLvTouchUp', 'pkLvTouchDn',
  // derece denetimi (24.11.2026): grade = yeni derece (gradeVer 2); gradeOld = macd/stoch şartsız eski formül
  'gradeOld', 'g_sep', 'g_h1', 'g_r15', 'g_atr', 'g_macd', 'g_stoch', 'g_rsi3hi', 'g_runaway', 'cfgGradeRsi15m', 'cfgGradeAtr5Pct', 'cfgGradeMacd5m', 'cfgGradeStoch5m', 'cfgSepPct2', 'cfgGradeRsi3m', 'gradeVer',
  'dataVer', 'atr2C15',
  // v3 kurulum puanı (gölge kayıt, 25.11.2026): setupScore.js; v3B = pompada ilk S≥4 + pompa≥%5 adayı
  'v3S', 'v3_rsi1m', 'v3_bb15', 'v3_stoch5', 'v3_vol3', 'v3_liq', 'v3B',
  // piyasa geneli ve coin büyüklüğü (25.11.2026, en sonda): 15m RSI ≤ 20 coin %, 60 dk'da ≥ %3 düşen coin, son 24 kapanmış 1h quote hacmi
  'breadth20', 'dumping', 'q24h',
  // derece v3/v4 (gradeVer 3/4, en sonda): grade = v4 (10 şart: eski v2 şartları + 3/5/15dk RSI · 3/5/15dk EMA21 bandı · günlük VWAP σ; sağlanan sayı n ≤ 2 → 1, 3 → 2, 4 → 3, ≥ 5 → 4, tavan yok; gradeVer 3 satırlarında min(4, 1 + n) + tavan); gradeV2 = yeni 3 şart olmadan v2 formülü
  'g_rsiShort', 'g_emaBand', 'g_vwap', 'gradeV2', 'cfgGradeRsiShort', 'cfgGradeEmaMin', 'cfgGradeEmaMax', 'cfgGradeVwapSigma'];
const FEATURE_COLS = [...BASE_COLS, ...PEAK_COLS, ...TF_COLS, ...VWAP_COLS, ...EXTRA_COLS, 'basisPct', ...LIQ_COLS, ...ENRICH_COLS, ...TROUGH_COLS, ...OUTCOME_COLS, ...AUDIT_COLS];

/** Tepe anının tam fotoğrafı */
function peakFeatures(series, s, ctx, high, pump, loT, tc, history = null) {
  const snap = evaluate(series, s, ctx, true);
  const vw = vwapSet(series, loT);
  const nr = nearest(refLevels(series, s, vw), high);
  const tfi = tfIndicators(series, s, snap.price);
  const sym = series.symbol;
  const prem = ctx.funding ? ctx.funding(sym) : null;
  const d = series.d['1m'], n = d.q.length;
  let q15 = 0; for (let i = Math.max(0, n - 15); i < n; i++) q15 += d.q[i];
  const mk = ctx.market ? ctx.market(tc) : null;
  return features(snap, series, {
    pumpPct: num(pump), pumpMin: Math.round((tc - loT) / MIN),
    pkLv: nr.best?.name ?? null, pkLvKind: nr.best?.kind ?? null, pkLvDist: nr.best?.dist ?? null, pkLvTouches: nr.best?.touches ?? null, pkLvTouchUp: nr.best?.touchesUp ?? null, pkLvTouchDn: nr.best?.touchesDn ?? null, lvZoneHiN: nr.best?.zoneHiN ?? null, lvZoneLoN: nr.best?.zoneLoN ?? null, pkNear: nr.near.join('|'),
    ...tfi, ...vwapFeatures(vw, snap.price),
    ...extraFeatures(series, { s, ctx, price: snap.price, t: tc, pumpPct: pump, pumpMin: Math.round((tc - loT) / MIN), atr1h: tfi.atr_1h, funding: prem, history }),
    basisPct: basisPct(prem),
    ...(ctx.liq ? ctx.liq(sym, tc, q15) : Object.fromEntries(LIQ_COLS.map(k => [k, null]))),
    ...Object.fromEntries(ENRICH_COLS.map(k => [k, null])), spotQ60: null, spotShare60t: null,
    // yalnız KAPANMIŞ mumlarla RSI (rsi15/rsi1h/rsi4h kısmi mumludur)
    rsi15c: num(ta.rsiLast(series.col('15m', 'c', false), s.rsiPeriod), 1),
    rsi1hc: num(ta.rsiLast(series.col('1h', 'c', false), s.rsiPeriod), 1),
    rsi4hc: num(ta.rsiLast(series.col('4h', 'c', false), s.rsiPeriod), 1),
    rsi3c: num(ta.rsiLast(series.col('3m', 'c', false), s.rsiPeriod), 1),
    rsi5c: num(ta.rsiLast(series.col('5m', 'c', false), s.rsiPeriod), 1),
    sep3c: sepClosed(series, '3m'), sep5c: sepClosed(series, '5m'),
    // eksik 1m ile kapanmış mum işareti (son 14 kapanmış mum; series.incomplete)
    incTf: ['3m', '5m', '15m', '1h', '4h'].filter(tf => series.incomplete(tf, 14) > 0).join('|'),
    inc5: series.incomplete('5m', 14), inc15: series.incomplete('15m', 14),
    ...gradeAudit(snap, s),
    breadth20: mk?.breadth20 ?? null, dumping: mk?.dumping ?? null, q24h: quoteVol24h(series),
  });
}

/** EMA21 ayrışması (%) — yalnız KAPANMIŞ mumlar: son kapanmış mum kapanışı ve kapanmış mumlarla EMA21 (sep3/sep5 canlı fiyatlı, kısmi mumludur) */
function sepClosed(series, tf) {
  const c = series.col(tf, 'c', false), e = ta.emaSeries(c, 21);
  if (!e.length) return null;
  const ema = e[e.length - 1], last = c[c.length - 1];
  return ema > 0 && last > 0 ? num((last - ema) / ema * 100) : null;
}

/** Çıkış değerleri (tepeye göre %) → GİRİŞ KAPANIŞINA (price) göre %: v = peak*(1+x/100)/price − 1 */
function fromEntry(x, peak, price) {
  return x == null || !(peak > 0) || !(price > 0) ? null : (peak * (1 + x / 100) / price - 1) * 100;
}

/** Dip anı: en yakın destek + EMA21 merdiveni */
function troughFeatures(series, s, low, anchorT) {
  const vw = vwapSet(series, anchorT);
  const nr = nearest(refLevels(series, s, vw), low);
  const st = stopOf(low, maLadder(series));
  return { trLv: nr.best?.name ?? null, trLvKind: nr.best?.kind ?? null, trLvDist: nr.best?.dist ?? null, trLvTouches: nr.best?.touches ?? null, trNear: nr.near.join('|'), trEma: st.stop };
}

/**
 * v3B pompa zinciri tek adım (saf; girdiyi değiştirmez). Pompa = sembolde adaylar arası < 60 dk; pompada ilk
 * S ≥ SETUP_DEFAULTS.min ve pumpPct ≥ SETUP_DEFAULTS.pumpMin aday b = 1. Kayıttaki v3B ve kurulum kartı kararı bunu kullanır.
 * @param {?{start:number,last:number,b:number}} p  önceki zincir (yoksa null)
 * @returns {{p:{start,last,b}, b:0|1}}
 */
function v3Next(p, e, sc) {
  const q = !p || e.t - p.last >= 60 * MIN ? { start: e.t, last: e.t, b: -Infinity } : { start: p.start, last: p.last, b: p.b };   // yeni pompa
  let b = 0;
  if (sc.v3S != null && sc.v3S >= SETUP_DEFAULTS.min && e.feat.pumpPct >= SETUP_DEFAULTS.pumpMin && q.b === -Infinity) { b = 1; q.b = e.t; }
  if (e.t > q.last) q.last = e.t;
  return { p: q, b };
}

/**
 * @param {object} opts  DEFAULTS + { enrich(sym, {t, price, futQ60}) → Promise<obj|null>, orderBook(sym) → Promise<obj|null>,
 *                       onCandidate(series, aday) — yeni tepe adayı oluşunca (isteğe bağlı; canlıda kullanılmıyor) }
 */
function createDropLedger(opts = {}) {
  const E = { ...DEFAULTS, ...opts };
  const W = trackedWindows(E), WMAX = W[W.length - 1];   // takip WMAX (60) dk'da biter; daha uzun pencere kolonları boş kalır
  const state = new Map();     // sym → { cand, lastCommit, open: [], hist: [{t, outcome}], obAt, ob }
  const cards = new Map();     // sym → [{t, grade}]
  let openN = 0;
  // v3B pompa tekilliği: coin başına üç sayı (pompa başı, son aday zamanı, son v3B zamanı); finish sırasıyla (t sırası) güncellenir
  const v3p = new Map();      // sym → { start, last, b }
  // Kurulum kartı kararı için aynı zincirin commit anındaki aynası (coin başına üç sayı; v3p ile aynı v3Next)
  const v3m = new Map();      // sym → { start, last, b }
  const PATH_MIN = 60;         // tepeden sonraki 1m yolu: dakika sayısı (02.12.2026: 15 → 60; onPath verilmezse toplanmaz)
  const st = sym => { let x = state.get(sym); if (!x) { x = { cand: null, lastCommit: 0, skipped: 0, open: [], hist: [], obAt: 0, ob: null, v3card: null, setup: null }; state.set(sym, x); } return x; };

  function history(sym, x, t) {
    const h = x.hist.filter(e => e.t >= t - 1440 * MIN);
    const drops = h.filter(e => e.outcome === 'düştü');
    const cs = (cards.get(sym) || []).filter(c => c.t >= t - 1440 * MIN && c.t <= t);
    return { samples24h: h.length, drops24h: drops.length, cards24h: cs.length, lastOutcome: h.length ? h[h.length - 1].outcome : null,
      minsSinceDrop: drops.length ? Math.round((t - drops[drops.length - 1].t) / MIN) : null };
  }

  /** v3 gölge puanı + v3B (aynı pompada yalnız ilk S≥4 ve pompa≥%5 aday; pompa = sembolde adaylar arası < 60 dk) */
  function v3Fields(e) {
    const sc = setupScore(e.feat);
    const r = v3Next(v3p.get(e.symbol), e, sc);
    v3p.set(e.symbol, r.p);
    return { ...sc, v3B: sc.v3S == null ? null : r.b, cfgSetupVer: SETUP_VER };
  }

  /**
   * v3 B kart tetiği (canlı / backtest ortak): aday OLUŞTUĞU anda (tc kapanışı, eldeki veriyle) kayıttaki v3B ile aynı kural.
   * Zincir aynası v3m, kayıttaki v3p gibi yalnız KAYDEDİLEN örneklerle (commit sırası = t sırası = finish sırası) ilerler;
   * bu aday henüz kaydedilmediği için "kaydedilirse v3B ne olur" sorusu v3Next ile mutasyonsuz sorulur.
   * x.v3card: bu sembolde son kurulum kararının t'si — aday sonradan seyreltmeyle atlansa da aynı pompada ikinci karar yok.
   */
  function v3Live(x, e) {
    const sc = setupScore(e.feat);
    const r = v3Next(v3m.get(e.symbol), e, sc);
    if (r.b !== 1 || (x.v3card != null && x.v3card >= r.p.start)) return null;
    x.v3card = e.t;
    return { id: e.id, t: e.t, S: sc.v3S, flags: SETUP_FLAGS.filter(k => sc[k] === 1), pumpPct: e.feat.pumpPct };
  }

  function finish(e) {
    const until = (e.dropT ?? e.t + E.peakWindowMin * MIN) + E.cardAfterMin * MIN;
    const cs = (cards.get(e.symbol) || []).filter(c => c.t >= e.t - E.cardBeforeMin * MIN && c.t <= until);
    const trMin = e.trT != null ? Math.round((e.trT - e.t) / MIN) : null;
    const cardT = cs.length ? Math.min(...cs.map(c => c.t)) : null;
    const endT = e.dropT ?? e.t + E.peakWindowMin * MIN;
    const entry = e.feat.price;
    const lowC15 = num(fromEntry(e.out[15]?.low, e.price, entry), 3), closeC60 = num(fromEntry(e.out[60]?.close, e.price, entry), 3);
    const tail = {
      lowC15, closeC60, dropC15: lowC15 == null ? null : lowC15 <= -E.dropPct ? 1 : 0,
      // ATR'ye göre hedef: ikisi de % (lowC15 girişe göre, atr5Pct = ATR(5m)/fiyat*100); biri yoksa boş
      atr2C15: lowC15 == null || !Number.isFinite(e.feat.atr5Pct) ? null : lowC15 <= -2 * e.feat.atr5Pct ? 1 : 0,
      sameBar: e.sameBar ? 1 : 0,
      cardWhen: cardT == null ? null : cardT <= e.t ? 'önce' : cardT <= endT ? 'arada' : 'sonra',
      trPct: e.trLow < Infinity ? num((e.trLow - e.price) / e.price * 100, 3) : null, trMin,
      trLv: null, trLvKind: null, trLvDist: null, trLvTouches: null, trNear: '', trEma: null, ...(e.trSnap || {}), trFalling: trMin != null && trMin >= TROUGH_MIN - 5,
      outcome: e.status, upBeforeDrop: num(e.upMax * 100, 3), t1: e.hit[1], t2: e.hit[2], t3: e.hit[3],
      c5Red: e.c5 ? e.c5.red : null, c5Engulf: e.c5 ? e.c5.engulf : null, c5BelowPrev: e.c5 ? e.c5.belowPrev : null,
      c5ClosePct: e.c5 ? e.c5.closePct : null, c5Next60Low: e.c5 && e.c5.low < Infinity ? num((e.c5.low - e.c5.close) / e.c5.close * 100, 3) : null,
    };
    Object.assign(tail, v3Fields(e));
    return {
      id: e.id, symbol: e.symbol, t: e.t, price: e.price, outcome: e.status, dropT: e.dropT ?? null, dropMin: e.dropT ? Math.round((e.dropT - e.t) / MIN) : null,
      card: cs.length > 0, cardGrade: cs.length ? Math.max(...cs.map(c => c.grade || 0)) : null,
      feat: { ...e.feat, ...tail }, out: e.out,
    };
  }

  /** Aday / örnek için bir 1m mumu işle (c.t = açılış). Sonuç ilk kez belli olduysa true döner. */
  function advance(e, c) {
    if (c.t < e.t) return false;
    const el = c.t + MIN - e.t, p = e.price;
    if (el <= TROUGH_MIN * MIN && c.l < e.trLow) { e.trLow = c.l; e.trT = c.t + MIN; e.trPending = true; }
    if (c.l < e.lo) e.lo = c.l;
    if (c.h > e.hi) e.hi = c.h;
    e.last = c.c;
    if (E.onPath && el % MIN === 0) {   // k. dakika (ardışık mum şart; boşlukta toplama durur, eksik uydurulmaz)
      const k = el / MIN;
      if (k <= PATH_MIN && k === (e.pn || 0) + 1) {
        if (!e.pbuf) e.pbuf = new Float32Array(PATH_MIN * 3);
        const en = e.feat.price > 0 ? e.feat.price : e.price;   // giriş: tepe anındaki 1dk kapanış (tepe fiyatı değil)
        e.pbuf[(k - 1) * 3] = (c.h - en) / en * 100; e.pbuf[(k - 1) * 3 + 1] = (c.l - en) / en * 100; e.pbuf[(k - 1) * 3 + 2] = (c.c - en) / en * 100;
        e.pn = k;
      }
    }
    for (const k of [1, 2, 3]) if (e.hit[k] == null && c.l <= p * (1 - k / 100)) e.hit[k] = Math.round(el / MIN);
    if (e.c5 && e.c5.low !== undefined && c.t >= e.c5.T && c.t + MIN - e.c5.T <= 60 * MIN && c.l < e.c5.low) e.c5.low = c.l;
    for (const w of W) {
      if (e.out[w] || el < w * MIN) continue;
      e.out[w] = { low: num((e.lo - p) / p * 100, 3), high: num((e.hi - p) / p * 100, 3), close: num((e.last - p) / p * 100, 3) };
    }
    let resolved = false;
    if (e.status == null) {
      const drop = c.l <= p * (1 - E.dropPct / 100), cont = c.h > p * (1 + E.contPct / 100);
      if (!drop) e.upMax = Math.max(e.upMax, (c.h - p) / p);
      if (drop && cont) { e.status = c.c < c.o ? 'düştü' : 'devam'; e.sameBar = 1; }
      else if (drop) e.status = 'düştü';
      else if (cont) e.status = 'devam';
      else if (el >= E.peakWindowMin * MIN) e.status = 'yatay';
      if (e.status === 'düştü') e.dropT = c.t + MIN;
      resolved = e.status != null;
    }
    return resolved;
  }

  /** Yol hazırsa (PATH_MIN dk doldu ya da `force` ile eldekiyle) bir kez dışarı verir */
  function emitPath(e, force = false) {
    if (!E.onPath || e.pathDone || !e.pn || e.pn < PATH_MIN && !force) return;
    e.pathDone = true;
    const entry = e.feat.price > 0 ? e.feat.price : e.price;
    try { E.onPath({ id: e.id, symbol: e.symbol, t: e.t, entry, n: e.pn, buf: e.pbuf.slice(0, e.pn * 3) }); } catch { /* kayıt hatası defteri bozmasın */ }
    e.pbuf = null;
  }

  /** İlk tam 5dk mum (açılışı ≥ tepe anı): teyit mumu */
  function confirm5(e, series) {
    if (e.c5) return;
    const d5 = series.d['5m'], n = d5.t.length;
    if (n < 2 || d5.t[n - 1] < e.t) return;
    let j = n - 1;
    while (j > 0 && d5.t[j - 1] >= e.t) j--;
    const o = d5.o[j], c = d5.c[j], po = d5.o[j - 1], pc = d5.c[j - 1], pl = d5.l[j - 1];
    e.c5 = { T: d5.t[j] + 5 * MIN, close: c, low: Infinity, red: c < o, engulf: c < o && o >= Math.max(po, pc) && c <= Math.min(po, pc),
      belowPrev: c < pl, closePct: num((c - e.price) / e.price * 100, 3) };
  }

  function newSample(series, s, ctx, x, c, tc, pump, loT) {
    const sym = series.symbol;
    const e = { id: `${sym}-${tc}`, symbol: sym, t: tc, price: c.h, anchorT: loT, status: null, dropT: null, upMax: 0,
      hit: { 1: null, 2: null, 3: null }, sameBar: 0, c5: null, lo: Infinity, hi: -Infinity, last: null, out: {}, trLow: Infinity, trT: null,
      feat: peakFeatures(series, s, ctx, c.h, pump, loT, tc, history(sym, x, tc)) };
    // kayıt anındaki geçerli ayarlar (minTFs/rsiMin Telegram'dan değişebilir; observe'e geçen `s` canlıda settings.get())
    Object.assign(e.feat, { cfgMinTFs: s.minTFs ?? null, cfgRsiMin: s.rsiMin ?? null, cfgDropPct: E.dropPct, cfgContPct: E.contPct,
      cfgPeakWindowMin: E.peakWindowMin, cfgSampleGapMin: E.sampleGapMin, cfgVer: PKG_VERSION, dataVer: DATA_VER });
    // Emir defteri tepe anında (coin başına en fazla 60 sn'de bir; araya giren adaylar son fotoğrafı kullanır)
    if (E.orderBook) {
      if (tc - x.obAt >= MIN) {
        x.obAt = tc;
        const setOb = ob => { if (ob) { x.ob = ob; Object.assign(e.feat, ob); } };
        const r = E.orderBook(sym);
        if (r && typeof r.then === 'function') r.then(setOb).catch(() => {}); else setOb(r);
      } else if (x.ob) Object.assign(e.feat, x.ob);
    }
    return e;
  }

  function commit(series, x, e) {
    v3m.set(e.symbol, v3Next(v3m.get(e.symbol), e, setupScore(e.feat)).p);   // kayıttaki v3p'nin aynası (aynı örnek, aynı sıra)
    x.open.push(e); openN++;
    emitPath(e);
    x.lastCommit = e.t;
    e.feat.contSkipped = x.skipped; x.skipped = 0;
    x.hist.push({ t: e.t, outcome: e.status });
    while (x.hist.length && x.hist[0].t < e.t - 1440 * MIN) x.hist.shift();
    if (E.enrich) {
      const d = series.d['1m'], n = d.q.length;
      let q60 = 0; for (let i = Math.max(0, n - 60); i < n; i++) q60 += d.q[i];
      const merge = r => {
        if (r) for (const [k, v] of Object.entries(r)) if (!(k.startsWith('ob') && e.feat[k] != null)) e.feat[k] = v;
        // K22: spot (t−60dk…t−1dk) ile aynı aralıkta futures; spotShare60 (commit anı q60'lı) aynen kalır
        const sq = e.feat.spotQ60, fq = e.feat.futQ60t;
        if (sq != null && fq != null && sq + fq > 0) e.feat.spotShare60t = num(sq / (sq + fq), 3);
      };
      const r = E.enrich(e.symbol, { t: e.t, price: e.price, futQ60: q60 });   // canlıda Promise (saniyeler), testte düz nesne olabilir
      if (r && typeof r.then === 'function') r.then(merge).catch(() => {}); else merge(r);
    }
  }

  return {
    E,
    /**
     * Kapanmış her 1m mumda (canlı / backtest; step'ten SONRA) çağrılır.
     * @returns {object[]} en uzun penceresi dolan örnekler (kayda hazır)
     */
    observe(series, s, ctx = {}) {
      const sym = series.symbol;
      const d = series.d['1m'];
      const i = d.t.length - 1;
      if (i < 30) return [];
      const c = { t: d.t[i], o: d.o[i], h: d.h[i], l: d.l[i], c: d.c[i] }, tc = c.t + MIN;
      const x = st(sym);
      x.setup = null;   // karar yalnız bu mumda oluşan aday için geçerli
      const done = [];
      const fin = [];   // bu mumda biten kayıtlı örnekler: finish t'ye göre ARTAN sırada çalışır (v3B ilk adaya yazılsın; 1m boşluğunda birden çok örnek aynı mumda biter)
      // 1) kaydedilmiş örnekler
      for (let k = x.open.length - 1; k >= 0; k--) {
        const e = x.open[k];
        advance(e, c);
        confirm5(e, series);
        if (e.trPending) { e.trSnap = troughFeatures(series, s, e.trLow, e.anchorT); e.trPending = false; }
        emitPath(e);
        if (e.out[WMAX]) { emitPath(e, true); fin.push(e); x.open.splice(k, 1); openN--; }
      }
      fin.sort((a, b) => a.t - b.t);
      for (const e of fin) done.push(finish(e));
      // 2) açık aday: sonuç belli olduysa kaydet ya da bırak
      const cd = x.cand;
      if (cd && tc > cd.t) {
        advance(cd, c);
        confirm5(cd, series);
        if (cd.trPending) { cd.trSnap = troughFeatures(series, s, cd.trLow, cd.anchorT); cd.trPending = false; }
        if (cd.status) {
          x.cand = null;
          if (cd.status !== 'devam' || cd.t - x.lastCommit >= E.sampleGapMin * MIN) {
            commit(series, x, cd);
            if (cd.out[WMAX]) { emitPath(cd, true); done.push(finish(cd)); x.open.pop(); openN--; }
          } else x.skipped++;   // seyreltmeyle atlanan devam adayı
        }
      }
      // 3) yeni aday: 60 dk'nın en yükseği + pompa (önceki aday daha yüksek tepeyle "devam" olarak kapandıysa bu mum yeni aday)
      if (!series.ready() || x.cand) return done;
      let hi60 = -Infinity, lo4h = Infinity, loT = null;
      for (let j = Math.max(0, i - E.localHighMin + 1); j <= i; j++) if (d.h[j] > hi60) hi60 = d.h[j];
      if (c.h < hi60) return done;
      for (let j = Math.max(0, i - E.pumpLookbackMin + 1); j <= i; j++) if (d.l[j] < lo4h) { lo4h = d.l[j]; loT = d.t[j]; }
      const pump = (c.h / lo4h - 1) * 100;
      if (!(pump >= E.pumpPct)) return done;
      x.cand = newSample(series, s, ctx, x, c, tc, pump, loT);
      if (E.onCandidate) { try { E.onCandidate(series, x.cand); } catch { /* bildirim hatası defteri bozmasın */ } }
      x.setup = v3Live(x, x.cand);   // kurulum kartı kararı (takeSetup ile aynı mumda alınır)
      return done;
    },

    /**
     * Bu mumda (son observe çağrısında) oluşan aday v3 B ise kurulum kararı { id, t, S, flags, pumpPct }, değilse null.
     * Bir kez okunur (okununca silinir).
     */
    takeSetup(sym) {
      const x = state.get(sym);
      if (!x || !x.setup) return null;
      const r = x.setup; x.setup = null;
      return r;
    },

    noteCard(sym, t, grade) {
      const a = cards.get(sym) || [];
      a.push({ t, grade });
      while (a.length && a[0].t < t - 1500 * MIN) a.shift();
      cards.set(sym, a);
    },

    /** Mum gelmeyen coinlerin süresi dolan örneklerini (kaydetmeden) bırakır */
    sweep(now = Date.now()) {
      for (const [sym, x] of state) {
        for (let k = x.open.length - 1; k >= 0; k--) if (now - x.open[k].t > (WMAX + 15) * MIN) { emitPath(x.open[k], true); x.open.splice(k, 1); openN--; }
        if (x.cand && now - x.cand.t > (E.peakWindowMin + 5) * MIN) x.cand = null;
        while (x.hist.length && x.hist[0].t < now - 1440 * MIN) x.hist.shift();
        if (!x.open.length && !x.cand && !x.hist.length) state.delete(sym);
      }
      for (const m of [v3p, v3m]) for (const [sym, p] of m) if (p.last < now - (60 + WMAX + 15) * MIN) m.delete(sym);
      for (const [sym, a] of cards) if (!a.length || a[a.length - 1].t < now - 1500 * MIN) cards.delete(sym);
    },
    openCount: () => openN,
  };
}
const createPeakLedger = createDropLedger;

// ── Rapor (/kacan, backtest) ────────────────────────────────────────────────

const median = a => { const b = a.filter(v => v != null && Number.isFinite(v)).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const pc = v => (v == null ? '—' : `%${Math.round(v)}`);
const pS = (v, d = 1) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}%${Math.abs(v).toFixed(d)}`);
const n0 = v => (v == null ? '—' : String(Math.round(v)));
const rate = (a, f) => (a.length ? a.filter(f).length / a.length * 100 : null);
const sgm = v => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`);

/** En sık 6 değer: "▫️ Günlük VWAP +2σ — %18 (40)"; değeri olmayanlar `none` satırında */
function topBlock(title, rows, f, none, max = 6) {
  if (!rows.length) return null;
  const m = new Map();
  for (const r of rows) { const k = f(r) || '∅'; m.set(k, (m.get(k) || 0) + 1); }
  const lines = [...m.entries()].filter(([k]) => k !== '∅').sort((a, b) => b[1] - a[1]).slice(0, max)
    .map(([k, n]) => `▫️ ${k} — ${pc(n / rows.length * 100)} (${n})`);
  if (m.get('∅')) lines.push(`▫️ ${none} — ${pc(m.get('∅') / rows.length * 100)} (${m.get('∅')})`);
  return [title, ...lines].join('\n');
}

function failNames(s) {
  return {
    rsi: `RSI ${s.rsiMin ?? 85}+ (3'te ${s.minTFs ?? 2}) yok`,
    seviye: `Direnç yok (%${s.levelMaxPct ?? 2.5} içinde)`,
    'ayrışma': 'Ayrışma şartı yok', destek: '1s/4s destek yok', macd: 'MACD şartı yok',
  };
}

/** Büyüyen sayısal tampon (Float64Array): yalnız sonlu sayılar tutulur; median() eski median() ile aynı sonucu verir */
function numBuf() {
  let a = new Float64Array(32), n = 0;
  return {
    push(v) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
      if (n === a.length) { const b = new Float64Array(n * 2); b.set(a); a = b; }
      a[n++] = v;
    },
    median() { if (!n) return null; const b = a.slice(0, n).sort(); const m = n >> 1; return n % 2 ? b[m] : (b[m - 1] + b[m]) / 2; },
  };
}

/** Anahtar sayacı; sıralı satır dizisine eklenmiş gibi "ilk görülme" sırasını verir (eşit sayıda anahtarların sırası bundan gelir) */
function keyCounter() {
  const m = new Map();
  return {
    add(key, t, idx) {
      const e = m.get(key);
      if (!e) m.set(key, { n: 1, t, idx });
      else { e.n++; if (t < e.t || (t === e.t && idx < e.idx)) { e.t = t; e.idx = idx; } }
    },
    /** [[anahtar, adet]] — (t, idx) sırasına göre ilk görülme sırasında */
    entries() { return [...m.entries()].sort((x, y) => (x[1].t - y[1].t) || (x[1].idx - y[1].idx)).map(([k, e]) => [k, e.n]); },
  };
}

const DROP_NUM_FIELDS = ['rsi3', 'rsi5', 'rsi15', 'rsi1h', 'rsi4h', 'sep3', 'sep15', 'vwapSig', 'pumpPct', 'vol15x'];
const DROP_ALL_FIELDS = ['vwD_sig', 'vwW_sig', 'vwM_sig', 'vw90_sig', 'avwLow_pct'];

/**
 * Düşüş defteri özeti için artımlı sayaç: satırlar bellekte TUTULMAZ (haftalarca veride dropText'in satır dizisi onlarca MB'dı).
 * add(olay) → text({title, counts}) = dropText(satırlar, {...}) ile AYNI metin.
 * @param {{s?:object, E?:object, sortByT?:boolean}} o  sortByT: satırlar t sırasına göre eklenmiş gibi eşitlik sırası (haftalık rapor, rowid sırasıyla gelir)
 */
function createDropAcc({ s = {}, E = DEFAULTS, sortByT = false } = {}) {
  const minT = s.chartMinTouches ?? 4;
  const mkGroup = () => ({
    n: 0, macd: 0, neg: 0, dip: 0,
    num: Object.fromEntries(DROP_NUM_FIELDS.map(k => [k, numBuf()])),
    win: Object.fromEntries(trackedWindows(E).map(w => [w, numBuf()])), close60: numBuf(), dropMin: numBuf(), upBefore: numBuf(), t2: numBuf(),
  });
  const yes = mkGroup(), no = mkGroup();
  const all = Object.fromEntries(DROP_ALL_FIELDS.map(k => [k, numBuf()]));
  const reasons = keyCounter(), pkLv = keyCounter(), trLv = keyCounter(), trEma = keyCounter();
  const strength = { n: 0, ge: 0, mid: 0, first: 0, med: numBuf() };
  const hits = { h0: 0, h1: 0, h2: 0 }, reasonsNone = { n: 0 };
  const oc = {};
  let total = 0, nDrops = 0, idx = 0;
  return {
    add(r) {
      total++;
      const o = outcomeOf(r);
      oc[o] = (oc[o] || 0) + 1;
      if (o !== 'düştü') return;
      const f = r.feat || {}, t = sortByT && Number.isFinite(r.t) ? r.t : 0, i = idx++;
      nDrops++;
      const g = r.card ? yes : no;
      g.n++;
      if (f.macd3 === 'down' || f.macd5 === 'down') g.macd++;
      if (Math.max(f.neg1 || 0, f.neg3 || 0) >= 2) g.neg++;
      if (f.lvZone === 'dip') g.dip++;
      for (const k of DROP_NUM_FIELDS) g.num[k].push(f[k]);
      for (const w of trackedWindows(E)) g.win[w].push(r.out?.[w]?.low);
      g.close60.push(r.out?.[60]?.close); g.dropMin.push(r.dropMin); g.upBefore.push(f.upBeforeDrop); g.t2.push(f.t2);
      if (!r.card) {
        const fs = (f.fails || '').split('|').filter(Boolean);
        if (!fs.length) reasons.add('none', t, i);
        for (const x of fs) reasons.add(x, t, i);
        if (f.hits === 0) hits.h0++;
        if (f.hits === 1) hits.h1++;
        if (f.hits >= 2) hits.h2++;
      }
      for (const k of DROP_ALL_FIELDS) all[k].push(f[k]);
      pkLv.add(f.pkLv || '∅', t, i);
      trLv.add(f.trLv || '∅', t, i);
      trEma.add((f.trEma === 'yok' ? null : f.trEma) || '∅', t, i);
      const pt = f.pkLvTouches;
      if (pt != null) {
        strength.n++;
        if (pt >= minT) strength.ge++;
        if (pt >= 1 && pt < minT) strength.mid++;
        if (pt === 0) strength.first++;
        strength.med.push(pt);
      }
    },
    text({ title = '', counts = null } = {}) {
      const ocOf = k => (counts ? counts[k] || 0 : oc[k] || 0);
      const totalN = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : total;
      const head = `📉 <b>Düşüş defteri</b>${title ? `\n🗓 ${title}` : ''}
<i>Pompa tepesi → ${E.peakWindowMin} dk'da ≥ %${E.dropPct} düşüş</i>${totalN > nDrops ? `\n🔎 Tepe adayı ${totalN}: düştü ${nDrops} · devam ${ocOf('devam')} · yatay ${ocOf('yatay')}` : ''}`;
      if (!nDrops) return `${head}\n\nKayıt yok.`;
      const F = failNames(s);
      const share = (c, n) => (n ? c / n * 100 : null);
      const topLines = (title, c, none, max = 6) => {
        const ent = c.entries(), none_n = (ent.find(([k]) => k === '∅') || [])[1];
        const lines = ent.filter(([k]) => k !== '∅').sort((a, b) => b[1] - a[1]).slice(0, max)
          .map(([k, n]) => `▫️ ${k} — ${pc(n / nDrops * 100)} (${n})`);
        if (none_n) lines.push(`▫️ ${none} — ${pc(none_n / nDrops * 100)} (${none_n})`);
        return [title, ...lines].join('\n');
      };
      const reasonLines = reasons.entries().sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `▫️ ${k === 'none' ? 'Şart vardı, kart çıkmadı*' : (F[k] || k)} — ${pc(n / no.n * 100)} (${n})`);
      const hitsLine = no.n ? `▫️ ${s.rsiMin ?? 85}+ dilim: 0 → ${pc(share(hits.h0, no.n))} · 1 → ${pc(share(hits.h1, no.n))} · 2+ → ${pc(share(hits.h2, no.n))}` : null;
      const cmp = (label, f) => `▫️ ${label}: ${f(yes)} / ${f(no)}`;
      const md = (g, k) => g.num[k].median();
      const mdAll = k => all[k].median();
      const parts = [
        head,
        [`✅ Kartlı: ${yes.n} (${pc(yes.n / nDrops * 100)})`, `❌ Kartsız: ${no.n} (${pc(no.n / nDrops * 100)})`].join('\n'),
        no.n ? ['❓ <b>Kartsızlarda eksik şart</b>', ...reasonLines, hitsLine].filter(Boolean).join('\n') : null,
        no.n ? ['🌡 <b>Kartsızlarda tepe RSI</b> (medyan)', `3dk ${n0(md(no, 'rsi3'))} · 5dk ${n0(md(no, 'rsi5'))} · 15dk ${n0(md(no, 'rsi15'))}`, `1s ${n0(md(no, 'rsi1h'))} · 4s ${n0(md(no, 'rsi4h'))}`].join('\n') : null,
        ['📊 <b>Kartlı / kartsız</b> (medyan)',
          cmp('RSI 5dk', g => n0(md(g, 'rsi5'))),
          cmp('RSI 15dk', g => n0(md(g, 'rsi15'))),
          cmp('3dk EMA21 üstü', g => pS(md(g, 'sep3'))),
          cmp('15dk EMA21 üstü', g => pS(md(g, 'sep15'))),
          cmp('VWAP σ', g => { const v = md(g, 'vwapSig'); return v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`; }),
          cmp('Pompa (4s dip→tepe)', g => pS(md(g, 'pumpPct'), 0)),
          cmp('Hacim 15dk (kat)', g => { const v = md(g, 'vol15x'); return v == null ? '—' : v.toFixed(1); }),
          cmp('MACD 3/5dk sat kes.', g => pc(share(g.macd, g.n))),
          cmp('Negatif tepe ≥ 2', g => pc(share(g.neg, g.n))),
          cmp('Dirençte', g => pc(share(g.dip, g.n))),
        ].join('\n'),
        topLines('🎯 <b>Tepe nereden tepki aldı</b>', pkLv, 'Seviyeye değmedi'),
        strength.n ? ['💪 <b>Tepki seviyesinin gücü</b>',
          `▫️ ${minT}+ kez test edilmiş — ${pc(share(strength.ge, strength.n))} (${strength.ge})`,
          `▫️ 1–${minT - 1} kez — ${pc(share(strength.mid, strength.n))}`,
          `▫️ İlk kez — ${pc(share(strength.first, strength.n))}`,
          `▫️ Medyan: ${n0(strength.med.median())} temas`].join('\n') : null,
        topLines('🛑 <b>Düşüş nerede durdu</b> (60 dk dibi)', trLv, 'Desteğe değmedi'),
        topLines('🪜 <b>Dip, EMA21 merdiveninde</b>', trEma, 'EMA21\'e inmedi'),
        ['📐 <b>Tepede VWAP</b> (medyan, σ)',
          `Gün ${sgm(mdAll('vwD_sig'))} · Hafta ${sgm(mdAll('vwW_sig'))} · Ay ${sgm(mdAll('vwM_sig'))}`,
          `90dk ${sgm(mdAll('vw90_sig'))} · pompa dibi VWAP ${pS(mdAll('avwLow_pct'))}`].join('\n'),
        ['📉 <b>Tepeden sonra</b> (medyan)',
          ...trackedWindows(E).map(w => cmp(`${w >= 60 ? `${w / 60} s` : `${w} dk`} en düşük`, g => pS(g.win[w].median()))),
          cmp('60 dk kapanış', g => pS(g.close60.median())),
          cmp('Düşüşe kadar', g => { const v = g.dropMin.median(); return v == null ? '—' : `${Math.round(v)} dk`; }),
          cmp('Düşmeden önce en fazla', g => pS(g.upBefore.median(), 2)),
          cmp('−%2\'ye', g => { const v = g.t2.median(); return v == null ? '—' : `${Math.round(v)} dk`; }),
        ].join('\n'),
    `<blockquote expandable>ℹ️ <b>Nasıl ölçülür</b>
• Tepe: 1 dk mumun tepesi son ${E.localHighMin} dk'nın en yükseği ve son ${E.pumpLookbackMin / 60} saatin dibinden ≥ %${E.pumpPct} yukarıda; o dakikada tüm göstergelerin fotoğrafı alınır
• Düşüş: tepeden sonraki ${E.peakWindowMin} dk içinde fiyat tepenin %${E.dropPct} altına indi
• Kartlı: o coinde tepeden ${E.cardBeforeMin} dk önce ile düşüşten ${E.cardAfterMin} dk sonrası arasında kart çıktı
• Eksik şart: tepe anında kart şartlarından tutmayanlar (biri birden fazla olabilir)
• *Şart vardı, kart çıkmadı: yeni bilgi yoktu, coin susturulmuştu ya da kontrol anı (3/5/15 dk kapanışı) tepeye denk gelmedi
• Tepki: tepenin %0.3 içindeki en yakın seviye — Fib, günlük/haftalık bölge, trend çizgisi, 7/30g en yüksek, MA200/EMA200, 1s/4s/15dk tepe, VWAP (gün/hafta/ay ±1/2/3σ, 90dk, 24s, 7g, pompa dibi), EMA21 (3/5/15dk/1s)
• Seviye gücü: seviyenin önceki ~100 günde (4s mumlar) kaç ayrı kez test edildiği (VWAP/EMA gibi hareketli seviyelerde yok)
• Durdu: tepeden sonraki 60 dk'nın dibine %0.3 içindeki en yakın seviye; EMA21 merdiveni: dibin indiği 3/5/15dk EMA21
• Tepeden sonra: tepe fiyatına göre en düşük / kapanış
• Yalnız "düştü" sonuçlu tepe adayları (devam / yatay için /teyit) · kazanç/kayıp değildir, "eşlik eden durum"dur</blockquote>`,
      ].filter(Boolean);
      return parts.join('\n\n').slice(0, 4096);
    },
  };
}

/**
 * Telegram metni (HTML) — telefona göre kısa satırlar.
 * @param {object[]} allRows  finish() çıktıları (DB'den okunan da aynı biçimde)
 */
function dropText(allRows, { title = '', s = {}, E = DEFAULTS, counts = null } = {}) {
  const acc = createDropAcc({ s, E });
  for (const r of allRows) acc.add(r);
  return acc.text({ title, counts });
}

// ── Teyit adayları (/teyit) ───────────────────────────────────────────────────

/** [ad, alan (varlık için), koşul] — alan null olan adaylar o satırda sayılmaz */
const CANDS = [
  ['RSI 3/5/15 hepsi eşikte', 'hits', f => f.hits >= 3],
  ['RSI 1s ≥ 80', 'rsi1h', f => f.rsi1h >= 80],
  ['RSI 4s ≥ 70', 'rsi4h', f => f.rsi4h >= 70],
  ['Negatif tepe ≥ 2 (1/3dk)', 'neg1', f => Math.max(f.neg1 || 0, f.neg3 || 0) >= 2],
  ['Negatif tepe 5dk', 'neg5', f => f.neg5 >= 1],
  ['Negatif tepe 15dk', 'neg15', f => f.neg15 >= 1],
  ['Negatif tepe 1s', 'neg1h', f => f.neg1h >= 1],
  ['CVD uyumsuz', 'cvdDiv', f => f.cvdDiv === true],
  ['Alış azalıyor (≥10 puan)', 'buyChg', f => f.buyChg <= -10],
  ['1dk üst fitil ≥ %50', 'wick_1m', f => f.wick_1m >= 0.5],
  ['5dk üst fitil ≥ %50', 'wick_5m', f => f.wick_5m >= 0.5],
  ['Hacim azalıyor (15dk)', 'volTrend15', f => f.volTrend15 < 0.8],
  ['Pompa yavaşlıyor', 'accel', f => f.accel < 0],
  ['BB 5dk dışında', 'bbB_5m', f => f.bbB_5m > 1],
  ['BB 15dk dışında', 'bbB_15m', f => f.bbB_15m > 1],
  ['BB 1s dışında', 'bbB_1h', f => f.bbB_1h > 1],
  ['VWAP gün ≥ +2σ', 'vwD_sig', f => f.vwD_sig >= 2],
  ['VWAP hafta ≥ +2σ', 'vwW_sig', f => f.vwW_sig >= 2],
  ['3dk EMA21 ≥ %2 üstü', 'sep3', f => f.sep3 >= 2],
  ['15dk EMA21 ≥ %5 üstü', 'sep15', f => f.sep15 >= 5],
  ['4+ temaslı seviyede', 'pkLvTouches', f => f.pkLvTouches >= 4],
  ['MACD 3/5dk sat kes.', 'macd3', f => f.macd3 === 'down' || f.macd5 === 'down'],
  ['3dk RSI ≥ 90', 'rsi3', f => f.rsi3 >= 90],
  ['MACD 5m zayıf', 'macd5', f => f.macd5 === 'zayıf' || f.macd5 === 'down'],
  ['Stoch 5m aşağı', 'stochK', f => f.stochCross === 'down'],
  ['Funding negatif', 'funding', f => f.funding < 0],
  ['Funding ≥ +%0.05', 'funding', f => f.funding >= 0.05],
  ['Baz ≥ +%0.1', 'basisPct', f => f.basisPct >= 0.1],
  ['OI 15dk düşüyor', 'oiChg15', f => f.oiChg15 < 0],
  ['OI 60dk ≥ +%5', 'oiChg60', f => f.oiChg60 >= 5],
  ['Short likidasyon ≥ %1', 'liqShortPct15', f => f.liqShortPct15 >= 1],
  ['Büyük trader long ≥ 1.5', 'lsTopPos', f => f.lsTopPos >= 1.5],
  ['Taker satış ağır (< 1)', 'takerLS', f => f.takerLS < 1],
  ['Defter satış ağır (%1)', 'obBid1', f => f.obBid1 < 0.4],
  ['Perp spot\'tan ≥ %0.3 pahalı', 'spotPrem', f => f.spotPrem >= 0.3],
  ['Spot hacim payı < %20', 'spotShare60', f => f.spotShare60 < 0.2],
  ['Gün ≥ +%20', 'dayChg', f => f.dayChg >= 20],
  ['1s Ichimoku üstünde', 'ichiPos', f => f.ichiPos === 'üst'],
  ['ABD seansı', 'session', f => f.session === 'ABD'],
  ['Funding\'e ≤ 30 dk', 'minToFunding', f => f.minToFunding <= 30],
  ['v3 S≥4', 'v3S', f => f.v3S >= 4],
  ['Kart çıktı', 'rsiOk', (f, r) => r.card === true],
];
const outcomeOf = r => r.outcome || r.feat?.outcome || 'düştü';
const isDrop = r => outcomeOf(r) === 'düştü';
const C5 = [['red', f => f.c5Red === true], ['engulf', f => f.c5Engulf === true], ['below', f => f.c5BelowPrev === true], ['green', f => f.c5Red === false]];

/**
 * /teyit sayaçları — satırlar tek tek eklenir, hiçbiri bellekte tutulmaz (haftalarca veri için).
 * add(olay) · rows(minN) → teyitRows biçimi · n, oc(sonuç), c5(ad) → [adet, düşen]
 */
function createTeyitAcc() {
  const k = CANDS.map(() => [0, 0, 0, 0]);          // varken adet, varken düştü, yokken adet, yokken düştü
  const oc = {}, c5 = Object.fromEntries(C5.map(([n]) => [n, [0, 0]]));
  let n = 0, dropPct = DEFAULTS.dropPct;
  return {
    setDropPct(v) { dropPct = v; },
    add(r) {
      const f = r.feat || {}, d = isDrop(r);
      n++; oc[outcomeOf(r)] = (oc[outcomeOf(r)] || 0) + 1;
      for (let i = 0; i < CANDS.length; i++) {
        const [, field, pred] = CANDS[i];
        if (f[field] == null) continue;
        const a = k[i];
        if (pred(f, r)) { a[0]++; if (d) a[1]++; } else { a[2]++; if (d) a[3]++; }
      }
      if (f.c5Next60Low != null) for (const [nm, p] of C5) if (p(f)) { c5[nm][0]++; if (f.c5Next60Low <= -dropPct) c5[nm][1]++; }
    },
    get n() { return n; },
    oc: o => oc[o] || 0,
    c5: nm => c5[nm],
    rows(minN = 5) {
      const out = [];
      CANDS.forEach(([label], i) => {
        const [yn, yd, nn, nd] = k[i];
        if (yn < minN || !nn) return;
        const a = yd / yn * 100, b = nd / nn * 100;
        out.push({ label, n: yn, yes: a, no: b, diff: a - b });
      });
      return out.sort((x, y) => y.diff - x.diff);
    },
  };
}

/** Her aday için: varken / yokken düşüş oranı ve adet */
function teyitRows(rows, minN = 5) {
  const acc = createTeyitAcc();
  for (const r of rows) acc.add(r);
  return acc.rows(minN);
}

/** @param {object[]|object} rows  olay dizisi ya da createTeyitAcc() (büyük veri) */
function teyitText(rows, { title = '', E = DEFAULTS, minN = 5 } = {}) {
  const head = `🔬 <b>Teyit adayları</b>${title ? `\n🗓 ${title}` : ''}
<i>Tepe → ${E.peakWindowMin} dk'da ≥ %${E.dropPct} düştü mü?</i>`;
  let acc = rows;
  if (Array.isArray(rows)) { acc = createTeyitAcc(); acc.setDropPct(E.dropPct); for (const r of rows) acc.add(r); }
  const N = acc.n;
  if (!N) return `${head}\n\nKayıt yok.`;
  const base = acc.oc('düştü') / N * 100;
  const T = acc.rows(minN);
  const line = r => `▫️ ${r.label} — ${pc(r.yes)} / ${pc(r.no)} (${r.n})`;
  const up = T.filter(r => r.diff >= 3), down = T.filter(r => r.diff <= -3).reverse();
  const c5n = C5.reduce((a, [nm]) => a + acc.c5(nm)[0], 0);
  const c5rate = nm => { const [a, d] = acc.c5(nm); return a ? `${pc(d / a * 100)} (${a})` : '—'; };
  const parts = [
    head,
    `🎯 ${N} tepe adayı\n🔴 düştü ${pc(base)} · 🟢 devam ${pc(acc.oc('devam') / N * 100)} · ⚪ yatay ${pc(acc.oc('yatay') / N * 100)}`,
    up.length ? ['📈 <b>Varken daha sık düşüyor</b>', '<i>düşüş: varken / yokken (adet)</i>', ...up.slice(0, 14).map(line)].join('\n') : '📈 Belirgin fark yok (en az %3 puan)',
    down.length ? ['📉 <b>Varken daha AZ düşüyor</b> (devam riski)', ...down.slice(0, 6).map(line)].join('\n') : null,
    c5n ? ['🕯 <b>5dk teyit mumu</b>', `<i>sonraki 60 dk ≥ %${E.dropPct} düşüş oranı</i>`,
      `▫️ Kırmızı — ${c5rate('red')}`,
      `▫️ Yutan ayı — ${c5rate('engulf')}`,
      `▫️ Önceki dibi kırdı — ${c5rate('below')}`,
      `▫️ Yeşil — ${c5rate('green')}`].join('\n') : null,
    `<blockquote expandable>ℹ️ <b>Nasıl okunur</b>
• Aday: pompada (4 saatlik dipten ≥ %${E.pumpPct}) 60 dk'nın en yüksek tepesi; fiyat daha yükseğe çıkarsa yeni aday
• Düştü: ${E.peakWindowMin} dk içinde önce %${E.dropPct} düşüş · devam: önce daha yüksek tepe · yatay: ikisi de değil
• Satır: o durum varken / yokken adayların yüzde kaçı düştü, parantezde varken adet (en az ${minN}). Fark ≥ 3 puan olanlar
• Aynı pompadan birden fazla aday olabilir (devam en fazla ${E.sampleGapMin} dk'da bir) — adaylar birbirinden bağımsız değildir
• 5dk teyit mumu: tepeden sonraki ilk tam 5dk mum; oran mumun kapanışından sonraki 60 dk'ya göre
• CSV: sameBar = sonuç mumunda iki eşik birden vardı · cardWhen = kart tepeye göre önce/arada/sonra · contSkipped = atlanan devam adayı · rsi15c/rsi1hc/rsi4hc/rsi3c/rsi5c = kapanmış mumlu RSI · sep3c/sep5c = kapanmış mumlu ayrışma · dropC15/lowC15/closeC60 = giriş kapanışından ölçü · cfg* = kayıt anı ayarı · wick_/clv_ 5mc/15mc = kapanmış mum · bar5Pct/bar15Pct = tepe mumunun yüzdesi · volPeakXc = tepe 1dk hacmi / pompa süresindeki (tepe hariç) 1dk mumların ortalaması (payda gerçekte bulunan mum sayısı; kapanmış mum değil) · miss60 = eksik dk · futQ60t/spotQ60 = 60 dk pencere (tepe anında biten) · inc* = eksik 1m'li mum · lvZoneHiN/LoN, pkLvTouchUp/Dn = seviye bölgesi/test sayısı · gradeOld, gradeV2, g_*, cfgGrade* = derece denetimi (gradeVer 4: grade = 10 şartın sayısına göre 1–4, tavansız; gradeVer 3: min(4, 1 + n) + tavan; gradeV2 = yeni 3 şart olmadan v2 formülü)
• Kazanç/kayıp değildir, "eşlik eden durum"dur; az örnekte farklar tesadüf olabilir</blockquote>`,
  ].filter(Boolean);
  return parts.join('\n\n').slice(0, 4096);
}

// ── CSV ──────────────────────────────────────────────────────────────────────

const csvCell = v => {
  if (v == null) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Tek CSV satırı (\n ile) — büyük dosyalar satır satır yazılır */
const csvLine = (r, cols) => cols.map(c => csvCell(r[c])).join(',') + '\n';
const csvHeader = cols => '\uFEFF' + cols.join(',') + '\n';

/** /kacan ve haftalık MD için gereken alanlar — büyük veride 214 alan yerine yalnız bunlar bellekte tutulur */
const DROP_REPORT_FIELDS = ['outcome', 'fails', 'hits', 'rsi3', 'rsi5', 'rsi15', 'rsi1h', 'rsi4h', 'sep3', 'sep15', 'vwapSig', 'pumpPct', 'pumpMin',
  'vol15x', 'macd3', 'macd5', 'neg1', 'neg3', 'lvZone', 'pkLv', 'pkLvDist', 'pkLvTouches', 'trLv', 'trLvTouches', 'trEma', 'trPct', 'trMin',
  'vwD_sig', 'vwW_sig', 'vwM_sig', 'vw90_sig', 'vw90_pct', 'avwLow_pct', 'upBeforeDrop', 't2',
  'rsi_1m', 'rsi_3m', 'rsi_5m', 'rsi_15m', 'rsi_1h', 'rsi_4h'];
function slimDrop(r) {
  const feat = {};
  for (const k of DROP_REPORT_FIELDS) if (r.feat?.[k] != null) feat[k] = r.feat[k];
  return { id: r.id, symbol: r.symbol, t: r.t, price: r.price, outcome: r.outcome, dropMin: r.dropMin, card: r.card, cardGrade: r.cardGrade, out: r.out, feat };
}

/** @param {object[]} rows  @param {string[]} cols */
function toCsv(rows, cols) {
  return '﻿' + [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\n') + '\n';
}

/** Düşüş olayı → düz CSV satırı */
function flatDrop(r, windows = DEFAULTS.windows) {
  const o = { id: r.id, symbol: r.symbol, time: Number.isFinite(r.t) ? new Date(r.t).toISOString() : null, peak: r.price, outcome: r.outcome ?? r.feat?.outcome ?? null, dropMin: r.dropMin, card: r.card ? 1 : 0, cardGrade: r.cardGrade };
  for (const w of windows) for (const k of ['low', 'high', 'close']) o[`${k}${w}`] = r.out?.[w]?.[k] ?? null;
  for (const c of FEATURE_COLS) if (c !== 'outcome') o[c] = typeof r.feat?.[c] === 'boolean' ? (r.feat[c] ? 1 : 0) : r.feat?.[c] ?? null;
  return o;
}
const dropCols = (windows = DEFAULTS.windows) => Object.keys(flatDrop({ out: {}, feat: {} }, windows));

module.exports = { trackedWindows, createDropAcc, v3Next, fromEntry, sepClosed, teyitText, teyitRows, createTeyitAcc, slimDrop, DROP_REPORT_FIELDS, csvLine, csvHeader, CANDS, createDropLedger, createPeakLedger, features, peakFeatures, FEATURE_COLS, TROUGH_COLS, OUTCOME_COLS, DEFAULTS, dropText, toCsv, flatDrop, dropCols };
