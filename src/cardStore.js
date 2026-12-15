'use strict';

/**
 * Kart geçmişi — gönderilen her kart ve hareket uyarısı SQLite'a yazılır, sonrasında fiyat izlenir.
 *
 *   Dosya : <DB_PATH klasörü>/cards.db  (Fly'da /data → deploy sonrası korunur)
 *   Takip : karttan sonraki 5 / 15 / 30 / 60 dk'da (02.12.2026'dan beri takip 60 dk'da biter; 240 kolonları kalır, boş) fiyatın en düşük / en yüksek / kapanış değişimi (%),
 *           kart anındaki fiyata göre. Kazanç/kayıp hesabı YOK — sınıfları zamanla kıyaslamak için.
 *   Yeniden başlatma: yarım kalan takipler "eksik" işaretlenip kapatılır (kopukluk verisi uydurulmaz).
 *   Saklama: 90 gün.
 *   Seviye tepkisi (src/levelTouch.js): dirence alttan temas + sonraki 60 dk özeti, `touches` tablosu, 60 gün.
 *   Düşüş defteri (src/eventLog.js): pompa tepesinden düşüş (kartlı/kartsız) + tepe anındaki tüm göstergeler, `events`, 60 gün.
 *   Dip defteri (src/dipLog.js): düşüşteki dip adayı (döndü/devam/yatay) + dip anındaki tüm göstergeler, `dips`, 60 gün.
 *   Destek teması (src/supportTouch.js): desteğe ÜSTTEN temas + sonraki 60 dk, `stouches`, 60 gün.
 *
 * Hata olursa bot durmaz: yazma hataları loglanır, kart gönderimi etkilenmez.
 */

const path = require('path');
const fs   = require('fs');
const os   = require('os');

const MIN = 60_000;
const WINDOWS = [5, 15, 30, 60, 240];          // kart sonrası (dk) sütunları — eski veritabanına eksik sütunlar eklenir
const TRACK_MIN = 60;                          // kart takibi bu dakikada biter (done = 1); 240 sütunu yeni satırlarda boş (02.12.2026)
const TRACK_WINDOWS = WINDOWS.filter(w => w <= TRACK_MIN);
const KEEP_DAYS = 90;
const TOUCH_KEEP_DAYS = 60;
const EVENT_KEEP_DAYS = 60;
const DIP_KEEP_DAYS = 60;
const STOUCH_KEEP_DAYS = 60;
const PATH_KEEP_DAYS = 60;                     // paths: haftalık rapordan sonra purgeBefore ile silinir; bu 60 gün güvenlik ağı
const PATH_MIN = 60;                           // tepeden sonraki 1m yolu: en çok dakika (02.12.2026: 15 → 60; yollar.csv'de 16–60 sona)
const EVENT_WINDOWS = [5, 15, 30, 60, 240];    // tepe adayı sonrası (dk)
const TOUCH_SNAPS = [5, 15, 30];
const SETUP_COLS_DB = [['setup', 'INTEGER'], ['setupS', 'INTEGER'], ['setupPump', 'REAL'], ['v3S', 'INTEGER']];   // cards sonu (yalnız ADD COLUMN)               // seviye teması kısa pencereleri (60 dk ayrıca)

const COMPACT_FREE_BYTES = 50 * 1048576;       // açılışta boş sayfa bu kadarı aşarsa küçült
const DATA_TABLES = ['events', 'dips', 'stouches'];   // data = [ksId, v1, v2, …] (alan adları keysets'te); eski satırlar JSON nesne
const KEYSETS_SQL = 'CREATE TABLE IF NOT EXISTS keysets (id INTEGER PRIMARY KEY, keys TEXT NOT NULL UNIQUE)';
const KEYSET_CACHE_MAX = 5000;                 // önbellek sigortası: aşılırsa boşaltılır (eksikte tablodan okunur)

/** Şema (yalnız CREATE IF NOT EXISTS / ADD COLUMN) + WAL ile açar */
function initDb(Database, file) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, symbol TEXT NOT NULL, t INTEGER NOT NULL,
      seq INTEGER, price REAL NOT NULL, data TEXT,
      ${WINDOWS.map(w => `low${w} REAL, high${w} REAL, close${w} REAL,`).join('\n        ')}
      done INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS cards_t ON cards(t);
    CREATE INDEX IF NOT EXISTS cards_sym_t ON cards(symbol, t);
    CREATE TABLE IF NOT EXISTS touches (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, t INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT, value REAL,
      hits INTEGER, rsiok INTEGER, card INTEGER, emagap REAL,
      pb REAL, pbmin INTEGER, emamin INTEGER, brokemin INTEGER, brokeafterema INTEGER, held INTEGER,
      up REAL, dn REAL, c60 REAL, pb0 REAL, belowmin INTEGER
    );
    CREATE INDEX IF NOT EXISTS touches_t ON touches(t);
    CREATE TABLE IF NOT EXISTS paths (
      id TEXT PRIMARY KEY, symbol TEXT, t INTEGER, entry REAL, n INTEGER, data BLOB
    );
    CREATE INDEX IF NOT EXISTS paths_t ON paths(t);
  `);
  db.exec(`CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, t INTEGER NOT NULL, price REAL, dropt INTEGER, dropmin INTEGER,
      card INTEGER, cardgrade INTEGER, rsiok INTEGER, hits INTEGER, data TEXT,
      ${EVENT_WINDOWS.map(w => `low${w} REAL, high${w} REAL, close${w} REAL`).join(', ')}
    );
    CREATE INDEX IF NOT EXISTS events_t ON events(t);`);
  db.exec(`CREATE TABLE IF NOT EXISTS dips (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, t INTEGER NOT NULL, price REAL, bouncet INTEGER, bouncemin INTEGER,
      card INTEGER, cardgrade INTEGER, outcome TEXT, data TEXT,
      ${EVENT_WINDOWS.map(w => `low${w} REAL, high${w} REAL, close${w} REAL`).join(', ')}
    );
    CREATE INDEX IF NOT EXISTS dips_t ON dips(t);
    CREATE TABLE IF NOT EXISTS stouches (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, t INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT, value REAL, lvtouches INTEGER,
      card INTEGER, dip INTEGER, rally REAL, rallymin INTEGER, brokemin INTEGER, abovemin INTEGER, held INTEGER,
      up REAL, dn REAL, c60 REAL, wick0 REAL,
      ${TOUCH_SNAPS.map(w => `up${w} REAL, dn${w} REAL, c${w} REAL`).join(', ')}, data TEXT
    );
    CREATE INDEX IF NOT EXISTS stouches_t ON stouches(t);`);
  // Sonradan eklenen sütunlar (eski veritabanı): dibin indiği ortalama
  const tcols = new Set(db.prepare('PRAGMA table_info(touches)').all().map(c => c.name));
  for (const [c, type] of [['stop', 'TEXT'], ['stopdepth', 'REAL'], ['falling', 'INTEGER'], ['lvtouches', 'INTEGER'],
    ...TOUCH_SNAPS.flatMap(w => [[`pb${w}`, 'REAL'], [`dn${w}`, 'REAL'], [`c${w}`, 'REAL']]), ['pb0', 'REAL'], ['belowmin', 'INTEGER']]) {
    if (!tcols.has(c)) db.exec(`ALTER TABLE touches ADD COLUMN ${c} ${type}`);
  }
  const ecols = new Set(db.prepare('PRAGMA table_info(events)').all().map(c => c.name));
  if (!ecols.has('outcome')) db.exec('ALTER TABLE events ADD COLUMN outcome TEXT');
  // Sonradan eklenen pencereler (5 / 30 dk): eski tablolara sütun ekle
  const ccols = new Set(db.prepare('PRAGMA table_info(cards)').all().map(c => c.name));
  for (const [tbl, have, ws] of [['cards', ccols, WINDOWS], ['events', ecols, EVENT_WINDOWS]]) {
    for (const w of ws) for (const k of ['low', 'high', 'close']) if (!have.has(`${k}${w}`)) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${k}${w} REAL`);
  }
  // ⭐ v3 B kurulum kartı (25.11.2026): tablonun sonuna; eski satırlarda boş
  for (const [c, type] of SETUP_COLS_DB) if (!ccols.has(c)) db.exec(`ALTER TABLE cards ADD COLUMN ${c} ${type}`);
  db.exec(KEYSETS_SQL);
  return db;
}

