'use strict';
// cards.db data kodlaması: events / dips / stouches `data` = [ksId, v1, …], alan adları `keysets` tablosunda bir kez.
// (a) eski + yeni biçim karışık tabloda okuma aynı · (b) açılışta eski biçim dönüştürülür ve dosya küçülür, CSV bayt bayt aynı
// (c) /data dolu (statfs taklidi): riskli yol, yer yoksa atlama; purge sonrası VACUUM hatası → VACUUM INTO + takas
// (d) haftalık: silme başarısız → lastSlot ilerler, purgeCutoff yazılır, ≥10 dk sonra yeniden silinir
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert'); const fs = require('fs'); const crypto = require('crypto');
const Database = require('better-sqlite3');
const CS = require(`${REPO}/src/cardStore`);
const { createCardStore, rowToEvent, rowToDip, rowToSTouch, TOUCH_SNAPS } = CS;
const W = require(`${REPO}/src/weeklyReport`);
const cfg = require(`${REPO}/src/config`);
const { flatDrop, dropCols, csvLine } = require(`${REPO}/src/eventLog`);
const { flatDip, dipCols } = require(`${REPO}/src/dipLog`);
const { stouchRow, STOUCH_COLS } = require(`${REPO}/src/supportTouch`);
const { fill } = require('./golden-weekly-data');
const unzip = require('./unzip');
const R = []; const ok = x => R.push('✅ ' + x);
const MIN = 60_000, H = 3_600_000, D = 86_400_000;
const dir = require('./_tmp') + '/keysets-tmp'; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
const tmpDir = dir + '/tmp'; fs.mkdirSync(tmpDir);
const quiet = (errs = [], logs = []) => ({ log: x => logs.push(x), warn: x => logs.push(x), error: x => errs.push(x) });
const BIG = { bavail: 1e12, bsize: 1 };

