'use strict';
// Haftalık rapor / dışa aktarma bayt-eşitlik testi için SABİT (tohumlu, Math.random yok) veri kümesi.
// fill(store, now) → store'a kart, tepe, temas, yol, dip, destek teması yazar.
// Bilerek: rowid sırası ≠ t sırası, aynı t'de farklı satırlar (eşitlik sırası), sütun birleşimi ilk görülene göre değişsin diye
// yalnız bazı satırlarda bulunan alanlar, eksik/boş değerler, 300'den fazla düşüş, kapsam dışı (son 5 saat) ve eski satırlar.

const H = 3_600_000, MIN = 60_000, D = 24 * H;

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

function fill(st, now) {
  const R = rng(20261130);
  const pick = a => a[Math.floor(R() * a.length)];
  const r1 = (v, d = 2) => +v.toFixed(d);
  const cutoff = now - 5 * H;
  const span = 4 * D;
  // t: dakikaya yuvarlı, bazıları AYNI dakikada (eşitlik); kapsam: [cutoff - span, cutoff - 30 dk], birkaçı kapsam dışı
  const tOf = i => (i % 11 === 0 ? cutoff - span + Math.floor((i * 37) % 500) * 10 * MIN : cutoff - span + Math.floor(R() * (span / MIN - 30)) * MIN);
  const syms = Array.from({ length: 12 }, (_, i) => `G${i}USDT`);

  // ── Kartlar ──
  const cardT = [];
  for (let i = 0; i < 420; i++) {
    const t = i === 7 ? cutoff + 10 * MIN : i === 8 ? now - 70 * D : tOf(i);   // biri kapsam dışı (son 5 saat), biri çok eski
    cardT.push(t);
    const kind = i % 17 === 5 ? 'move' : 'card';
    const grade = 1 + Math.floor(R() * 4);
    const data = { grade, hits: Math.floor(R() * 4), rsi: { '3m': r1(80 + R() * 19), '5m': r1(80 + R() * 19), '15m': r1(70 + R() * 29) } };
    if (R() < 0.7) data.level = { name: pick(['Fib 0.786', 'Günlük bölge', '7 günlük en yüksek']), value: 1.01, dist: r1(-R(), 3), zone: 'dip', touches: R() < 0.7 ? Math.floor(R() * 9) : null };
    if (R() < 0.1) data.sfp = { type: 'sfp', level: 'Fib 0.5' };
    if (R() < 0.08) data.discovery = { broken: '30 günlük en yüksek' };
    if (i > 100 && R() < 0.5) { data.snapOk = R() < 0.6 ? 1 : 0; data.snapFails = data.snapOk ? '' : 'ayrışma|seviye'; if (!data.snapOk && R() < 0.7) { data.filterBypass = 1; data.bypassBy = pick(['sfp', 'burst', 'move', 'setup']); } else data.filterBypass = 0; }
    if (i > 150 && R() < 0.5) { data.gradeOld = 1 + Math.floor(R() * 4); data.g_sep = 1; data.g_h1 = 0; data.gradeVer = 2; }
    if (i > 200 && R() < 0.3) data.tags = ['a', 'b|c'];
    if (i > 250 && R() < 0.3) data.extraLate = { x: 1, y: [1, 2] };   // yalnız geç satırlarda görülen kolon
    st.add({ id: 'K' + i, kind, symbol: syms[i % syms.length], t, seq: 1 + (i % 5), price: r1(1 + R(), 4), data,
      setup: i % 13 === 0 ? 1 : null, setupS: i % 13 === 0 ? 4 : null, setupPump: i % 13 === 0 ? 6.5 : null, v3S: i % 3 === 0 ? i % 6 : null });
  }
  st.add({ id: 'KDUP', kind: 'card', symbol: syms[0], t: cardT[0], seq: 1, price: 1, data: { grade: 4 } });   // aynı t, sonradan eklendi
  // kart sonrası takip: ilk 4 sembolde 1 dk mumlar (kapsamın tamamında; tüm kartlara fwd pencereleri dolmaz)
  const t0 = cutoff - span, t1 = now;
  for (let t = t0; t <= t1; t += MIN) for (let k = 0; k < 4; k++) st.onCandle(syms[k], { t, o: 1, h: 1 + ((t / MIN) % 17) / 1000, l: 1 - ((t / MIN) % 23) / 1000, c: 1 + (((t / MIN) % 7) - 3) / 1000 });

  // ── Tepe adayları ──
  const PK = ['Günlük VWAP +2σ', 'Fib 0.786', '7 günlük en yüksek', 'Haftalık bölge', 'Günlük VWAP +1σ', 'Fib 0.618'];
  const TR = ['15dk EMA21', 'Fib 0.382', '4h EMA200', 'Günlük VWAP −1σ'];
  const n = v => (R() < 0.1 ? null : v);
  for (let i = 0; i < 640; i++) {
    const t = i === 3 ? cutoff + 5 * MIN : tOf(i + 1000);
    const outcome = pick(['düştü', 'düştü', 'devam', 'yatay']);
    const feat = {
      rsi3: n(r1(70 + R() * 29)), rsi5: n(r1(70 + R() * 29)), rsi15: n(r1(60 + R() * 39)), rsi1h: n(r1(50 + R() * 49)), rsi4h: n(r1(40 + R() * 59)),
      rsi_1m: r1(70 + R() * 29), rsi_3m: r1(70 + R() * 29), rsi_5m: r1(70 + R() * 29), rsi_15m: r1(60 + R() * 39), rsi_1h: r1(50 + R() * 49), rsi_4h: r1(40 + R() * 59),
      hits: Math.floor(R() * 4), fails: pick(['', 'rsi', 'seviye', 'rsi|seviye', 'ayrışma|destek', 'macd']), sep3: n(r1(R() * 5 - 1)), sep15: n(r1(R() * 9 - 1)),
      vwapSig: n(r1(R() * 4 - 1)), pumpPct: r1(5 + R() * 30), pumpMin: Math.floor(30 + R() * 200), vol15x: n(r1(R() * 8)),
      macd3: pick(['down', 'up', 'zayıf', null]), macd5: pick(['down', 'up', 'zayıf', 'güçlü']), neg1: Math.floor(R() * 4), neg3: Math.floor(R() * 4),
      lvZone: pick(['dip', 'orta', null]), pkLv: R() < 0.8 ? pick(PK) : null, pkLvDist: R() < 0.8 ? r1(-R() * 0.3, 3) : null, pkLvTouches: R() < 0.7 ? Math.floor(R() * 9) : null,
      trLv: R() < 0.6 ? pick(TR) : null, trLvTouches: R() < 0.6 ? Math.floor(R() * 7) : null, trEma: pick(['yok', '15dk EMA21', '3dk EMA21']), trPct: n(r1(-R() * 8)), trMin: n(Math.floor(R() * 60)),
      vwD_sig: n(r1(R() * 4 - 1)), vwW_sig: n(r1(R() * 3 - 1)), vwM_sig: n(r1(R() * 3 - 1)), vw90_sig: n(r1(R() * 3 - 1)), vw90_pct: n(r1(R() * 4)), avwLow_pct: n(r1(R() * 12)),
      upBeforeDrop: n(r1(R() * 3)), t2: n(Math.floor(R() * 120)), rsiOk: R() < 0.5, price: r1(1 + R(), 4),
      c5Red: pick([true, false, null]), c5Engulf: pick([true, false]), c5BelowPrev: pick([true, false]), c5Next60Low: n(r1(-R() * 6)),
      v3S: n(Math.floor(R() * 6)), cvdDiv: pick([true, false]), funding: n(r1(R() * 0.1 - 0.03, 4)),
    };
    if (i % 5 === 0) feat.stochK = r1(R() * 100);
    const out = {};
    for (const w of [5, 15, 30, 60, 240]) if (R() < 0.85) out[w] = { low: r1(-R() * 5), high: r1(R() * 2), close: r1(R() * 4 - 3) };
    st.addEvent({ id: 'E' + i, symbol: syms[i % syms.length], t, price: r1(1 + R(), 4), dropT: outcome === 'düştü' ? t + 5 * MIN : null, dropMin: outcome === 'düştü' ? Math.floor(R() * 30) : null,
      card: R() < 0.3, cardGrade: R() < 0.3 ? 1 + Math.floor(R() * 4) : null, outcome: i % 31 === 0 ? undefined : outcome, feat, out });
  }

  // ── Seviye temasları ──
  const NAMES = ['Fib 0.236', 'Fib 0.5', 'Fib 0.786', 'Günlük bölge', 'Haftalık bölge', '7 günlük en yüksek', '1h tepe', 'Özel seviye', 'Başka seviye'];
  for (let i = 0; i < 1600; i++) {
    const t = i === 9 ? cutoff + MIN : tOf(i + 5000);
    const broke = R() < 0.35;
    st.addTouch({ id: 'T' + i, symbol: syms[i % syms.length], t, name: pick(NAMES), kind: 'fib', value: r1(1 + R(), 3), hits: Math.floor(R() * 4), rsiOk: R() < 0.55, card: R() < 0.1,
      emaGap: r1(R() * 2), pb: R() < 0.9 ? r1(R() * 4) : 0, pbMin: Math.floor(R() * 60), emaMin: pick([null, 0, 3, 8, 21]), brokeMin: broke ? Math.floor(R() * 60) : null,
      brokeAfterEma: R() < 0.2, held: R() < 0.3, up: r1(R()), dn: r1(-R() * 3), c60: r1(R() * 2 - 1),
      stop: pick([null, 'yok', '3dk EMA21', '5dk EMA21', '15dk EMA21', 'arası', '15dk EMA21 altı']), stopDepth: 0, falling: R() < 0.2,
      lvTouches: R() < 0.7 ? Math.floor(R() * 9) : null, pb5: R() < 0.8 ? r1(R() * 2) : null, pb15: R() < 0.8 ? r1(R() * 3) : null, pb30: R() < 0.8 ? r1(R() * 4) : null,
      pb0: R() < 0.5 ? r1(R()) : null, belowMin: R() < 0.5 ? Math.floor(R() * 30) : null });
  }

  // ── Yollar ──
  for (let i = 0; i < 120; i++) {
    st.addPath({ id: 'E' + i, symbol: syms[i % syms.length], t: tOf(i + 9000), entry: r1(1 + R(), 4), n: 15, buf: Float32Array.from({ length: 45 }, () => r1(R() * 2 - 1)) });
  }

  // ── Dip adayları ve destek temasları ──
  for (let i = 0; i < 140; i++) {
    const out = {}; for (const w of [5, 15, 60]) out[w] = { low: r1(-R()), high: r1(R() * 2), close: r1(R()) };
    st.addDip({ id: 'D' + i, symbol: syms[i % syms.length], t: tOf(i + 12000), price: r1(1 + R(), 4), bounceT: null, bounceMin: Math.floor(R() * 15), card: R() < 0.2, cardGrade: null,
      outcome: pick(['döndü', 'devam', 'yatay']), feat: { rsi_15m: r1(R() * 40), dumpPct: r1(R() * 9), dpLv: pick(['Fib 0.5', null]) }, out });
    st.addSTouch({ id: 'S' + i, symbol: syms[i % syms.length], t: tOf(i + 15000), name: pick(['Fib 0.618', '1h dip']), kind: 'fib', value: r1(1 + R(), 3), lvTouches: Math.floor(R() * 9), card: R() < 0.2,
      dip: R() < 0.5, rally: r1(R() * 3), rallyMin: Math.floor(R() * 30), brokeMin: R() < 0.3 ? Math.floor(R() * 60) : null, aboveMin: Math.floor(R() * 10), held: R() < 0.5,
      up: r1(R()), dn: r1(-R()), c60: r1(R() - 0.5), wick0: r1(R()), rsi15: r1(R() * 90) });
  }
}

module.exports = { fill };