function prepareSt(db) {
  return {
    insert: db.prepare('INSERT OR IGNORE INTO cards (id, kind, symbol, t, seq, price, data, setup, setupS, setupPump, v3S) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    upd: Object.fromEntries(WINDOWS.map(w => [w, db.prepare(`UPDATE cards SET low${w} = ?, high${w} = ?, close${w} = ?, done = ?, partial = ? WHERE id = ?`)])),
    close: db.prepare('UPDATE cards SET done = 1, partial = 1 WHERE id = ?'),
    recent: db.prepare("SELECT * FROM cards WHERE symbol = ? AND kind != 'long' ORDER BY t DESC LIMIT ?"),   // long kurulum kaydı /gecmis'te yok (15.12.2026)
    since: db.prepare('SELECT * FROM cards WHERE t >= ? ORDER BY t'),
    prune: db.prepare('DELETE FROM cards WHERE t < ?'),
    tIns: db.prepare(`INSERT OR IGNORE INTO touches (id, symbol, t, name, kind, value, hits, rsiok, card, emagap, pb, pbmin, emamin, brokemin, brokeafterema, held, up, dn, c60, stop, stopdepth, falling, lvtouches${TOUCH_SNAPS.map(w => `, pb${w}, dn${w}, c${w}`).join('')}, pb0, belowmin)
      VALUES (@id, @symbol, @t, @name, @kind, @value, @hits, @rsiok, @card, @emagap, @pb, @pbmin, @emamin, @brokemin, @brokeafterema, @held, @up, @dn, @c60, @stop, @stopdepth, @falling, @lvtouches${TOUCH_SNAPS.map(w => `, @pb${w}, @dn${w}, @c${w}`).join('')}, @pb0, @belowmin)`),
    tSince: db.prepare('SELECT * FROM touches WHERE t >= ? ORDER BY t'),
    eIns: db.prepare(`INSERT OR IGNORE INTO events (id, symbol, t, price, dropt, dropmin, card, cardgrade, rsiok, hits, data, outcome, ${EVENT_WINDOWS.map(w => `low${w}, high${w}, close${w}`).join(', ')})
      VALUES (@id, @symbol, @t, @price, @dropt, @dropmin, @card, @cardgrade, @rsiok, @hits, @data, @outcome, ${EVENT_WINDOWS.map(w => `@low${w}, @high${w}, @close${w}`).join(', ')})`),
    eSince: db.prepare('SELECT * FROM events WHERE t >= ? ORDER BY t'),
    ePrune: db.prepare('DELETE FROM events WHERE t < ?'),
    tPrune: db.prepare('DELETE FROM touches WHERE t < ?'),
    pIns: db.prepare('INSERT OR IGNORE INTO paths (id, symbol, t, entry, n, data) VALUES (?, ?, ?, ?, ?, ?)'),
    pPrune: db.prepare('DELETE FROM paths WHERE t < ?'),
    dIns: db.prepare(`INSERT OR IGNORE INTO dips (id, symbol, t, price, bouncet, bouncemin, card, cardgrade, outcome, data, ${EVENT_WINDOWS.map(w => `low${w}, high${w}, close${w}`).join(', ')})
      VALUES (@id, @symbol, @t, @price, @bouncet, @bouncemin, @card, @cardgrade, @outcome, @data, ${EVENT_WINDOWS.map(w => `@low${w}, @high${w}, @close${w}`).join(', ')})`),
    dPrune: db.prepare('DELETE FROM dips WHERE t < ?'),
    sIns: db.prepare(`INSERT OR IGNORE INTO stouches (id, symbol, t, name, kind, value, lvtouches, card, dip, rally, rallymin, brokemin, abovemin, held, up, dn, c60, wick0${TOUCH_SNAPS.map(w => `, up${w}, dn${w}, c${w}`).join('')}, data)
      VALUES (@id, @symbol, @t, @name, @kind, @value, @lvtouches, @card, @dip, @rally, @rallymin, @brokemin, @abovemin, @held, @up, @dn, @c60, @wick0${TOUCH_SNAPS.map(w => `, @up${w}, @dn${w}, @c${w}`).join('')}, @data)`),
    sPrune: db.prepare('DELETE FROM stouches WHERE t < ?'),
    // Panel (salt okunur): mevcut indeksler yeter (cards_t, touches_t, events_t, paths PK)
    rCards: db.prepare("SELECT * FROM cards WHERE kind = 'card' ORDER BY t DESC LIMIT ?"),
    rTouches: db.prepare('SELECT * FROM touches ORDER BY t DESC LIMIT ?'),
    rEvents: db.prepare('SELECT e.*, EXISTS(SELECT 1 FROM paths p WHERE p.id = e.id) AS haspath FROM events e ORDER BY e.t DESC LIMIT ?'),
    rEventsBy: db.prepare('SELECT e.*, EXISTS(SELECT 1 FROM paths p WHERE p.id = e.id) AS haspath FROM events e WHERE COALESCE(e.outcome, \'düştü\') = ? ORDER BY e.t DESC LIMIT ?'),
    pById: db.prepare('SELECT * FROM paths WHERE id = ?'),
    oCard: db.prepare("SELECT MIN(t) AS t FROM cards WHERE kind = 'card'"),
    oEvent: db.prepare('SELECT MIN(t) AS t FROM events'),
    oTouch: db.prepare('SELECT MIN(t) AS t FROM touches'),
  };
}

/**
 * Alan adı kümeleri: nesne → '[ksId, v1, v2, …]' (undefined → null); keys = JSON dizi metni, keysets tablosunda bir kez.
 * Okuma: '[' → keyset ile nesne, '{' → eski biçim JSON.parse. Önbellek: keys metni → id, id → keys dizisi.
 */
function createKeysets(getDb) {
  const byText = new Map(), byId = new Map();
  let q = null, qDb = null;
  const prep = () => {
    const db = getDb();
    if (!db) throw new Error('veritabanı kapalı');
    if (qDb !== db) {
      qDb = db;
      q = { ins: db.prepare('INSERT OR IGNORE INTO keysets (keys) VALUES (?)'), id: db.prepare('SELECT id FROM keysets WHERE keys = ?'), keys: db.prepare('SELECT keys FROM keysets WHERE id = ?') };
    }
    return q;
  };
  const remember = (txt, id, keys) => {
    if (byId.size >= KEYSET_CACHE_MAX) { byText.clear(); byId.clear(); }
    byText.set(txt, id); byId.set(id, keys);
  };
  function idOf(keys) {
    const txt = JSON.stringify(keys);
    let id = byText.get(txt);
    if (id != null) return id;
    const x = prep();
    x.ins.run(txt);
    id = x.id.get(txt).id;
    remember(txt, id, keys);
    return id;
  }
  function keysOf(id) {
    let keys = byId.get(id);
    if (keys) return keys;
    const r = prep().keys.get(id);
    if (!r) return null;
    keys = JSON.parse(r.keys);
    remember(r.keys, id, keys);
    return keys;
  }
  return {
    encode(obj) {
      const o = obj ?? {};
      const keys = Object.keys(o);
      const arr = new Array(keys.length + 1);
      arr[0] = idOf(keys);
      for (let i = 0; i < keys.length; i++) { const v = o[keys[i]]; arr[i + 1] = v === undefined ? null : v; }
      return JSON.stringify(arr);
    },
    decode(s) {
      if (!s) return {};
      try {
        if (s[0] !== '[') return JSON.parse(s);
        const a = JSON.parse(s), keys = keysOf(a[0]);
        if (!keys) return {};
        const o = {};
        for (let i = 0; i < keys.length; i++) {
          const v = i + 1 < a.length ? a[i + 1] : null;
          if (keys[i] === '__proto__') Object.defineProperty(o, '__proto__', { value: v, enumerable: true, writable: true, configurable: true });
          else o[keys[i]] = v;
        }
        return o;
      } catch { return {}; }
    },
    reset() { byText.clear(); byId.clear(); q = null; qDb = null; },
    size: () => byId.size,
  };
}

/** Eski biçim (JSON nesne) data satırı var mı (events / dips / stouches) */
function hasLegacy(db) {
  return DATA_TABLES.some(t => db.prepare(`SELECT EXISTS(SELECT 1 FROM ${t} WHERE substr(data, 1, 1) = '{') AS x`).get().x === 1);
}

/** Eski biçim satırları yeni biçime çevirir; 500'lük parça, parça başına bir transaction (tüm tablo belleğe alınmaz) → çevrilen satır */
function convertLegacy(db, batch = 500) {
  const ks = createKeysets(() => db);
  let n = 0;
  for (const t of DATA_TABLES) {
    const sel = db.prepare(`SELECT rowid AS r, data FROM ${t} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
    const upd = db.prepare(`UPDATE ${t} SET data = ? WHERE rowid = ?`);
    const run = db.transaction(rows => {
      for (const x of rows) {
        if (typeof x.data !== 'string' || x.data[0] !== '{') continue;
        let o; try { o = JSON.parse(x.data); } catch { continue; }
        upd.run(ks.encode(o), x.r); n++;
      }
    });
    let last = 0;
    for (;;) {
      const rows = sel.all(last, batch);
      if (!rows.length) break;
      last = rows[rows.length - 1].r;
      run(rows);
      if (rows.length < batch) break;
    }
  }
  return n;
}

function defaultFile() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'signals.db');
  return process.env.CARDS_DB_PATH || path.join(path.dirname(dbPath), 'cards.db');
}

/**
 * @param {object} o
 * @param {boolean} [o.recover=true]  açılışta yarım takipleri "eksik" kapat (yalnız bot; dışa aktarma gibi yan araçlar false)
 */
function createCardStore({ file = defaultFile(), logger = console, recover = true, statfs = null, tmpDir = null, vacuum = null } = {}) {
  let db = null, Database = null;
  const ks = createKeysets(() => db);
  const dec = s => ks.decode(s);
  try {
    Database = require('better-sqlite3');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    db = initDb(Database, file);
    // Açılışta yarım takipler kapanır; 60 dk penceresi dolmuşsa (takip artık 60 dk) eksik sayılmaz
    const n = recover ? db.prepare('UPDATE cards SET done = 1, partial = CASE WHEN close60 IS NULL THEN 1 ELSE 0 END WHERE done = 0').run().changes : 0;
    if (n) logger.log(`[GEÇMİŞ] Yeniden başlatma: ${n} yarım takip "eksik" olarak kapatıldı`);
  } catch (err) {
    logger.error(`[GEÇMİŞ] ${file} açılamadı (${err.message}) — kart geçmişi KAPALI, bot çalışmaya devam ediyor`);
    try { db?.close(); } catch { /* yok */ }
    db = null;
  }

  let st = db && prepareSt(db);

  // ── Küçültme (VACUUM INTO geçici kopya + eski biçim satırları dönüştürme + dosya takası) ──
  const freeOf = dir => { const x = (statfs || fs.statfsSync)(dir); return Number(x.bavail) * Number(x.bsize); };
  const MB = b => `${(b / 1048576).toFixed(1)} MB`;
  const rmQuiet = f => { try { fs.rmSync(f, { force: true }); } catch { /* yok */ } };
  const fsyncFile = f => { const fd = fs.openSync(f, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
  const fsyncDir = d => { try { const fd = fs.openSync(d, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch { /* bazı FS'lerde yok */ } };
  function reopen(f) {
    db = initDb(Database, f);
    st = prepareSt(db);
    ks.reset();
  }

  /**
   * Veritabanını geçici klasörde küçültür (VACUUM INTO), kopyada eski biçim (JSON nesne) data satırlarını dizi biçimine
   * çevirir, kopyayı VACUUM'lar ve cards.db ile takas eder. Kaynağa dokunulmadan olan hatada eski dosyayla devam edilir.
   * Store nesnesi aynı kalır; db / st / keyset önbelleği yenilenir.
   * @returns {{before:number, after:number, converted:number, risky:boolean}|null}  null = yapılmadı (loglandı)
   */
  function compact(reason) {
    if (!db) return null;
    const tdir = tmpDir || os.tmpdir();
    let tmp = null, copy = null, srcClosed = false, srcGone = false;
    const t0 = Date.now();
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      const before = fs.statSync(file).size;
      const tFree = freeOf(tdir);
      if (tFree < before * 1.2) {
        logger.error(`[GEÇMİŞ] küçültme atlandı (${reason}): geçici klasörde yer yok (${MB(tFree)} boş, gereken ${MB(before * 1.2)})`);
        return null;
      }
      tmp = path.join(tdir, `cards-compact-${process.pid}-${Date.now()}.db`);
      rmQuiet(tmp);
      db.prepare('VACUUM INTO ?').run(tmp);
      copy = new Database(tmp);
      copy.exec(KEYSETS_SQL);
      const converted = convertLegacy(copy);
      copy.exec('VACUUM');
      copy.close(); copy = null;
      const after = fs.statSync(tmp).size;
      const dir = path.dirname(file);
      const dFree = freeOf(dir);
      const walSize = ['-wal', '-shm'].reduce((a, x) => a + (fs.existsSync(file + x) ? fs.statSync(file + x).size : 0), 0);
      const risky = dFree < after * 1.1;
      if (risky && dFree + before + walSize < after * 1.05) throw new Error(`/data'da kopya için yer yok (${MB(dFree)} boş, kopya ${MB(after)})`);
      db.close(); db = null; srcClosed = true;
      if (!risky) {
        const nf = file + '.new';
        rmQuiet(nf);
        fs.copyFileSync(tmp, nf);
        fsyncFile(nf);
        rmQuiet(file + '-wal'); rmQuiet(file + '-shm');
        fs.renameSync(nf, file);
        srcGone = true;
        fsyncDir(dir);
      } else {
        logger.error(`[GEÇMİŞ] RİSKLİ takas (${reason}): /data'da ${MB(dFree)} boş, kopya ${MB(after)} — cards.db silinip kopya yazılıyor; kopya ${tmp}'de duruyor`);
        rmQuiet(file + '-wal'); rmQuiet(file + '-shm');
        fs.rmSync(file);
        srcGone = true;
        fs.copyFileSync(tmp, file);
        fsyncFile(file);
        fsyncDir(dir);
      }
      rmQuiet(tmp);
      reopen(file);
      logger.log(`[GEÇMİŞ] küçültme (${reason}): ${MB(before)} → ${MB(after)}, ${converted} satır yeni biçime çevrildi${risky ? ' (riskli yol)' : ''}, ${((Date.now() - t0) / 1000).toFixed(1)} sn`);
      return { before, after, converted, risky };
    } catch (err) {
      try { copy?.close(); } catch { /* yok */ }
      if (!srcClosed) {
        if (tmp) rmQuiet(tmp);
        logger.error(`[GEÇMİŞ] küçültme yapılamadı (${reason}): ${err.message} — eski dosyayla devam`);
        return null;
      }
      if (!srcGone) {
        rmQuiet(file + '.new');
        if (tmp) rmQuiet(tmp);
        logger.error(`[GEÇMİŞ] takas yapılamadı (${reason}): ${err.message} — eski dosya yeniden açılıyor`);
        try { reopen(file); } catch (e2) { db = null; st = null; logger.error(`[GEÇMİŞ] ${file} yeniden açılamadı (${e2.message}) — kart geçmişi KAPALI`); }
        return null;
      }
      // Kaynak silindi, kopya yazılamadı: kopyayla (geçici klasörde) devam; kalıcı değil
      logger.error(`[GEÇMİŞ] RİSKLİ takas yarıda kaldı (${reason}): ${err.message} — cards.db yok, geçici kopya ${tmp} ile devam (yeniden başlatmada kaybolur; elle ${file}'a kopyalanmalı)`);
      try { if (!fs.existsSync(tmp)) throw new Error(`${tmp} yok`); reopen(tmp); } catch (e2) { db = null; st = null; logger.error(`[GEÇMİŞ] geçici kopya açılamadı (${e2.message}) — kart geçmişi KAPALI`); }
      return null;
    }
  }

  // Açılışta (yalnız bot): eski biçim satır varsa ya da boş sayfa > 50 MB ise tek seferlik dönüştürme + küçültme
  if (db && recover) {
    try {
      const legacy = hasLegacy(db);
      const freeB = db.pragma('freelist_count', { simple: true }) * db.pragma('page_size', { simple: true });
      if (legacy || freeB > COMPACT_FREE_BYTES) compact(legacy ? 'eski biçim satırlar' : `boş sayfa ${MB(freeB)}`);
    } catch (err) { logger.error(`[GEÇMİŞ] küçültme denetimi: ${err.message}`); }
  }

  const open = new Map();   // symbol → [{ id, t, price, lo, hi, last, rec }]
  let openN = 0;

  function safe(fn, label) {
    if (!db) return null;
    try { return fn(); } catch (err) { logger.error(`[GEÇMİŞ] ${label}: ${err.message}`); return null; }
  }

  /** rowid ile parça parça okuma; parçalar arasında olay döngüsüne nefes (setImmediate) */
  async function chunked(table, since, until, batch, map, fn) {
    if (!db) return 0;
    const q = db.prepare(`SELECT rowid AS _rid, * FROM ${table} WHERE rowid > ? AND t >= ? AND t < ? ORDER BY rowid LIMIT ?`);
    let last = 0, n = 0;
    for (;;) {
      const rows = safe(() => q.all(last, since, until, batch), 'sorgu') || [];
      if (!rows.length) break;
      last = rows[rows.length - 1]._rid;
      for (const r of rows) { const x = fn(map(r)); if (x && typeof x.then === 'function') await x; n++; }
      if (rows.length < batch) break;
      await new Promise(res => setImmediate(res));
    }
    return n;
  }

  function track(id, symbol, t, price, kind = 'card') {
    if (!open.has(symbol)) open.set(symbol, []);
    open.get(symbol).push({ id, kind, t, price, lo: Infinity, hi: -Infinity, last: null, rec: {} });
    openN++;
  }

  return {
    enabled: () => Boolean(db),

    /** @param {object} row  { id, kind:'card'|'move'|'long' (long kurulum kaydı, yalnız kayıt), symbol, t, seq, price, data, setup?:0|1, setupS?, setupPump?, v3S? } */
    add(row) {
      const r = safe(() => st.insert.run(row.id, row.kind, row.symbol, row.t, row.seq ?? null, row.price, JSON.stringify(row.data ?? {}),
        row.setup ?? null, row.setupS ?? null, row.setupPump ?? null, row.v3S ?? null), 'kayıt');
      if (r && r.changes) track(row.id, row.symbol, row.t, row.price, row.kind);
    },

    /** Kapanmış her 1m mumda çağrılır (takipteki kartların sonrası) */
    onCandle(symbol, c) {
      const arr = open.get(symbol);
      if (!arr || !arr.length) return;
      for (let k = arr.length - 1; k >= 0; k--) {
        const e = arr[k];
        if (c.t < e.t) continue;                           // kart anından önceki mum
        if (c.l < e.lo) e.lo = c.l;
        if (c.h > e.hi) e.hi = c.h;
        e.last = c.c;
        const elapsed = c.t + MIN - e.t;
        for (const w of TRACK_WINDOWS) {
          if (e.rec[w] || elapsed < w * MIN) continue;
          const p = e.price;
          e.rec[w] = true;
          const done = w === TRACK_MIN ? 1 : 0;
          safe(() => st.upd[w].run((e.lo - p) / p * 100, (e.hi - p) / p * 100, (e.last - p) / p * 100, done, 0, e.id), 'takip');
        }
        if (e.rec[TRACK_MIN]) { arr.splice(k, 1); openN--; }
      }
      if (!arr.length) open.delete(symbol);
    },

    /** Mum gelmeyen (evrenden çıkan) coinlerin süresi dolan takiplerini kapatır */
    sweep(now = Date.now()) {
      for (const [sym, arr] of open) {
        for (let k = arr.length - 1; k >= 0; k--) {
          if (now - arr[k].t > (TRACK_MIN + 15) * MIN) {
            safe(() => st.close.run(arr[k].id), 'kapatma');
            arr.splice(k, 1); openN--;
          }
        }
        if (!arr.length) open.delete(sym);
      }
      safe(() => st.prune.run(now - KEEP_DAYS * 86_400_000), 'temizlik');
      safe(() => st.tPrune.run(now - TOUCH_KEEP_DAYS * 86_400_000), 'temizlik');
      safe(() => st.ePrune.run(now - EVENT_KEEP_DAYS * 86_400_000), 'temizlik');
      safe(() => st.pPrune.run(now - PATH_KEEP_DAYS * 86_400_000), 'temizlik');
      safe(() => st.dPrune.run(now - DIP_KEEP_DAYS * 86_400_000), 'temizlik');
      safe(() => st.sPrune.run(now - STOUCH_KEEP_DAYS * 86_400_000), 'temizlik');
    },

    /** Seviye tepkisi olayı (src/levelTouch.js finish() çıktısı) */
    addTouch(e) {
      safe(() => st.tIns.run({
        id: e.id, symbol: e.symbol, t: e.t, name: e.name, kind: e.kind ?? null, value: e.value,
        hits: e.hits, rsiok: e.rsiOk ? 1 : 0, card: e.card ? 1 : 0, emagap: e.emaGap ?? null,
        pb: e.pb, pbmin: e.pbMin, emamin: e.emaMin ?? null, brokemin: e.brokeMin ?? null, brokeafterema: e.brokeAfterEma ? 1 : 0,
        held: e.held ? 1 : 0, up: e.up, dn: e.dn, c60: e.c60,
        stop: e.stop ?? null, stopdepth: e.stopDepth ?? null, falling: e.falling ? 1 : 0, lvtouches: e.lvTouches ?? null,
        ...Object.fromEntries(TOUCH_SNAPS.flatMap(w => ['pb', 'dn', 'c'].map(k => [`${k}${w}`, e[`${k}${w}`] ?? null]))),
        pb0: e.pb0 ?? null, belowmin: e.belowMin ?? null,
      }), 'seviye kaydı');
    },
    /** Düşüş olayı (src/eventLog.js finish() çıktısı) */
    addEvent(e) {
      const row = { id: e.id, symbol: e.symbol, t: e.t, price: e.price, dropt: e.dropT, dropmin: e.dropMin, card: e.card ? 1 : 0,
        cardgrade: e.cardGrade ?? null, rsiok: e.feat?.rsiOk ? 1 : 0, hits: e.feat?.hits ?? null, data: ks.encode(e.feat ?? {}), outcome: e.outcome ?? 'düştü' };
      for (const w of EVENT_WINDOWS) for (const k of ['low', 'high', 'close']) row[`${k}${w}`] = e.out?.[w]?.[k] ?? null;
      safe(() => st.eIns.run(row), 'düşüş kaydı');
    },
    /** Dip olayı (src/dipLog.js finish() çıktısı) — hata loglanır, bot devam eder */
    addDip(e) {
      if (!db) return;
      try {
        const row = { id: e.id, symbol: e.symbol, t: e.t, price: e.price, bouncet: e.bounceT ?? null, bouncemin: e.bounceMin ?? null, card: e.card ? 1 : 0,
          cardgrade: e.cardGrade ?? null, outcome: e.outcome ?? null, data: ks.encode(e.feat ?? {}) };
        for (const w of EVENT_WINDOWS) for (const k of ['low', 'high', 'close']) row[`${k}${w}`] = e.out?.[w]?.[k] ?? null;
        st.dIns.run(row);
      } catch (err) { logger.error(`[DİP] kayıt: ${err.message}`); }
    },
    /** Destek teması (src/supportTouch.js finish() çıktısı); göstergeler data (JSON) */
    addSTouch(e) {
      if (!db) return;
      try {
        const { id, symbol, t, name, kind, value, lvTouches, card, dip, rally, rallyMin, brokeMin, aboveMin, held, up, dn, c60, wick0, ...rest } = e;
        const row = { id, symbol, t, name, kind: kind ?? null, value, lvtouches: lvTouches ?? null, card: card ? 1 : 0, dip: dip == null ? null : dip ? 1 : 0,
          rally: rally ?? null, rallymin: rallyMin ?? null, brokemin: brokeMin ?? null, abovemin: aboveMin ?? null, held: held ? 1 : 0,
          up: up ?? null, dn: dn ?? null, c60: c60 ?? null, wick0: wick0 ?? null };
        for (const w of TOUCH_SNAPS) for (const k of ['up', 'dn', 'c']) { row[`${k}${w}`] = rest[`${k}${w}`] ?? null; delete rest[`${k}${w}`]; }
        row.data = ks.encode(rest);
        st.sIns.run(row);
      } catch (err) { logger.error(`[DESTEK] kayıt: ${err.message}`); }
    },
    /** Dip adaylarını PARÇA PARÇA okur (forEachEvent gibi). fn(dip) → (async olabilir) */
    async forEachDip({ since = 0, until = Number.MAX_SAFE_INTEGER, batch = 100 } = {}, fn) {
      return chunked('dips', since, until, batch, r => rowToDip(r, dec), fn);
    },
    /** Destek temaslarını PARÇA PARÇA okur (500'lük). fn(temas) → (async olabilir) */
    async forEachSTouch({ since = 0, until = Number.MAX_SAFE_INTEGER, batch = 500 } = {}, fn) {
      return chunked('stouches', since, until, batch, r => rowToSTouch(r, dec), fn);
    },
    /** Tepe sonrası 1m yolu (eventLog onPath): buf = Float32Array [h%, l%, c%] × n, girişe göre */
    addPath(r) {
      safe(() => st.pIns.run(r.id, r.symbol, r.t, r.entry, r.n, Buffer.from(r.buf.buffer, r.buf.byteOffset, r.buf.byteLength)), 'yol kaydı');
    },
    /**
     * Haftalık rapordan sonra: cutoff'tan önceki kartlar, temaslar ve düşüşler silinir; disk VACUUM ile geri alınır.
     * Bellekteki takipte olan (cutoff'tan önceki) kartlar da bırakılır.
     */
    purgeBefore(cutoff) {
      const r = safe(() => ({
        cards: db.prepare('DELETE FROM cards WHERE t < ?').run(cutoff).changes,
        touches: db.prepare('DELETE FROM touches WHERE t < ?').run(cutoff).changes,
        events: db.prepare('DELETE FROM events WHERE t < ?').run(cutoff).changes,
        paths: db.prepare('DELETE FROM paths WHERE t < ?').run(cutoff).changes,
        dips: db.prepare('DELETE FROM dips WHERE t < ?').run(cutoff).changes,
        stouches: db.prepare('DELETE FROM stouches WHERE t < ?').run(cutoff).changes,
      }), 'silme');
      for (const [sym, arr] of open) {
        for (let k = arr.length - 1; k >= 0; k--) if (arr[k].t < cutoff) { arr.splice(k, 1); openN--; }
        if (!arr.length) open.delete(sym);
      }
      if (!r) return null;                       // silme başarısız: çağıran (haftalık iş) yeniden dener
      // Disk geri kazanımı: normal VACUUM (yerinde, geçici dosya ister); hata (ör. disk dolu) → VACUUM INTO geçici kopya + takas
      try { db.pragma('wal_checkpoint(TRUNCATE)'); (vacuum || (d => d.exec('VACUUM')))(db); }
      catch (err) { logger.error(`[GEÇMİŞ] vacuum: ${err.message} — geçici kopya ile küçültme deneniyor`); compact('silme sonrası'); }
      return r;
    },
    /** Elle / test: küçültme yardımcısı (VACUUM INTO + dönüştürme + takas); sonuç ya da null */
    compact: (reason = 'elle') => compact(reason),
    eventsSince: t => (safe(() => st.eSince.all(t), 'sorgu') || []).map(r => rowToEvent(r, dec)),
    /**
     * Tepe adaylarını PARÇA PARÇA okur (bellek: bir parça) — haftalık rapor, /kacan, /teyit, /disaaktar.
     * Parçalar arasında olay döngüsüne nefes aldırılır (mum işleme gecikmesin). fn(olay) → (async olabilir)
     * @param {{since?:number, until?:number, outcome?:string, batch?:number}} o
     * @returns {Promise<number>} okunan satır
     */
    async forEachEvent({ since = 0, until = Number.MAX_SAFE_INTEGER, outcome = null, batch = 100 } = {}, fn) {
      if (!db) return 0;
      const q = db.prepare(`SELECT rowid AS _rid, * FROM events WHERE rowid > ? AND t >= ? AND t < ?${outcome ? ' AND outcome = ?' : ''} ORDER BY rowid LIMIT ?`);
      let last = 0, n = 0;
      for (;;) {
        const rows = safe(() => (outcome ? q.all(last, since, until, outcome, batch) : q.all(last, since, until, batch)), 'sorgu') || [];
        if (!rows.length) break;
        last = rows[rows.length - 1]._rid;
        for (const r of rows) { const x = fn(rowToEvent(r, dec)); if (x && typeof x.then === 'function') await x; n++; }
        if (rows.length < batch) break;
        await new Promise(res => setImmediate(res));
      }
      return n;
    },
    /**
     * Kartları (ve 'move' kayıtlarını) PARÇA PARÇA okur — `since(t)` ile AYNI sıra (t, eşitlikte rowid), ama bir parça kadar bellek.
     * fn(rowToStat satırı) → (async olabilir); parçalar arasında olay döngüsüne nefes (setImmediate). Yalnız okuma.
     * @param {{since?:number, until?:number, batch?:number}} o  since ≤ t < until
     * @returns {Promise<number>} okunan satır
     */
    async forEachCard({ since = 0, until = Number.MAX_SAFE_INTEGER, batch = 200 } = {}, fn) {
      if (!db) return 0;
      const q = db.prepare('SELECT rowid AS _rid, * FROM cards WHERE t >= ? AND t < ? AND (t > ? OR (t = ? AND rowid > ?)) ORDER BY t, rowid LIMIT ?');
      let lastT = Number.MIN_SAFE_INTEGER, lastR = 0, n = 0;
      for (;;) {
        const rows = safe(() => q.all(since, until, lastT, lastT, lastR, batch), 'sorgu') || [];
        if (!rows.length) break;
        lastT = rows[rows.length - 1].t; lastR = rows[rows.length - 1]._rid;
        for (const r of rows) { const x = fn(rowToStat(r)); if (x && typeof x.then === 'function') await x; n++; }
        if (rows.length < batch) break;
        await new Promise(res => setImmediate(res));
      }
      return n;
    },
    /** Yolları PARÇA PARÇA okur. fn({id, symbol, t, entry, n, buf:Float32Array}) → (async olabilir) */
    async forEachPath({ since = 0, until = Number.MAX_SAFE_INTEGER, batch = 500 } = {}, fn) {
      if (!db) return 0;
      const q = db.prepare('SELECT rowid AS _rid, * FROM paths WHERE rowid > ? AND t >= ? AND t < ? ORDER BY rowid LIMIT ?');
      let last = 0, n = 0;
      for (;;) {
        const rows = safe(() => q.all(last, since, until, batch), 'sorgu') || [];
        if (!rows.length) break;
        last = rows[rows.length - 1]._rid;
        for (const r of rows) {
          const b = r.data;
          const buf = b ? new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) : new Float32Array(0);
          const x = fn({ id: r.id, symbol: r.symbol, t: r.t, entry: r.entry, n: r.n, buf });
          if (x && typeof x.then === 'function') await x;
          n++;
        }
        if (rows.length < batch) break;
        await new Promise(res => setImmediate(res));
      }
      return n;
    },
    /** Sonuca göre aday sayısı { düştü, devam, yatay } */
    eventCounts({ since = 0, until = Number.MAX_SAFE_INTEGER } = {}) {
      const rows = safe(() => db.prepare("SELECT COALESCE(outcome, 'düştü') AS o, COUNT(*) AS n FROM events WHERE t >= ? AND t < ? GROUP BY o").all(since, until), 'sorgu') || [];
      return Object.fromEntries(rows.map(r => [r.o, r.n]));
    },
    touchesSince: t => (safe(() => st.tSince.all(t), 'sorgu') || []).map(rowToTouch),
    /**
     * Seviye temaslarını PARÇA PARÇA okur (haftalık rapor, /disaaktar) — haftada on binlerce satır tek seferde
     * okunup kopyalanınca bellek yüzlerce MB şişiyordu (2026-10-26 heap taşması). fn(temas) → (async olabilir)
     * @param {{since?:number, until?:number, batch?:number}} o
     * @returns {Promise<number>} okunan satır
     */
    async forEachTouch({ since = 0, until = Number.MAX_SAFE_INTEGER, batch = 500 } = {}, fn) {
      if (!db) return 0;
      const q = db.prepare('SELECT rowid AS _rid, * FROM touches WHERE rowid > ? AND t >= ? AND t < ? ORDER BY rowid LIMIT ?');
      let last = 0, n = 0;
      for (;;) {
        const rows = safe(() => q.all(last, since, until, batch), 'sorgu') || [];
        if (!rows.length) break;
        last = rows[rows.length - 1]._rid;
        for (const r of rows) { const x = fn(rowToTouch(r)); if (x && typeof x.then === 'function') await x; n++; }
        if (rows.length < batch) break;
        await new Promise(res => setImmediate(res));
      }
      return n;
    },

    /** Panel: en yeni kartlar (yalnız kind='card'), rowToStat biçimi */
    recentCards: limit => (safe(() => st.rCards.all(clampLimit(limit)), 'sorgu') || []).map(rowToStat),
    /** Panel: en yeni seviye temasları */
    recentTouches: limit => (safe(() => st.rTouches.all(clampLimit(limit)), 'sorgu') || []).map(rowToTouch),
    /** Panel: en yeni tepe adayları (+ hasPath: tepe sonrası 1m yol kaydı var mı); outcome verilirse yalnız o sonuç */
    recentEvents: (limit, outcome = null) => (safe(() => (outcome ? st.rEventsBy.all(String(outcome), clampLimit(limit)) : st.rEvents.all(clampLimit(limit))), 'sorgu') || [])
      .map(r => ({ ...rowToEvent(r, dec), hasPath: Boolean(r.haspath) })),
    /** Panel: tek yol { id, symbol, t, entry, n, buf:Float32Array [h%,l%,c%]×n } ya da null */
    pathById: id => {
      const r = safe(() => st.pById.get(String(id)), 'sorgu');
      if (!r) return null;
      const b = r.data;
      const buf = b ? new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) : new Float32Array(0);
      return { id: r.id, symbol: r.symbol, t: r.t, entry: r.entry, n: r.n, buf };
    },
    /** Panel: kayıtların en eski zamanı { card, event, touch } (kayıt yoksa null) */
    oldest: () => ({
      card: safe(() => st.oCard.get()?.t ?? null, 'sorgu') ?? null,
      event: safe(() => st.oEvent.get()?.t ?? null, 'sorgu') ?? null,
      touch: safe(() => st.oTouch.get()?.t ?? null, 'sorgu') ?? null,
    }),

    // ── Panel ek okumaları (salt okunur; şema ve saklama değişmez) ──
    /**
     * Panel: süzgeçli kart listesi, en yeni başta; kayıt kimliği (`id`, 📋 Detay için) eklenir.
     * symbol verilirse cards_sym_t, verilmezse cards_t indeksi. kind: 'card' | 'move' | null (hepsi; long kurulum kaydı hariç).
     */
    cardsBy({ symbol = null, kind = 'card', limit = 50 } = {}) {
      const where = [symbol ? 'symbol = ?' : null, kind ? 'kind = ?' : "kind != 'long'"].filter(Boolean);
      const sql = `SELECT * FROM cards${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY t DESC LIMIT ?`;
      const args = [symbol, kind].filter(x => x != null).map(String);
      return (safe(() => db.prepare(sql).all(...args, clampLimit(limit)), 'sorgu') || []).map(r => ({ ...rowToStat(r), id: r.id }));
    },
    /** Panel: bir coinin `since` sonrasındaki tepe adayları (events_t aralığıyla sınırlı tarama) */
    eventsOf: (symbol, since, limit = 20) => (safe(() => db.prepare('SELECT e.*, EXISTS(SELECT 1 FROM paths p WHERE p.id = e.id) AS haspath FROM events e WHERE e.t >= ? AND e.symbol = ? ORDER BY e.t DESC LIMIT ?')
      .all(Number(since) || 0, String(symbol), clampLimit(limit)), 'sorgu') || []).map(r => ({ ...rowToEvent(r, dec), hasPath: Boolean(r.haspath) })),
    /** Panel: bir coinin `since` sonrasındaki seviye temasları (touches_t aralığıyla sınırlı tarama) */
    touchesOf: (symbol, since, limit = 20) => (safe(() => db.prepare('SELECT * FROM touches WHERE t >= ? AND symbol = ? ORDER BY t DESC LIMIT ?')
      .all(Number(since) || 0, String(symbol), clampLimit(limit)), 'sorgu') || []).map(rowToTouch),
    /**
     * Panel: sonrası hâlâ izlenen kartlar (bellekteki takip listesinin kopyası; yeni bellek tutulmaz).
     * chg/low/high: kart fiyatına göre % (son 1m kapanış / en düşük / en yüksek) — yalnız fiyat değişimi.
     */
    openTracks(limit = 50) {
      const out = [];
      for (const [symbol, arr] of open) {
        for (const e of arr) {
          if (e.kind === 'long') continue;   // panel kart takibi: long kurulum kaydı gösterilmez
          const pct = v => (Number.isFinite(v) && e.price > 0 ? +((v - e.price) / e.price * 100).toFixed(2) : null);
          out.push({ id: e.id, symbol, t: e.t, price: e.price, chg: pct(e.last), low: pct(e.lo), high: pct(e.hi), done: TRACK_WINDOWS.filter(w => e.rec[w]) });
        }
      }
      return out.sort((a, b) => b.t - a.t).slice(0, clampLimit(limit));
    },

    recent: (symbol, n = 10) => safe(() => st.recent.all(symbol, n), 'sorgu') || [],
    since: t => safe(() => st.since.all(t), 'sorgu') || [],
    openCount: () => openN,
    close: () => { try { db?.close(); } catch { /* yok */ } },
  };
}

