'use strict';

/**
 * Bilgi botu motoru — canlı bot ve backtest AYNI fonksiyonları kullanır.
 */

const ta = require('./ta');
const { calcLevelSet, calcExtraLevels, fibExtensions, annotateTouches } = require('./levels');

const RSI_TFS = ['3m', '5m', '15m'];
const DAY = 86_400_000;
const MIN = 60_000;

// ── Hacim patlamaları ──────────────────────────────────────────────────────

/**
 * 1m tamponunun i. mumu patlama mı?
 * @param {object} d - Series.d['1m']
 * @param {number} i - Mum indeksi
 * @param {object} s - Ayarlar
 */
function burstAt(d, i, s) {
  const n = s.volAvgN;
  if (i < 0) return null;
  const o = d.o[i], c = d.c[i], v = d.v[i];
  if (!(o > 0) || !(v > 0)) return null;
  const body = (c - o) / o * 100;
  if (Math.abs(body) < s.burstPct1) return null;
  // Ortalama penceresi ZAMANA bağlı: açılışı [t − n·dk, t) aralığındaki mumlar (WS/REST boşluğu varsa
  // dizin penceresi eski, boşluktan önceki mumları da katardı). Geriye zaman sınırına kadar yürür:
  // maliyet ≤ eski (en çok n mum), ek dizi/önbellek yok. Toplam eskisi gibi artan sırada (birebir aynı sonuç).
  const lo = d.t[i] - n * MIN;
  if (d.t[0] > lo) return null;               // seri pencereyi kapsamıyor (eski i < n kuralının zaman karşılığı)
  let j0 = i;
  while (j0 > 0 && d.t[j0 - 1] >= lo) j0--;
  const found = i - j0;
  if (found < Math.ceil(n / 2)) return null;  // boşluk yüzünden yetersiz veri
  let sum = 0;
  for (let j = j0; j < i; j++) sum += d.v[j];
  const avg = sum / found;
  if (!(avg > 0) || v < avg * s.volMult) return null;
  const taker = d.tb[i] / v * 100;
  return {
    t: d.t[i], body, volX: v / avg, taker,
    dir: taker > s.takerBuyPct ? 'buy' : taker < s.takerSellPct ? 'sell' : 'neutral',
    tier: Math.abs(body) >= s.burstPct2 ? 2 : 1,
    v, tb: d.tb[i],
  };
}

/**
 * Son kapanan 1m mum patlama mı?
 * @param {object} series - Series nesnesi
 * @param {object} s - Ayarlar
 */
function detectBurst(series, s) {
  const d = series.d['1m'];
  return burstAt(d, d.t.length - 1, s);
}

function burstCounts(series, s, windows) {
  const d = series.d['1m'];
  const n = d.t.length;
  if (!n) return {};
  const nowEnd = d.t[n - 1] + MIN;
  const maxWin = Math.max(...windows);
  const blocks = [];
  let cur = null;
  for (let i = 0; i < n; i++) {
    if (d.t[i] + MIN <= nowEnd - maxWin * MIN) continue;
    const b = burstAt(d, i, s);
    if (!b) { cur = null; continue; }
    if (cur && cur.end === b.t - MIN) {
      cur.end = b.t; cur.v += b.v; cur.tb += b.tb;
      if (Math.abs(b.body) > cur.maxBody) cur.maxBody = Math.abs(b.body);
    } else {
      cur = { start: b.t, end: b.t, v: b.v, tb: b.tb, maxBody: Math.abs(b.body) };
      blocks.push(cur);
    }
  }
  const out = {};
  for (const w of windows) {
    const from = nowEnd - w * MIN;
    const z = () => ({ buy: 0, sell: 0, neutral: 0 });
    const r = { p1: z(), p2: z() };
    for (const bl of blocks) {
      if (bl.end + MIN <= from) continue;
      const tk = bl.tb / bl.v * 100;
      const dir = tk > s.takerBuyPct ? 'buy' : tk < s.takerSellPct ? 'sell' : 'neutral';
      r.p1[dir]++;
      if (bl.maxBody >= s.burstPct2) r.p2[dir]++;
    }
    out[w] = r;
  }
  return out;
}

function takerNet(series, w) {
  const d = series.d['1m'];
  const n = d.t.length;
  if (!n || !(w > 0)) return 0;
  // Son w DAKİKA: açılışı ≥ son mum açılışı + dk − w·dk olan mumlar (boşluk öncesi mumlar sayılmaz)
  const lo = d.t[n - 1] + MIN - w * MIN;
  let i0 = n - 1;
  while (i0 > 0 && d.t[i0 - 1] >= lo) i0--;
  let net = 0;
  for (let i = i0; i < n; i++) net += 2 * d.tq[i] - d.q[i];
  return net;
}

// ── Göstergeler ────────────────────────────────────────────────────────────

function rsiOf(series, tf, period = 14) {
  const live = !series.isClosedNow(tf);
  return { v: ta.rsiLast(series.col(tf, 'c', true), period), live };
}

function volGrade(move, volX, taker, s) {
  if (!(volX >= s.volGrade2X)) return 1;
  const agree = taker == null ? 0 : move >= 0 ? taker : 100 - taker;
  return agree >= s.dirGrade3Pct ? 3 : 2;
}

const DAILY_LEVELS = ['1d MA200', '1d EMA200', '30 günlük tepe', '30 günlük en yüksek', '7 günlük en yüksek', 'Günlük bölge'];

/**
 * Kurulum kontrol listesi (9 madde)
 * @param {object} snap 
 * @param {object} s 
 */
