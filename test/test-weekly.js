'use strict';
// Haftalık rapor: Pazartesi 03:01 TSİ zamanı, MD + 3 CSV, gönderilemezse silme yok, gönderilince silme + VACUUM, ilk kurulumda bekleme
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert'); const fs = require('fs');
const W = require(`${REPO}/src/weeklyReport`);
const { createCardStore } = require(`${REPO}/src/cardStore`);
const cfg = require(`${REPO}/src/config`);
const R = []; const ok = x => R.push('✅ ' + x);
const H = 3_600_000, MIN = 60_000;

// ── 1) Zaman ──
assert.strictEqual(new Date(W.lastSlot(Date.UTC(2026, 9, 6, 10))).toISOString(), '2026-10-05T00:01:00.000Z');   // Salı → bu Pazartesi 03:01 TSİ
assert.strictEqual(new Date(W.lastSlot(Date.UTC(2026, 9, 5, 0, 0))).toISOString(), '2026-09-28T00:01:00.000Z');   // Pzt 03:00 → geçen hafta
assert.strictEqual(new Date(W.lastSlot(Date.UTC(2026, 9, 5, 0, 1))).toISOString(), '2026-10-05T00:01:00.000Z');   // Pzt 03:01 → bu
assert.strictEqual(W.weekLabel(Date.UTC(2026, 9, 4, 19)), '2026-H40');                                             // Pazar 22:00 TSİ → 40. hafta
ok('Zaman: son "Pazartesi 03:01 TSİ" doğru (03:00 → geçen hafta, 03:01 → bu hafta); Pazar akşamı 40. hafta');

// ── 2) Veritabanı + dosyalar ──
const dir = require('./_tmp') + '/weekly-tmp'; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
const st = createCardStore({ file: dir + '/cards.db', logger: { log() {}, error: x => { throw new Error(x); } } });
const now = Date.UTC(2026, 9, 5, 0, 2);      // Pazartesi 03:02 TSİ
const old = now - 2 * 24 * H, recent = now - 2 * H;           // biri kapsamda, biri son 5 saatte (sonraki haftaya kalır)
for (const [id, t] of [['C1', old], ['C2', recent]]) {
  st.add({ id, kind: 'card', symbol: 'AUSDT', t, seq: 1, price: 1, data: { grade: 3, hits: 2, rsi: { '3m': 91, '5m': 92, '15m': 88 }, level: { name: 'Fib 0.786', value: 1.01, dist: -0.3, zone: 'dip' } } });
}
// K17: filtre dışı kart (kapsamda, 60 dk sonra aşağı)
st.add({ id: 'C3', kind: 'card', symbol: 'CUSDT', t: old + MIN, seq: 1, price: 1, data: { grade: 2, hits: 2, snapOk: 0, snapFails: 'ayrışma|seviye', filterBypass: 1, bypassBy: 'sfp', rsi: { '3m': 91, '5m': 92, '15m': 88 }, } });
for (let k = 0; k < 61; k++) st.onCandle('CUSDT', { t: old + MIN + k * MIN, o: 1, h: 1.005, l: 0.98, c: 0.99 });   // 60 dk kapanış −%1
const feat = { rsi3: 90, rsi5: 91, rsi15: 85, rsi_1m: 93, rsi_3m: 90, rsi_5m: 91, rsi_15m: 85, rsi_1h: 80, rsi_4h: 70, pumpPct: 8, pumpMin: 70, pkLv: 'Günlük VWAP +2σ', pkLvDist: -0.12, vwD_sig: 2.1, vwW_sig: 1.3, vw90_pct: 2.4, trPct: -3.1, trMin: 18, trLv: '15dk EMA21', trEma: '15dk EMA21', fails: 'seviye', rsiOk: true, hits: 2 };
st.addEvent({ id: 'E1', symbol: 'BUSDT', t: old, price: 2, dropT: old + 5 * MIN, dropMin: 5, card: false, cardGrade: null, feat, out: { 60: { low: -3.1, high: 0.2, close: -2 }, 240: { low: -5, high: 0.2, close: -4 } } });
st.addEvent({ id: 'E2', symbol: 'BUSDT', t: recent, price: 2, dropT: recent + 5 * MIN, dropMin: 5, card: true, cardGrade: 2, feat, out: {} });
st.addTouch({ id: 'T1', symbol: 'AUSDT', t: old, name: 'Fib 0.786', kind: 'fib', value: 1, hits: 2, rsiOk: true, card: true, emaGap: 1, pb: 2, pbMin: 5, emaMin: 3, brokeMin: null, brokeAfterEma: false, held: false, up: 0.1, dn: -2, c60: -1, stop: '3dk EMA21', stopDepth: 0, falling: false });

