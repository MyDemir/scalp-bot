'use strict';
// Long kurulum kaydı (src/longSetup.js, 15.12.2026): günlük VWAP −2σ/−3σ destek teması → cards kind 'long' (yalnız kayıt),
// L puanı, coin başına 60 dk ilk, dip son 5 dk (look-ahead yok), girişe göre 5/15/30/60 takip, uzunlar.csv (haftalık + /disaaktar),
// kart görünümlerinde (/gecmis, panel, kartlar.csv) long satırı yok
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert'); const fs = require('fs');
const { Series } = require(`${REPO}/src/series`); const cfg = require(`${REPO}/src/config`);
const { createSupportTouches } = require(`${REPO}/src/supportTouch`);
const { createLongSetups, longScore, longRow, LONG_COLS, LONG_FLAGS } = require(`${REPO}/src/longSetup`);
const { createCardStore, rowToStat } = require(`${REPO}/src/cardStore`);
const { buildExports } = require(`${REPO}/src/exportData`);
const W = require(`${REPO}/src/weeklyReport`);
const unzip = require('./unzip');
const MIN = 60e3; const s = { ...cfg.info }; const R = []; const ok = x => R.push('✅ ' + x);
const t0 = Date.UTC(2026, 0, 1);
const seg = (from, to, n) => Array.from({ length: n }, (_, k) => from + (to - from) * (k + 1) / n);

// ── 1) longScore: bayraklar ve toplam ──
{
  assert.deepStrictEqual(longScore({ sigma: 3, first: true, dip: false, bbB5: -0.3, rsi15: 20 }), { LS: 5, L_s3: 1, L_first: 1, L_slow: 1, L_bb5: 1, L_rsi15: 1 });
  assert.deepStrictEqual(longScore({ sigma: 2, first: false, dip: true, bbB5: -0.21, rsi15: 24.8 }), { LS: 0, L_s3: 0, L_first: 0, L_slow: 0, L_bb5: 0, L_rsi15: 0 });
  assert.deepStrictEqual(longScore({ sigma: 2, first: true, dip: null, bbB5: null, rsi15: 24.7 }), { LS: 2, L_s3: 0, L_first: 1, L_slow: null, L_bb5: null, L_rsi15: 1 }, 'eşik dahil; alan yoksa null, 0 sayılır');
  assert.strictEqual(longScore({ sigma: 2, first: true, dip: false, bbB5: -0.22, rsi15: 50 }).L_bb5, 1, '%B −0.22 dahil');
  ok('longScore: 5 bayrak (−3σ, ilk, yavaş, 5dk %B ≤ −0.22, 15dk RSI ≤ 24.7), eşikler dahil, alan yoksa null');
}

