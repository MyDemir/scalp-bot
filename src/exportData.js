'use strict';

/**
 * İstatistik verisini CSV olarak dışa aktarma — kendi analizin için (Excel / Google Sheets / Python).
 *   tepeler.csv  : tepe defteri (src/eventLog.js) — her satır bir pompa tepe adayı (outcome: düştü / devam / yatay); kartlı/kartsız,
 *                  tepe anındaki tüm göstergeler (RSI 3/5/15dk/1s/4s, EMA21 uzaklıkları, MACD, Stoch, VWAP σ,
 *                  hacim katları, alış %, seviye, kontrol listesi, eksik şartlar …) + 5/15/30/60 dk sonrası (240 kolonu boş, 02.12.2026)
 *   kartlar.csv  : gönderilen kartlar + kart anındaki göstergeler + 5/15/30/60 dk sonrası (fwd_240_* kolonu kalır, 02.12.2026'dan beri boş)
 *   temaslar.csv : seviye tepkisi (src/levelTouch.js) — dirence temas + 60 dk sonrası, dibin indiği EMA21
 *   dipler.csv   : dip defteri (src/dipLog.js) — düşüşteki dip adayları (döndü / devam / yatay), kayıt varsa
 *   destekler.csv: destek teması (src/supportTouch.js) — desteğe üstten temas + 60 dk sonrası, kayıt varsa
 *   uzunlar.csv  : long kurulum kaydı (src/longSetup.js, cards kind 'long') — günlük VWAP −2σ/−3σ teması, L puanı + girişe göre 5/15/30/60 dk, kayıt varsa
 *   akis.csv     : spot/futures akış pencereleri (src/spotFlow.js) — 4h/1d/1w/1M toplam, alış, satış, net $, alış %, fiyat
 * Biçim: UTF-8 (BOM'lu), virgülle ayrılmış, ondalık nokta. Zamanlar ISO (UTC).
 *
 * Telegram: /disaaktar [gün] (yönetici) → dosyalar özelden gelir.
 * Komut satırı (Fly makinesinde):  node src/exportData.js --days 30 --out /data/export
 *   bilgisayara almak:  fly ssh sftp get /data/export/veri.zip
 * Çıktı zip (tepeler.csv · kartlar.csv · temaslar.csv · akis.csv) — haftalarca veride bile bellek şişmez.
 */

const { rowToStat, rowToTouch, PATH_COLS, pathRow, WINDOWS } = require('./cardStore');
const { flatDrop, dropCols, csvLine, csvHeader } = require('./eventLog');
const { createZipSet, ZIP_MAX_BYTES } = require('./zipWriter');
const { FLOW_EXPORT_COLS } = require('./spotFlow');
const { flatDip, dipCols } = require('./dipLog');
const { stouchRow, STOUCH_COLS } = require('./supportTouch');
const { longRow, LONG_COLS } = require('./longSetup');