function checklist(snap, s) {
  const r = snap.rsi;
  const f1 = v => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(1));
  const levels = snap.levels || [];

  let daily = null;
  for (const L of levels) {
    if (!DAILY_LEVELS.includes(L.name) && L.name !== 'Haftalık bölge') continue;
    if (L.dist > s.dipAbovePct || L.dist < -s.levelMaxPct) continue;
    if (!daily || Math.abs(L.dist) < Math.abs(daily.dist)) daily = L;
  }
  const kala = d => (d <= 0 ? `%${Math.abs(d).toFixed(2)} kala` : `%${d.toFixed(2)} üstünde`);

  const ref = daily || snap.level;
  let conf = null;
  if (ref) {
    for (const L of levels) {
      if (L.name === ref.name || L.kind === 'fib' || L.name === '1h tepe') continue;
      // Çakışan seviye de direnç tarafında olmalı (ref seçimiyle aynı yön/mesafe süzgeci).
      // dist = (fiyat − seviye)/seviye·100: seviye fiyatın üstündeyse ≤ 0 ("kala"), altındaysa > 0 ("üstünde").
      if (L.dist > s.dipAbovePct || L.dist < -s.levelMaxPct) continue;
      const gapPct = Math.abs(L.value - ref.value) / ref.value * 100;
      if (gapPct <= s.confluencePct && (!conf || gapPct < conf.gapPct)) conf = { ...L, gapPct };
    }
    // levels.js aynı fiyata (±%0.3) düşen ikinci seviyeyi ayrı satır yapmaz, ref.also'a adını ekler (kart "Çakışma" yazar).
    // Birleştirme toleransı levels.js'te ±%0.3: confluencePct daha dar ayarlıysa aynı fiyatlı sayılmaz (yalnız ≥ 0.3'te yedek).
    if (!conf && s.confluencePct >= 0.3) {
      const nm = (ref.also || []).find(n => n !== ref.name && !String(n).startsWith('Fib') && n !== '1h tepe');
      if (nm) conf = { name: nm, value: ref.value, gapPct: 0 };
    }
  }

  const inBand = v => v >= s.strongRsi && v <= s.rsiEntryMax;
  const band = ['3m', '5m'].filter(tf => inBand(r[tf].v));
  const over = ['3m', '5m'].filter(tf => r[tf].v > s.rsiEntryMax);

  // Yalnız EMA21'in ÜSTÜNDEKİ ayrışma puan alır (short kurulumu: fiyat EMA21'den yukarı kopmuş); altındaysa 0.
  // Derece (snap.sepOk) 3m VE 5m'nin ikisini de ister; liste de aynı: ikisinin küçüğü (biri yoksa 0).
  const sepPct = Math.max(0, Math.min(snap.sepPct?.['3m'] ?? 0, snap.sepPct?.['5m'] ?? 0));
  let sepPts = 0;
  let sepTxt = 'yok';
  if (sepPct >= (s.sepPct10 ?? 10)) { sepPts = 3; sepTxt = `≥%${s.sepPct10 ?? 10} (${sepPct.toFixed(1)}%)`; }
  else if (sepPct >= (s.sepPct5 ?? 5)) { sepPts = 2; sepTxt = `≥%${s.sepPct5 ?? 5} (${sepPct.toFixed(1)}%)`; }
  else if (sepPct >= (s.sepPct2 ?? 3)) { sepPts = 1; sepTxt = `≥%${s.sepPct2 ?? 3} (${sepPct.toFixed(1)}%)`; }

  const n1 = snap.neg?.['1m']?.count ?? 0, n3 = snap.neg?.['3m']?.count ?? 0;
  const h1 = snap.conf?.h1, h4 = snap.conf?.h4;

  const macdDown = ['3m', '5m'].some(tf => snap.macd?.[tf]?.cross === 'down');

  const items = [
    { key: 'daily', ok: Boolean(daily), pts: 1, text: daily ? `Günlük/haftalık direnç ${kala(daily.dist)} (${daily.name})` : `Günlük direnç %${s.levelMaxPct} içinde yok` },
    { key: 'confluence', ok: Boolean(conf), pts: 1, text: conf ? `Çakışan direnç: ${ref.name} + ${conf.name}` : 'Çakışan direnç yok' },
    { key: 'band', ok: band.length > 0, pts: 1, text: band.length > 0 ? '3m/5m RSI ' + s.strongRsi + '–' + s.rsiEntryMax + ' (' + band.map(tf => tf + ' ' + f1(r[tf].v)).join(' · ') + ')' : over.length > 0 ? '3m/5m RSI ' + s.rsiEntryMax + ' üstü — aşırı' : '3m/5m RSI ' + s.strongRsi + '–' + s.rsiEntryMax + ' değil' },
    { key: 'rsi15', ok: r['15m'].v >= s.strongRsi, pts: 1, text: `15m RSI ≥ ${s.strongRsi} (${f1(r['15m'].v)})` },
    { key: 'rsi5_15', ok: r['5m'].v >= s.strongRsi && r['15m'].v >= s.strongRsi, pts: 1, text: `5m + 15m ≥ ${s.strongRsi}` },
    { key: 'htf', ok: h1 >= s.confRsi && h4 >= s.confRsi, pts: 1, text: `1h/4h RSI ≥ ${s.confRsi} (${f1(h1)} · ${f1(h4)})` },
    { key: 'sep', ok: sepPts > 0, pts: sepPts, text: `EMA21 % ayrışma ${sepTxt}` },
    { key: 'neg', ok: Math.max(n1, n3) >= 2, pts: 1, text: `Negatif tepe ≥ 2 (1m ${n1} · 3m ${n3})` },
    { key: 'macd', ok: macdDown, pts: 1, text: macdDown ? 'MACD 3m/5m sat kesişimi' : 'MACD sat kesişimi yok' },
  ];

  const score = items.reduce((sum, x) => sum + (x.ok ? x.pts : 0), 0);
  const warn = ['3m', '5m'].some(tf => r[tf].v >= s.strongRsi) && sepPts === 0
    ? `⚠️ RSI ${s.strongRsi} üstü ama EMA21 yakın`
    : null;

  return { items, score, total: items.length, warn, daily, confluence: conf };
}

/**
 * Derece v5 (gradeVer 5; 09.12.2026 kullanıcı kararı, veriyle onaylı): "bölge + tetik".
 *   ema5 = snap.sepPct['5m'] (fiyatın 5dk EMA21'e uzaklığı %), h1 = snap.conf.h1 (1s RSI), macdTurn = 1dk ya da 3dk MACD zayıflıyor.
 *   4 → ema5 ≥ gradeZoneEmaHi (8) VE h1 ≥ gradeZoneRsi1hHi (85) VE macdTurn
 *   3 → ema5 ≥ gradeZoneEma (5) VE h1 ≥ gradeZoneRsi1h (80)
 *   2 → ema5 ≥ gradeZoneEma (5) · 1 → diğer. Sayı yoksa şart sağlanmamış. Kaçak pompa v5'i kısıtlamaz; 1s RSI'nin üst sınırı yok.
 *   Kapı (hits ≥ minTFs, yoksa 0) rsiGrade'de aynen. v4'ün 10 şartı ve g_* kayıtları kıyas için yazılmaya devam eder (dereceye girmez).
 * v4 (gradeVer 4; 02.12.2026 kullanıcı kararı, veriyle onaylı): 10 şart AYNEN (v3 şartları; hiçbiri kalkmadı).
 *   n = sep + h1 + r15 + atr + macd + stoch + rsi3hi + rsiShort + emaBand + vwap (0–10)
 *   derece = gradeFromCount(n): n ≤ 2 → 1 · n = 3 → 2 · n = 4 → 3 · n ≥ 5 → 4 (GRADE_V4_CUTS = [3, 4, 5]).
 *   Kaçak pompa ve direnç yok tavanı v4 derecesine UYGULANMAZ (runaway bayrağı ve g_runaway kaydı sürer).
 *   v3 (gradeVer 3) formülü min(4, 1 + n) + tavanlardı; yalnız eski kayıtlarda.
 *   Eski (v2) şartlar: sep (3m/5m ayrışma ≥ sepPct2) · h1 (1s RSI gradeRsi1h–gradeRsi1hMax) · r15 (15dk RSI ≥ gradeRsi15m)
 *     · atr (5dk ATR% ≥ gradeAtr5Pct) · macd (5dk MACD zayıflıyor) · stoch (5dk Stoch RSI aşağı kesişim) · rsi3hi (3dk RSI ≥ gradeRsi3m).
 *   Yeni 3 şart:
 *     rsiShort: 3m, 5m VE 15m RSI ≥ gradeRsiShort (90)
 *     emaBand:  3m, 5m VE 15m EMA21 uzaklığı gradeEmaMin (6) ≤ % ≤ gradeEmaMax (10)
 *     vwap:     günlük VWAP σ konumu (snap.vwap.pos = kartlardaki vwapSigma, yuvarlanmamış) ≥ gradeVwapSigma (1.5)
 * Kaçak pompa bayrağı: 1s ≥ gradeRsi1hMax ya da 4s ≥ gradeRsi4hMax (h1 şartını da düşürür).
 * gradeV2 = yeni 3 şart olmadan v2 formülü, kendi tavanlarıyla (gradeRunawayMax 2, gradeNoLevelMax 3; kayıt/kıyas); gradeOld anlamı değişmedi.
 *   v2 notu: 18–20.10'da tepe adayıyla eşleşen 374 kartta ATR şartıyla derece 4: 28 kart (6 coin) %75 aşağıda;
 *   kaçak pompada (1s ≥ 88 / 4s ≥ 80) 3 şartlı kartlar 60 dk sonra yalnız %27–39 aşağıdaydı.
 */
function gradeConds(snap, s) {
  const r15 = snap.rsi?.['15m']?.v, h1 = snap.conf?.h1, h4 = snap.conf?.h4;
  const h1Max = s.gradeRsi1hMax ?? 88, h4Max = s.gradeRsi4hMax ?? 80;
  const runaway = (h1Max > 0 && Number.isFinite(h1) && h1 >= h1Max) || (h4Max > 0 && Number.isFinite(h4) && h4 >= h4Max);
  const rS = s.gradeRsiShort ?? 90, eMin = s.gradeEmaMin ?? 6, eMax = s.gradeEmaMax ?? 10, vS = s.gradeVwapSigma ?? 1.5;
  return {
    sep: Boolean(snap.sepOk),
    h1: Number.isFinite(h1) && h1 >= (s.gradeRsi1h ?? 80) && !(h1Max > 0 && h1 >= h1Max),
    r15: Number.isFinite(r15) && r15 >= (s.gradeRsi15m ?? 85),
    atr: (s.gradeAtr5Pct ?? 1.2) > 0 && Number.isFinite(snap.atr5Pct) && snap.atr5Pct >= (s.gradeAtr5Pct ?? 1.2),
    // 5dk MACD zayıflıyor (histogram düşüyor / ≤ 0, aşağı kesişim dahil) · 5dk Stoch RSI aşağı kesişim (yalnız son kapanmış mumda)
    macd: (s.gradeMacd5m ?? true) !== false && Boolean(snap.macd?.['5m']?.weakening),
    stoch: (s.gradeStoch5m ?? true) !== false && snap.stoch?.cross === 'down',
    // 3dk RSI ≥ gradeRsi3m (90; 0 = kapalı)
    rsi3hi: (s.gradeRsi3m ?? 90) > 0 && Number.isFinite(snap.rsi?.['3m']?.v) && snap.rsi['3m'].v >= (s.gradeRsi3m ?? 90),
    runaway,
    // v3 şartları (yalnız 3m/5m/15m + günlük VWAP)
    rsiShort: RSI_TFS.every(tf => Number.isFinite(snap.rsi?.[tf]?.v) && snap.rsi[tf].v >= rS),
    emaBand: RSI_TFS.every(tf => { const x = snap.sepPct?.[tf]; return Number.isFinite(x) && x >= eMin && x <= eMax; }),
    vwap: Number.isFinite(snap.vwap?.pos) && snap.vwap.pos >= vS,
    // v5 bölge + tetik (derece bunlardan çıkar)
    ...zoneConds(snap, s),
  };
}