const unzip = require('./unzip');
function st3() {   // her çağrıda küçük, taze bir DB (kart + tepe + temas)
  const f = dir + '/s3-' + (st3.n = (st3.n || 0) + 1) + '.db';
  const x = createCardStore({ file: f, logger: { log() {}, error: e => { throw new Error(e); } } });
  x.add({ id: 'C1', kind: 'card', symbol: 'AUSDT', t: old, seq: 1, price: 1, data: { grade: 3, hits: 2, rsi: { '3m': 91 } } });
  x.addEvent({ id: 'E1', symbol: 'BUSDT', t: old, price: 2, dropT: old + 5 * MIN, dropMin: 5, card: false, cardGrade: null, feat, out: {} });
  return x;
}

(async () => {
const w = await W.buildWeekly(st, { now, s: cfg.info, E: cfg.events });
assert.deepStrictEqual(w.counts, { cards: 2, touches: 1, drops: 1, peaks: 1 }, 'son 5 saat kapsam dışı');
assert.deepStrictEqual(w.files.map(f => f.name), ['veri-2026-H40.zip'], 'tek belge: yalnız zip');
const Z = unzip(w.files[0].buf);
assert.deepStrictEqual(Object.keys(Z).sort(), ['haftalik-2026-H40.md', 'kartlar.csv', 'temaslar.csv', 'tepeler.csv']);
assert.strictEqual(Z['haftalik-2026-H40.md'], w.md, 'zip içindeki MD = md alanı');
assert(w.md.includes('## Teyit adayları'), 'MD teyit bölümü');
assert(w.md.indexOf('## Kurulum tablosu (pompa başına ilk aday, giriş 1dk kapanış)') > w.md.indexOf('## Teyit adayları') && w.md.includes('Nasıl okunur'), 'MD kurulum tablosu teyitten sonra');
assert(w.md.includes('# Haftalık istatistik — 2026-H40') && w.md.includes('## Düşüşler (1)') && w.md.includes('**BUSDT**') && w.md.includes('tepki: Günlük VWAP +2σ') && w.md.includes('dip −%3.1 (18 dk) 15dk EMA21') && w.md.includes('kart ❌ eksik: seviye'));
assert(w.md.includes('## Kartlar (2)') && w.md.includes('**AUSDT** #1 derece 3'));
assert(!w.md.includes('Eski derece'), 'gradeOld olmayan eski kartlarda eski derece satırı yok');
{ // alanı olmayan eski kartlardan oluşan hafta: filtre dışı satırı çıkmaz
  const stO = createCardStore({ file: dir + '/oldcards.db', logger: { log() {}, error: x => { throw new Error(x); } } });
  stO.add({ id: 'O1', kind: 'card', symbol: 'AUSDT', t: old, seq: 1, price: 1, data: { grade: 3, hits: 2, rsi: { '3m': 91, '5m': 92, '15m': 88 } } });
  const wo = await W.buildWeekly(stO, { now, s: cfg.info, E: cfg.events });
  assert(wo.counts.cards === 1 && !wo.md.includes('Filtre dışı kart:'), 'snapOk alanı olmayan haftada filtre dışı satırı yok'); wo.cleanup(); stO.close();
}
const dcsv = Z['tepeler.csv'];
{
  const hd = dcsv.replace('\uFEFF', '').split('\n'); const hc = hd[0].trim().split(',');
  // 25.11.2026: sona breadth20, dumping, q24h eklendi — önceki kolonlar aynı sırada, yeni 3 kolon en sonda
  assert.deepStrictEqual(hc.slice(-3), ['breadth20', 'dumping', 'q24h'], 'tepeler.csv: son 3 kolon breadth20, dumping, q24h');
  const hp = hc.slice(0, -3);
  assert.deepStrictEqual(hp.slice(-8), ['atr2C15', 'v3S', 'v3_rsi1m', 'v3_bb15', 'v3_stoch5', 'v3_vol3', 'v3_liq', 'v3B'], 'tepeler.csv: atr2C15, sonra v3 kolonları sırayla'); assert.strictEqual(hp[hp.length - 9], 'dataVer');
  assert(hd[1].replace(/\r?\n$/, '').endsWith(',,,,,,,,,,'), 'eski satırda atr2C15, 7 v3 kolonu ve yeni 3 kolon boş');
  assert(w.md.includes('v3 kurulum puanı (tepeler.csv, atr2C15') && w.md.includes('v3B = 1: v3S ≥ 4'), 'MD v3 sütun açıklaması');
  assert(w.md.includes("tepe high'ından ölçülür, ilk eşik; contPct 0 olduğundan 'devam' = sonraki mumda herhangi bir yeni high, tepenin ayakta kaldığı anlamına gelmez"), 'MD outcome notu');
  assert(w.md.includes('atr2C15 (en sonda; 1: giriş kapanışından 15 dk içinde 2×ATR(5m)% kadar düştü'), 'MD atr2C15 açıklaması');
}
assert(dcsv.startsWith('\uFEFF') && dcsv.split('\n')[0].includes('rsi_4h') && dcsv.split('\n')[0].includes('pkLv') && dcsv.trim().split('\n').length === 2);
assert(Z['temaslar.csv'].split('\n')[0].trim().split(',').slice(-2).join() === 'pb0,belowMin', 'temaslar.csv başlığı: pb0,belowMin sonda');
{
  const L = Z['kartlar.csv'].trim().split('\n'), H = L[0].replace('\uFEFF', '').split(',');
  const { GRADE_COLS, BYPASS_COLS } = require('../src/exportData');
  assert.deepStrictEqual(H.slice(-4), ['setup', 'setupS', 'setupPump', 'v3S'], 'kartlar.csv: kurulum 3 kolonu + v3S en sonda');
  assert.deepStrictEqual(H.slice(-24, -20), BYPASS_COLS, 'kartlar.csv: yeni 4 kolon GRADE_COLS\'tan önce'); assert.deepStrictEqual(H.slice(-20, -4), GRADE_COLS);
  assert(L.length === 3, 'iki kart satırı');
  const pick = (line, k) => line.split(',')[H.indexOf(k)];
  const rowOf = sym => L.slice(1).find(l => l.includes(sym));
  assert.strictEqual(pick(rowOf('AUSDT'), 'filterBypass'), '', 'eski kartta boş'); assert.strictEqual(pick(rowOf('AUSDT'), 'bypassBy'), '');
  assert.strictEqual(pick(rowOf('CUSDT'), 'filterBypass'), '1'); assert.strictEqual(pick(rowOf('CUSDT'), 'bypassBy'), 'sfp'); assert.strictEqual(pick(rowOf('CUSDT'), 'snapOk'), '0');
  assert(w.md.includes('Filtre dışı kart: 1 (SFP 1 · patlama 0 · hareket 0); 60 dk sonra aşağı %100 (1); kayıtlı 1 kart'), 'MD filtre dışı satırı');
  assert(w.md.includes('- Filtre dışı kart (kartlar.csv'), 'Sütunlar açıklaması');
}
assert(Z['kartlar.csv'].trim().split('\n').length === 3 && Z['temaslar.csv'].includes('3dk EMA21'));
fs.writeFileSync(dir + '/' + w.files[0].name, w.files[0].buf); w.cleanup();
assert(w.files.every(f => !f.name.endsWith('.md')));
console.log(w.md.split('\n').slice(0, 40).join('\n'));
ok(`Dosyalar: ${w.files.map(f => f.name).join(', ')} (zip: ${Object.keys(Z).join(', ')}) — kapsam rapordan 5 saat öncesine kadar (son 5 saat sonraki haftaya); MD'de özet + olay satırları (tepki seviyesi, VWAP σ, dip ve destek, eksik şart)`);

// ── 3) İş: ilk kurulum, gönderim hatası, başarılı gönderim + silme ──
{
  const sent = []; let fail = true;
  const job = W.createWeeklyJob({ store: st, file: dir + '/weekly-state.json', getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error: x => { throw new Error(x); } },
    send: async (files, cap) => { if (fail) return false; sent.push({ files: files.map(f => f.name), cap }); return true; },
    purge: c => st.purgeBefore(c) });
  // durum dosyası yok → ilk kurulum: bu haftanın Pazartesi'si "yapıldı" sayılır, hiçbir şey gönderilmez/silinmez
  assert.strictEqual(await job.tick(Date.UTC(2026, 9, 6, 10)), null);
  assert(job.state.lastSlot >= Date.UTC(2026, 9, 5, 0, 1) - 1 && sent.length === 0 && st.since(0).length === 3);
  // Bir sonraki Pazartesi 03:01 → gönderim başarısız → silme yok, 10 dk bekle
  const t1 = Date.UTC(2026, 9, 12, 0, 1, 30);
  assert.strictEqual(await job.tick(t1), 'fail');
  assert.strictEqual(st.since(0).length, 3, 'gönderilemedi → silinmedi');
  assert.strictEqual(await job.tick(t1 + 5 * MIN), null, '10 dk dolmadan tekrar denenmez');
  fail = false;
  assert.strictEqual(await job.tick(t1 + 11 * MIN), 'sent');
  assert(sent.length === 1 && sent[0].files.length === 1 && /^veri-\d{4}-H\d\d\.zip$/.test(sent[0].files[0]) && sent[0].cap.includes('Haftalık istatistik'));
  assert.strictEqual(st.since(0).length, 0, 'gönderildi → kartlar silindi');
  assert.strictEqual(st.eventsSince(0).length, 0); assert.strictEqual(st.touchesSince(0).length, 0);
  assert.strictEqual(await job.tick(t1 + 30 * MIN), null, 'aynı hafta ikinci kez yok');
  const state = JSON.parse(fs.readFileSync(dir + '/weekly-state.json', 'utf8'));
  assert.strictEqual(state.lastSlot, Date.UTC(2026, 9, 12, 0, 1));
  st.close();
  ok('İş: ilk kurulumda gönderim/silme yok (ilk rapor sonraki Pazartesi); gönderim hatasında veri silinmedi, 10 dk sonra tekrar; gönderilince tek zip (MD içinde), kartlar/temaslar/düşüşler silindi (VACUUM); aynı hafta tekrar yok; durum dosyaya yazıldı');
}

// ── 4) Büyük hafta: 30 000 tepe adayı + 50 000 temas — parça parça okunur, bellek sınırlı, zip 40 MB sınırında bölünür ──
{
  const st2 = createCardStore({ file: dir + '/big.db', logger: { log() {}, error: x => { throw new Error(x); } } });
  const N = 30000, t0 = now - 6 * 24 * H;
  const ins = st2.addEvent;
  const big = { ...feat }; for (let i = 0; i < 200; i++) big['x' + i] = Math.random();      // ~214 alanlık gerçek satır gibi
  for (let i = 0; i < N; i++) ins({ id: 'B' + i, symbol: 'S' + (i % 300) + 'USDT', t: t0 + i * 15e3, price: 1 + i / N, dropT: null, dropMin: null, card: false, cardGrade: null,
    outcome: i % 5 === 0 ? 'düştü' : i % 2 ? 'devam' : 'yatay', feat: { ...big, c5Red: i % 3 === 0, c5Next60Low: -(i % 4) }, out: { 60: { low: -1, high: 1, close: 0 }, 240: { low: -2, high: 1, close: -1 } } });
  const NT = 50000;                                                                       // ~1 haftalık seviye teması (H43: 56 408)
  for (let i = 0; i < NT; i++) st2.addTouch({ id: 'T' + i, symbol: 'S' + (i % 300) + 'USDT', t: t0 + i * 10e3, name: ['Fib 0.786', '7g en yüksek', 'Günlük bölge'][i % 3], kind: 'fib', value: 1,
    hits: 2, rsiOk: i % 3 === 0, card: i % 20 === 0, emaGap: 1, pb: i % 7, pbMin: i % 60, emaMin: i % 2 ? 3 : null, brokeMin: i % 4 ? null : i % 60, brokeAfterEma: false, held: i % 5 === 0,
    up: 0.1, dn: -2, c60: -1, stop: '3dk EMA21', stopDepth: 0, falling: false, lvTouches: i % 9 });
  global.gc?.();
  const h0 = process.memoryUsage().heapUsed;
  let peak = 0; const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed - h0); }, 5);
  let ticks = 0; const lagIv = setInterval(() => ticks++, 20);       // olay döngüsü dönüyor mu (mum gecikmesi)
  const t1 = Date.now();
  const wb = await W.buildWeekly(st2, { now, s: cfg.info, E: cfg.events, maxZipBytes: 1.5e5 });
  const ms = Date.now() - t1; clearInterval(iv); clearInterval(lagIv);
  assert.strictEqual(wb.counts.peaks, N); assert.strictEqual(wb.counts.drops, N / 5); assert.strictEqual(wb.counts.touches, NT);
  assert(wb.files.length > 1 && wb.files.every(f => f.buf.length < 0.5e6), 'zip bölündü: ' + wb.files.map(f => f.name + ' ' + f.buf.length).join(', '));
  let rows = 0; for (const f of wb.files) for (const [k, v] of Object.entries(unzip(f.buf))) if (k.startsWith('tepeler')) rows += v.trim().split('\n').length - 1;
  assert.strictEqual(rows, N, 'tüm satırlar zip parçalarında');
  let trows = 0; for (const f of wb.files) for (const [k, v] of Object.entries(unzip(f.buf))) if (k.startsWith('temaslar')) trows += v.trim().split('\n').length - 1;
  assert.strictEqual(trows, NT, 'tüm temaslar zip parçalarında');
  assert(wb.md.includes(`${NT} temas`), 'MD seviye tepkisi özeti');
  assert(wb.md.includes(`… ve ${N / 5 - 300} düşüş daha`) && wb.md.length < 400e3, 'MD sınırlı'); wb.cleanup();
  assert(peak < 150e6, 'bellek artışı sınırlı: ' + (peak / 1e6).toFixed(0) + ' MB');
  assert(ticks >= ms / 20 * 0.3, 'olay döngüsü bloklanmadı: ' + ticks + ' tik / ' + ms + ' ms');
  st2.close();
  ok(`Büyük hafta: ${N} tepe adayı + ${NT} seviye teması ${(ms / 1000).toFixed(1)} sn'de, bellek artışı en fazla ${(peak / 1e6).toFixed(0)} MB, ${wb.files.length} zip parçası (sınır 150 KB), MD'de ilk 300 düşüş; olay döngüsü dönmeye devam etti (${ticks} tik)`);
}
  // zipWriter: sınırda bölünen girdinin devam parçası boşsa (son yazma sınırı aştı) boş "-2" girdisi eklenmez
  { const { createZipSet } = require(`${REPO}/src/zipWriter`); const rnd = require('crypto').randomBytes(300000).toString('hex');
    const zs = createZipSet('bos-devam', { maxBytes: 100e3 }); const md = zs.entry('rapor.md', ''); await md.write(rnd); await md.end();
    const fz = await zs.finish(); const names = fz.flatMap(f => Object.keys(unzip(f.buf)));
    assert.deepStrictEqual(names, ['rapor.md'], 'boş devam parçası zipe girmez: ' + names.join(','));
    const zs2 = createZipSet('dolu-devam', { maxBytes: 100e3 }); const e2 = zs2.entry('rapor.md', ''); await e2.write(rnd); await e2.write('son\n'); await e2.end();
    const n2 = (await zs2.finish()).flatMap(f => Object.keys(unzip(f.buf))); assert.deepStrictEqual(n2, ['rapor.md', 'rapor-2.md'], 'dolu devam parçası korunur: ' + n2.join(','));
    ok('zipWriter: sınırda bölünüp devam parçası boş kalan girdi için boş …-2.md eklenmez; dolu devam parçası korunur'); }