const clampLimit = n => Math.max(1, Math.min(Math.floor(Number(n)) || 50, 200));

/** DB satırı → istatistik (infoStats.classTable) biçimi */
function rowToStat(r) {
  let d = {};
  try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
  const fwd = {};
  for (const w of WINDOWS) if (r[`low${w}`] != null) fwd[w] = { low: r[`low${w}`], high: r[`high${w}`], close: r[`close${w}`] };
  return { ...d, kind: r.kind, symbol: r.symbol, t: r.t, seq: r.seq, price: r.price, fwd, partial: Boolean(r.partial), done: Boolean(r.done),
    setup: r.setup ?? null, setupS: r.setupS ?? null, setupPump: r.setupPump ?? null, v3S: r.v3S ?? null };
}

/** Store dışı varsayılan çözümleyici: eski biçim (JSON nesne); dizi biçimi keyset ister → {} (store içinde store'un çözümleyicisi verilir) */
function decodeLegacy(s) {
  if (!s || s[0] !== '{') return {};
  try { return JSON.parse(s); } catch { return {}; }
}

/** events satırı → eventLog olay biçimi. dec: data çözümleyici (store içi: keyset'li) */
function rowToEvent(r, dec) {
  const feat = (typeof dec === 'function' ? dec : decodeLegacy)(r.data);
  const out = {};
  for (const w of EVENT_WINDOWS) if (r[`low${w}`] != null) out[w] = { low: r[`low${w}`], high: r[`high${w}`], close: r[`close${w}`] };
  const outcome = r.outcome || feat.outcome || 'düştü';             // eski kayıtlar yalnız düşüştü
  feat.outcome = outcome;                                           // (kopyalamadan: 214 alanlık nesne)
  return { id: r.id, symbol: r.symbol, t: r.t, price: r.price, outcome, dropT: r.dropt, dropMin: r.dropmin, card: Boolean(r.card), cardGrade: r.cardgrade, feat, out };
}

