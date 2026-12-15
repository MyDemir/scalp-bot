'use strict';
// v3 kurulum: ⭐ kurulum kartı 15.12.2026'da kaldırıldı (kullanıcı kararı; yerine long kurulum kaydı, test-long-setup).
// Kalan: tepeler.csv v3S/v3B gölge kaydı, kart anı v3S bilgi satırı, v3Next, cards setup/setupS/setupPump/v3S kolonları (eski satırlar için).
// (a) kart yolu yok (setupCard / takeSetup / commitExtra / setupCards ayarı)  (b) v3B kaydı sürer
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert');
const { Series } = require(`${REPO}/src/series`); const cfg = require(`${REPO}/src/config`);
const ON = { ...cfg.info };
const { createDropLedger, v3Next } = require(`${REPO}/src/eventLog`);
const eng = require(`${REPO}/src/infoEngine`);
const { formatCard } = require(`${REPO}/src/infoCard`);
const { compact } = require(`${REPO}/src/infoStats`);
const MIN = 60e3; const R = []; const ok = x => R.push('✅ ' + x);
const t0 = Date.UTC(2026, 0, 1);

// test-drops ile aynı sentetik akış: 3000 dk yatay geçmiş + iki pompa (arada > 60 dk aday yok)
const hist = Array.from({ length: 3000 }, (_, i) => 100 + Math.sin(i / 9) * 0.15);
const candle = (i, c, o) => ({ t: t0 + i * MIN, o, h: Math.max(o, c) * 1.0004, l: Math.min(o, c) * 0.9996, c, v: 100, tb: 55, q: 100 * c, tq: 55 * c, closed: true });
const seg = (from, to, n) => Array.from({ length: n }, (_, k) => from + (to - from) * (k + 1) / n);
const pump = [...seg(100, 100, 60), ...seg(100, 106, 40)];
const pathV = [...pump, ...seg(106.3, 109, 20), ...seg(109, 107, 80), ...seg(107, 113, 25), ...seg(113, 112, 300)];
const SC4 = { rsi_1m: 90, bbB_15m: 1.4, stochCross: 'down', volx_3m: 4, liqShortPct15: null };   // S = 4 (liq yok, backtest gibi)

/**
 * Canlı processCandle0 / infoBacktest.runSymbol sırası: step → noteCard → observe (kurulum kartı yolu yok)
 */
function run({ s = ON, inject = () => SC4, skip = [], tailMut = null } = {}) {
  const all = [...hist, ...pathV];
  if (tailMut != null) for (let i = tailMut; i < all.length; i++) all[i] = all[i] * 1.5 + 7;   // kart mumundan SONRAKİ mumlar değişir
  const m1 = all.map((c, i) => candle(i, c, i ? all[i - 1] : c));
  const S = new Series('SETUPUSDT');
  const agg = (ms, upto) => { const m = new Map(); for (const c of m1) { if (c.t >= upto) break; const ps = Math.floor(c.t / ms) * ms; const a = m.get(ps);
    if (!a) m.set(ps, { ...c, t: ps }); else { a.h = Math.max(a.h, c.h); a.l = Math.min(a.l, c.l); a.c = c.c; a.v += c.v; a.q += c.q; a.tq += c.tq; } } return [...m.values()]; };
  const T0 = m1[hist.length].t;
  for (const [tf, m] of Object.entries({ '1d': 1440, '4h': 240, '1h': 60, '15m': 15, '5m': 5, '3m': 3 })) S.seed(tf, agg(m * MIN, T0).filter(c => c.t + m * MIN <= T0));
  S.seed('1m', m1.filter(c => c.t < T0).slice(-240));
  let nth = 0;
  const L = createDropLedger({ ...cfg.events, onCandidate: (sr, e) => { Object.assign(e.feat, inject(nth++, e)); } });
  const trk = eng.createTracker(); const ctx = {};
  const ev = [], cards = [], stepAt = new Map(), perCandle = [];
  for (const c of m1.filter(c => c.t >= T0)) {
    if (skip.includes((c.t - T0) / MIN)) continue;
    const closed = S.apply1m(c);
    let card = eng.step(S, closed, s, trk, ctx);
    if (card) { stepAt.set(card.t, card); L.noteCard('SETUPUSDT', card.t, card.grade); }
    ev.push(...L.observe(S, s, ctx));
    let n = 0;
    if (card) { cards.push(card); n++; }
    perCandle.push(n);
  }
  return { ev: ev.sort((a, b) => a.t - b.t), cards, stepAt, perCandle, T0, S };
}

const view = c => ({ ...compact(c), text: formatCard(c, cfg.info, { now: c.t }).text, details: formatCard(c, cfg.info, { now: c.t }).details, silent: c.silent, id: c.id });