/** v5 bayrakları: zone/zoneHi (5dk EMA21 uzaklığı), h1Zone/h1ZoneHi (1s RSI), macdTurn (1dk ya da 3dk MACD zayıflıyor). */
function zoneConds(snap, s) {
  const e5 = snap.sepPct?.['5m'], h1 = snap.conf?.h1;
  const ge = (x, lim) => Number.isFinite(x) && x >= lim;
  return {
    zone: ge(e5, s.gradeZoneEma ?? 5),
    zoneHi: ge(e5, s.gradeZoneEmaHi ?? 8),
    h1Zone: ge(h1, s.gradeZoneRsi1h ?? 80),
    h1ZoneHi: ge(h1, s.gradeZoneRsi1hHi ?? 85),
    macdTurn: Boolean(snap.macd?.['1m']?.weakening || snap.macd?.['3m']?.weakening),
  };
}

const capLevel = (snap, s, g) => (!snap.level ? Math.min(g, s.gradeNoLevelMax ?? 3) : g);

/** v4: 2/3/4 daire için en az sağlanan şart sayısı (n ≤ 2 → 1 daire). Ayar değil, sabit (02.12.2026 kullanıcı kararı). */
const GRADE_V4_CUTS = [3, 4, 5];

/** v4 eşleme: sağlanan şart sayısı → daire (n ≤ 2 → 1 · 3 → 2 · 4 → 3 · ≥ 5 → 4). */
function gradeFromCount(n) {
  let g = 1;
  for (const cut of GRADE_V4_CUTS) if (n >= cut) g++;
  return g;
}

/** v4 derece (yalnız kıyas/eski kayıt; dereceye GİRMEZ): sağlanan 10 şartın sayısı → daire. */
function gradeV4From(c) {
  return gradeFromCount(c.sep + c.h1 + c.r15 + c.atr + c.macd + c.stoch + c.rsi3hi + c.rsiShort + c.emaBand + c.vwap);
}

/** v5 derece, bayraklar verilmiş olarak (bkz. gradeConds üstündeki belge). */
function gradeFrom(snap, s, c) {
  if (c.zone && c.zoneHi && c.h1ZoneHi && c.macdTurn) return 4;
  if (c.zone && c.h1Zone) return 3;
  if (c.zone) return 2;
  return 1;
}

/** v2 derece (gradeV2; yeni 3 şart olmadan, yalnız kayıt/kıyas): 1 + sep+h1+r15+atr+macd+stoch+rsi3hi, kaçak pompa ve seviye tavanı. */
function gradeV2From(snap, s, c) {
  let g = Math.min(4, 1 + c.sep + c.h1 + c.r15 + c.atr + c.macd + c.stoch + c.rsi3hi);
  if (c.runaway) g = Math.min(g, s.gradeRunawayMax ?? 2);
  return capLevel(snap, s, g);
}

/** v2 derece (gradeV2): rsiGrade ile aynı kapı (`hits >= minTFs` yoksa 0), v2 formülü. */
function gradeV2Of(snap, s) {
  if (!(snap.hits >= s.minTFs)) return 0;
  return gradeV2From(snap, s, gradeConds(snap, s));
}

/** Gölge (eski) derece: v2 formülünde macd, stoch ve rsi3hi şartı kapalı — yalnız kayıt için (anlamı değişmedi). */
function gradeOldOf(snap, s) {
  if (!(snap.hits >= s.minTFs)) return 0;   // rsiGrade ile aynı: `grade` 0 ise gradeOld da 0 (kıyaslanabilir)
  return gradeV2From(snap, s, { ...gradeConds(snap, s), macd: false, stoch: false, rsi3hi: false });
}

/**
 * Kayıt alanları (kart ve tepe defteri): gradeOld, g_* (v2), cfg* (v2), gradeVer; ardından v3 alanları
 * (g_rsiShort, g_emaBand, g_vwap, gradeV2, cfgGradeRsiShort, cfgGradeEmaMin, cfgGradeEmaMax, cfgGradeVwapSigma).
 * gradeVer 4 (02.12.2026): grade = v4 eşlemesi (gradeFromCount). gradeVer 5 (09.12.2026): grade = bölge + tetik; alanlar ve kolonlar aynı (g_* hâlâ v4 şartları).
 */
function gradeAudit(snap, s) {
  const c = gradeConds(snap, s);
  return {
    gradeOld: gradeOldOf(snap, s),
    g_sep: c.sep ? 1 : 0, g_h1: c.h1 ? 1 : 0, g_r15: c.r15 ? 1 : 0, g_atr: c.atr ? 1 : 0,
    g_macd: c.macd ? 1 : 0, g_stoch: c.stoch ? 1 : 0, g_rsi3hi: c.rsi3hi ? 1 : 0, g_runaway: c.runaway ? 1 : 0,
    cfgGradeRsi15m: s.gradeRsi15m ?? 85, cfgGradeAtr5Pct: s.gradeAtr5Pct ?? 1.2,
    cfgGradeMacd5m: (s.gradeMacd5m ?? true) !== false ? 1 : 0, cfgGradeStoch5m: (s.gradeStoch5m ?? true) !== false ? 1 : 0,
    cfgSepPct2: s.sepPct2 ?? 3, cfgGradeRsi3m: s.gradeRsi3m ?? 90,
    gradeVer: 5,
    g_rsiShort: c.rsiShort ? 1 : 0, g_emaBand: c.emaBand ? 1 : 0, g_vwap: c.vwap ? 1 : 0,
    gradeV2: gradeV2Of(snap, s),
    cfgGradeRsiShort: s.gradeRsiShort ?? 90, cfgGradeEmaMin: s.gradeEmaMin ?? 6, cfgGradeEmaMax: s.gradeEmaMax ?? 10,
    cfgGradeVwapSigma: s.gradeVwapSigma ?? 1.5,
  };
}

/**
 * RSI şartından bağımsız derece (1–4), v5: bölge + tetik (bkz. gradeConds belgesi).
 * Kaçak pompa ve direnç yok tavanı uygulanmaz; bunlar yalnız gradeV2 / gradeOld'da sürer.
 */
function gradeOf(snap, s) {
  return gradeFrom(snap, s, gradeConds(snap, s));
}

function rsiGrade(snap, s) {
  if (!(snap.hits >= s.minTFs)) return 0;
  return gradeOf(snap, s);
}

const DOT = { red: '🔴', green: '🟢', white: '⚪' };
const circles = (n, color = 'red') => (n > 0 ? (DOT[color] || DOT.red).repeat(n) : '⚪');
const dirColor = (dirOrMove) => (dirOrMove === 'buy' || (typeof dirOrMove === 'number' && dirOrMove > 0) ? 'green'
  : dirOrMove === 'sell' || (typeof dirOrMove === 'number' && dirOrMove < 0) ? 'red' : 'white');

function separationPct(series, tf, price) {
  const c = series.col(tf, 'c');
  const e = ta.emaSeries(c, 21);
  if (!e.length || !(price > 0)) return null;
  const ema = e[e.length - 1];
  return ((price - ema) / ema) * 100;
}

const RIDE = { win: 10, min: 6, breakATR: 1.5 };
function emaRide(series, tf = '3m') {
  const c = series.col(tf, 'c', false), h = series.col(tf, 'h', false), l = series.col(tf, 'l', false);
  const e = ta.emaSeries(c, 21), a = ta.atrSeries(h, l, c, 14);
  const n = c.length;
  if (e.length < RIDE.win + 3 || !a.length) return null;
  const off = n - e.length;
  const touch = i => { const ev = e[i - off]; return l[i] <= ev * 1.001 && h[i] >= ev * 0.999; };
  const count = (from, to) => { let k = 0; for (let i = from; i < to; i++) if (touch(i)) k++; return k; };
  const recent = count(n - RIDE.win, n), before = count(n - RIDE.win - 3, n - 3), last3 = count(n - 3, n);
  const atr = a[a.length - 1], dist = atr > 0 ? (c[n - 1] - e[e.length - 1]) / atr : 0;
  const state = before >= RIDE.min && last3 === 0 && dist >= RIDE.breakATR ? 'break'
    : recent >= RIDE.min ? 'ride' : 'free';
  return { tf, state, recent, before, last3, dist, win: RIDE.win };
}

