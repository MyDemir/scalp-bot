'use strict';

/**
 * Rapor alt süreci — ağır rapor üretimi (haftalık rapor, /disaaktar) botun belleğinin üstüne binmesin diye ayrı,
 * bellek sınırlı (--max-old-space-size, REPORT_WORKER_HEAP_MB), kısa ömürlü süreçte çalışır. Başlatan: src/reportRunner.js.
 *
 *   IPC girdi : { job: 'weekly' | 'export', opts, dir }   dir = ana sürecin açtığı geçici klasör (zip'ler buraya yazılır)
 *     weekly  : opts = { now, s, E, cutoff?, maxZipBytes?, file? }                       → buildWeekly
 *     export  : opts = { days, now, base, flow (bool), flowFile?, supports?, maxZipBytes?, file? } → buildExports
 *   IPC çıktı : { label, counts, cutoff, from, dips, stouches, files: [{ name, type, path }], dir, heapLimitMb }  ya da { error }
 *   Veritabanı: kendi bağlantısı, createCardStore({ recover: false }) — yarım takip kurtarma yok, kayıt yazılmaz
 *               (dışa aktarma CLI'si ile aynı yol). Akış verisi gerekiyorsa flow.db de yalnız okunur (tick çağrılmaz).
 *   MD metni gönderilmez: ana süreçte kullanan yok (zip'in içinde).
 *   Bitiş     : sonuç gönderilince exit(0); hata → { error } + exit(1). Zip'ler diskte kalır, klasörü ana süreç siler.
 */

const fs = require('fs');
const v8 = require('v8');

// Çekirdek OOM'da (512 MB makine) önce bu süreç seçilsin, bot değil (artırmak yetki istemez; Linux dışında yok sayılır)
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* yok */ }

async function run({ job, opts = {}, dir }) {
  const { createCardStore } = require('./cardStore');
  const store = createCardStore({ ...(opts.file ? { file: opts.file } : {}), recover: false });
  let flow = null;
  try {
    if (!store.enabled()) throw new Error('kart veritabanı açılamadı');
    if (job === 'weekly') {
      const { buildWeekly } = require('./weeklyReport');
      const w = await buildWeekly(store, { now: opts.now, s: opts.s || {}, E: opts.E || {}, ...(opts.cutoff != null ? { cutoff: opts.cutoff } : {}), ...(opts.maxZipBytes ? { maxZipBytes: opts.maxZipBytes } : {}), dir });
      return { label: w.label, counts: w.counts, cutoff: w.cutoff, from: w.from, dips: w.dips, stouches: w.stouches, files: w.files.map(f => ({ name: f.name, type: f.type, path: f.path })) };
    }
    if (job === 'export') {
      const { buildExports } = require('./exportData');
      if (opts.flow) flow = require('./spotFlow').createSpotFlow(opts.flowFile ? { file: opts.flowFile } : {});   // yalnız okunur
      const x = await buildExports(store, opts.days ?? 30, opts.now ?? Date.now(), {
        base: opts.base || 'veri', flow, dir, ...(opts.supports != null ? { supports: opts.supports } : {}), ...(opts.maxZipBytes ? { maxZipBytes: opts.maxZipBytes } : {}) });
      return { counts: x.counts, files: x.files.map(f => ({ name: f.name, type: f.type, path: f.path })) };
    }
    throw new Error(`bilinmeyen iş: ${job}`);
  } finally {
    try { store.close(); } catch { /* yok */ }
    try { flow?.close(); } catch { /* yok */ }
  }
}

const reply = (msg, code) => {
  if (!process.send) process.exit(code);
  process.send(msg, () => process.exit(code));
};

if (require.main === module) {
  if (!process.send) { console.error('reportWorker yalnız child_process.fork ile çalışır'); process.exit(2); }
  process.once('message', m => {
    // test kancası: belleği taşırarak alt süreç çökmesini sınar (heap sınırı)
    if (m && m.job === '__oom') { const a = []; for (;;) a.push(new Array(1e6).fill(Math.random())); }
    if (m && m.job === '__exit') process.exit(Number(m.opts?.code) || 7);
    if (m && m.job === '__hang') { setInterval(() => {}, 1000); return; }
    run(m || {}).then(
      r => reply({ ...r, dir: m.dir, heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576) }, 0),
      err => reply({ error: String(err?.stack || err?.message || err) }, 1));
  });
}

module.exports = { run };