// Eski kodun yazdığı data (JSON nesne): eski cardStore ile aynı hesap
const STOUCH_FIXED = ['id', 'symbol', 't', 'name', 'kind', 'value', 'lvTouches', 'card', 'dip', 'rally', 'rallyMin', 'brokeMin', 'aboveMin', 'held', 'up', 'dn', 'c60', 'wick0'];
const legacyData = {
  events: e => JSON.stringify(e.feat ?? {}),
  dips: e => JSON.stringify(e.feat ?? {}),
  stouches: e => {
    const rest = { ...e }; for (const k of STOUCH_FIXED) delete rest[k];
    for (const w of TOUCH_SNAPS) for (const k of ['up', 'dn', 'c']) delete rest[`${k}${w}`];
    return JSON.stringify(rest);
  },
};
/** Yazılan satırın data'sını eski biçime çevirir (eski kodla yazılmış veritabanı taklidi) */
function legacyWrap(st, file) {
  const raw = new Database(file);
  const upd = Object.fromEntries(Object.keys(legacyData).map(t => [t, raw.prepare(`UPDATE ${t} SET data = ? WHERE id = ?`)]));
  const w = Object.create(st);
  w.addEvent = e => { st.addEvent(e); upd.events.run(legacyData.events(e), e.id); };
  w.addDip = e => { st.addDip(e); upd.dips.run(legacyData.dips(e), e.id); };
  w.addSTouch = e => { st.addSTouch(e); upd.stouches.run(legacyData.stouches(e), e.id); };
  w.closeRaw = () => raw.close();
  return w;
}
const legacyRows = file => { const d = new Database(file, { readonly: true }); try { return ['events', 'dips', 'stouches'].map(t => d.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE substr(data,1,1) = '{'`).get().n); } finally { d.close(); } };
const sizeOf = f => fs.statSync(f).size + (fs.existsSync(f + '-wal') ? fs.statSync(f + '-wal').size : 0);
const sha = x => crypto.createHash('sha256').update(x).digest('hex').slice(0, 16);

// Gerçekçi destek teması: destekler.csv'deki tüm gösterge kolonları dolu (canlı satır ~4 KB)
function synthSTouch(i, t, rnd) {
  const e = { id: 'S' + i, symbol: 'S' + (i % 97) + 'USDT', t, name: ['Fib 0.618', '1h dip', 'Günlük VWAP −1σ'][i % 3], kind: 'fib', value: +(1 + rnd()).toFixed(4), lvTouches: Math.floor(rnd() * 9),
    card: rnd() < 0.2, dip: rnd() < 0.5, rally: +(rnd() * 3).toFixed(3), rallyMin: Math.floor(rnd() * 30), brokeMin: rnd() < 0.3 ? Math.floor(rnd() * 60) : null, aboveMin: Math.floor(rnd() * 10),
    held: rnd() < 0.5, up: +rnd().toFixed(3), dn: -(+rnd().toFixed(3)), c60: +(rnd() - 0.5).toFixed(3), wick0: +rnd().toFixed(3) };
  for (const w of TOUCH_SNAPS) { e[`up${w}`] = +rnd().toFixed(3); e[`dn${w}`] = -(+rnd().toFixed(3)); e[`c${w}`] = +(rnd() - 0.5).toFixed(3); }
  for (const c of STOUCH_COLS) {
    if (c in e || c === 'time') continue;
    e[c] = /^(macd_|ms_|tkCloud_|session|bos_)/.test(c) ? ['down', 'up', 'zayıf', 'HH-HL'][Math.floor(rnd() * 4)] : +(rnd() * 200 - 50).toFixed(3);
  }
  return e;
}
const rng = seed => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };

(async () => {
// ── (a) Karışık tablo: eski ve yeni biçim satır aynı nesneyi verir ──
{
  const f = dir + '/mixed.db';
  const st = createCardStore({ file: f, logger: quiet(), statfs: () => BIG, tmpDir });
  const lw = legacyWrap(st, f);
  const feat = { rsi3: 90, rsi15: 85.5, pkLv: 'Günlük VWAP +2σ', pkNear: ['a', 'b'], nested: { x: 1, y: [1, 2] }, flag: true, z: null, txt: 'a,"b"\nc', hits: 2, rsiOk: true };
  const out = { 60: { low: -3.1, high: 0.2, close: -2 } };
  const ev = id => ({ id, symbol: 'BUSDT', t: 1e12, price: 2, dropT: 1e12 + 5 * MIN, dropMin: 5, card: true, cardGrade: 2, feat, out });
  st.addEvent(ev('NEW')); lw.addEvent(ev('OLDX'));
  const dp = id => ({ id, symbol: 'DUSDT', t: 1e12, price: 1, bounceT: null, bounceMin: 3, card: false, cardGrade: null, outcome: 'döndü', feat, out });
  st.addDip(dp('NEW')); lw.addDip(dp('OLDX'));
  const sr = synthSTouch(1, 1e12, rng(3)); delete sr.id;
  st.addSTouch({ ...sr, id: 'NEW' }); lw.addSTouch({ ...sr, id: 'OLDX' });
  lw.closeRaw();
  assert.deepStrictEqual(legacyRows(f), [1, 1, 1], 'her tabloda bir eski biçim satır');
  const raw = new Database(f, { readonly: true });
  const newData = raw.prepare("SELECT data FROM events WHERE id = 'NEW'").get().data;
  assert(newData.startsWith('[') && !newData.includes('pkLv'), 'yeni satırda alan adı yok: ' + newData.slice(0, 80));
  assert.strictEqual(raw.prepare('SELECT COUNT(*) AS n FROM keysets').get().n, 2, 'events ve dips aynı alan kümesi: tek keyset (tablolar arası paylaşılır) + stouches');
  raw.close();
  const evs = st.eventsSince(0); const byId = id => evs.find(e => e.id === id);
  const strip = e => { const { id, t, ...x } = e; return x; };
  assert.deepStrictEqual(strip(byId('NEW')), strip(byId('OLDX')), 'events: aynı nesne');
  assert.deepStrictEqual(byId('NEW').feat, { ...feat, outcome: 'düştü' });
  assert.deepStrictEqual(Object.keys(byId('NEW').feat), Object.keys(byId('OLDX').feat), 'alan sırası aynı');
  const each = []; await st.forEachEvent({}, e => each.push(e)); assert.deepStrictEqual(strip(each[0]), strip(each[1]), 'forEachEvent');
  const rec = st.recentEvents(10); assert.deepStrictEqual(strip(rec[0]), strip(rec[1]), 'recentEvents');
  const ds = []; await st.forEachDip({}, e => ds.push(e)); assert.deepStrictEqual(strip(ds[0]), strip(ds[1]), 'dips: aynı nesne');
  const ss = []; await st.forEachSTouch({}, e => ss.push(e)); assert.deepStrictEqual(strip(ss[0]), strip(ss[1]), 'stouches: aynı nesne');
  assert.deepStrictEqual(Object.keys(ss[0]), Object.keys(ss[1]), 'stouches alan sırası aynı');
  assert.strictEqual(csvLine(stouchRow(ss[0]), STOUCH_COLS).replace(/^NEW/, ''), csvLine(stouchRow(ss[1]), STOUCH_COLS).replace(/^OLDX/, ''), 'destekler.csv satırı aynı');
  assert.strictEqual(csvLine(flatDrop(each[0]), dropCols()).replace(/^NEW/, ''), csvLine(flatDrop(each[1]), dropCols()).replace(/^OLDX/, ''), 'tepeler.csv satırı aynı');
  assert.strictEqual(csvLine(flatDip(ds[0]), dipCols()).replace(/^NEW/, ''), csvLine(flatDip(ds[1]), dipCols()).replace(/^OLDX/, ''), 'dipler.csv satırı aynı');
  // undefined değer: null yazılır, null okunur; CSV hücresi (boş) eski biçimle (alan yok) aynı
  st.addEvent({ ...ev('U1'), feat: { a: 1, b: undefined, c: 2 } });
  const u = st.eventsSince(0).find(e => e.id === 'U1');
  assert.deepStrictEqual(u.feat, { a: 1, b: null, c: 2, outcome: 'düştü' }, 'undefined → null');
  // dışa aktarılan rowTo*: imza aynı; ikinci parametre yoksa eski biçim okunur, Array.map indeks verse de kırılmaz
  const r2 = new Database(f, { readonly: true });
  const oldRow = r2.prepare("SELECT * FROM events WHERE id = 'OLDX'").get(), newRow = r2.prepare("SELECT * FROM events WHERE id = 'NEW'").get();
  const sNew = r2.prepare("SELECT * FROM stouches WHERE id = 'NEW'").get(), dNew = r2.prepare("SELECT * FROM dips WHERE id = 'NEW'").get();
  r2.close();
  assert.deepStrictEqual(strip([oldRow].map(rowToEvent)[0]), strip(byId('OLDX')), 'rowToEvent(r) eski satır');
  const rk = new Database(f, { readonly: true }); const ks = CS.createKeysets(() => rk);
  assert.deepStrictEqual(strip(rowToEvent(newRow, s => ks.decode(s))), strip(byId('NEW')), 'rowToEvent(r, dec) yeni satır');
  assert.deepStrictEqual(rowToEvent(newRow).feat, { outcome: 'düştü' }, 'çözümleyicisiz dizi biçimi: boş nesne (çökme yok)');
  assert.strictEqual(rowToSTouch(sNew, s => ks.decode(s)).rsi15, ss[0].rsi15); assert.deepStrictEqual(rowToDip(dNew, s => ks.decode(s)).feat, ds[0].feat); rk.close();
  // ayrı bağlantı (rapor alt süreci / dışa aktarma: recover:false): sonradan eklenen keyset'i de okur (önbellek eksiği → tablo)
  const side = createCardStore({ file: f, recover: false, logger: quiet() });
  assert.strictEqual(side.eventsSince(0).length, 3);
  st.addEvent({ ...ev('LATE'), feat: { yeniAlan: 7, digeri: 'x' } });
  assert.deepStrictEqual(side.eventsSince(0).find(e => e.id === 'LATE').feat, { yeniAlan: 7, digeri: 'x', outcome: 'düştü' }, 'yan bağlantı yeni keyset');
  side.close();
  // aynı alan kümesi tekrar keyset eklemez
  const r3 = new Database(f, { readonly: true }); const nk = r3.prepare('SELECT COUNT(*) AS n FROM keysets').get().n; r3.close();
  for (let i = 0; i < 50; i++) st.addEvent({ ...ev('R' + i), feat: { ...feat, rsi3: i } });
  const r4 = new Database(f, { readonly: true }); assert.strictEqual(r4.prepare('SELECT COUNT(*) AS n FROM keysets').get().n, nk, '50 satır, yeni keyset yok'); r4.close();
  st.close();
  ok('Karışık tablo: eski (JSON nesne) ve yeni ([ksId, …]) satırlar events/dips/stouches\'ta aynı nesne, aynı alan sırası ve aynı CSV satırı; undefined → null; rowTo* imzası korunur (map indeksiyle de); yan bağlantı (recover:false) sonradan eklenen keyset\'i okur; aynı alan kümesi yeni keyset açmaz');
}

// ── (b1) Eski biçim golden veritabanı: açılışta dönüştürülür, haftalık CSV/MD golden ile bayt bayt aynı ──
{
  const f = dir + '/golden-legacy.db';
  const gnow = Date.UTC(2026, 10, 30, 0, 2);
  const st0 = createCardStore({ file: f, logger: quiet(), recover: false });
  const lw = legacyWrap(st0, f); fill(lw, gnow); lw.closeRaw(); st0.close();
  const leg = legacyRows(f); assert(leg[0] > 600 && leg[1] === 140 && leg[2] === 140, 'eski biçim: ' + leg);
  const expected = JSON.parse(fs.readFileSync(__dirname + '/golden-weekly-hashes.json', 'utf8'));
  const build = async st => {
    const g = await W.buildWeekly(st, { now: gnow, s: cfg.info, E: cfg.events }); const o = {};
    for (const fl of g.files) for (const [k, v] of Object.entries(unzip(fl.buf))) o[`w/${fl.name}/${k}`] = sha(v) + ':' + v.length;
    g.cleanup(); return o;
  };
  const ro = createCardStore({ file: f, logger: quiet(), recover: false }); const legacyOut = await build(ro); ro.close();
  for (const k of Object.keys(legacyOut)) assert.strictEqual(legacyOut[k], expected[k], 'eski biçim: bayt farkı ' + k);
  assert.deepStrictEqual(legacyRows(f), leg, 'recover:false dönüştürmez');
  // recover açılışı yarım kart takiplerini de kapatır (kartlar.csv / MD değişir; dönüşümle ilgisiz): aynısını elle uygula, referans al
  { const d = new Database(f); d.prepare('UPDATE cards SET done = 1, partial = CASE WHEN close60 IS NULL THEN 1 ELSE 0 END WHERE done = 0').run(); d.close(); }
  const ro2 = createCardStore({ file: f, logger: quiet(), recover: false }); const pre = await build(ro2); ro2.close();
  const logs = [], errs = [];
  const st = createCardStore({ file: f, logger: quiet(errs, logs), statfs: () => BIG, tmpDir });
  assert.deepStrictEqual(errs, [], 'hata yok: ' + errs.join(' | '));
  assert.deepStrictEqual(legacyRows(f), [0, 0, 0], 'açılışta dönüştürüldü');
  assert(logs.some(x => /küçültme \(eski biçim satırlar\).*satır yeni biçime çevrildi/.test(x)), logs.join(' | '));
  const conv = await build(st);
  assert.deepStrictEqual(conv, pre, 'dönüşüm öncesi ve sonrası tüm zip girdileri aynı');
  for (const k of Object.keys(conv).filter(k => /tepeler|dipler|destekler|temaslar|yollar/.test(k))) assert.strictEqual(conv[k], expected[k], 'golden: bayt farkı ' + k);
  assert.deepStrictEqual(fs.readdirSync(tmpDir), [], 'geçici kopya silindi'); assert(!fs.existsSync(f + '.new'));
  st.close();
  ok('Golden veri eski biçimle yazıldı → açılışta (recover) dönüştürüldü; haftalık zip girdilerinin hepsi dönüşümden önce ve sonra bayt bayt aynı; tepeler/dipler/destekler/temaslar/yollar golden-weekly-hashes ile aynı; recover:false dönüştürmez; geçici kopya silinir');
}

// ── (b2) 10.000 sentetik destek teması: satır başı bayt ve dosya boyutu (eski → yeni) ──
let sizeReport = '';
{
  const N = 10000, f = dir + '/size.db', rnd = rng(11), now = Date.UTC(2026, 11, 1);
  const st0 = createCardStore({ file: f, logger: quiet(), recover: false });
  const lw = legacyWrap(st0, f);
  for (let i = 0; i < N; i++) lw.addSTouch(synthSTouch(i, now - 3 * D + i * 20e3, rnd));
  lw.closeRaw(); st0.close();
  const avg = file => { const d = new Database(file, { readonly: true }); try { return d.prepare('SELECT AVG(length(CAST(data AS BLOB))) AS a FROM stouches').get().a; } finally { d.close(); } };
  { const d = new Database(f); d.pragma('wal_checkpoint(TRUNCATE)'); d.close(); }
  const oldAvg = avg(f), oldSize = sizeOf(f);
  let before = null; { const ro = createCardStore({ file: f, recover: false, logger: quiet() }); before = []; await ro.forEachSTouch({}, r => { before.push(csvLine(stouchRow(r), STOUCH_COLS)); }); ro.close(); }
  const t0 = Date.now();
  const st = createCardStore({ file: f, logger: quiet(), statfs: () => BIG, tmpDir });
  const ms = Date.now() - t0;
  const newAvg = avg(f), newSize = sizeOf(f);
  const after = []; await st.forEachSTouch({}, r => { after.push(csvLine(stouchRow(r), STOUCH_COLS)); });
  assert.strictEqual(after.length, N); assert.deepStrictEqual(after, before, 'destekler.csv satırları aynı');
  assert(newAvg < oldAvg * 0.5 && newSize < oldSize * 0.6, `küçülme: ${oldAvg}→${newAvg} B, ${oldSize}→${newSize}`);
  // dönüşmüş veritabanında yeniden açılış: eski satır yok, boş sayfa yok → küçültme yok
  st.close();
  const logs2 = []; const t1 = Date.now(); const st2 = createCardStore({ file: f, logger: quiet([], logs2), statfs: () => BIG, tmpDir }); const ms2 = Date.now() - t1;
  assert(!logs2.some(x => x.includes('küçültme')), 'ikinci açılışta küçültme yok'); st2.close();
  sizeReport = `${N} stouches: satır başı data ${oldAvg.toFixed(0)} B → ${newAvg.toFixed(0)} B; dosya ${(oldSize / 1048576).toFixed(2)} MB → ${(newSize / 1048576).toFixed(2)} MB; dönüştürme+küçültme ${ms} ms; dönüşmüş DB açılış denetimi ${ms2} ms`;
  console.log(sizeReport);
  ok(`Ölçüm (sentetik, ${STOUCH_COLS.length} kolonluk destek teması): ${sizeReport}; CSV satırları aynı`);
}

// ── (b3) Boş sayfa > 50 MB (eski satır yok) → küçültme ──
{
  const f = dir + '/free.db', now = Date.UTC(2026, 11, 1);
  const st0 = createCardStore({ file: f, logger: quiet(), recover: false });
  for (let i = 0; i < 1000; i++) st0.addSTouch(synthSTouch(i, now + i * 1000, rng(5)));
  st0.close();
  { const d = new Database(f); const ins = d.prepare('INSERT INTO paths (id, symbol, t, entry, n, data) VALUES (?, ?, ?, ?, ?, ?)'); const blob = Buffer.alloc(10_000, 7);
    d.transaction(() => { for (let i = 0; i < 7000; i++) ins.run('P' + i, 'A', 1, 1, 1, blob); })();
    d.prepare('DELETE FROM paths').run(); d.pragma('wal_checkpoint(TRUNCATE)'); d.close(); }
  const d0 = new Database(f, { readonly: true }); const free0 = d0.pragma('freelist_count', { simple: true }) * d0.pragma('page_size', { simple: true }); d0.close();
  assert(free0 > 50 * 1048576, 'boş sayfa ' + free0);
  const s0 = sizeOf(f), logs = [];
  const st = createCardStore({ file: f, logger: quiet([], logs), statfs: () => BIG, tmpDir });
  const s1 = sizeOf(f);
  assert(logs.some(x => /küçültme \(boş sayfa/.test(x)) && s1 < s0 / 3, `boş sayfa küçültmesi: ${s0}→${s1} ${logs.join(' | ')}`);
  assert.strictEqual(await st.forEachSTouch({}, () => {}), 1000);
  st.close();
  ok(`Boş sayfa: ${(free0 / 1048576).toFixed(1)} MB boş sayfalı (eski satırsız) veritabanı açılışta küçültüldü (${(s0 / 1048576).toFixed(1)} → ${(s1 / 1048576).toFixed(1)} MB); satırlar okunur. Eşik altı (dönüşmüş DB yeniden açılış) dokunulmaz`);
}

// ── (c) /data dolu: riskli yol; geçici klasörde yer yok → atla; takas için hiç yer yok → kaynakla devam; VACUUM hatası → VACUUM INTO + takas ──
{
  const mk = (name, n) => {
    const f = dir + '/' + name + '.db', rnd = rng(n);
    const st0 = createCardStore({ file: f, logger: quiet(), recover: false }); const lw = legacyWrap(st0, f);
    for (let i = 0; i < n; i++) lw.addSTouch(synthSTouch(i, Date.UTC(2026, 11, 1) + i * 1000, rnd));
    lw.closeRaw(); st0.close(); return f;
  };
  const dataStat = f => p => (p === tmpDir ? BIG : { bavail: f(), bsize: 1 });
  // riskli yol: /data'da kopya ×1,1 kadar yer yok ama kaynak silinince sığar
  {
    const f = mk('risky', 2000); const s0 = sizeOf(f); const errs = [], logs = [];
    const st = createCardStore({ file: f, logger: quiet(errs, logs), statfs: dataStat(() => 1000), tmpDir });
    assert(errs.some(x => x.includes('RİSKLİ takas')), 'riskli yol logda açık: ' + errs.join(' | '));
    assert(logs.some(x => x.includes('(riskli yol)')));
    assert.deepStrictEqual(legacyRows(f), [0, 0, 0]); assert(sizeOf(f) < s0, 'küçüldü');
    assert.strictEqual(await st.forEachSTouch({}, () => {}), 2000);
    st.addSTouch(synthSTouch(99999, 1, rng(1))); assert.strictEqual(await st.forEachSTouch({}, () => {}), 2001, 'takastan sonra yazma çalışır');
    assert.deepStrictEqual(fs.readdirSync(tmpDir), []); st.close();
  }
  // geçici klasörde yer yok → atlanır, loglanır, dosyaya dokunulmaz
  {
    const f = mk('notmp', 300); const s0 = sizeOf(f); const errs = [];
    const st = createCardStore({ file: f, logger: quiet(errs), statfs: () => ({ bavail: 10, bsize: 1 }), tmpDir });
    assert(errs.some(x => /küçültme atlandı.*geçici klasörde yer yok/.test(x)), errs.join(' | '));
    assert.strictEqual(legacyRows(f)[2], 300, 'eski satırlar duruyor'); assert.strictEqual(await st.forEachSTouch({}, () => {}), 300, 'eski biçim okunur');
    assert(sizeOf(f) >= s0 * 0.9); st.close();
  }
  // /data'da kaynak silinse bile kopya sığmaz → takas yok, kaynakla devam
  {
    const f = mk('nodata', 300); const errs = [];
    const st = createCardStore({ file: f, logger: quiet(errs), statfs: p => (p === tmpDir ? BIG : { bavail: -1e9, bsize: 1 }), tmpDir });
    assert(errs.some(x => /küçültme yapılamadı.*yer yok.*eski dosyayla devam/.test(x)), errs.join(' | '));
    assert.strictEqual(legacyRows(f)[2], 300); assert.strictEqual(await st.forEachSTouch({}, () => {}), 300);
    assert.deepStrictEqual(fs.readdirSync(tmpDir), [], 'geçici kopya silindi'); st.close();
  }
  // purgeBefore: normal VACUUM hata verir (disk dolu) → VACUUM INTO + takas; store nesnesi aynı, st yeniden hazırlanır
  {
    const f = dir + '/pv.db', rnd = rng(9), t0 = Date.UTC(2026, 11, 1);
    const st0 = createCardStore({ file: f, logger: quiet(), recover: false }); for (let i = 0; i < 3000; i++) st0.addSTouch(synthSTouch(i, t0 + i * 1000, rnd)); st0.close();
    const errs = [], logs = []; let vac = 0;
    const st = createCardStore({ file: f, logger: quiet(errs, logs), statfs: () => BIG, tmpDir, vacuum: () => { vac++; throw new Error('database or disk is full'); } });
    st.addEvent({ id: 'EV', symbol: 'A', t: t0 + 2999 * 1000, price: 1, feat: { a: 1 }, out: {} });
    const s0 = sizeOf(f);
    const pr = st.purgeBefore(t0 + 2500 * 1000);
    assert.strictEqual(vac, 1); assert(pr && pr.stouches === 2500, 'silme sonucu döner: ' + JSON.stringify(pr));
    assert(errs.some(x => x.includes('vacuum: database or disk is full')), errs.join(' | '));
    assert(logs.some(x => x.includes('küçültme (silme sonrası)')), logs.join(' | '));
    assert(sizeOf(f) < s0 / 2, `küçüldü ${s0} → ${sizeOf(f)}`);
    assert.strictEqual(await st.forEachSTouch({}, () => {}), 500);
    st.addSTouch(synthSTouch(77777, t0, rnd)); st.addEvent({ id: 'EV2', symbol: 'A', t: t0 + 3000 * 1000, price: 1, feat: { a: 2, b: 'x' }, out: {} });
    assert.deepStrictEqual(st.eventsSince(0).map(e => [e.id, e.feat.a]), [['EV', 1], ['EV2', 2]], 'takastan sonra aynı store: yazma ve okuma');
    assert.strictEqual(await st.forEachSTouch({}, () => {}), 501);
    st.close();
    // DELETE hatası → purgeBefore null (önceden yutuluyordu)
    const d = new Database(f); d.exec("CREATE TRIGGER nodel BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'silinemez'); END"); d.close();
    const e2 = []; const st2 = createCardStore({ file: f, logger: quiet(e2), tmpDir, statfs: () => BIG });
    assert.strictEqual(st2.purgeBefore(t0 + 4000 * 1000), null, 'silme hatası null'); assert(e2.some(x => x.includes('silme: silinemez')));
    st2.close();
  }
  ok('/data dolu (statfs taklidi): kopya ×1,1 sığmazsa RİSKLİ takas (logda açık), veri tam, yazma sürer; geçici klasörde yer yoksa atlanır (eski biçim okunur); kaynak silinse de sığmıyorsa takas yok, kaynakla devam; purge sonrası VACUUM hatası → VACUUM INTO + takas, aynı store nesnesi okur/yazar; DELETE hatasında purgeBefore null');
}

// ── (d) Haftalık: silme başarısız → lastSlot ilerler, purgeCutoff yazılır, ≥10 dk sonra yeniden silinir ──
{
  const f = dir + '/wk.db';
  const st = createCardStore({ file: f, logger: quiet(), statfs: () => BIG, tmpDir });
  const slot = Date.UTC(2026, 9, 12, 0, 1), t = slot + 30_000;
  st.addEvent({ id: 'E1', symbol: 'A', t: t - 2 * D, price: 1, feat: { a: 1 }, out: {} });
  const sf = dir + '/wk-state.json'; fs.writeFileSync(sf, JSON.stringify({ lastSlot: slot - 7 * D }));
  let failPurge = true, purges = 0, sent = 0; const errs = [], logs = [];
  const job = W.createWeeklyJob({ store: st, file: sf, getSettings: () => cfg.info, E: cfg.events, logger: quiet(errs, logs),
    send: async () => { sent++; return true; }, purge: c => { purges++; return failPurge ? null : st.purgeBefore(c); } });
  assert.strictEqual(await job.tick(t), 'sent');
  const s1 = JSON.parse(fs.readFileSync(sf, 'utf8'));
  assert.strictEqual(s1.lastSlot, slot, 'lastSlot ilerledi (rapor tekrar gönderilmez)');
  assert(typeof s1.purgeCutoff === 'number' && s1.purgeCutoff === t - W.LAG_MS, 'purgeCutoff yazıldı: ' + JSON.stringify(s1));
  assert(errs.some(x => /gönderildi, SİLİNEMEDİ/.test(x)) && !logs.some(x => /veritabanından silindi/.test(x)), 'log: SİLİNEMEDİ');
  await job.tick(t + 5 * MIN); assert.strictEqual(purges, 1, '10 dk dolmadan yeniden denenmez');
  await job.tick(t + 11 * MIN); assert.strictEqual(purges, 2, '10 dk sonra yeniden denendi'); assert.strictEqual(JSON.parse(fs.readFileSync(sf, 'utf8')).purgeCutoff, s1.purgeCutoff, 'hâlâ başarısız: alan kalır');
  failPurge = false;
  await job.tick(t + 15 * MIN); assert.strictEqual(purges, 2, 'son denemeden 10 dk geçmedi');
  await job.tick(t + 22 * MIN); assert.strictEqual(purges, 3);
  const s2 = JSON.parse(fs.readFileSync(sf, 'utf8'));
  assert(s2.purgeCutoff === undefined && s2.lastSlot === slot, 'başarıda alan silindi: ' + JSON.stringify(s2));
  assert.strictEqual(st.eventsSince(0).length, 0, 'kayıt silindi'); assert.strictEqual(sent, 1, 'rapor bir kez gönderildi');
  assert(logs.some(x => x.includes('bekleyen silme tamamlandı')));
  // purge istisnası da başarısız sayılır, bot durmaz; eski durum dosyası (alan yok) sorunsuz
  const sf2 = dir + '/wk-state2.json'; fs.writeFileSync(sf2, JSON.stringify({ lastSlot: slot - 7 * D }));
  const j2 = W.createWeeklyJob({ store: st, file: sf2, getSettings: () => cfg.info, E: cfg.events, logger: quiet(), send: async () => true, purge: () => { throw new Error('disk'); } });
  assert.strictEqual(await j2.tick(t), 'sent'); assert(JSON.parse(fs.readFileSync(sf2, 'utf8')).purgeCutoff > 0);
  // purge undefined döndüren (eski çağıranlar) başarılı sayılır
  const sf3 = dir + '/wk-state3.json'; fs.writeFileSync(sf3, JSON.stringify({ lastSlot: slot - 7 * D }));
  const j3 = W.createWeeklyJob({ store: st, file: sf3, getSettings: () => cfg.info, E: cfg.events, logger: quiet(), send: async () => true, purge: () => {} });
  assert.strictEqual(await j3.tick(t), 'sent'); assert.strictEqual(JSON.parse(fs.readFileSync(sf3, 'utf8')).purgeCutoff, undefined);
  st.close();
  ok('Haftalık: silme başarısız (null / istisna) → lastSlot ilerler, purgeCutoff yazılır, log "gönderildi, SİLİNEMEDİ"; 10 dk dolmadan denenmez, sonra yeniden denenir, başarıda alan silinir ve rapor bir kez gider');
}

console.log('\n' + R.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