// ── (a) + (b): kart yolu yok, v3B kaydı sürer ──
{
  for (const k of ['setupCard', 'setupText', 'SETUP_RSI_REQUIRED']) assert(!(k in eng), 'infoEngine.' + k + ' kaldırıldı');
  const trk = eng.createTracker();
  for (const k of ['commitExtra', 'afterSetup', 'useAfterSetup']) assert(!(k in trk), 'tracker.' + k + ' kaldırıldı');
  assert(!('takeSetup' in createDropLedger({ ...cfg.events })), 'eventLog.takeSetup kaldırıldı');
  assert(!('setupCards' in cfg.info), 'config setupCards kaldırıldı');
  const { DEFS } = require(`${REPO}/src/infoSettings`);
  assert(Array.isArray(DEFS) && !DEFS.some(x => x.key === 'setupCards'), '/ayarlar setupCards yok');
  const lo = { ...cfg.info, rsiMin: 55, rsiMin2: 60, minTFs: 1, levelRequired: false, moveAlertPct: 0.1, cardSound: false };
  const A = run({ s: lo });
  const rec = A.ev.filter(e => e.feat.v3B === 1);
  assert.strictEqual(rec.length, 2, 'kayıtta iki pompa → iki v3B: ' + rec.length);
  assert(rec.every(e => e.feat.v3S >= 4 && e.feat.pumpPct >= 5 && e.feat.cfgSetupVer === 1));
  assert(A.cards.length > 0 && A.cards.every(c => !c.trig.setup && !c.trig.afterSetup && !c.tags.includes('#KURULUM') && !c.tags.includes('#KURULUMSONRASI')), 'kartta kurulum izi yok');
  const txt = A.cards.map(c => formatCard(c, lo, { now: c.t }).text).join('\n');
  assert(!/Kurulum/.test(txt), 'kart metninde kurulum yok');
  ok(`kart yolu kaldırıldı (setupCard/takeSetup/commitExtra/setupCards yok); v3B kaydı sürüyor (${rec.length} pompa), ${A.cards.length} kartta kurulum izi yok`);
}