function findHiddenPU(lows, rsi, { bars = 3, lookback = 60, fresh = 10 } = {}) {
  const n = lows.length;
  const piv = [];
  for (let i = Math.max(bars, n - lookback); i < n - bars; i++) {
    if (!Number.isFinite(rsi[i])) continue;
    let ok = true;
    for (let k = 1; k <= bars && ok; k++) if (!(lows[i] < lows[i - k]) || !(lows[i] <= lows[i + k])) ok = false;
    if (ok) piv.push({ i, low: lows[i], rsi: rsi[i] });
  }
  if (piv.length < 2) return null;
  const a = piv[piv.length - 2], b = piv[piv.length - 1];
  if (n - 1 - b.i > fresh) return null;
  return b.low > a.low && b.rsi < a.rsi - 1 ? { low1: a.low, rsi1: a.rsi, low2: b.low, rsi2: b.rsi, ago: n - 1 - b.i } : null;
}

function hiddenPU(series, tf, period) {
  const l = series.col(tf, 'l', false), c = series.col(tf, 'c', false);
  if (c.length < 40) return null;
  const r = ta.rsiSeries(c, period);
  const al = new Array(c.length - r.length).fill(NaN).concat(r);
  const res = findHiddenPU(l, al);
  return res ? { tf, ...res } : null;
}

function findGoldenCross(closes) {
  const n = closes.length;
  if (n < 211) return null;
  const sma = (end, p) => { let t = 0; for (let i = end - p + 1; i <= end; i++) t += closes[i]; return t / p; };
  const at = k => { const e = n - 1 - k, a = sma(e, 50), b = sma(e, 200); return { a, b, gap: (b - a) / b * 100 }; };
  const now = at(0);
  for (let k = 0; k < 10; k++) {
    const x = at(k), y = at(k + 1);
    if (x.a >= x.b && y.a < y.b) return { state: 'crossed', ago: k, gap: now.gap };
  }
  const prev = at(5);
  if (now.a < now.b && now.gap <= 2 && now.gap < prev.gap) return { state: 'near', gap: now.gap, prevGap: prev.gap };
  return null;
}

function macdState(series, tf) {
  const c = series.col(tf, 'c', false);
  const m = ta.macdTail(c, 12, 26, 9, 6);
  if (m.length < 3) return null;
  const h = m.map(x => x.hist);
  const h0 = h[h.length - 1], h1 = h[h.length - 2];
  let falling = 0;
  for (let i = h.length - 1; i > 0 && h[i] < h[i - 1]; i--) falling++;
  let rising = 0;
  for (let i = h.length - 1; i > 0 && h[i] > h[i - 1]; i--) rising++;
  const cross = h1 > 0 && h0 <= 0 ? 'down' : h1 < 0 && h0 >= 0 ? 'up' : null;
  let text;
  if (cross === 'down') text = '↓ kesişim';
  else if (cross === 'up') text = '↑ kesişim';
  else if (h0 > 0) text = falling >= 2 ? `histogram daralıyor (${falling} mum)` : rising >= 1 ? 'pozitif, güçleniyor' : 'pozitif';
  else text = falling >= 1 ? 'negatif, derinleşiyor' : 'negatif, toparlanıyor';
  return {
    hist: h0, cross, falling, text,
    weakening: h0 <= 0 || h0 < h1,
    crossKey: cross ? `${tf}:${cross}:${series.lastT(tf)}` : null,
  };
}

function stochState(series, tf) {
  const c = series.col(tf, 'c', false);
  const s = ta.stochRsiTail(c, 14, 14, 3, 3, 2);
  if (s.length < 2) return null;
  const [p, q] = s;
  const cross = p.k > p.d && q.k <= q.d && Math.max(p.k, p.d) >= 80 ? 'down'
    : p.k < p.d && q.k >= q.d && Math.min(p.k, p.d) <= 20 ? 'up' : null;
  return { k: q.k, d: q.d, cross, crossKey: cross ? `${tf}:${cross}:${series.lastT(tf)}` : null };
}

function negPeaks(series, tf, lookback = 40, period = 14) {
  const h = series.col(tf, 'h', false), c = series.col(tf, 'c', false), t = series.col(tf, 't', false);
  const n = c.length;
  if (n < 30) return null;
  const r = ta.rsiSeries(c, period);
  const off = n - r.length;
  const piv = [];
  for (let i = Math.max(off + 1, n - lookback); i < n - 1; i++) {
    if (h[i] > h[i - 1] && h[i] >= h[i + 1]) piv.push({ i, h: h[i], r: r[i - off] });
  }
  let cnt = 0;
  for (let k = 1; k < piv.length; k++) {
    const a = piv[k - 1], b = piv[k];
    if (b.h >= a.h * 0.999 && b.r < a.r - 0.5) cnt++;
    else cnt = 0;
  }
  const last = piv[piv.length - 1];
  const lastAgo = last ? n - 1 - last.i : null;
  const fresh = last && lastAgo <= 6;
  return { count: fresh ? cnt : 0, key: last ? `${tf}:${t[last.i]}` : null, lastAgo };
}

function volStats(series) {
  const last = (tf, n, incl) => {
    const q = series.col(tf, 'q', incl), tq = series.col(tf, 'tq', incl);
    let a = 0, b = 0;
    for (let i = Math.max(0, q.length - n); i < q.length; i++) { a += q[i]; b += tq[i]; }
    return { q: a, tq: b };
  };
  const avgOf = (tf, n) => {
    const q = series.col(tf, 'q', false);
    const k = Math.min(n, q.length);
    if (k < 3) return null;
    let a = 0;
    for (let i = q.length - k; i < q.length; i++) a += q[i];
    return a / k;
  };
  const rows = [
    ['15 dk', last('1m', 15, false), avgOf('15m', 96)],
    ['1 saat', last('1m', 60, false), avgOf('1h', 24)],
    ['4 saat', last('1m', 240, false), avgOf('4h', 42)],
    ['24 saat', last('15m', 96, true), avgOf('1d', 7)],
  ];
  return rows.map(([label, w, avg]) => ({
    label, q: w.q, x: avg > 0 ? w.q / avg : null,
    buy: w.q > 0 ? w.tq / w.q * 100 : null, net: 2 * w.tq - w.q,
  }));
}

function vwapState(series, price) {
  const t = series.col('5m', 't');
  if (!t.length) return null;
  const dayStart = Math.floor(t[t.length - 1] / DAY) * DAY;
  let from = t.length;
  while (from > 0 && t[from - 1] >= dayStart) from--;
  const r = ta.vwapBands(series.col('5m', 'h'), series.col('5m', 'l'), series.col('5m', 'c'), series.col('5m', 'v'), from);
  if (!r) return null;
  return { ...r, pos: r.sigma > 0 ? (price - r.vwap) / r.sigma : null };
}

/**
 * Seviyeler — haftalık bölge desteği ve cache anahtarı güncellendi.
 * @param {object} series 
 * @param {object} s 
 */
function levelsOf(series, s = {}) {
  const swing = s.levelsSwing !== false, fib = s.levelsFib !== false, bars = s.swingBars || 3, zoneTouches = s.zoneTouches || 3;
  const weeklyZone = s.levelsWeeklyZone !== false;
  const key = `${series.lastT('1h')}:${series.lastT('4h')}:${series.lastT('1d')}:${swing}:${fib}:${bars}:${zoneTouches}:${weeklyZone}`;
  if (series._lv && series._lv.key === key) return series._lv.levels;
  const d = series.d['1d'];
  const days = d.t.map((_, i) => ({ high: d.h[i], close: d.c[i] }));
  const major = calcLevelSet(series.d['4h'].c, days);
  const { levels: extra, leg } = calcExtraLevels(
    { h1: series.d['1h'], h4: series.d['4h'], d1: series.d['1d'] },
    { swing, fib, bars, zoneTouches, weeklyZone },
    major
  );
  const levels = [...major, ...extra];
  // Temas sayısı (kapanmış 4h ~100 gün; MA/EMA200 ve trend çizgisi kendi değeriyle) — grafik süzgeci, Detay, istatistik
  const h4 = series.d['4h'], d1 = series.d['1d'];
  annotateTouches(levels, { h4: { h: h4.h, c: h4.c }, d1: { t: d1.t, h: d1.h, c: d1.c } });   // series.d = yalnız kapanmış mumlar
  series._lv = { key, levels, leg };
  return levels;
}