/** dips satırı → dipLog olay biçimi */
function rowToDip(r, dec) {
  const feat = (typeof dec === 'function' ? dec : decodeLegacy)(r.data);
  const out = {};
  for (const w of EVENT_WINDOWS) if (r[`low${w}`] != null) out[w] = { low: r[`low${w}`], high: r[`high${w}`], close: r[`close${w}`] };
  return { id: r.id, symbol: r.symbol, t: r.t, price: r.price, outcome: r.outcome, bounceT: r.bouncet, bounceMin: r.bouncemin, card: Boolean(r.card), cardGrade: r.cardgrade, feat, out };
}

/** stouches satırı → supportTouch olay biçimi (göstergeler data'dan düz alan olarak) */
function rowToSTouch(r, dec) {
  const d = (typeof dec === 'function' ? dec : decodeLegacy)(r.data);
  return {
    ...d, id: r.id, symbol: r.symbol, t: r.t, name: r.name, kind: r.kind, value: r.value, lvTouches: r.lvtouches, card: Boolean(r.card), dip: r.dip == null ? null : Boolean(r.dip),
    rally: r.rally, rallyMin: r.rallymin, brokeMin: r.brokemin, aboveMin: r.abovemin, held: Boolean(r.held), up: r.up, dn: r.dn, c60: r.c60, wick0: r.wick0,
    ...Object.fromEntries(TOUCH_SNAPS.flatMap(w => ['up', 'dn', 'c'].map(k => [`${k}${w}`, r[`${k}${w}`] ?? null]))),
  };
}

