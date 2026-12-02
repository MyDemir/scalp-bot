'use strict';
// Rapor alt süreci (src/reportRunner.js + src/reportWorker.js): çıktı golden ile bayt bayt aynı, heap sınırı, çökme / zaman aşımı /
// alt süreç hatası → reject + geçici klasör temizliği + ana süreç yaşar; createWeeklyJob build enjeksiyonu ve art arda 3 alt süreç hatasında durma
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert'); const fs = require('fs'); const path = require('path');
const dir = require('./_tmp') + '/report-worker-tmp'; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir + '/tmp', { recursive: true });
process.env.TMPDIR = dir + '/tmp';                          // os.tmpdir() → alt süreç klasörleri burada sayılır
process.env.NODE_OPTIONS = '--max-old-space-size=320 --no-warnings';   // canlıdaki gibi: alt sürece geçmemeli
const { runInWorker, stripHeapOpts } = require(`${REPO}/src/reportRunner`);
const W = require(`${REPO}/src/weeklyReport`);
const { createCardStore } = require(`${REPO}/src/cardStore`);
const cfg = require(`${REPO}/src/config`);
const unzip = require('./unzip');
const R = []; const ok = x => R.push('✅ ' + x);
const H = 3_600_000, MIN = 60_000;
const tmpDirs = () => fs.readdirSync(dir + '/tmp').filter(n => n.startsWith('report-'));