// ── 2) fromTouches: yalnız −2σ/−3σ, mum başına 1 (derin bant), 60 dk ilk, dip yalnız son 5 dk ──
{
  const calls = [];
  const L = createLongSetups({ dipNear: (sym, t, w) => { calls.push([sym, t, w]); return sym === 'DIPUSDT'; } });
  const tch = (name, t, extra = {}) => ({ name, t, value: 95, close: 95.2, lvTouches: 3, below: false, wick0: 0.1, rsi: { '3m': 20, '5m': 22, '15m': 24 }, emaGap: -1.2,
    feat: { bbB_5m: -0.4, rsi_15m: 24, buy_1h: 36.5, bbB_15m: -0.1, rsi_1h: 30, vwD_sig: -3.1, funding: 0.01, btc1h: -0.2, btc15: -0.1, breadth20: 5, dumping: 12, q24h: 1e7 }, ...extra });
  assert.deepStrictEqual(L.fromTouches('X', [tch('Günlük VWAP −1σ', 1000 * MIN), tch('Fib 0.618', 1000 * MIN), tch('Günlük VWAP', 1000 * MIN)]), [], 'diğer seviyeler long değil');
  const a = L.fromTouches('XUSDT', [tch('Günlük VWAP −2σ', 2000 * MIN), tch('Günlük VWAP −3σ', 2000 * MIN, { value: 94 })]);
  assert.strictEqual(a.length, 1, 'mum başına 1 satır');
  const r = a[0];
  assert.strictEqual(r.kind, 'long'); assert.strictEqual(r.id, `XUSDT-${2000 * MIN}-L`); assert.strictEqual(r.price, 95.2, 'giriş = temas mumunun kapanışı');
  assert.strictEqual(r.data.buy_1h, 36.5, 'buy_1h fotoğraftan'); assert.strictEqual(r.data.sigma, 3); assert.strictEqual(r.data.name, 'Günlük VWAP −3σ'); assert.strictEqual(r.data.level, 94); assert.strictEqual(r.data.bands, '2|3');
  assert.strictEqual(r.data.LS, 5); assert.strictEqual(r.data.dip5, 0); assert.strictEqual(r.data.lvDist, +((95.2 - 94) / 94 * 100).toFixed(3));
  assert.deepStrictEqual(calls[0], ['XUSDT', 2000 * MIN - 2.5 * MIN, 2.5], 'dip penceresi [t−5, t] (ileriye bakılmaz)');
  const b = L.fromTouches('XUSDT', [tch('Günlük VWAP −2σ', 2059 * MIN)]);
  assert.strictEqual(b[0].data.L_first, 0, '60 dk içinde ikinci → ilk değil'); assert.strictEqual(b[0].data.sigma, 2); assert.strictEqual(b[0].data.LS, 3);
  const c = L.fromTouches('XUSDT', [tch('Günlük VWAP −2σ', 2059 * MIN + 60 * MIN)]);
  assert.strictEqual(c[0].data.L_first, 1, 'önceki adaydan 60 dk sonra yeniden ilk');
  const d = L.fromTouches('DIPUSDT', [tch('Günlük VWAP −2σ', 5000 * MIN)]);
  assert.strictEqual(d[0].data.L_slow, 0); assert.strictEqual(d[0].data.dip5, 1, 'son 5 dk dip adayı → sert düşüş');
  const e = createLongSetups({ dipNear: () => { throw new Error('x'); } }).fromTouches('E', [tch('Günlük VWAP −2σ', MIN)]);
  assert.strictEqual(e[0].data.L_slow, null, 'dip defteri hatası → boş');
  L.sweep(5000 * MIN + 59 * MIN); assert.strictEqual(L.size(), 1, 'DIPUSDT 60 dk dolmadı'); L.sweep(5000 * MIN + 61 * MIN); assert.strictEqual(L.size(), 0, 'sweep: coin başına 1 sayı, 60 dk sonra silinir');
  ok('fromTouches: yalnız VWAP −2σ/−3σ, aynı mumda derin bant (bands 2|3), 60 dk ilk, dip [t−5, t], hata → boş');
}