const lvKey = L => (L ? `${L.name}@${L.value}` : null);

function discoveryOf(series, price, all) {
  const h1l = series.d['1h'].l, m1l = series.d['1m'].l;
  let low = Infinity;
  for (let i = Math.max(0, h1l.length - 24); i < h1l.length; i++) if (h1l[i] < low) low = h1l[i];
  for (let i = Math.max(0, m1l.length - 60); i < m1l.length; i++) if (m1l[i] < low) low = m1l[i];
  let broken = null, above = null;
  for (const L of all) {
    if (L.kind === 'fib') continue;
    if (L.value < price && L.value > low && (!broken || L.value > broken.value)) broken = L;
    if (L.value > price && (!above || L.value < above.value)) above = L;
  }
  if (!broken) return null;
  return { broken, above, ext: fibExtensions(series._lv?.leg, price, 2) };
}

const KIND_RANK = { major: 0, high: 0, swing: 1, fib: 2 };
function detectSfp(series, s, watch) {
  const d = series.d['5m'];
  const n = d.c.length;
  if (n < 30) return null;
  const o = d.o[n - 1], h = d.h[n - 1], c = d.c[n - 1], cPrev = d.c[n - 2], t = d.t[n - 1];
  let vs = 0;
  for (let j = n - 21; j < n - 1; j++) vs += d.v[j];
  const volOk = d.v[n - 1] > vs / 20;
  const better = (a, b) => !b || (KIND_RANK[a.kind] ?? 3) < (KIND_RANK[b.kind] ?? 3);
  let ev = null;
  for (const [k, w] of watch) {
    if (c < w.value) {
      const e = { ...w, type: 'close', ago: Math.round((t - w.t) / MIN) };
      if (better(e, ev)) ev = e;
      watch.delete(k);
    } else if (--w.left <= 0) watch.delete(k);
  }

  const hits = RSI_TFS.filter(tf => (rsiOf(series, tf, s.rsiPeriod).v ?? 0) >= s.rsiMin).length;
  if (hits < s.minTFs) return ev;

  const up = (s.sfpAbovePct ?? 0.5) / 100;
  for (const L of levelsOf(series, s)) {
    if (L.kind === 'fib' || L.name === '1h tepe') continue;
    const thr = L.value * (1 + up), key = lvKey(L);
    if (watch.has(key)) continue;
    if (c > thr && cPrev <= thr) watch.set(key, { name: L.name, value: L.value, kind: L.kind, t, left: s.sfpBars });
    else if (h > L.value * 1.005 && c < L.value * 0.998 && o < L.value && volOk) {
      const e = { name: L.name, value: L.value, kind: L.kind, type: 'wick', ago: 0 };
      if (better(e, ev)) ev = e;
    }
  }
  return ev;
}

function pickLevel(price, levels, s) {
  let best = null;
  const all = [];
  for (const L of levels) {
    const dist = (price - L.value) / L.value * 100;
    all.push({ ...L, dist });
    if (dist > s.dipAbovePct || dist < -s.levelMaxPct) continue;
    if (!best || Math.abs(dist) < Math.abs(best.dist)) best = { ...L, dist };
  }
  if (best) best.zone = best.dist >= -s.dipBelowPct ? 'dip' : 'near';
  all.sort((a, b) => b.value - a.value);
  return { level: best, all };
}

// ── Değerlendirme ──────────────────────────────────────────────────────────

function evaluate(series, s, ctx = {}, force = false) {
  const price = series.price();
  const t = series.lastT('1m') + MIN;
  const rsi = {};
  let hits = 0, hits2 = 0, strong = 0;
  for (const tf of RSI_TFS) {
    rsi[tf] = rsiOf(series, tf, s.rsiPeriod);
    if (rsi[tf].v >= s.rsiMin) hits++;
    if (rsi[tf].v >= s.rsiMin2) hits2++;
    if (rsi[tf].v >= s.strongRsi) strong++;
  }
  const snap = { symbol: series.symbol, t, price, rsi, hits, hits2, strong, rsiOk: hits >= s.minTFs, ok: false, grade: 0 };
  if (!snap.rsiOk && !force) return snap;

  const { level, all } = pickLevel(price, levelsOf(series, s), s);
  snap.level = level;
  snap.levels = all;
  snap.levelOk = !!level;
  snap.fibLeg = series._lv?.leg ?? null;
  snap.discovery = !level && s.discoveryCards !== false ? discoveryOf(series, price, all) : null;

  snap.sepPct = {
    '3m': separationPct(series, '3m', price),
    '5m': separationPct(series, '5m', price),
    '15m': separationPct(series, '15m', price),   // derece v3 emaBand (mevcut 15m serisinden; kalıcı dizi yok)
  };
  snap.sep = null;
  snap.sepOk = ['3m', '5m'].every(tf => (snap.sepPct[tf] ?? 0) >= (s.sepPct2 ?? 3));

  snap.neg = { '1m': negPeaks(series, '1m', 40, s.rsiPeriod), '3m': negPeaks(series, '3m', 40, s.rsiPeriod) };
  snap.ride = emaRide(series, '3m');

  const r1h = ta.rsiLast(series.col('1h', 'c'), s.rsiPeriod);
  const r4h = ta.rsiLast(series.col('4h', 'c'), s.rsiPeriod);
  snap.conf = { h1: r1h, h4: r4h, score: (r1h >= s.confRsi ? 1 : 0) + (r4h >= s.confRsi ? 1 : 0) };
  { // 5dk ATR (kapanmış mumlar, fiyatın %'si) — derece şartı (gradeAtr5Pct)
    const atr = ta.atrSeries(series.col('5m', 'h', false), series.col('5m', 'l', false), series.col('5m', 'c', false), 14);
    snap.atr5Pct = atr.length && price > 0 ? atr[atr.length - 1] / price * 100 : null;
  }

  snap.macd = {
    '1m': macdState(series, '1m'),   // derece v5 macdTurn (anlık hesap; kalıcı dizi yok, kayıt/yenilik/kart metnine girmez)
    '3m': macdState(series, '3m'),
    '5m': macdState(series, '5m'),
    '15m': macdState(series, '15m'),
  };
  snap.stoch = stochState(series, '5m');
  snap.vwap = vwapState(series, price);
  snap.vol = volStats(series);
  snap.counter = { hpu: hiddenPU(series, '4h', s.rsiPeriod), gc: findGoldenCross(series.col('1d', 'c', false)) };

  const wins = [s.windowMin, s.shortWindowMin];
  snap.bursts = burstCounts(series, s, wins);
  snap.windows = wins;
  snap.taker = { [s.windowMin]: takerNet(series, s.windowMin), [s.shortWindowMin]: takerNet(series, s.shortWindowMin) };

  snap.funding = ctx.funding ? ctx.funding(series.symbol) : null;
  snap.btc1h = ctx.btc1h ? ctx.btc1h(t) : null;

  const c1 = series.d['1m'].c, k = c1.length - 1 - s.shortWindowMin;
  snap.chg = k >= 0 && c1[k] > 0 ? (price - c1[k]) / c1[k] * 100 : null;
  snap.chgMin = s.shortWindowMin;

  const fails = [];
  if (s.levelRequired && !snap.levelOk && !snap.discovery) fails.push('seviye');
  if (s.sepRequired && !snap.sepOk) fails.push('ayrışma');
  if (s.confRequired && snap.conf.score < 1) fails.push('destek');
  if (s.macdRequired && !(snap.macd['5m'] && snap.macd['5m'].weakening)) fails.push('macd');
  snap.fails = fails;
  if (!snap.rsiOk) fails.unshift('rsi');
  snap.ok = fails.length === 0;
  snap.check = checklist(snap, s);
  snap.grade = rsiGrade(snap, s);
  return snap;
}

// ── Kart takibi ─────────────────────────────────────────────────────────────