// ── 5) Zip diskte: açılır, buf getter, cleanup, bölme ──
{
  const { createZipSet } = require(`${REPO}/src/zipWriter`);
  const os = require('os'), path = require('path');
  const z = createZipSet('t-zip', { maxBytes: 100e3 });
  const e = z.entry('a.csv', 'h1,h2\n');
  for (let i = 0; i < 60000; i++) await e.write(`${i},${Math.random()}\n`);
  await e.end();
  const dirOf = z.dir;
  assert(dirOf.startsWith(os.tmpdir()) && fs.existsSync(dirOf));
  const fl = await z.finish();
  assert(fl.length > 1 && fl[0].name === 't-zip-1.zip' && fl.every(f => f.type === 'application/zip' && fs.existsSync(f.path)), 'bölündü ve dosyada: ' + fl.map(f => f.name));
  let rows = 0; const names = [];
  for (const f of fl) {
    assert.strictEqual(fs.statSync(f.path).size, f.buf.length);
    for (const [k, v] of Object.entries(unzip(f.buf))) { names.push(k); assert(v.startsWith('h1,h2\n'), 'başlık her parçada'); rows += v.trim().split('\n').length - 1; }
  }
  assert.strictEqual(rows, 60000); assert(names.includes('a.csv') && names.includes('a-2.csv'));
  assert.deepStrictEqual(fs.readdirSync(dirOf).filter(x => x.endsWith('.part')), [], 'girdi parçaları zip\'e kopyalanınca silinir');
  fl.cleanup();
  assert(!fs.existsSync(dirOf), 'cleanup klasörü siler');
  // dir verilirse yalnız kendi dosyaları silinir, klasör ve yabancı dosya durur
  const mine = dir + '/zdir'; fs.mkdirSync(mine); fs.writeFileSync(mine + '/baska.txt', 'x');
  const z2 = createZipSet('t2', { dir: mine }); const e2 = z2.entry('b.csv', 'h\n'); await e2.write('1\n'); await e2.end();
  const f2 = await z2.finish(); assert.strictEqual(unzip(f2[0].buf)['b.csv'], 'h\n1\n'); f2.cleanup();
  assert(fs.existsSync(mine + '/baska.txt') && fs.readdirSync(mine).length === 1);
  // buildWeekly: cleanup sonrası geçici klasör yok
  const wc = await W.buildWeekly(st3(), { now, s: cfg.info, E: cfg.events });
  const zp = wc.files[0].path; assert(fs.existsSync(zp)); wc.cleanup(); assert(!fs.existsSync(zp), 'buildWeekly cleanup');
  ok('Zip diskte: içerik geçici dosyada, buf getter dosyadan okur, unzip açar, bölme (-2.zip, a-2.csv, başlık tekrar) eskisi gibi, cleanup klasörü siler (dir verilirse yalnız kendi dosyaları)');
}