/** İç içe nesneyi tek seviyeye indirir: { rsi: { '3m': 90 } } → { rsi_3m: 90 }; diziler "a|b" */
function flatten(o, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(o || {})) {
    const key = prefix ? `${prefix}_${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = Array.isArray(v) ? v.map(x => (typeof x === 'object' ? JSON.stringify(x) : x)).join('|') : typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}
/** Derece kayıt alanları (kartlar.csv'de `partial`'dan sonra, sabit sırayla; eski satırlarda boş) */
const GRADE_COLS = ['gradeOld', 'g_sep', 'g_h1', 'g_r15', 'g_atr', 'g_macd', 'g_stoch', 'g_rsi3hi', 'g_runaway',
  'cfgGradeRsi15m', 'cfgGradeAtr5Pct', 'cfgGradeMacd5m', 'cfgGradeStoch5m', 'cfgSepPct2', 'cfgGradeRsi3m', 'gradeVer'];
/** Filtre dışı kart kayıt alanları (kartlar.csv: mevcut kolonlardan sonra, GRADE_COLS'tan önce; eski satırlarda boş) */
const BYPASS_COLS = ['snapOk', 'snapFails', 'filterBypass', 'bypassBy'];
/** ⭐ v3 B kurulum kartı alanları (kartlar.csv'nin en sonu, derece alanlarından sonra; eski satırlarda boş): setup 0/1, setupS = v3S, setupPump = pumpPct */
const SETUP_COLS = ['setup', 'setupS', 'setupPump'];
/** Seri direnç istisnası (03.12.2026; kartlar.csv'nin EN SONU, GRADE3_COLS'tan sonra; eski satırlarda boş): seriesLevel 0/1 */
const SERIES_COLS = ['seriesLevel'];
/** Kart anındaki v3 puanı (her kartta; kartlar.csv'nin en son kolonu, 25.11.2026; eski satırlarda boş). setupS yalnız kurulum kartı, v3S her kart */
const V3_COLS = ['v3S'];
/** Derece v3 kayıt alanları (gradeVer 3, 01.12.2026; kartlar.csv'nin EN SONU, V3_COLS'tan sonra — mevcut kolonların sırası değişmez; eski satırlarda boş) */
const GRADE3_COLS = ['g_rsiShort', 'g_emaBand', 'g_vwap', 'gradeV2', 'cfgGradeRsiShort', 'cfgGradeEmaMin', 'cfgGradeEmaMax', 'cfgGradeVwapSigma'];
/** Kart istatistiği → düz CSV satırı: mevcut kolonlar eski sırada, filtre dışı 4 kolon, ardından derece alanları en sonda (16 kolon) */
function cardRow(r, partialFirst = false) {
  const { bursts, text, kind, done, ...rest } = r;
  // Takipli kartta fwd_<w>_* kolonları her pencere için yazılır (takip 60 dk'da bittiği için 240 yeni satırlarda yok; kolon kaybolmasın,
  // yeri değişmesin, boş kalsın). Hiç penceresi olmayan kart (fwd {}) eskisi gibi kolon vermez (kolon sırası eski çıktıyla aynı).
  if (r.fwd && Object.keys(r.fwd).length) rest.fwd = Object.fromEntries([...new Set([...WINDOWS, ...Object.keys(r.fwd || {}).map(Number)])].sort((a, b) => a - b)
    .map(w => [w, r.fwd?.[w] ?? { low: null, high: null, close: null }]));
  const g = {};
  for (const k of [...BYPASS_COLS, ...GRADE_COLS, ...SETUP_COLS, ...V3_COLS, ...GRADE3_COLS, ...SERIES_COLS]) { g[k] = rest[k] ?? null; delete rest[k]; }
  // eski sıra korunur: haftalıkta partial, time'dan önce; /disaaktar'da sonra
  if (!partialFirst) delete rest.partial;
  return { ...flatten({ ...rest, time: new Date(r.t).toISOString(), partial: r.partial ? 1 : 0 }), ...g };
}
/** Kolon birleşimi artımlı: add(satır) · cols() — satırlar bellekte tutulmaz (kartlar.csv'nin iki geçişli akıtması için) */
function createColsAcc() {
  const set = new Set();
  return {
    add(r) { for (const k of Object.keys(r)) set.add(k); },
    cols() { const s = new Set(set); for (const k of [...BYPASS_COLS, ...GRADE_COLS]) s.delete(k); return [...s, ...BYPASS_COLS, ...GRADE_COLS]; },
    /** kartlar.csv başlığı: cols() + kurulum kolonları + derece v3 kolonları en sonda */
    cardCols() { const tail = [...SETUP_COLS, ...V3_COLS, ...GRADE3_COLS, ...SERIES_COLS]; return [...this.cols().filter(k => !tail.includes(k)), ...tail]; },
  };
}
/** Kolon birleşimi (ilk görülene göre); derece kolonları birleşimden çıkarılıp başlığın en sonuna sabit sırayla eklenir */
const colsOf = rows => { const a = createColsAcc(); for (const r of rows) a.add(r); return a.cols(); };
/** kartlar.csv başlığı: colsOf + kurulum kolonları en sonda (akis.csv colsOf'u aynen kullanır, kurulum kolonu almaz) */
const cardColsOf = rows => { const a = createColsAcc(); for (const r of rows) a.add(r); return a.cardCols(); };

/** Kartları sırayla verir: store.forEachCard (parça parça) varsa onu, yoksa (sade test/taklit depo) store.since(t) dizisini kullanır */
async function eachCard(store, { since = 0, until = Number.MAX_SAFE_INTEGER } = {}, fn) {
  if (store.forEachCard) return store.forEachCard({ since, until }, fn);
  let n = 0;
  for (const row of store.since(since)) { const r = rowToStat(row); if (!(r.t < until)) continue; const x = fn(r); if (x && typeof x.then === 'function') await x; n++; }
  return n;
}

/**
 * kartlar.csv'yi iki geçişle akıtır: 1) yalnız kolon kümesi (hafif), 2) satırlar zip girdisine. Satırlar bellekte tutulmaz.
 * @param {object} store  forEachCard'lı cardStore  @param {(başlık)=>object} entryOf  zip girdisi açar  @param {{since?, until?}} range
 * @param {{partialFirst?:boolean, onFirstPass?:(stat)=>void}} [o]  onFirstPass: ilk (hafif) geçişte her kart için (rowToStat)
 * @returns {Promise<number>} yazılan kart sayısı
 */
async function writeCardsCsv(store, entryOf, { since = 0, until = Number.MAX_SAFE_INTEGER } = {}, { partialFirst = false, onFirstPass = null } = {}) {
  const acc = createColsAcc();
  await eachCard(store, { since, until }, r => { if (r.kind !== 'card') return; if (onFirstPass) onFirstPass(r); acc.add(cardRow(r, partialFirst)); });
  const cols = acc.cardCols(), e = entryOf(csvHeader(cols));
  let n = 0;
  await eachCard(store, { since, until }, async r => { if (r.kind !== 'card') return; n++; await e.write(csvLine(cardRow(r, partialFirst), cols)); });
  await e.end();
  return n;
}

/**
 * uzunlar.csv: cards tablosundaki kind 'long' satırları (parça parça; satır yoksa girdi açılmaz). onRow(stat) özet için.
 * @returns {Promise<number>} yazılan satır sayısı
 */
async function writeLongsCsv(store, entryOf, { since = 0, until = Number.MAX_SAFE_INTEGER } = {}, onRow = null) {
  let e = null, n = 0;
  await eachCard(store, { since, until }, async r => {
    if (r.kind !== 'long') return;
    if (!e) e = entryOf(csvHeader(LONG_COLS));
    n++; if (onRow) onRow(r);
    await e.write(csvLine(longRow(r), LONG_COLS));
  });
  if (e) await e.end();
  return n;
}

/**
 * Tek zip: tepeler.csv · kartlar.csv · temaslar.csv · akis.csv (flow verilirse; her zip < 30 MB, aşarsa veri-…-2.zip …). Tepe adayları parça parça okunur.
 * @param {object} store  cardStore
 * @returns {Promise<{files:{name, type, path, buf}[], counts:{tepeler, kartlar, temaslar}, cleanup()}>}  (zip geçici diskte; cleanup() çağrılmalı)
 */
// supports: destekler.csv dahil mi (varsayılan açık; kayıt yoksa dosya açılmaz)
// dir: zip'lerin yazılacağı klasör (alt süreç: src/reportWorker.js); verilmezse kendi mkdtemp klasörü
async function buildExports(store, days = 30, now = Date.now(), { maxZipBytes = ZIP_MAX_BYTES, base = 'veri', flow = null, flowChunk = 5000, supports = true, dir = null } = {}) {
  const since = now - days * 86_400_000;
  const zip = createZipSet(base, { maxBytes: maxZipBytes, dir });
  try {
  const counts = { tepeler: 0, kartlar: 0, temaslar: 0 };
  const cols = dropCols(), te = zip.entry('tepeler.csv', csvHeader(cols));
  if (store.forEachEvent) await store.forEachEvent({ since }, async r => { counts.tepeler++; await te.write(csvLine(flatDrop(r), cols)); });
  await te.end();
  if (store.forEachPath) {
    let pe = null;   // yol yoksa dosya açılmaz (eski çıktı biçimi aynı kalır)
    await store.forEachPath({ since }, async r => {
      if (!pe) { pe = zip.entry('yollar.csv', csvHeader(PATH_COLS)); counts.yollar = 0; }
      counts.yollar++; await pe.write(csvLine(pathRow(r), PATH_COLS));
    });
    if (pe) await pe.end();
  }
  // Dip adayları ve destek temasları (kayıt yoksa dosya açılmaz; eski çıktı biçimi aynı kalır)
  if (store.forEachDip) {
    let de = null; const dc = dipCols();
    await store.forEachDip({ since }, async r => {
      if (!de) { de = zip.entry('dipler.csv', csvHeader(dc)); counts.dipler = 0; }
      counts.dipler++; await de.write(csvLine(flatDip(r), dc));
    });
    if (de) await de.end();
  }
  if (supports && store.forEachSTouch) {
    let se = null;
    await store.forEachSTouch({ since }, async r => {
      if (!se) { se = zip.entry('destekler.csv', csvHeader(STOUCH_COLS)); counts.destekler = 0; }
      counts.destekler++; await se.write(csvLine(stouchRow(r), STOUCH_COLS));
    });
    if (se) await se.end();
  }
  // Long kurulum kaydı (kayıt yoksa dosya açılmaz; eski çıktı biçimi aynı kalır)
  await writeLongsCsv(store, h => zip.entry('uzunlar.csv', h), { since }).then(n => { if (n) counts.uzunlar = n; });
  // Kartlar: iki geçişli akıtma (kolon kümesi, sonra satırlar) — satırlar bellekte tutulmaz
  counts.kartlar = await writeCardsCsv(store, h => zip.entry('kartlar.csv', h), { since });
  // Temaslar parça parça (haftalarca veride on binlerce satır — düz kopyaları bellekte tutulmaz)
  // pb0 / belowMin en sona (time'dan sonra): mevcut kolonların sırası değişmez
  const touchRow = r => { const { pb0, belowMin, ...q } = r; return flatten({ ...q, time: new Date(r.t).toISOString(), pb0, belowMin }); };
  const tcols = Object.keys(touchRow(rowToTouch({ t: 0 }))), tz = zip.entry('temaslar.csv', csvHeader(tcols));
  const onTouch = async r => { counts.temaslar++; await tz.write(csvLine(touchRow(r), tcols)); };
  if (store.forEachTouch) await store.forEachTouch({ since }, onTouch);
  else if (store.touchesSince) for (const r of store.touchesSince(since)) await onTouch(r);
  await tz.end();
  if (flow && flow.enabled()) {
    // akış sayfa sayfa akıtılır (dizi biriktirilmez). Kolonlar sabit: eski colsOf(rows) ile aynı sıra; satır yoksa eski gibi yalnız derece kolonları başlığı
    const c = colsOf([Object.fromEntries(FLOW_EXPORT_COLS.map(k => [k, null]))]);
    let e = null, n = 0;
    for (const r of flow.iterateSince(since, flowChunk)) { if (!e) e = zip.entry('akis.csv', csvHeader(c)); await e.write(csvLine(r, c)); n++; }
    if (!e) e = zip.entry('akis.csv', csvHeader(colsOf([])));
    await e.end();
    counts.akis = n;
  }
  return { files: await zip.finish(), counts, cleanup: () => zip.cleanup() };   // çağıran finally içinde cleanup() çağırır
  } catch (err) { zip.cleanup(); throw err; }
}

module.exports = { buildExports, writeCardsCsv, writeLongsCsv, eachCard, createColsAcc, flatten, cardRow, GRADE_COLS, BYPASS_COLS, SETUP_COLS, V3_COLS, colsOf, cardColsOf };

if (require.main === module) {
  const a = process.argv.slice(2);
  const arg = (k, d) => { const i = a.indexOf(`--${k}`); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  const days = Number(arg('days', 30));
  const dir = arg('out', require('path').join(process.env.DB_PATH ? require('path').dirname(process.env.DB_PATH) : 'data', 'export'));
  const fs = require('fs');
  const { createCardStore } = require('./cardStore');
  const store = createCardStore({ recover: false });      // çalışan botun yarım takiplerine dokunma
  const flow = require('./spotFlow').createSpotFlow();     // yalnız okunur (tick çağrılmaz)
  if (!store.enabled()) { console.error('Veritabanı açılamadı'); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  buildExports(store, days, Date.now(), { flow }).then(({ files, counts, cleanup }) => {
    try {
      for (const f of files) { fs.copyFileSync(f.path, require('path').join(dir, f.name)); console.log(`${f.name} → ${require('path').join(dir, f.name)}`); }
      console.log(`tepeler ${counts.tepeler} · dipler ${counts.dipler ?? 0} · destekler ${counts.destekler ?? 0} · kartlar ${counts.kartlar} · temaslar ${counts.temaslar} · akış ${counts.akis ?? 0} satır`);
    } finally { cleanup(); }
    store.close(); flow.close();
  }).catch(err => { console.error(err); process.exit(1); });
}