const pa = (v, d = 2) => `%${Math.abs(v).toFixed(d)}`;
const ps = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}%${Math.abs(v).toFixed(d)}`;
const distTxt = dist => (dist <= 0 ? `${pa(dist)} kala` : `${pa(dist)} üstünde`);
const fpx = v => String(+(+v).toPrecision(6));

function sfpText(e) {
  return e.type === 'wick'
    ? `⚠️ Sahte kırılım (fitil): ${e.name} ${fpx(e.value)} · 5dk mum üstüne çıktı, altında kapandı`
    : `⚠️ Sahte kırılım: ${e.name} ${fpx(e.value)} · ${e.ago} dk önce üstüne çıktı, şimdi altında kapandı`;
}

function discoveryText(dc) {
  return `🚀 Fiyat keşfi: ${dc.broken.name} kırıldı`;
}

function burstText(b) {
  const up = b.body >= 0;
  const buyHeavy = b.taker >= 50;
  const share = buyHeavy ? `alış ${pa(b.taker, 0)}` : `satış ${pa(100 - b.taker, 0)}`;
  const against = up !== buyHeavy && b.dir !== 'neutral' ? ' (fiyatın tersine)' : '';
  return `${circles(b.grade || 1, up ? 'green' : 'red')} Hacimli ${up ? 'yükselen' : 'düşen'} mum: ${ps(b.body, 1)} · hacim ${b.volX.toFixed(1)} kat · ${share}${against}`;
}

function moveText(m) {
  const up = m.pct > 0;
  const share = m.taker == null ? null : m.taker >= 50 ? `alış ${pa(m.taker, 0)}` : `satış ${pa(100 - m.taker, 0)}`;
  return [`⚡${circles(m.grade || 1, up ? 'green' : 'red')} 1 dk ${ps(m.pct)}`, m.volX != null ? `hacim ${m.volX.toFixed(1)} kat` : null, share].filter(Boolean).join(' · ');
}

let dayFmt = null;
function dayKey(t) {
  try {
    dayFmt = dayFmt || new Intl.DateTimeFormat('en-CA', { timeZone: process.env.DISPLAY_TZ || 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' });
    return dayFmt.format(new Date(t));
  } catch { return new Date(t).toISOString().slice(0, 10); }
}


const AFTER_SETUP_MS = 60 * 60_000;

/**
 * Seri direnç istisnası (03.12.2026 kullanıcı kararı): seride derece ≤ en yüksek olsa da fiyat serideki son kartın seviyesinden
 * FARKLI yeni bir dirence dayandıysa (zone 'dip') ve son kart fiyatından ≥ seriesLevelUpPct % yukarıdaysa kart çıkar. 0 = kapalı.
 * Saf, yan etkisiz; step() ve coinDiag aynı fonksiyonu kullanır. Dönüş: { on, dip, fresh, pct, minPct, ok }
 */
function seriesLevelCheck(tracker, sym, snap, s) {
  const minPct = Number(s.seriesLevelUpPct) || 0;
  const last = tracker.last ? tracker.last(sym) : null;
  const dip = snap.level?.zone === 'dip';
  const fresh = Boolean(snap.level) && lvKey(snap.level) !== (last?.levelKey ?? null);
  const pct = last && last.price > 0 && Number.isFinite(snap.price) ? (snap.price / last.price - 1) * 100 : null;
  const upOk = pct != null && pct >= minPct - 1e-9;
  return { on: minPct > 0, dip, fresh, pct, minPct, ok: Boolean(minPct > 0 && last && snap.ok && dip && fresh && upOk) };
}

function createTracker() {
  const mem = new Map();

  const get = sym => {
    let m = mem.get(sym);
    if (!m) { m = { seq: 0, last: null, log: [] }; mem.set(sym, m); }
    return m;
  };

  return {
    observe15m(sym, rsi15mClosed, s) {
      if (rsi15mClosed == null || rsi15mClosed >= s.resetRsi) return;
      const m = mem.get(sym);
      if (m && (m.seq || m.xs)) { m.seq = 0; m.last = null; m.maxGrade = 0; m.xs = 0; m.xt = null; }
    },

    news(sym, snap, trig, s) {
      const m = get(sym);
      const L = m.last;
      const out = [];
      const above = RSI_TFS.filter(tf => snap.rsi[tf].v >= s.rsiMin);
      if (!L) {
        if (snap.rsiOk !== false && !trig.setup) out.push(m.xs > 0 ? 'İlk RSI kartı (⭐ kurulum kartından sonra)' : 'İlk kart');
        if (snap.discovery) out.push(discoveryText(snap.discovery));
        if (trig.move) out.push(moveText(trig.move));
        else if (trig.burst) out.push(burstText(trig.burst));
        return out;
      }
      if (trig.move) out.push(moveText(trig.move));
      else if (trig.burst) out.push(burstText(trig.burst));

      const prevAbove = L.above || [];
      const f1 = tf => `${tf} ${snap.rsi[tf].v.toFixed(1)}`;
      const line = (txt, tfs) => { if (tfs.length) out.push(`${txt}: ${tfs.map(f1).join(' · ')}`); };
      line(`RSI ${s.rsiMin} üstüne çıktı`, RSI_TFS.filter(tf => above.includes(tf) && !prevAbove.includes(tf)));
      line(`RSI ${s.rsiMin} altına indi`, RSI_TFS.filter(tf => !above.includes(tf) && prevAbove.includes(tf)));
      if (s.rsiMin2 > s.rsiMin) line(`RSI ${s.rsiMin2} üstüne çıktı`, RSI_TFS.filter(tf => snap.rsi[tf].v >= s.rsiMin2 && !(L.above2 || []).includes(tf)));
      line(`RSI ${s.strongRsi} üstüne çıktı`, RSI_TFS.filter(tf => snap.rsi[tf].v >= s.strongRsi && !L.strong.includes(tf)));
      // Kontrol listesi dereceye girmez → puan değişimi yenilik sayılmaz
      if (snap.grade !== (L.grade ?? snap.grade)) {
        out.push(`Derece ${snap.grade > L.grade ? 'yükseldi' : 'düştü'}: ${L.grade} → ${snap.grade}`);
      }
      const dKey = snap.discovery ? lvKey(snap.discovery.broken) : null;
      const discNew = dKey && dKey !== L.discKey;
      if (discNew) out.push(discoveryText(snap.discovery));
      const key = lvKey(snap.level);
      if (key !== L.levelKey) {
        if (discNew) { /* ok */ } else if (L.level && snap.price > L.level.value * (1 + s.dipAbovePct / 100)) {
          out.push(`⚠️ ${L.level.name} seviyesi kırıldı${snap.level ? ` · sıradaki: ${snap.level.name} (${distTxt(snap.level.dist)})` : ' · yakında başka direnç yok'}`);
        } else if (snap.level) {
          out.push(`Yeni direnç: ${snap.level.name} (${distTxt(snap.level.dist)})`);
        }
      } else if (snap.level && snap.level.zone !== L.zone) {
        out.push(snap.level.zone === 'dip'
          ? `⭐ Fiyat dirence dayandı: ${snap.level.name} (${distTxt(snap.level.dist)})`
          : `Fiyat dirençten geri çekildi: ${snap.level.name} (${distTxt(snap.level.dist)})`);
      }
      for (const tf of ['3m', '5m', '15m']) {
        const k = snap.macd?.[tf]?.crossKey;
        if (k && k !== (L.macdKeys || {})[tf]) {
          out.push(`${tf} MACD ${snap.macd[tf].cross === 'down' ? 'aşağı' : 'yukarı'} kesti`);
        }
      }
      const sk = snap.stoch?.crossKey;
      if (sk && sk !== L.stochKey) out.push(`5m Stoch RSI ${snap.stoch.cross === 'down' ? 'aşağı' : 'yukarı'} kesti`);
      for (const tf of ['1m', '3m']) {
        const ng = snap.neg?.[tf];
        if (ng && ng.count >= 1 && (ng.count > (L.neg?.[tf] ?? 0) || (ng.count === (L.neg?.[tf] ?? 0) && ng.key !== L.negKey?.[tf]))) {
          out.push(`${tf}'de ${ng.count}. negatif tepe (fiyat yükseldi, RSI düştü)`);
        }
      }
      return out;
    },

    /** Serideki en yüksek derece (seri 15m RSI < resetRsi ile biter) */
    maxGrade: sym => mem.get(sym)?.maxGrade ?? 0,

    /** Serideki son kartın özeti (salt okunur; seri yoksa null) */
    last: sym => mem.get(sym)?.last ?? null,

    commit(sym, snap, s) {
      const m = get(sym);
      m.seq++;
      m.maxGrade = Math.max(m.maxGrade ?? 0, snap.grade ?? 0);
      m.last = {
        hits: snap.hits,
        above: RSI_TFS.filter(tf => snap.rsi[tf].v >= s.rsiMin),
        above2: RSI_TFS.filter(tf => snap.rsi[tf].v >= s.rsiMin2),
        grade: snap.grade,
        score: snap.check?.score ?? null,
        strong: RSI_TFS.filter(tf => snap.rsi[tf].v >= s.strongRsi),
        levelKey: lvKey(snap.level),
        discKey: snap.discovery ? lvKey(snap.discovery.broken) : null,
        level: snap.level,
        zone: snap.level ? snap.level.zone : null,
        price: snap.price,   // seri direnç istisnası: son kartın fiyatı
        // Kesişim yoksa öncekini koru (aynı kesişim tekrar "yeni" yazılmasın)
        macdKeys: Object.fromEntries(['3m', '5m', '15m'].map(tf => [tf, snap.macd?.[tf]?.crossKey ?? (m.last?.macdKeys?.[tf] ?? null)])),
        stochKey: snap.stoch?.crossKey ?? (m.last?.stochKey ?? null),
        neg: { '1m': snap.neg?.['1m']?.count ?? 0, '3m': snap.neg?.['3m']?.count ?? 0 },
        negKey: { '1m': snap.neg?.['1m']?.key ?? null, '3m': snap.neg?.['3m']?.key ?? null },
      };
      m.log.push({ t: snap.t, price: snap.price, seq: m.seq + (m.xs || 0) });
      while (m.log.length && m.log[0].t < snap.t - DAY) m.log.shift();
      return m.seq + (m.xs || 0);
    },

    /**
     * ⭐ Kurulum kartı (tek başına): yalnız kart numarasını ilerletir. Seri durumu (last, maxGrade, active) DEĞİŞMEZ —
     * mevcut kart kuralları (derece yükselme, seri içi patlama, "yeni veri yoksa kart yok") kurulum kartından etkilenmez.
     */
    commitExtra(sym, snap) {
      const m = get(sym);
      m.xs = (m.xs || 0) + 1;
      m.xt = { t: snap.t, price: snap.price };   // son tek başına kurulum kartı (afterSetup için; sembol başına 2 sayı)
      const seq = m.seq + m.xs;
      m.log.push({ t: snap.t, price: snap.price, seq });
      while (m.log.length && m.log[0].t < snap.t - DAY) m.log.shift();
      return seq;
    },

    /** Son 60 dk içinde tek başına ⭐ kurulum kartı çıkmışsa { min, pct } (fiyat kurulumdan % değişim), yoksa null. */
    afterSetup(sym, t, price) {
      const x = mem.get(sym)?.xt;
      if (!x || !(x.price > 0) || t < x.t || t - x.t > AFTER_SETUP_MS) return null;
      return { min: Math.floor((t - x.t) / 60_000), pct: (price - x.price) / x.price * 100 };
    },

    /** İşaret karta eklenince çağrılır: sonraki kartlarda tekrarlanmaz (yeni commitExtra yeniden açar). */
    useAfterSetup(sym) { const m = mem.get(sym); if (m) m.xt = null; },

    active: sym => (mem.get(sym)?.seq ?? 0) > 0,

    countMove(sym, t, dir) {
      const m = get(sym), k = dayKey(t);
      if (!m.mv || m.mv.day !== k) m.mv = { day: k, up: 0, down: 0 };
      if (dir > 0) m.mv.up++; else m.mv.down++;
    },
    moveStats(sym, t) {
      const mv = mem.get(sym)?.mv;
      return mv && mv.day === dayKey(t) ? { up: mv.up, down: mv.down } : { up: 0, down: 0 };
    },

    sfpWatch(sym) { const m = get(sym); if (!m.sfp) m.sfp = new Map(); return m.sfp; },

    log: sym => mem.get(sym)?.log ?? [],
    forget: sym => mem.delete(sym),
  };
}