// ── kart anı v3 bilgi satırı + v3S: (a) satır var, ck.score aynı (b) tepe kaydıyla aynı mumda eşit (c) look-ahead yok ──
{
  const lo = { ...cfg.info, rsiMin: 55, rsiMin2: 60, minTFs: 1, levelRequired: false, moveAlertPct: 0.1, cardSound: false };
  const { v3Features } = require(`${REPO}/src/peakFeatures`); const { setupScore } = require(`${REPO}/src/setupScore`);
  const A = run({ s: lo, inject: () => SC4 });
  const withV3 = A.cards.filter(c => c.v3 && c.v3.v3S != null);
  assert(withV3.length > 0 && withV3.length === A.cards.length, 'her kartta v3: ' + withV3.length + '/' + A.cards.length);
  // (a) satır var; kontrol listesi puanı, derece ve metnin geri kalanı v3 satırı olmadan aynı
  const c = A.cards.find(x => x.snap.check) || assert.fail('kontrol listeli kart yok');
  const txt = formatCard(c, lo, { now: c.t }).details, none = formatCard({ ...c, v3: null }, lo, { now: c.t }).details;   // Kontrol listesi Detay'da
  const m = txt.match(/^v3 S (\d)\/5: .*$/m); assert(m, 'v3 satırı yok: ' + txt.slice(-300));
  assert(/1dk RSI ≥85 (✅|▫️|—) · 15dk BB %B&gt;1 (✅|▫️|—) · 5dk Stoch aşağı (✅|▫️|—) · 3dk hacim ≥3 kat (✅|▫️|—) · short likidasyon (✅|▫️|—)$/.test(m[0]), m[0]);
  assert.strictEqual(Number(m[1]), c.v3.v3S); assert(!/^v3 S/m.test(none), 'v3 yokken satır yok');
  assert.strictEqual(txt.replace('\n' + m[0], ''), none, 'v3 satırı dışında metin birebir aynı');
  assert(new RegExp(`Kontrol listesi ${c.snap.check.score}/${c.snap.check.total}`).test(txt), 'ck.score metinde aynı');
  assert.strictEqual(c.snap.check.total, 9);
  // (b) aynı mumda tepe kaydı (inject yok: gerçek alanlar) ile kart v3'ü eşit: kart anı hesabı = tepe kaydı hesabı
  const B = run({ s: lo, inject: () => ({}) });
  const evBy = new Map(B.ev.map(e => [e.t, e]));
  const same = B.cards.filter(x => evBy.has(x.t));
  assert(same.length > 0, 'tepe kaydı ile aynı mumda kart var');
  for (const x of same) {
    const e = evBy.get(x.t); const ref = setupScore({ rsi_1m: e.feat.rsi_1m, bbB_15m: e.feat.bbB_15m, stochCross: e.feat.stochCross, stochK: e.feat.stochK, volx_3m: e.feat.volx_3m, liqShortPct15: e.feat.liqShortPct15 });
    assert.deepStrictEqual(x.v3, ref, 'kart v3 = tepe kaydı v3 (' + x.t + ')');
    assert.strictEqual(x.v3.v3S, e.feat.v3S, 'tepeler.csv v3S ile eşit');
  }
  // liq yok → v3_liq null, S mevcut bayraklarla
  assert(B.cards.every(x => x.v3.v3_liq === null), 'ctx.liq yok → likidasyon bayrağı null');
  assert(/short likidasyon —$/m.test(formatCard(B.cards[0], lo, { now: B.cards[0].t }).details), '— gösterilir');
  ok(`v3 bilgi satırı: ${A.cards.length} kartta var, ck.score/metin aynı; ${same.length} kartta tepe kaydıyla v3 aynı; liq yoksa —`);
  // (c) look-ahead yok: kartın v3'ü, kart mumundan SONRAKİ mumlar değişince aynı kalır
  const cut = A.cards[2], idx = Math.round((cut.t - t0) / MIN);   // kart t = son kapanmış mumun açılışı + 1 dk → indeks idx'ten itibaren mumlar kesimden SONRA
  const alt = run({ s: lo, inject: () => SC4 });
  const base = A.cards.map(x => x.v3);
  const C = run({ s: lo, inject: () => SC4, tailMut: idx });
  const cc = C.cards.find(x => x.t === cut.t);
  assert(cc && JSON.stringify(cc.v3) === JSON.stringify(cut.v3), 'sonraki mumlar değişince v3 aynı');
  assert(idx < hist.length + pathV.length, 'kesim dizi içinde');
  const later = A.cards.filter(x => x.t > cut.t);
  assert(later.length > 0 && later.some(x => { const y = C.cards.find(z => z.t === x.t); return !y || y.price !== x.price || JSON.stringify(y.v3) !== JSON.stringify(x.v3); }), 'değişiklik etkili: kesimden sonraki kartlardan biri farklı');
  assert.deepStrictEqual(alt.cards.map(x => x.v3), base, 'deterministik');
  ok('v3 look-ahead yok: kart mumundan sonrası değişince kartın v3\'ü aynı');
}

// ── v3Next saf: girdi değişmez; kayıttaki eski davranış (yeni pompa ≥ 60 dk, ilk S≥4 + pompa≥5) ──
{
  const e = (t, S, pump) => ({ t, feat: { pumpPct: pump } }), sc = S => ({ v3S: S });
  let p = null, r;
  r = v3Next(p, e(0, 4, 4), sc(4)); assert.strictEqual(r.b, 0, 'pompa<5'); p = r.p;
  const frozen = JSON.stringify(p);
  r = v3Next(p, e(10 * MIN, 4, 6), sc(4)); assert.strictEqual(r.b, 1); assert.strictEqual(JSON.stringify(p), frozen, 'girdi değişmedi'); p = r.p;
  r = v3Next(p, e(69 * MIN, 5, 9), sc(5)); assert.strictEqual(r.b, 0, 'aynı pompa (< 60 dk)'); p = r.p;
  r = v3Next(p, e(129 * MIN, 5, 9), sc(5)); assert.strictEqual(r.b, 1, 'yeni pompa (= 60 dk)'); assert.strictEqual(r.p.start, 129 * MIN);
  r = v3Next(null, e(0, null, 9), sc(null)); assert.strictEqual(r.b, 0, 'S yok');
  ok('v3Next: saf, pompa sınırı 60 dk, pompa ≥ %5, S ≥ 4');
}