// ── 3) Canlı sıra: supportTouch.takeOpened → fromTouches (gerçek seri); look-ahead yok ──
const hist = Array.from({ length: 3000 }, (_, i) => 100 + Math.sin(i / 9) * 0.15);
const candle = (i, c, o) => ({ t: t0 + i * MIN, o, h: Math.max(o, c) * 1.0004, l: Math.min(o, c) * 0.9996, c, v: 100, tb: 50, q: 100 * c, tq: 50 * c, closed: true });
function run(live) {
  const all = [...hist, ...live];
  const m1 = all.map((c, i) => candle(i, c, i ? all[i - 1] : c));
  const S = new Series('LUSDT');
  const agg = (ms, upto) => { const m = new Map(); for (const c of m1) { if (c.t >= upto) break; const ps = Math.floor(c.t / ms) * ms; const a = m.get(ps);
    if (!a) m.set(ps, { ...c, t: ps }); else { a.h = Math.max(a.h, c.h); a.l = Math.min(a.l, c.l); a.c = c.c; a.v += c.v; a.q += c.q; a.tq += c.tq; } } return [...m.values()]; };
  const T0 = m1[hist.length].t;
  for (const [tf, m] of Object.entries({ '1d': 1440, '4h': 240, '1h': 60, '15m': 15, '5m': 5, '3m': 3 })) S.seed(tf, agg(m * MIN, T0).filter(c => c.t + m * MIN <= T0));
  S.seed('1m', m1.filter(c => c.t < T0).slice(-240));
  const T = createSupportTouches({}); const L = createLongSetups({ dipNear: () => false });
  const rows = [], fin = [];
  for (const c of m1.filter(c => c.t >= T0)) {
    const closed = S.apply1m(c);
    fin.push(...T.observe(S, closed, s, {}));
    rows.push(...L.fromTouches('LUSDT', T.takeOpened('LUSDT')));
    assert.deepStrictEqual(T.takeOpened('LUSDT'), [], 'bir kez okunur');
  }
  return { rows, fin, m1, T0 };
}
const live = [...seg(100, 100, 10), ...seg(100, 97, 90), ...seg(97, 97.3, 120)];
const A = run(live);
{
  assert(A.rows.length >= 2, 'long adayı: ' + A.rows.length);
  for (const r of A.rows) {
    const f = A.fin.find(x => x.t === r.t && x.name === r.data.name);
    assert(f, 'aynı temas 60 dk sonra destekler kaydına da girer: ' + r.data.name);
    const c = A.m1.find(x => x.t + MIN === r.t); assert.strictEqual(r.price, c.c, 'giriş = temas mumunun kapanışı');
    assert(LONG_FLAGS.every(k => k in r.data) && Number.isInteger(r.data.LS));
    assert(Number.isFinite(r.data.bbB_5m) && Number.isFinite(r.data.rsi15) && Number.isFinite(r.data.vwD_sig), 'fotoğraf alanları dolu');
  }
  // look-ahead yok: ilk adaydan sonraki mumlar değişince ilk aday aynı
  const r0 = A.rows[0], idx = Math.round((r0.t - A.T0) / MIN);
  const alt = live.map((v, i) => (i >= idx ? v * 1.3 : v));
  const B = run(alt);
  assert.deepStrictEqual(B.rows[0], r0, 'sonraki mumlar değişti, ilk aday aynı');
  ok(`Canlı sıra: ${A.rows.length} long adayı (${A.rows.map(r => `${r.data.name.slice(-3)} LS ${r.data.LS}`).join(', ')}), destekler kaydıyla aynı temas, look-ahead yok`);
}