function step(series, closedTfs, s, tracker, ctx = {}) {
  if (!series.ready()) return null;
  const sym = series.symbol;
  if (closedTfs.has('15m')) tracker.observe15m(sym, ta.rsiLast(series.col('15m', 'c', false), s.rsiPeriod), s);

  const tfs = RSI_TFS.filter(tf => closedTfs.has(tf));
  const burst = detectBurst(series, s);
  if (burst) burst.grade = volGrade(burst.body, burst.volX, burst.taker, s);

  let sfp = null;
  if (s.sfpCards !== false && closedTfs.has('5m')) {
    const w = tracker.sfpWatch(sym);
    sfp = detectSfp(series, s, w);
    if (sfp && w.until && series.lastT('1m') + MIN < w.until) sfp = null;
  }

  let move = null;
  if (s.moveAlertPct > 0) {
    const d = series.d['1m'], i = d.c.length - 1;
    const pct = i >= 1 ? movePct(d.c[i - 1], d.t[i - 1], { t: d.t[i], o: d.o[i], c: d.c[i] }) : null;
    if (pct != null && Math.abs(pct) >= s.moveAlertPct) {
      let sum = 0, k = 0;
      for (let j = Math.max(0, i - 20); j < i; j++) { sum += d.v[j]; k++; }
      const volX = k >= 5 && sum > 0 ? d.v[i] / (sum / k) : null;
      const taker = d.v[i] > 0 ? d.tb[i] / d.v[i] * 100 : null;
      move = { pct, from: d.t[i - 1] === d.t[i] - MIN ? d.c[i - 1] : d.o[i], to: d.c[i], volX, taker, t: d.t[i] + MIN };
      move.grade = volGrade(pct, volX, taker, s);
      tracker.countMove(sym, move.t, pct);
    }
  }

  // Değerlendirme: 3m/5m/15m kapanışı, hacimli 1m mum, sahte kırılım ya da 1 dk hareket
  if (!tfs.length && !burst && !sfp && !move) return null;

  let snap = evaluate(series, s, ctx);
  if (sfp && !snap.rsiOk) sfp = null;
  if (sfp) { const w = tracker.sfpWatch(sym); w.until = snap.t + s.sfpBars * 5 * MIN; }

  let inSeries = false;
  if (!snap.ok) {
    const rsi15 = ta.rsiLast(series.col('15m', 'c', true), s.rsiPeriod);
    const seriesBurst = Boolean(
      burst &&
      s.seriesBursts &&
      tracker.active(sym) &&
      (rsi15 ?? 0) >= (s.seriesMinRsi15m ?? 85)
    );
    const moveCard = Boolean(move && snap.rsiOk);
    if (!sfp && !seriesBurst && !moveCard) return null;
    if (!snap.rsiOk) snap = evaluate(series, s, ctx, true);
    inSeries = seriesBurst;
  }
  if (ctx.isMuted && ctx.isMuted(sym, snap.t)) return null;

  const trig = { tfs, burst, inSeries, sfp, move };
  const news = tracker.news(sym, snap, trig, s);
  if (sfp) news.unshift(sfpText(sfp));
  if (inSeries) {
    const why = snap.fails.map(f => (f === 'rsi' ? `RSI ${s.rsiMin} üstü ${snap.hits}/3` : f === 'seviye' ? 'yakında direnç yok' : f)).join(', ');
    news.push(`Seri sürüyor, şart artık sağlanmıyor (${why})`);
  }
  if (!news.length) return null;
  // Seri içinde 3m/5m/15m kapanışından gelen yeni kart yalnız derece serideki en yükseği geçince; sahte kırılım, hacimli mum
  // ve ⚡ hareket her zaman kart olur. Atlanan değişiklikler (RSI, MACD, negatif tepe…) sonraki karta birikir.
  let seriesLevel = 0;
  if (!sfp && !burst && !move && tracker.maxGrade(sym) > 0 && !(snap.grade > tracker.maxGrade(sym))) {
    // İstisna (03.12.2026): seride yeni dirence dayanma; derece/eşik değişmez, yalnız bu seri kuralını aşar
    const sl = seriesLevelCheck(tracker, sym, snap, s);
    if (!sl.ok) return null;
    seriesLevel = 1;
    news.push(`⭐ Seride yeni dirence dayandı: ${snap.level.name} · son karttan ${ps(sl.pct)}`);
  }
  // Kurulum kartından sonraki RSI kartı: işaret (yalnız bilgi; derece/ses/seri kuralı değişmez)
  const afterSetup = tracker.afterSetup(sym, snap.t, snap.price);
  if (afterSetup) {
    trig.afterSetup = afterSetup;
    tracker.useAfterSetup(sym);   // işaret yalnız kurulumdan sonraki İLK normal kartta (26.11.2026)
    news.push(`⭐ Kurulum kartından ${afterSetup.min} dk sonra · fiyat kurulumdan ${ps(afterSetup.pct)}`);
  }
  const seq = tracker.commit(sym, snap, s);

  const followed = ctx.isFollowed ? ctx.isFollowed(sym) : false;
  const dip = snap.level?.zone === 'dip';
  const tags = [
    `#${sym}`, `#DERECE${snap.grade}`,
    snap.level ? (dip ? '#DIRENCTE' : '#YAKLASIYOR') : null,
    afterSetup ? '#KURULUMSONRASI' : null,
    burst ? '#HACIM' : null,
    move ? '#HAREKET' : null,
    inSeries ? '#SERI' : null,
    seriesLevel ? '#SERIDIRENC' : null,
    sfp ? '#SAHTEKIRILIM' : null,
    snap.discovery ? '#FIYATKESFI' : null,
    Math.max(snap.neg?.['1m']?.count ?? 0, snap.neg?.['3m']?.count ?? 0) >= 2 ? '#NEGTEPE' : null,
    snap.sepOk ? '#AYRISMA' : null,
    followed ? '#TAKIP' : null,
  ].filter(Boolean);

  return {
    id: `${sym}-${snap.t}`, symbol: sym, seq, t: snap.t, price: snap.price,
    snap, news, trig, tags, followed, inSeries, seriesLevel,
    moveStats: tracker.moveStats(sym, snap.t),
    grade: snap.grade,
    v3: v3Of(series, s, ctx, snap),
    // K17 yalnız kayıt: zorunlu filtreleri (snap.ok) aşan kart (SFP / seri patlaması / hareket); karar mantığı değişmedi
    snapOk: snap.ok ? 1 : 0,
    snapFails: (snap.fails || []).join('|'),
    filterBypass: snap.ok ? 0 : 1,
    bypassBy: snap.ok ? '' : sfp ? 'sfp' : inSeries ? 'burst' : move ? 'move' : '',
    gradeAudit: gradeAudit(snap, s),
    silent: !(s.cardSound !== false || snap.grade >= 3 || followed),
  };
}

