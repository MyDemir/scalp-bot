'use strict';

/**
 * Ağır raporu (haftalık, /disaaktar) ayrı, bellek sınırlı, kısa ömürlü alt süreçte üretir (src/reportWorker.js).
 * Rapor belleği taşırırsa yalnız alt süreç ölür; bot yaşar ve hata normal yoldan (Promise reject) döner.
 *
 *   runInWorker(job, opts, { maxOldSpaceMb, timeoutMs }) → Promise<{ label, counts, cutoff, from, dips, stouches,
 *       files: [{ name, type, path, get buf() }], dir, heapLimitMb, cleanup() }>
 *   maxOldSpaceMb: REPORT_WORKER_HEAP_MB (varsayılan 128). Ana sürecin NODE_OPTIONS'ındaki --max-old-space-size alt sürece
 *                  geçmez (env'den çıkarılır); sınır yalnız execArgv ile verilir.
 *   Geçici klasör: burada mkdtemp ile açılır (report-*), alt süreç zip'leri oraya yazar; cleanup() ya da hata/çökme/zaman
 *                  aşımında yalnız bu klasör silinir.
 *   Hata: err.worker = true (alt süreç sinyal/çıkış koduyla öldü, zaman aşımı → SIGKILL, ya da alt süreçte istisna).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');

const WORKER = path.join(__dirname, 'reportWorker.js');

/** NODE_OPTIONS'tan heap sınırı bayraklarını çıkarır (alt süreç sınırını yalnız execArgv belirler) */
function stripHeapOpts(s) {
  return String(s || '').split(/\s+/).filter(x => x && !/^--max-old-space-size(=|$)/.test(x) && !/^--max_old_space_size(=|$)/.test(x)).join(' ');
}

function workerError(msg) { const e = new Error(msg); e.worker = true; return e; }

function runInWorker(job, opts = {}, { maxOldSpaceMb = Number(process.env.REPORT_WORKER_HEAP_MB) || 128, timeoutMs = 15 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-')); } catch (err) { reject(workerError(`geçici klasör açılamadı: ${err.message}`)); return; }
    const rmDir = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yok */ } };
    const env = { ...process.env };
    const no = stripHeapOpts(env.NODE_OPTIONS);
    if (no) env.NODE_OPTIONS = no; else delete env.NODE_OPTIONS;
    let child;
    try {
      child = fork(WORKER, [], { execArgv: [`--max-old-space-size=${maxOldSpaceMb}`], env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], serialization: 'advanced' });
    } catch (err) { rmDir(); reject(workerError(`alt süreç başlatılamadı: ${err.message}`)); return; }
    let result = null, done = false, timedOut = false;
    const finish = (err, val) => {
      if (done) return; done = true; clearTimeout(timer);
      if (err) { rmDir(); reject(err); } else resolve(val);
    };
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* yok */ } }, timeoutMs);
    child.on('message', m => { if (result == null) result = m; });
    child.on('error', err => { try { child.kill('SIGKILL'); } catch { /* yok */ } finish(workerError(`alt süreç hatası: ${err.message}`)); });
    child.on('exit', (code, signal) => {
      if (timedOut) return finish(workerError(`rapor alt süreci zaman aşımı (${Math.round(timeoutMs / 1000)} sn), durduruldu`));
      if (result && result.error) return finish(workerError(`rapor alt sürecinde hata: ${result.error}`));
      if (code !== 0 || !result) return finish(workerError(`rapor alt süreci öldü (kod ${code}${signal ? `, sinyal ${signal}` : ''}; heap sınırı ${maxOldSpaceMb} MB)`));
      const root = path.resolve(dir) + path.sep;
      const files = [];
      for (const f of result.files || []) {
        const p = path.resolve(String(f.path || ''));
        if (!p.startsWith(root)) return finish(workerError(`alt süreç geçici klasör dışında dosya döndürdü: ${f.name}`));
        files.push({ name: f.name, type: f.type, path: p, get buf() { return fs.readFileSync(p); } });
      }
      finish(null, { ...result, files, dir, cleanup: rmDir });
    });
    child.send({ job, opts, dir }, err => { if (err) { try { child.kill('SIGKILL'); } catch { /* yok */ } } });
  });
}

module.exports = { runInWorker, stripHeapOpts };
