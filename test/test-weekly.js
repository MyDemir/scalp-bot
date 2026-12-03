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
// 02.12.2026: kart takibi 60 dk'da biter — 59. mumdan sonra hâlâ takipte (done 0), 60. mumla done=1, partial=0, 240 boş; takip listesinden çıkar
for (let k = 0; k < 59; k++) st.onCandle('CUSDT', { t: old + MIN + k * MIN, o: 1, h: 1.005, l: 0.98, c: 0.99 });
assert(st.openTracks().some(o => o.id === 'C3'), '59 dk: takip sürüyor');
assert.deepStrictEqual(st.openTracks().find(o => o.id === 'C3').done, [5, 15, 30], 'dolan pencereler 5/15/30');
for (let k = 59; k < 61; k++) st.onCandle('CUSDT', { t: old + MIN + k * MIN, o: 1, h: 1.005, l: 0.98, c: 0.99 });   // 60 dk kapanış −%1
{ const { rowToStat } = require('../src/cardStore'); const c3 = st.since(0).map(rowToStat).find(r => r.symbol === 'CUSDT');
  assert(c3.done === true && c3.partial === false && c3.fwd[60] && c3.fwd[240] === undefined, 'takip 60 dk: done, eksik değil, 240 yok: ' + JSON.stringify({ d: c3.done, p: c3.partial, f: Object.keys(c3.fwd) }));
  assert(!st.openTracks().some(o => o.id === 'C3'), '60 dk sonra takip listesinden çıktı');
  st.sweep(old + 10 * H); assert.strictEqual(st.since(0).map(rowToStat).find(r => r.symbol === 'CUSDT').partial, false, 'sweep tamamlanan kartı eksik saymaz'); }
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
  // 01.12.2026: sona derece v3 8 kolonu eklendi; 25.11.2026: breadth20, dumping, q24h hemen önlerinde — önceki kolonlar aynı sırada
  const G3C = ['g_rsiShort', 'g_emaBand', 'g_vwap', 'gradeV2', 'cfgGradeRsiShort', 'cfgGradeEmaMin', 'cfgGradeEmaMax', 'cfgGradeVwapSigma'];
  assert.deepStrictEqual(hc.slice(-G3C.length), G3C, 'tepeler.csv: son 8 kolon derece v3');
  assert.deepStrictEqual(hc.slice(-3 - G3C.length, -G3C.length), ['breadth20', 'dumping', 'q24h'], 'tepeler.csv: breadth20, dumping, q24h derece v3 kolonlarından önce');
  const hp = hc.slice(0, -3 - G3C.length);
  assert.deepStrictEqual(hp.slice(-8), ['atr2C15', 'v3S', 'v3_rsi1m', 'v3_bb15', 'v3_stoch5', 'v3_vol3', 'v3_liq', 'v3B'], 'tepeler.csv: atr2C15, sonra v3 kolonları sırayla'); assert.strictEqual(hp[hp.length - 9], 'dataVer');
  assert(hd[1].replace(/\r?\n$/, '').endsWith(',,,,,,,,,,,,,,,,,,'), 'eski satırda atr2C15, 7 v3 kolonu, 3 kolon ve derece v3 8 kolonu boş');
  assert(w.md.includes('v3 kurulum puanı (tepeler.csv, atr2C15') && w.md.includes('v3B = 1: v3S ≥ 4'), 'MD v3 sütun açıklaması');
  assert(w.md.includes("tepe high'ından ölçülür, ilk eşik; contPct 0 olduğundan 'devam' = sonraki mumda herhangi bir yeni high, tepenin ayakta kaldığı anlamına gelmez"), 'MD outcome notu');
  assert(w.md.includes('atr2C15 (en sonda; 1: giriş kapanışından 15 dk içinde 2×ATR(5m)% kadar düştü'), 'MD atr2C15 açıklaması');
}
assert(dcsv.startsWith('\uFEFF') && dcsv.split('\n')[0].includes('rsi_4h') && dcsv.split('\n')[0].includes('pkLv') && dcsv.trim().split('\n').length === 2);
assert(Z['temaslar.csv'].split('\n')[0].trim().split(',').slice(-2).join() === 'pb0,belowMin', 'temaslar.csv başlığı: pb0,belowMin sonda');
{
  const L = Z['kartlar.csv'].trim().split('\n'), Hf = L[0].replace('\uFEFF', '').split(',');
  assert.strictEqual(Hf[Hf.length - 1], 'seriesLevel', '03.12.2026: kartlar.csv EN SON kolon seriesLevel'); const H = Hf.slice(0, -1);
  const { GRADE_COLS, BYPASS_COLS } = require('../src/exportData');
  // 01.12.2026: derece v3 8 kolonu en sonda; önceki tüm kolonlar aynı sırada önlerinde
  const G3C = ['g_rsiShort', 'g_emaBand', 'g_vwap', 'gradeV2', 'cfgGradeRsiShort', 'cfgGradeEmaMin', 'cfgGradeEmaMax', 'cfgGradeVwapSigma'];
  assert.deepStrictEqual(H.slice(-8), G3C, 'kartlar.csv: derece v3 8 kolonu en sonda');
  assert.deepStrictEqual(H.slice(-12, -8), ['setup', 'setupS', 'setupPump', 'v3S'], 'kartlar.csv: kurulum 3 kolonu + v3S derece v3 kolonlarından önce');
  assert.deepStrictEqual(H.slice(-32, -28), BYPASS_COLS, 'kartlar.csv: yeni 4 kolon GRADE_COLS\'tan önce'); assert.deepStrictEqual(H.slice(-28, -12), GRADE_COLS);
  assert(L.length === 3, 'iki kart satırı');
  const pick = (line, k) => line.split(',')[H.indexOf(k)];
  const rowOf = sym => L.slice(1).find(l => l.includes(sym));
  assert.strictEqual(pick(rowOf('AUSDT'), 'filterBypass'), '', 'eski kartta boş'); assert.strictEqual(pick(rowOf('AUSDT'), 'bypassBy'), '');
  assert.strictEqual(pick(rowOf('CUSDT'), 'filterBypass'), '1'); assert.strictEqual(pick(rowOf('CUSDT'), 'bypassBy'), 'sfp'); assert.strictEqual(pick(rowOf('CUSDT'), 'snapOk'), '0');
  assert(w.md.includes('Filtre dışı kart: 1 (SFP 1 · patlama 0 · hareket 0 · kurulum 0); 60 dk sonra aşağı %100 (1); kayıtlı 1 kart'), 'MD filtre dışı satırı');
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

// ── 4b) Varsayılan zip sınırı: her parça < 30 MB (ölçekli: sıkışmayan veri, küçük maxBytes) ──
{
  const Z = require(`${REPO}/src/zipWriter`), crypto = require('crypto');
  assert(Z.ZIP_MAX_BYTES < Z.ZIP_HARD_LIMIT && Z.ZIP_HARD_LIMIT === 30e6, 'varsayılan sınır 30 MB altında');
  assert(fs.readFileSync(`${REPO}/src/weeklyReport.js`, 'utf8').includes('?? ZIP_MAX_BYTES') && fs.readFileSync(`${REPO}/src/exportData.js`, 'utf8').includes('maxZipBytes = ZIP_MAX_BYTES'), 'haftalık ve dışa aktarma aynı sabiti kullanır');
  const MAX = 2e6;                                    // ölçek: 28e6 yerine 2e6; pay (başlık+kuyruk+dilim) sabit, 0,5 MB altı
  const zs = Z.createZipSet('sinir', { maxBytes: MAX });
  for (const nm of ['a.csv', 'b.csv']) { const e = zs.entry(nm, 'h\n'); for (let i = 0; i < 40; i++) await e.write(crypto.randomBytes(100000).toString('base64') + '\n'); await e.end(); }
  const fl = await zs.finish();
  assert(fl.length >= 3 && fl.every(f => fs.statSync(f.path).size < MAX + 0.5e6), 'parçalar sınır + pay altında: ' + fl.map(f => fs.statSync(f.path).size));
  fl.cleanup();
  ok('Zip sınırı: sıkışmayan veride her parça maxBytes + 0,5 MB altı; varsayılan 28 MB (pay 2 MB) → hepsi < 30 MB');
}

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
// ── 8) Bellek refaktörü: çıktı bayt bayt aynı (golden = refaktör ÖNCESİ kodun (74e1524) ürettiği dosyaların SHA-256 / uzunluğu) ──
// golden-weekly-hashes.json yalnız kayıt biçimi / ayar varsayılanı / MD metni bilerek değiştiğinde yeniden üretilir.
{
  const crypto = require('crypto'); const { fill } = require('./golden-weekly-data'); const X = require(`${REPO}/src/exportData`);
  const expected = JSON.parse(fs.readFileSync(__dirname + '/golden-weekly-hashes.json', 'utf8'));
  const gnow = Date.UTC(2026, 10, 30, 0, 2);
  const gst = createCardStore({ file: dir + '/golden.db', logger: { log() {}, error: x => { throw new Error(x); } } });
  fill(gst, gnow);
  const got = {};
  const sha = x => crypto.createHash('sha256').update(x).digest('hex').slice(0, 16);
  const dump = (tag, files) => { for (const f of files) for (const [k, v] of Object.entries(unzip(f.buf))) got[`${tag}/${f.name}/${k}`] = sha(v) + ':' + v.length; };
  const g1 = await W.buildWeekly(gst, { now: gnow, s: cfg.info, E: cfg.events }); dump('w', g1.files); got.wcounts = JSON.stringify([g1.counts, g1.cutoff, g1.from, g1.dips, g1.stouches, g1.label]);
  assert(g1.md.startsWith('# Haftalık istatistik — 2026-H48') && g1.md === unzip(g1.files[0].buf)['haftalik-2026-H48.md'], 'md alanı = zip içindeki MD (cleanup öncesi)'); g1.cleanup();
  assert(g1.md.length > 1000, 'md cleanup sonrası da okunur (sıkıştırılmış kopyadan)');
  const g2 = await W.buildWeekly(gst, { now: gnow, s: cfg.info, E: cfg.events, maxZipBytes: 4e4 }); dump('w2', g2.files); g2.cleanup();
  const x1 = await X.buildExports(gst, 30, gnow); dump('x', x1.files); got.xcounts = JSON.stringify(x1.counts); x1.cleanup();
  const x2 = await X.buildExports(gst, 3, gnow, { maxZipBytes: 4e4 }); dump('x2', x2.files); got.x2counts = JSON.stringify(x2.counts); x2.cleanup();
  assert.deepStrictEqual(Object.keys(got).sort(), Object.keys(expected).sort(), 'aynı dosya kümesi');
  for (const k of Object.keys(expected)) assert.strictEqual(got[k], expected[k], 'bayt farkı: ' + k);
  // forEachCard: since(0) ile AYNI sıra (t, eşitlikte rowid), aralıklar, küçük parçalar; satırlar rowToStat ile aynı
  const { rowToStat } = require(`${REPO}/src/cardStore`);
  const ref = gst.since(0).map(rowToStat);
  for (const batch of [1, 3, 50, 1000]) {
    const seen = []; const n = await gst.forEachCard({ batch }, r => { seen.push(r); });
    assert.strictEqual(n, ref.length); assert.deepStrictEqual(seen, ref, 'forEachCard sırası/içeriği (batch ' + batch + ')');
  }
  { const mid = ref[Math.floor(ref.length / 2)].t, a = []; await gst.forEachCard({ since: mid, until: mid + 6 * H, batch: 7 }, async r => { await null; a.push(r); });
    assert.deepStrictEqual(a, ref.filter(r => r.t >= mid && r.t < mid + 6 * H), 'since/until aralığı, async fn'); }
  assert(new Set(ref.map(r => r.t)).size < ref.length, 'veride aynı t olan kartlar var (eşitlik sırası sınandı)');
  gst.close();
  ok(`Bayt eşitliği: golden veri (${ref.length} kayıt, 640 tepe, 1600 temas, yol/dip/destek) ile buildWeekly + buildExports (tek zip ve 40 KB'ta bölünmüş) ${Object.keys(expected).length} girdi aynı; forEachCard sırası since(0) ile aynı`);
}

// ── 9) createDropAcc: eşit sayıda anahtarlarda sıra = t'ye göre sıralı dizideki ilk görülme (haftalıkta rowid sırasıyla eklenir) ──
{
  const { createDropAcc, dropText } = require(`${REPO}/src/eventLog`);
  let seed = 7; const R = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const rows = Array.from({ length: 400 }, (_, i) => ({ id: 'X' + i, symbol: 'S', t: 1e9 + Math.floor(R() * 40) * 6e4, price: 1, outcome: 'düştü', card: R() < 0.3, dropMin: 5,
    feat: { fails: ['rsi', 'seviye', 'rsi|macd', ''][Math.floor(R() * 4)], pkLv: ['A', 'B', 'C', 'D', null][Math.floor(R() * 5)], trLv: ['x', 'y', 'z', null][Math.floor(R() * 4)], trEma: ['yok', '3dk', '15dk'][Math.floor(R() * 3)], hits: Math.floor(R() * 4), rsi5: R() < 0.2 ? null : 80 + R() * 10 }, out: { 60: { low: -R(), close: -R() } } }));
  const sorted = [...rows].sort((a, b) => a.t - b.t);
  const want = dropText(sorted, { title: 'x', s: cfg.info, E: cfg.events });
  const acc = createDropAcc({ s: cfg.info, E: cfg.events, sortByT: true }); for (const r of rows) acc.add(r);
  assert.strictEqual(acc.text({ title: 'x' }), want, 'sortByT: rowid sırasıyla eklenen satırlar = t sıralı dizi');
  const acc2 = createDropAcc({ s: cfg.info, E: cfg.events }); for (const r of rows) acc2.add(r);
  assert.strictEqual(acc2.text({ title: 'x' }), dropText(rows, { title: 'x', s: cfg.info, E: cfg.events }), 'sortByT yok: eklenme sırası');
  // haftalık rapor uçtan uca: rowid sırası ≠ t sırası, eşit sayılı seviye adları → MD'de t'ye göre ilk görülen önce (eski davranış: düşüşler t'ye göre sıralanıp dropText'e verilirdi)
  {
    const stT = createCardStore({ file: dir + '/tie.db', logger: { log() {}, error: x => { throw new Error(x); } } });
    const tnow = Date.UTC(2026, 9, 5, 0, 2), t0 = tnow - 2 * 24 * H;
    const mkE = (id, t, pkLv) => ({ id, symbol: 'TUSDT', t, price: 1, dropT: t + MIN, dropMin: 1, card: false, cardGrade: null, outcome: 'düştü', feat: { pkLv, fails: 'rsi', hits: 1 }, out: {} });
    stT.addEvent(mkE('T1', t0 + 20 * MIN, 'Sonradan')); stT.addEvent(mkE('T2', t0 + 10 * MIN, 'Önce'));   // rowid: Sonradan, Önce — t: Önce, Sonradan
    const wt = await W.buildWeekly(stT, { now: tnow, s: cfg.info, E: cfg.events });
    const mdT = wt.md; wt.cleanup();
    const i1 = mdT.indexOf('▫️ Önce — '), i2 = mdT.indexOf('▫️ Sonradan — ');
    assert(i1 > 0 && i2 > i1, 'eşit sayıda: t sırasında önce görülen önce yazılır (' + i1 + ', ' + i2 + ')');
    stT.close();
  }
  ok('createDropAcc(sortByT): satırlar karışık sırayla gelse de metin, t sıralı dizinin dropText\'iyle aynı (eşit sayılı seviye adlarında sıra dahil)');
}

// ── 10) Sigorta: attemptVer (imaj sürümü) değişince deneme sayacı sıfırlanır ──
{
  const st5 = st3();
  const slot = Date.UTC(2026, 9, 12, 0, 1), t = slot + 30_000;
  let sentN = 0;
  const mk = (file, version) => W.createWeeklyJob({ store: st5, file, getSettings: () => cfg.info, E: cfg.events, version,
    logger: { log() {}, warn() {}, error() {} }, send: async () => { sentN++; return true; }, purge: () => {} });
  // aynı sürümde 3 deneme → durur
  const fa = dir + '/wv1.json'; fs.writeFileSync(fa, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 3, attemptVer: 'img-1' }));
  assert.strictEqual(await mk(fa, 'img-1').tick(t), null); assert.strictEqual(sentN, 0, 'aynı imaj: durur');
  // yeni imaj → sayaç 0 sayılır, rapor yeniden denenir ve gönderilir
  const fb = dir + '/wv2.json'; fs.writeFileSync(fb, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 3, attemptVer: 'img-1' }));
  let seen = null; const jb = W.createWeeklyJob({ store: st5, file: fb, getSettings: () => cfg.info, E: cfg.events, version: 'img-2', logger: { log() {}, warn() {}, error() {} }, purge: () => {},
    send: async () => { seen = JSON.parse(fs.readFileSync(fb, 'utf8')); sentN++; return true; } });
  assert.strictEqual(await jb.tick(t), 'sent'); assert(seen.attempts === 1 && seen.attemptVer === 'img-2' && seen.attemptSlot === slot, 'yeni sürümle attempts=1 + attemptVer yazıldı: ' + JSON.stringify(seen));
  const sb = JSON.parse(fs.readFileSync(fb, 'utf8')); assert(sb.lastSlot === slot && sb.attempts === undefined && sb.attemptVer === undefined, 'başarıdan sonra attemptVer de silinir');
  // attemptVer alanı olmayan eski dosya + sürüm boş (yerel) → eskisi gibi sayılır; sürüm doluysa sıfırlanır
  const fc = dir + '/wv3.json'; fs.writeFileSync(fc, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 3 }));
  sentN = 0; assert.strictEqual(await mk(fc, '').tick(t), null); assert.strictEqual(sentN, 0, 'eski dosya, sürüm boş: sayaç geçerli');
  const fd = dir + '/wv4.json'; fs.writeFileSync(fd, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 3 }));
  assert.strictEqual(await mk(fd, 'img-9').tick(t), 'sent'); assert.strictEqual(sentN, 1, 'eski dosya (attemptVer yok) + yeni imaj: yeniden dener');
  // gönderim hatası (süreç yaşıyor): geri alma sürümü korur
  const fe = dir + '/wv5.json'; fs.writeFileSync(fe, JSON.stringify({ lastSlot: slot - 7 * 24 * H, attemptSlot: slot, attempts: 2, attemptVer: 'img-3' }));
  const je = W.createWeeklyJob({ store: st5, file: fe, getSettings: () => cfg.info, E: cfg.events, version: 'img-3', logger: { log() {}, warn() {}, error() {} }, send: async () => false, purge: () => {} });
  assert.strictEqual(await je.tick(t), 'fail'); const se = JSON.parse(fs.readFileSync(fe, 'utf8')); assert(se.attempts === 2 && se.attemptVer === 'img-3', 'send false: sayaç geri alındı, sürüm korundu');
  st5.close();
  ok('Sigorta attemptVer: aynı imajda 3 deneme durur; imaj değişince (3 kez duran rapor) yeniden denenir (attempts=1, attemptVer yazılır), başarıda silinir; eski dosyada alan yok + sürüm boşsa eskisi gibi; send false sürümü korur');
}
  console.log('\n' + R.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