/** touches satırı → levelTouch olay biçimi */
function rowToTouch(r) {
  return {
    id: r.id, symbol: r.symbol, t: r.t, name: r.name, kind: r.kind, value: r.value, hits: r.hits, rsiOk: Boolean(r.rsiok), card: Boolean(r.card),
    emaGap: r.emagap, pb: r.pb, pbMin: r.pbmin, emaMin: r.emamin, brokeMin: r.brokemin, brokeAfterEma: Boolean(r.brokeafterema),
    held: Boolean(r.held), up: r.up, dn: r.dn, c60: r.c60,
    stop: r.stop ?? null, stopDepth: r.stopdepth ?? null, falling: Boolean(r.falling), lvTouches: r.lvtouches ?? null,
    ...Object.fromEntries(TOUCH_SNAPS.flatMap(w => ['pb', 'dn', 'c'].map(k => [`${k}${w}`, r[`${k}${w}`] ?? null]))),
    pb0: r.pb0 ?? null, belowMin: r.belowmin ?? null,
  };
}

/** yollar.csv sütunları ve satırı: id, symbol, time, entry, n, h1,l1,c1 … h60,l60,c60 (kaydedilmeyen dakika boş; 02.12.2026 öncesi yollar 15 dk, 16–60 boş) */
const PATH_COLS = ['id', 'symbol', 'time', 'entry', 'n', ...Array.from({ length: PATH_MIN }, (_, i) => [`h${i + 1}`, `l${i + 1}`, `c${i + 1}`]).flat()];
function pathRow(r) {
  const o = { id: r.id, symbol: r.symbol, time: Number.isFinite(r.t) ? new Date(r.t).toISOString() : null, entry: r.entry, n: r.n };
  for (let i = 0; i < PATH_MIN; i++) for (let j = 0; j < 3; j++) o[PATH_COLS[5 + i * 3 + j]] = i < r.n && i * 3 + j < r.buf.length ? +r.buf[i * 3 + j].toFixed(3) : null;
  return o;
}

module.exports = { createCardStore, createKeysets, convertLegacy, hasLegacy, DATA_TABLES, PATH_COLS, PATH_MIN, TRACK_MIN, TRACK_WINDOWS, pathRow, PATH_KEEP_DAYS, DIP_KEEP_DAYS, STOUCH_KEEP_DAYS, rowToDip, rowToSTouch, rowToStat, rowToTouch, rowToEvent, WINDOWS, EVENT_WINDOWS, TOUCH_SNAPS };