(async () => {
  // ── 1) Golden: alt süreçte buildWeekly + buildExports, refaktör öncesi çıktıyla bayt bayt aynı ──
  const crypto = require('crypto'); const { fill } = require('./golden-weekly-data');
  const expected = JSON.parse(fs.readFileSync(__dirname + '/golden-weekly-hashes.json', 'utf8'));
  const gnow = Date.UTC(2026, 10, 30, 0, 2);
  const gfile = dir + '/golden.db';
  const gst = createCardStore({ file: gfile, logger: { log() {}, error: x => { throw new Error(x); } } });
  fill(gst, gnow);
  const got = {};
  const sha = x => crypto.createHash('sha256').update(x).digest('hex').slice(0, 16);
  const dump = (tag, files) => { for (const f of files) for (const [k, v] of Object.entries(unzip(f.buf))) got[`${tag}/${f.name}/${k}`] = sha(v) + ':' + v.length; };
  const g1 = await runInWorker('weekly', { now: gnow, s: cfg.info, E: cfg.events, file: gfile });
  dump('w', g1.files); got.wcounts = JSON.stringify([g1.counts, g1.cutoff, g1.from, g1.dips, g1.stouches, g1.label]);
  assert(g1.files.every(f => f.path.startsWith(g1.dir + path.sep)), 'dosyalar geçici klasörde');
  assert.strictEqual(g1.md, undefined, 'MD metni IPC ile gönderilmez');
  assert(g1.heapLimitMb > 100 && g1.heapLimitMb < 250, 'alt süreç heap sınırı ~128 MB (+genç alan), ana sürecin 320 MB NODE_OPTIONS\'ı değil: ' + g1.heapLimitMb);
  const gdir = g1.dir; assert(fs.existsSync(gdir)); g1.cleanup(); assert(!fs.existsSync(gdir), 'cleanup klasörü siler');
  const g2 = await runInWorker('weekly', { now: gnow, s: cfg.info, E: cfg.events, file: gfile, maxZipBytes: 4e4 }); dump('w2', g2.files); g2.cleanup();
  const x1 = await runInWorker('export', { days: 30, now: gnow, base: 'veri', flow: false, file: gfile }); dump('x', x1.files); got.xcounts = JSON.stringify(x1.counts); x1.cleanup();
  const x2 = await runInWorker('export', { days: 3, now: gnow, base: 'veri', flow: false, file: gfile, maxZipBytes: 4e4 }); dump('x2', x2.files); got.x2counts = JSON.stringify(x2.counts); x2.cleanup();
  assert.deepStrictEqual(Object.keys(got).sort(), Object.keys(expected).sort(), 'aynı dosya kümesi');
  for (const k of Object.keys(expected)) assert.strictEqual(got[k], expected[k], 'bayt farkı: ' + k);
  // salt okuma: yarım takip kurtarma yok (done=0 kartlar alt süreçten sonra da açık)
  const open0 = gst.since(0).filter(r => !r.done).length;
  await (await runInWorker('weekly', { now: gnow, s: cfg.info, E: cfg.events, file: gfile })).cleanup();
  assert.strictEqual(gst.since(0).filter(r => !r.done).length, open0, 'alt süreç yarım takipleri kapatmaz (recover: false)');
  assert(open0 > 0, 'golden veride yarım takip var');
  // export + akış (flow.db alt süreçte yalnız okunur açılır): boş akışta akis.csv yalnız başlık
  const x3 = await runInWorker('export', { days: 30, now: gnow, base: 'veri-son30gun', flow: true, flowFile: dir + '/flow.db', file: gfile });
  assert.strictEqual(x3.counts.akis, 0); assert.strictEqual(x3.files[0].name, 'veri-son30gun.zip'); assert('akis.csv' in unzip(x3.files[0].buf), 'akis.csv var'); x3.cleanup();
  assert.deepStrictEqual(tmpDirs(), [], 'geçici klasör kalmadı');
  ok(`Golden: alt süreçte buildWeekly + buildExports (tek zip ve 40 KB'ta bölünmüş) ${Object.keys(expected).length} girdi bayt bayt aynı; heap sınırı ${g1.heapLimitMb} MB (NODE_OPTIONS 320 geçmedi); MD gönderilmez; recover yok; cleanup klasörü siler`);

  // ── 2) NODE_OPTIONS ayıklama ──
  assert.strictEqual(stripHeapOpts('--max-old-space-size=320 --no-warnings'), '--no-warnings');
  assert.strictEqual(stripHeapOpts('--max_old_space_size=1 --max-old-space-size 5'), '5');
  assert.strictEqual(stripHeapOpts(undefined), '');
  ok('NODE_OPTIONS: heap sınırı bayrakları alt süreç ortamından çıkarılır, diğerleri kalır');

  // ── 3) Çökme / hata / zaman aşımı → reject (err.worker), temizlik, ana süreç yaşar ──
  const fails = [
    ['oom', '__oom', {}, { maxOldSpaceMb: 32 }, /öldü/],
    ['exit', '__exit', { code: 9 }, {}, /öldü \(kod 9/],
    ['hata', 'bogus', { file: gfile }, {}, /bilinmeyen iş/],
    ['db yok', 'weekly', { file: dir + '/tmp' }, {}, /veritabanı açılamadı/],   // klasör: SQLite açamaz
    ['zaman aşımı', '__hang', {}, { timeoutMs: 700 }, /zaman aşımı/],
  ];
  for (const [tag, job, opts, o, re] of fails) {
    const t0 = Date.now(); let err = null;
    try { await runInWorker(job, opts, o); } catch (e) { err = e; }
    assert(err && err.worker === true, `${tag}: reject + err.worker`);
    assert(re.test(err.message), `${tag}: ${err.message}`);
    assert.deepStrictEqual(tmpDirs(), [], `${tag}: geçici klasör silindi`);
    assert(Date.now() - t0 < 60_000, `${tag}: süre`);
  }
  ok('Alt süreç çökmesi (heap 32 MB ile bellek taşması, zorla exit 9), alt süreç istisnası (bilinmeyen iş, açılamayan DB) ve zaman aşımı (SIGKILL) → Promise reject (err.worker), geçici klasör silinir, ana süreç yaşar');

  // ── 4) createWeeklyJob: build enjekte (alt süreç), purge ana süreçte; art arda 3 alt süreç hatasında durma ──
  const slot = Date.UTC(2026, 10, 30, 0, 1), t = slot + 30_000;
  {
    const f = dir + '/w1.json'; fs.writeFileSync(f, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
    let purged = null, sent = null; const order = [];
    const j = W.createWeeklyJob({ store: gst, file: f, getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error: x => { throw new Error(x); } },
      build: opts => { order.push('build'); return runInWorker('weekly', { ...opts, file: gfile }); },
      send: async (files, cap) => { order.push('send'); sent = { names: files.map(x => x.name), n: files[0].buf.length, cap }; return true; },
      purge: c => { order.push('purge'); purged = c; } });
    assert.strictEqual(await j.tick(t), 'sent');
    assert.deepStrictEqual(order, ['build', 'send', 'purge']);
    assert.strictEqual(purged, t - W.LAG_MS, 'purge kesimi = build kesimi');
    assert(sent.n > 1000 && /Haftalık istatistik/.test(sent.cap), 'buf ana süreçte okunur');
    assert.deepStrictEqual(tmpDirs(), [], 'gönderim sonrası geçici klasör silindi');
    assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).lastSlot, slot);
  }
  {
    const f = dir + '/w2.json'; fs.writeFileSync(f, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
    const errs = []; let builds = 0, purges = 0;
    const j = W.createWeeklyJob({ store: gst, file: f, getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error: x => errs.push(x) },
      build: opts => { builds++; return runInWorker('__exit', opts); }, send: async () => true, purge: () => { purges++; } });
    for (let k = 0; k < 3; k++) {
      assert.strictEqual(await j.tick(t + k * 11 * MIN), 'fail');
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      assert(s.attempts === undefined && s.workerFail.n === k + 1 && s.workerFail.slot === slot, 'süreç ölümü sayacı geri alındı, alt süreç sayacı arttı: ' + JSON.stringify(s));
    }
    assert(errs.length === 3 && errs.every(e => /\[HAFTALIK\] hata/.test(e)));
    assert.strictEqual(await j.tick(t + 40 * MIN), null); assert.strictEqual(await j.tick(t + 60 * MIN), null);
    assert.strictEqual(builds, 3, '3 hatadan sonra build yok'); assert.strictEqual(purges, 0, 'veri silinmedi');
    assert(errs.length === 4 && /3 kez yarıda kaldı, otomatik deneme durdu; veri silinmedi/.test(errs[3]), errs[3]);
    // yeniden başlatma (yeni job, aynı dosya, aynı imaj) → yine durur; yeni imaj → yeniden dener
    const j2 = W.createWeeklyJob({ store: gst, file: f, getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error() {} },
      build: () => { builds++; throw new Error('x'); }, send: async () => true, purge: () => {} });
    assert.strictEqual(await j2.tick(t + 70 * MIN), null); assert.strictEqual(builds, 3);
    let ok3 = 0; const j3 = W.createWeeklyJob({ store: gst, file: f, version: 'img-yeni', getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error() {} },
      build: opts => runInWorker('weekly', { ...opts, file: gfile }), send: async () => { ok3++; return true; }, purge: () => {} });
    assert.strictEqual(await j3.tick(t + 80 * MIN), 'sent'); assert.strictEqual(ok3, 1);
    const s3 = JSON.parse(fs.readFileSync(f, 'utf8')); assert(s3.lastSlot === slot && s3.workerFail === undefined, 'başarıda alt süreç sayacı silinir');
  }
  {
    // art arda: araya başarılı build girerse (gönderim başarısız olsa da) sayaç sıfırlanır; worker olmayan hata sayılmaz
    const f = dir + '/w3.json'; fs.writeFileSync(f, JSON.stringify({ lastSlot: slot - 7 * 24 * H }));
    let mode = 'crash';
    const j = W.createWeeklyJob({ store: gst, file: f, getSettings: () => cfg.info, E: cfg.events, logger: { log() {}, warn() {}, error() {} },
      build: opts => mode === 'crash' ? runInWorker('__exit', opts) : mode === 'plain' ? Promise.reject(new Error('düz')) : runInWorker('weekly', { ...opts, file: gfile }),
      send: async () => false, purge: () => {} });
    let tt = t;
    for (const m of ['crash', 'crash', 'plain', 'ok', 'crash', 'crash']) { mode = m; assert.strictEqual(await j.tick(tt), 'fail'); tt += 11 * MIN; }
    assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).workerFail.n, 2, 'başarılı build sayacı sıfırladı, düz hata saymadı');
    mode = 'ok'; assert.strictEqual(await j.tick(tt), 'fail', 'hâlâ deniyor (2 < 3)');
    assert.deepStrictEqual(tmpDirs(), [], 'gönderim başarısız: geçici klasör yine silindi');
  }
  ok('createWeeklyJob build enjekte: alt süreçte üretim → gönderim → purge (ana süreç, aynı sıra, aynı kesim); alt süreç hatası süreç-ölümü sayacını geri alır, workerFail art arda sayar, 3. hatadan sonra otomatik deneme durur (aynı log metni, veri silinmez, yeniden başlatmada da), yeni imaj yeniden dener, başarılı build sayacı sıfırlar, düz hata sayılmaz');

  gst.close();
  console.log('\n' + R.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