// RSI şartı kolu (ayar değil, tek nokta): true → kurulum kartı da kartın RSI şartını (snap.rsiOk = 3m/5m/15m'den minTFs tanesinde RSI ≥ rsiMin) ister.
// 25.11.2026 kullanıcı kararı: RSI şartı YOK (veri: şart 516 → 154 kart, 4 dönemde tutmuyor). Kol yalnız kod içi; ayar değil.
const SETUP_RSI_REQUIRED = false;
/**
 * Kart anı v3 puanı (yalnız bilgi; derece / kontrol listesi puanı / kart üretimi değişmez): tepe kaydıyla aynı girdi tanımı
 * (peakFeatures.v3Features) ve aynı setupScore. Alan yoksa o bayrak null, S mevcut bayraklarla (setupScore kuralı).
 * @returns {{v3S, v3_rsi1m, v3_bb15, v3_stoch5, v3_vol3, v3_liq}}
 */
function v3Of(series, s, ctx, snap) {
  try { return require('./setupScore').setupScore(require('./peakFeatures').v3Features(series, s, ctx, { snap, t: snap.t })); }   // s'siz: tepe kaydıyla (eventLog) birebir
  catch { return null; }   // bilgi satırı kartı ya da kaydı durdurmaz
}

const SETUP_TXT = { v3_rsi1m: '1dk RSI ≥85', v3_bb15: '15dk BB %B>1', v3_stoch5: '5dk Stoch aşağı', v3_vol3: '3dk hacim ≥3 kat', v3_liq: 'short likidasyon' };
/** "⭐ v3 kurulumu: S 4/5 (…) · pompa %6.3" — sağlanan bayraklar adlarıyla */
function setupText(su) {
  const fl = (su.flags || []).map(k => SETUP_TXT[k] || k).join(' · ');
  return `⭐ v3 kurulumu: S ${su.S}/5${fl ? ` (${fl})` : ''} · pompa %${Number.isFinite(su.pumpPct) ? su.pumpPct.toFixed(1) : '—'}`;
}

/**
 * ⭐ v3 B kurulum kartı (canlı ve backtest ortak). `setup` = drops.takeSetup(sym) (aday anındaki karar), `card` = aynı mumun step() kartı.
 *   · setupCards kapalı ya da setup yok → card aynen döner (hiçbir değişiklik yok).
 *   · aynı mumda normal kart varsa: ikinci kart yok, o karta ⭐ satırı + #KURULUM, trig.setup = true, sesli.
 *   · yoksa: snap.ok / seri "derece yükselmeli" kuralı aranmadan yeni kart (bypassBy 'setup'); seri durumu değişmez (commitExtra).
 * Derece hesabı aynen evaluate()'ten gelir.
 */
function setupCard(series, s, tracker, ctx = {}, setup = null, card = null) {
  if (!setup || s.setupCards === false) return card;
  if (SETUP_RSI_REQUIRED && card && card.snap?.rsiOk !== true) return card;   // RSI şartı (kart hattının snap.rsiOk'u) yoksa ⭐ yok
  const info = { S: setup.S, flags: [...(setup.flags || [])], pumpPct: setup.pumpPct };
  const line = setupText(setup);
  if (card) {
    if (card.trig.setup) return card;
    card.trig.setup = true;
    card.setup = info;
    card.news.unshift(line);
    card.tags.push('#KURULUM');
    card.silent = false;
    return card;
  }
  if (!series.ready()) return null;
  const sym = series.symbol;
  const snap = evaluate(series, s, ctx, true);
  if (SETUP_RSI_REQUIRED && snap.rsiOk !== true) return null;   // RSI şartı: 3m/5m/15m'den en az minTFs tanesinde RSI ≥ rsiMin (evaluate)
  if (ctx.isMuted && ctx.isMuted(sym, snap.t)) return null;
  const trig = { tfs: [], burst: null, inSeries: false, sfp: null, move: null, setup: true };
  const news = [line, ...tracker.news(sym, snap, trig, s)];
  const seq = tracker.commitExtra(sym, snap);
  const followed = ctx.isFollowed ? ctx.isFollowed(sym) : false;
  const dip = snap.level?.zone === 'dip';
  const tags = [
    `#${sym}`, `#DERECE${snap.grade}`,
    snap.level ? (dip ? '#DIRENCTE' : '#YAKLASIYOR') : null,
    '#KURULUM',
    snap.discovery ? '#FIYATKESFI' : null,
    Math.max(snap.neg?.['1m']?.count ?? 0, snap.neg?.['3m']?.count ?? 0) >= 2 ? '#NEGTEPE' : null,
    snap.sepOk ? '#AYRISMA' : null,
    followed ? '#TAKIP' : null,
  ].filter(Boolean);
  return {
    id: `${sym}-${snap.t}`, symbol: sym, seq, t: snap.t, price: snap.price,
    snap, news, trig, tags, followed, inSeries: false,
    moveStats: tracker.moveStats(sym, snap.t),
    grade: snap.grade,
    v3: v3Of(series, s, ctx, snap),
    setup: info,
    snapOk: snap.ok ? 1 : 0,
    snapFails: (snap.fails || []).join('|'),
    filterBypass: snap.ok ? 0 : 1,
    bypassBy: snap.ok ? '' : 'setup',
    gradeAudit: gradeAudit(snap, s),
    silent: false,
  };
}

function movePct(prevClose, prevT, c) {
  const base = prevClose > 0 && prevT === c.t - MIN ? prevClose : c.o;
  return base > 0 ? (c.c - base) / base * 100 : null;
}

module.exports = { seriesLevelCheck, v3Of, SETUP_RSI_REQUIRED, setupCard, setupText, macdState, stochState, rsiOf, findHiddenPU, findGoldenCross, volStats, emaRide, moveText, evaluate, step, createTracker, detectBurst, burstCounts, takerNet, burstAt, pickLevel, levelsOf, detectSfp, discoveryOf, negPeaks, movePct, volGrade, rsiGrade, gradeOf, gradeFromCount, GRADE_V4_CUTS, gradeV4From, zoneConds, gradeOldOf, gradeV2Of, gradeAudit, gradeConds, checklist, circles, dirColor, RSI_TFS, separationPct };