(async () => {
// ── 4) cardStore: kind 'long' girişe göre 5..60 takip; kart görünümleri long'u göstermez; uzunlar.csv ──
const SP = require('./_tmp'); const f = `${SP}/long-setup.db`;
for (const x of [f, f + '-wal', f + '-shm']) { try { fs.unlinkSync(x); } catch { /* yok */ } }
const st = createCardStore({ file: f, logger: { log() {}, error: x => { throw new Error(x); } } });
const now = Date.now(), T = now - 3 * 86_400_000;
const lrow = { ...A.rows[0], id: `LUSDT-${T}-L`, t: T, price: 100 };
st.add(lrow);
st.add({ id: 'C1', kind: 'card', symbol: 'LUSDT', t: T + MIN, seq: 1, price: 100, data: { grade: 2 } });
for (let k = 0; k <= 61; k++) { const p = 100 + (k === 10 ? 2 : k === 3 ? -1 : 0.5); st.onCandle('LUSDT', { t: T + k * MIN, o: 100, h: p, l: Math.min(p, 100), c: p }); }
const rows = st.since(0).map(rowToStat), L0 = rows.find(r => r.kind === 'long');
assert(L0 && L0.done && L0.fwd[5] && L0.fwd[60], 'long satırı 60 dk takip edildi');
assert(Math.abs(L0.fwd[15].high - 2) < 1e-9 && Math.abs(L0.fwd[5].low + 1) < 1e-9, 'girişe göre %: ' + JSON.stringify(L0.fwd));
assert.strictEqual(L0.LS, A.rows[0].data.LS); assert.strictEqual(L0.name, A.rows[0].data.name);
assert(st.recent('LUSDT', 10).every(r => r.kind !== 'long'), '/gecmis long göstermez');
assert(st.cardsBy({ kind: null }).every(r => r.kind !== 'long') && st.cardsBy({ kind: null }).length === 1, 'panel "hepsi" long göstermez');
assert.deepStrictEqual(st.cardsBy({ kind: 'long' }).map(r => r.kind), ['long'], 'açıkça istenirse okunur');
st.add({ ...lrow, id: 'L2', t: now - 5 * MIN });
assert(st.openTracks().every(x => x.id !== 'L2'), 'panel takip listesi long göstermez');
const fwdCols = ['low5', 'high5', 'close5', 'low15', 'high15', 'close15', 'low30', 'high30', 'close30', 'low60', 'high60', 'close60'];
assert.deepStrictEqual(LONG_COLS.slice(-15), [...fwdCols, 'partial', 'longVer', 'buy_1h']);
const lr = longRow(L0); assert.strictEqual(lr.high15, 2); assert.strictEqual(lr.time, new Date(T).toISOString()); assert.strictEqual(lr.partial, 0);
assert(Number.isFinite(lr.buy_1h) && lr.buy_1h === A.rows[0].data.buy_1h, 'buy_1h uzunlar.csv sonunda: ' + lr.buy_1h);

// /disaaktar: uzunlar.csv (kartlar.csv'de long yok)
const ex = await buildExports(st, 30, now);
try {
  const names = ex.files.flatMap(x => Object.keys(unzip(x.buf || fs.readFileSync(x.path))));
  assert(names.includes('uzunlar.csv'), 'zip: ' + names.join(','));
  const z = Object.assign({}, ...ex.files.map(x => unzip(x.buf || fs.readFileSync(x.path))));
  const lines = z['uzunlar.csv'].toString('utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  assert.strictEqual(lines[0], LONG_COLS.join(','), 'başlık'); assert.strictEqual(lines.length, 3, 'iki long satırı');
  assert(!/-L,|,long,/.test(z['kartlar.csv'].toString('utf8')), 'kartlar.csv long içermez');
  assert.strictEqual(ex.counts.uzunlar, 2); assert.strictEqual(ex.counts.kartlar, 1);
} finally { ex.cleanup(); }

// haftalık: uzunlar.csv + MD özet satırı
const wk = await W.buildWeekly(st, { now: now + 86_400_000, s: cfg.info, E: cfg.events });
try {
  const z = Object.assign({}, ...wk.files.map(x => unzip(x.buf || fs.readFileSync(x.path))));
  assert(z['uzunlar.csv'], 'haftalık zip uzunlar.csv: ' + Object.keys(z).join(','));
  assert.strictEqual(wk.longs, 2);
  assert(/Long kurulum kaydı \(günlük VWAP −2σ\/−3σ teması\): 2 /.test(wk.md), 'MD satırı');
  assert(/- uzunlar\.csv \(15\.12\.2026\)/.test(wk.md), 'MD kolon notu');
} finally { if (wk.cleanup) wk.cleanup(); }
// boş depo: dosya açılmaz
const f2 = `${SP}/long-empty.db`; for (const x of [f2, f2 + '-wal', f2 + '-shm']) { try { fs.unlinkSync(x); } catch { /* yok */ } }
const st2 = createCardStore({ file: f2, logger: { log() {}, error: () => {} } });
const ex2 = await buildExports(st2, 30, now);
try { assert(!ex2.files.flatMap(x => Object.keys(unzip(x.buf || fs.readFileSync(x.path)))).includes('uzunlar.csv'), 'kayıt yoksa uzunlar.csv yok'); } finally { ex2.cleanup(); }
st.close(); st2.close();
ok('cardStore: long girişe göre 5/15/30/60 takip; /gecmis, panel ve kartlar.csv long göstermez; uzunlar.csv /disaaktar + haftalık (MD satırı), kayıt yoksa dosya yok');

console.log(R.join('\n'));
console.log(`\n${R.length} kontrol geçti`);
})().catch(e => { console.error('❌ BAŞARISIZ', e); process.exit(1); });
