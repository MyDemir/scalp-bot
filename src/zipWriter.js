'use strict';

/**
 * Küçük ZIP yazıcı (ek paket yok, Node zlib) — büyük CSV'leri bellekte metin olarak biriktirmeden sıkıştırır.
 * Sıkıştırılmış içerik BELLEKTE değil geçici diskte tutulur (512 MB makinede Buffer kopyaları OOM'a yol açmasın).
 *
 *   const z = createZipSet('veri-2026-H42', { maxBytes: ZIP_MAX_BYTES });
 *   const e = z.entry('tepeler.csv', '﻿id,symbol,…\n');   // başlık her parçada tekrarlanır
 *   await e.write('satır\n'); …; const files = await z.finish()
 *     → [{ name: 'veri-2026-H42.zip', type, path, get buf() }]   (buf her erişimde dosyayı okur)
 *   files.cleanup()   // geçici klasörü siler (z.cleanup() ile aynı) — çağıran finally içinde çağırır
 *
 * Her zip dosyası 30 MB'ın altında kalır (Telegram sınırı 50 MB): bir zip `maxBytes`'ı (sıkıştırılmış) aşarsa o anki dosya kapatılır ve
 * kalan satırlar yeni bir zip'e (`…-2.zip`, dosya adı `tepeler-2.csv`) yazılır.
 * Telefonda (Android / iOS Dosyalar) zip doğrudan açılır.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// Her zip parçası için tek sınır: kullanıcı kesin isteği her dosya < 30 MB (30.000.000 bayt).
// Kontrol her yazmadan sonra yapılır; kapanışta eklenen deflate kuyruğu, yerel başlık, merkez dizin ve son
// yazılan 256 KB'lık dilim sınırı aşabilir (toplam ~0,5 MB'tan az), bu yüzden varsayılan 2 MB pay bırakır.
const ZIP_HARD_LIMIT = 30_000_000;
const ZIP_MAX_BYTES = 28_000_000;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return ~c >>> 0;
}

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * Sıkıştırılmış tek dosya girdisi. `file` verilirse deflate çıktısı o geçici dosyaya akar (bellekte durmaz);
 * verilmezse eski davranış: sıkıştırılmış parçalar bellekte (end() → data Buffer).
 */
function createEntry(name, file = null) {
  const z = zlib.createDeflateRaw({ level: 6 });
  const chunks = [];
  let csize = 0, size = 0, crc = 0, pending = '';
  let done;
  if (file) {
    const ws = fs.createWriteStream(file);
    z.on('data', c => { csize += c.length; });
    done = new Promise((res, rej) => { ws.on('finish', res); ws.on('error', rej); z.on('error', rej); });
    z.pipe(ws);                                                   // ws doluysa pipe z'yi durdurur (backpressure)
  } else {
    z.on('data', c => { chunks.push(c); csize += c.length; });
    done = new Promise((res, rej) => { z.on('end', res); z.on('error', rej); });
  }
  async function flush() {
    if (!pending) return;
    const b = Buffer.from(pending, 'utf8');
    pending = '';
    crc = crc32(b, crc); size += b.length;
    if (!z.write(b)) await new Promise(r => z.once('drain', r));
  }
  return {
    name,
    get compressed() { return csize; },
    get size() { return size; },
    /** Metin ekler (256 KB'lık dilimlerle sıkıştırıcıya verilir) */
    async write(s) { pending += s; if (pending.length >= 256 * 1024) await flush(); },
    async end() {
      await flush(); z.end(); await done;
      return file ? { name, crc, size, csize, file } : { name, crc, size, csize, data: Buffer.concat(chunks) };
    },
  };
}

/** Yerel başlık + merkezi dizin kaydı (girdi başına) */
function headers(e, off, when) {
  const { time, date } = dosTime(when);
  const nm = Buffer.from(e.name, 'utf8');
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
  lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12); lh.writeUInt32LE(e.crc, 14);
  lh.writeUInt32LE(e.csize, 18); lh.writeUInt32LE(e.size, 22); lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
  ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14); ch.writeUInt32LE(e.crc, 16); ch.writeUInt32LE(e.csize, 20); ch.writeUInt32LE(e.size, 24);
  ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
  return { lh, nm, ch };
}
function endRecord(n, cdLen, cdOff) {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10);
  end.writeUInt32LE(cdLen, 12); end.writeUInt32LE(cdOff, 16);
  return end;
}