// ── kayıt: eski cards tablosuna 3 ADD COLUMN (sonda), yazma/okuma, kartlar.csv son 3 kolon; ayar: eski dosyadaki setupCards yok sayılır ──
{
  const fs = require('fs'); const SP = require('./_tmp');
  const f = `${SP}/setup-cards.db`; for (const x of [f, f + '-wal', f + '-shm']) { try { fs.unlinkSync(x); } catch { /* yok */ } }
  const Database = require('better-sqlite3'); const old = new Database(f);
  old.exec(`CREATE TABLE cards (id TEXT PRIMARY KEY, kind TEXT NOT NULL, symbol TEXT NOT NULL, t INTEGER NOT NULL, seq INTEGER, price REAL NOT NULL, data TEXT,
    low5 REAL, high5 REAL, close5 REAL, low15 REAL, high15 REAL, close15 REAL, low30 REAL, high30 REAL, close30 REAL, low60 REAL, high60 REAL, close60 REAL, low240 REAL, high240 REAL, close240 REAL,
    done INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0)`);
  old.prepare("INSERT INTO cards (id, kind, symbol, t, seq, price, data) VALUES ('OLD', 'card', 'OUSDT', 1, 1, 1, '{}')").run(); old.close();
  const { createCardStore } = require(`${REPO}/src/cardStore`);
  const st = createCardStore({ file: f, logger: { log() {}, error: x => { throw new Error(x); } } });
  const db = new Database(f, { readonly: true }); const names = db.prepare('PRAGMA table_info(cards)').all().map(c => c.name); db.close();
  assert.deepStrictEqual(names.slice(-4), ['setup', 'setupS', 'setupPump', 'v3S'], 'ADD COLUMN sonda: ' + names.join(','));
  assert.deepStrictEqual(names.slice(0, 7), ['id', 'kind', 'symbol', 't', 'seq', 'price', 'data'], 'mevcut kolon sırası aynı');
  st.add({ id: 'NEW', kind: 'card', symbol: 'NUSDT', t: 2, seq: 1, price: 1, data: { grade: 2 }, setup: 1, setupS: 4, setupPump: 6.31 });
  st.add({ id: 'N0', kind: 'card', symbol: 'NUSDT', t: 3, seq: 2, price: 1, data: { grade: 1 }, setup: 0, setupS: null, setupPump: null, v3S: 3 });
  const rows = st.since(0).map(require(`${REPO}/src/cardStore`).rowToStat);
  const by = id => rows.find(r => r.symbol === id.sym && r.t === id.t);
  assert.deepStrictEqual([by({ sym: 'NUSDT', t: 2 }).setup, by({ sym: 'NUSDT', t: 2 }).setupS, by({ sym: 'NUSDT', t: 2 }).setupPump], [1, 4, 6.31]);
  assert.strictEqual(by({ sym: 'NUSDT', t: 3 }).setup, 0); assert.strictEqual(by({ sym: 'NUSDT', t: 3 }).v3S, 3); assert.strictEqual(by({ sym: 'OUSDT', t: 1 }).v3S, null, 'eski satır v3S boş'); assert.strictEqual(by({ sym: 'OUSDT', t: 1 }).setup, null, 'eski satır boş');
  const { cardRow, cardColsOf, SETUP_COLS, V3_COLS, colsOf } = require(`${REPO}/src/exportData`);
  const cr = rows.map(r => cardRow(r)); const colsFull = cardColsOf(cr);
  assert.strictEqual(colsFull[colsFull.length - 1], 'seriesLevel', '03.12.2026: EN SON kolon seriesLevel'); const cols = colsFull.slice(0, -1);
  // 01.12.2026: derece v3 8 kolonu en sona eklendi; kurulum + v3S kolonları ve derece 16 kolonu sırası aynı (önlerinde)
  const G3C = ['g_rsiShort', 'g_emaBand', 'g_vwap', 'gradeV2', 'cfgGradeRsiShort', 'cfgGradeEmaMin', 'cfgGradeEmaMax', 'cfgGradeVwapSigma'];
  assert.deepStrictEqual(cols.slice(-8), G3C, 'derece v3 kolonları en sonda');
  assert.deepStrictEqual(cols.slice(-12, -9), SETUP_COLS); assert.deepStrictEqual(cols.slice(-9, -8), V3_COLS); assert.strictEqual(cols.indexOf('gradeVer'), cols.length - 13, 'derece kolonları hemen önce');
  assert(!colsOf([{ a: 1 }]).includes('setup'), 'akis.csv (colsOf) kurulum kolonu almaz');
  st.close();
  const { createSettings } = require(`${REPO}/src/infoSettings`);
  const sf = `${SP}/setup-settings.json`;
  fs.writeFileSync(sf, JSON.stringify({ values: { rsiMin: 90, setupCards: true } }));   // 15.12.2026 öncesi dosya: kaldırılan anahtar yok sayılır
  const se = createSettings({ file: sf }); se.load(); assert.strictEqual(se.get().setupCards, undefined, 'kaldırılan setupCards anahtarı yok sayılır'); assert.strictEqual(se.get().rsiMin, 90);
  ok('kayıt: eski tabloya setup/setupS/setupPump sonda eklendi, yazılıp okunuyor, kartlar.csv son 3 kolon (eski satırlar için kalır); eski ayar dosyasındaki setupCards yok sayılır');
}
console.log('\n' + R.join('\n'));