// ── 6) Çökme sigortası ve canRun ──
{
  const st4 = st3();
  const slot = Date.UTC(2026, 9, 12, 0, 1), t = slot + 30_000;
  const mk = (file, extra = {}) => W.createWeeklyJob({ store: st4, file, getSettings: () => cfg.info, E: cfg.events,
    logger: { log() {}, warn() {}, error: x => errs.push(x) }, send: async () => { sentN++; return true; }, purge: () => {}, ...extra });
  let sentN = 0; const errs = [];
  // canRun false → tick çalışmaz, deneme sayacı artmaz
  const f1 = dir + '/ws1.json'; fs.writeFileSync(f1, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
  let can = false; const j1 = mk(f1, { canRun: () => can });
  assert.strictEqual(await j1.tick(t), null); assert.strictEqual(sentN, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(f1, 'utf8')).attempts, undefined, 'canRun false: sayaç yazılmaz');
  can = true; assert.strictEqual(await j1.tick(t), 'sent'); assert.strictEqual(sentN, 1);
  const s1 = JSON.parse(fs.readFileSync(f1, 'utf8')); assert(s1.lastSlot === slot && s1.attempts === undefined && s1.attemptSlot === undefined, 'başarıdan sonra sıfırlanır');
  // eski dosya (alan yok) sorunsuz; çökme: build sırasında sayaç diske yazılmış olmalı
  const f2 = dir + '/ws2.json'; fs.writeFileSync(f2, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
  let seen = null; const j2 = mk(f2, { send: async () => { seen = JSON.parse(fs.readFileSync(f2, 'utf8')); return true; } });
  await j2.tick(t); assert(seen && seen.attemptSlot === slot && seen.attempts === 1, 'build/gönderim öncesi attempts=1 diskte');
  // 3 kez yarıda kalmış → otomatik deneme yok, açık log, veri silinmez
  const f3 = dir + '/ws3.json'; fs.writeFileSync(f3, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 3 }));
  sentN = 0; errs.length = 0; const j3 = mk(f3);
  assert.strictEqual(await j3.tick(t), null); assert.strictEqual(await j3.tick(t + 60_000), null);
  assert.strictEqual(sentN, 0); assert.strictEqual(errs.length, 1, 'tek açık log'); assert(/3 kez yarıda kaldı.*veri silinmedi/.test(errs[0]), errs[0]);
  // 2 kez → hâlâ dener; farklı slotun sayacı yok sayılır
  const f4 = dir + '/ws4.json'; fs.writeFileSync(f4, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 2 }));
  assert.strictEqual(await mk(f4).tick(t), 'sent');
  const f5 = dir + '/ws5.json'; fs.writeFileSync(f5, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot - 7 * 24 * H, attempts: 9 }));
  assert.strictEqual(await mk(f5).tick(t), 'sent');
  // geçici hata (süreç yaşıyor): gönderim false ya da build istisnası sayacı artırmaz → 10 dk'lık yeniden deneme sürer
  {
    const f6 = dir + '/ws6.json'; fs.writeFileSync(f6, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 2 }));
    const j6 = mk(f6, { send: async () => false });
    assert.strictEqual(await j6.tick(t), 'fail');
    assert.strictEqual(JSON.parse(fs.readFileSync(f6, 'utf8')).attempts, 2, 'send false: sayaç geri alındı');
    const f7 = dir + '/ws7.json'; fs.writeFileSync(f7, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
    const j7 = mk(f7, { send: async () => false });
    assert.strictEqual(await j7.tick(t), 'fail'); const s7 = JSON.parse(fs.readFileSync(f7, 'utf8'));
    assert(s7.attempts === undefined && s7.attemptSlot === undefined, 'send false (ilk deneme): alanlar silindi');
    assert.strictEqual(await j7.tick(t + 11 * MIN), 'fail'); assert.strictEqual(JSON.parse(fs.readFileSync(f7, 'utf8')).attempts, undefined, 'tekrarlı geçici hata sayacı şişirmez');
    const f8 = dir + '/ws8.json'; fs.writeFileSync(f8, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 1 }));
    const bad = { since() { throw new Error('db'); }, forEachEvent: async () => {} };
    const j8 = W.createWeeklyJob({ store: bad, file: f8, getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error() {} }, send: async () => true, purge: () => {} });
    assert.strictEqual(await j8.tick(t), 'fail'); assert.strictEqual(JSON.parse(fs.readFileSync(f8, 'utf8')).attempts, 1, 'build istisnası: sayaç geri alındı');
  }
  st4.close();
  ok('Sigorta (yalnız süreç ölümünü sayar; send false ve build istisnası geri alır): canRun=false iken tick çalışmaz (sayaç artmaz); build öncesi attempts diske yazılır; 3 yarıda kalmada otomatik deneme durur (tek açık log, veri silinmez); 2 deneme sürer; eski slotun sayacı yok sayılır; eski state dosyası okunur; başarıda sıfırlanır');
}

// ── 7) Ağır-iş kilidi: tohumlama / çalışan iş sürerken ikinci iş başlamaz ──
{
  const { createHeavyLock, HEAVY_REJECTED } = require(`${REPO}/src/infoTelegram`);
  let seeding = true; const lk = createHeavyLock({ blocked: () => seeding });
  assert(lk.busy() && lk.blocked()); assert.strictEqual(await lk.run(async () => 'x'), HEAVY_REJECTED, 'tohumlama sürerken çalışmaz');
  seeding = false; assert(!lk.busy());
  let release; const p = lk.run(() => new Promise(r => { release = r; }));
  assert(lk.busy() && !lk.blocked()); assert.strictEqual(await lk.run(async () => 'y'), HEAVY_REJECTED, 'çalışırken ikinci iş reddedilir');
  release('ok'); assert.strictEqual(await p, 'ok'); assert(!lk.busy());
  await lk.run(async () => { throw new Error('x'); }).catch(() => {}); assert(!lk.busy(), 'hata sonrası kilit açılır');
  ok('Ağır-iş kilidi: tohumlama sürerken ve başka iş çalışırken run() HEAVY_REJECTED döner (komut ⏳ yanıtı verir), bitince/hatada kilit açılır');
}
  console.log('\n' + R.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