/** Girdilerden zip dosyası (Buffer) — bellekteki (data) girdiler için */
function zipBuffer(entries, when = new Date()) {
  const parts = [], central = [];
  let off = 0;
  for (const e of entries) {
    const { lh, nm, ch } = headers(e, off, when);
    parts.push(lh, nm, e.data);
    central.push(ch, nm);
    off += 30 + nm.length + e.data.length;
  }
  const cd = Buffer.concat(central);
  return Buffer.concat([...parts, cd, endRecord(entries.length, cd.length, off)]);
}

/** Girdi dosyalarından zip dosyasını diske yazar (veri 1 MB'lık dilimlerle kopyalanır; hepsi bellekte tutulmaz) */
function writeZipFile(entries, outFile, when = new Date()) {
  const fd = fs.openSync(outFile, 'w');
  try {
    const central = [], chunk = Buffer.allocUnsafe(1 << 20);
    let off = 0;
    for (const e of entries) {
      const { lh, nm, ch } = headers(e, off, when);
      fs.writeSync(fd, lh); fs.writeSync(fd, nm);
      const src = fs.openSync(e.file, 'r');
      try {
        let n;
        while ((n = fs.readSync(src, chunk, 0, chunk.length, null)) > 0) fs.writeSync(fd, chunk, 0, n);
      } finally { fs.closeSync(src); }
      central.push(ch, nm);
      off += 30 + nm.length + e.csize;
    }
    const cd = Buffer.concat(central);
    fs.writeSync(fd, cd); fs.writeSync(fd, endRecord(entries.length, cd.length, off));
  } finally { fs.closeSync(fd); }
}

/**
 * Boyut sınırlı zip kümesi. entry(ad, başlık) → { write(satır), rows } ;
 * finish() → [{ name, type, path, get buf() }] (+ .cleanup()). `dir` verilmezse os.tmpdir() altında mkdtemp.
 */
function createZipSet(base, { maxBytes = ZIP_MAX_BYTES, dir = null } = {}) {
  const ownDir = !dir;
  const tmp = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  if (!ownDir) fs.mkdirSync(tmp, { recursive: true });
  const created = [];                // kendi yarattığımız dosyalar (dir verilmişse yalnız bunlar silinir)
  let seq = 0;
  const tmpFile = ext => { const f = path.join(tmp, `${base}-${process.pid}-${++seq}${ext}`); created.push(f); return f; };
  const zips = [[]];                 // her biri tamamlanmış girdiler
  let used = 0;                      // geçerli zip'in sıkıştırılmış boyu (tamamlanmış girdiler)
  const open = [];
  function entry(fileName, header = '') {
    const dot = fileName.lastIndexOf('.');
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName, ext = dot > 0 ? fileName.slice(dot) : '';
    let part = 1, cur = createEntry(fileName, tmpFile('.part')), started = false;
    const h = {
      rows: 0,
      async write(line) {
        if (!started) { started = true; await cur.write(header); }
        await cur.write(line);
        h.rows++;
        if (used + cur.compressed > maxBytes) {            // sınır: bu parçayı kapat, yeni zip'te devam
          zips[zips.length - 1].push(await cur.end());
          zips.push([]); used = 0; part++;
          cur = createEntry(`${stem}-${part}${ext}`, tmpFile('.part')); started = false;
        }
      },
      ended: false,
      async end() {
        if (h.ended) return;
        h.ended = true;
        if (!started && part > 1) { await cur.end(); return; }   // sınırda bölündü, devam parçası boş: girdi eklenmez
        if (!started) await cur.write(header);
        const e = await cur.end(); zips[zips.length - 1].push(e); used += e.csize;
      },
    };
    open.push(h);
    return h;
  }
  function cleanup() {
    if (ownDir) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yok */ } }
    else for (const f of created) { try { fs.unlinkSync(f); } catch { /* yok */ } }
  }
  async function finish() {
    for (const h of open.splice(0)) await h.end();            // açık kalanlar (bitenler atlanır)
    const list = zips.filter(z => z.length);
    const out = list.map((z, i) => {
      const name = `${base}${list.length > 1 ? `-${i + 1}` : ''}.zip`;
      const file = tmpFile('.zip');
      writeZipFile(z, file);
      for (const e of z) { try { fs.unlinkSync(e.file); } catch { /* yok */ } }   // girdi verisi zip'e kopyalandı
      return { name, type: 'application/zip', path: file, get buf() { return fs.readFileSync(file); } };
    });
    out.cleanup = cleanup;
    return out;
  }
  return { entry, finish, cleanup, get dir() { return tmp; } };
}

module.exports = { ZIP_MAX_BYTES, ZIP_HARD_LIMIT, createZipSet, zipBuffer, createEntry, crc32 };
