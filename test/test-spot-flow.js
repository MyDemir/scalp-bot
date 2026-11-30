'use strict';
// Spot/futures akış takibi (src/spotFlow.js): pencere zamanları, sınıflandırma, ilk yükleme + kapanış güncellemesi,
// spotu olmayan coin, etiket değişikliği kaydı, /akis metni ve CSV dışa aktarma.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createSpotFlow, classify, windowStart, lastClosedStart, flowText, changesText, HISTORY } = require('../src/spotFlow');
const { buildExports, GRADE_COLS: GRADE_COLS_LIST } = require('../src/exportData');

const HOUR = 3_600_000, DAY = 86_400_000;
const R = []; const ok = s => R.push('✅ ' + s);

// ── Pencere zamanları ──
const t0 = Date.UTC(2026, 9, 21, 13, 17);                       // Çarşamba
assert.strictEqual(windowStart('4h', t0), Date.UTC(2026, 9, 21, 12));
assert.strictEqual(lastClosedStart('4h', t0), Date.UTC(2026, 9, 21, 8));
assert.strictEqual(windowStart('1w', t0), Date.UTC(2026, 9, 19));     // Pazartesi
assert.strictEqual(lastClosedStart('1w', t0), Date.UTC(2026, 9, 12));
assert.strictEqual(windowStart('1M', t0), Date.UTC(2026, 9, 1));
assert.strictEqual(lastClosedStart('1M', t0), Date.UTC(2026, 8, 1));
assert.strictEqual(lastClosedStart('1M', Date.UTC(2026, 0, 3)), Date.UTC(2025, 11, 1));
ok('Pencere zamanları: 4s, Pazartesi haftası, ay başı (yıl dönümü dahil)');

// ── Sınıflandırma ──
const rows = (n, { buy = 0.5, step = 0, vol = 1000, lastVol = null } = {}) => Array.from({ length: n }, (_, i) => {
  const open = 100 * (1 + step) ** i, close = open * (1 + step);
  const v = i === n - 1 && lastVol != null ? lastVol : vol;
  return { t: i * 4 * HOUR, vol: v, buy: v * buy, open, close };
});
assert.strictEqual(classify(rows(20, { buy: 0.56, step: 0 }), '4h').key, 'birikim');          // fiyat yatay, CVD +%12
assert.strictEqual(classify(rows(20, { buy: 0.56, step: -0.01 }), '4h').key, 'birikim');      // fiyat düşerken net alış
assert.strictEqual(classify(rows(20, { buy: 0.56, step: 0.01 }), '4h').key, 'trendUp');
assert.strictEqual(classify(rows(20, { buy: 0.44, step: 0.01 }), '4h').key, 'dagitim');       // fiyat yükselirken net satış
assert.strictEqual(classify(rows(20, { buy: 0.44, step: 0 }), '4h').key, 'dagitim');
assert.strictEqual(classify(rows(20, { buy: 0.44, step: -0.01 }), '4h').key, 'trendDown');
assert.strictEqual(classify(rows(20, { buy: 0.505, step: 0.01 }), '4h').key, 'notr');         // CVD +%1 < %3
const few = classify(rows(3, { buy: 0.6 }), '4h');
assert(!few.enough && few.key === null && few.label === 'Veri az');
const strong = classify(rows(25, { buy: 0.6, lastVol: 2000 }), '4h');
assert.strictEqual(strong.volX, 2); assert.strictEqual(strong.strength, 'güçlü'); assert.strictEqual(strong.buyPct, 60);
assert.strictEqual(classify(rows(25, { buy: 0.6, lastVol: 500 }), '4h').strength, 'zayıf hacim');
assert.strictEqual(classify(rows(20, { buy: 0.52 }), '4h', { flowCvdPct: 3 }).key, 'birikim');  // CVD +%4
assert.strictEqual(classify(rows(20, { buy: 0.52 }), '4h', { flowCvdPct: 5 }).key, 'notr');     // ayar eşiği
ok('Sınıflandırma: Toplanıyor / Dağıtım / Trend teyitli (alım·satış) / Nötr, veri az, hacim katı (güçlü / zayıf), ayar eşiği');

// ── Canlı akış: sahte spot + futures ──
const TF_MS = { '1h': HOUR, '4h': 4 * HOUR, '1d': DAY, '1w': 7 * DAY };
const span = (tf, t) => (tf === '1M' ? Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1) - t : TF_MS[tf]);
let now = Date.UTC(2026, 9, 21, 12, 5);                          // 4s penceresi 12:00'de kapandı, 5 dk geçti
// Spot 4s: 21.10 00:00'dan itibaren satış ağırlıklı (%44), öncesi alış (%56); futures hep alış
const SELL_FROM = Date.UTC(2026, 9, 21);
const ratioAt = (market, tf, t) => (market === 'spot' && tf === '4h' && t >= SELL_FROM ? 0.44 : 0.56);
function klines(market, tf, limit) {
  const starts = [windowStart(tf, now)];                       // devam eden pencere de gelir (Binance gibi)
  while (starts.length < limit) starts.unshift(windowStart(tf, starts[0] - 1));
  return starts.map(t => {
    const vol = 1000, buy = vol * ratioAt(market, tf, t);
    return [t, '1', '1', '1', '1', '0', t + span(tf, t) - 1, String(vol), 10, '0', String(buy)];
  });
}
const reqs = { spot: [], futures: [] };
const fetchFn = async url => {
  const u = new URL(url);
  const sym = u.searchParams.get('symbol'), tf = u.searchParams.get('interval'), limit = Number(u.searchParams.get('limit'));
  reqs.spot.push(`${sym} ${tf} ${limit}`);
  if (sym === 'NOSPOTUSDT') return { ok: false, status: 400, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => klines('spot', tf, limit) };
};
const futuresKlines = async (sym, tf, limit) => { reqs.futures.push(`${sym} ${tf} ${limit}`); return klines('futures', tf, limit); };

const dir = path.join(__dirname, '.tmp', 'spot-flow');
fs.rmSync(dir, { recursive: true, force: true });
const quiet = { log() {}, warn() {}, error() {} };
let syms = ['ETHUSDT', 'NOSPOTUSDT', '1000PEPEUSDT'];
const flow = createSpotFlow({ file: path.join(dir, 'flow.db'), fetchFn, futuresKlines, getSymbols: () => syms, getSettings: () => ({}), spotGapMs: 0, now: () => now, logger: quiet });

(async () => {
  assert(flow.enabled());
  let r = await flow.tick();
  assert.deepStrictEqual(r.changed, []);
  assert(reqs.spot.includes(`ETHUSDT 4h ${HISTORY['4h'] + 1}`) && reqs.spot.includes('ETHUSDT 1M 13'));
  assert(reqs.spot.includes('PEPEUSDT 1d 61'), '1000PEPE → spot PEPE');
  assert.strictEqual(reqs.futures.length, 3 * 5);
  assert(reqs.spot.includes(`ETHUSDT 1h ${HISTORY['1h'] + 1}`));
  assert.strictEqual(flow.rowsOf('ETHUSDT', 'spot', '1h', 500).length, HISTORY['1h']);
  // Devam eden pencere kaydedilmez: 4s'te 120 kapanmış satır
  assert.strictEqual(flow.rowsOf('ETHUSDT', 'spot', '4h', 500).length, HISTORY['4h']);
  assert.strictEqual(flow.rowsOf('ETHUSDT', 'spot', '1M', 500).length, HISTORY['1M']);
  assert(!flow.hasSpot('NOSPOTUSDT') && flow.hasSpot('ETHUSDT'));
  assert.strictEqual(flow.rowsOf('NOSPOTUSDT', 'spot', '4h').length, 0);
  let sm = flow.summary('ETHUSDT');
  assert.strictEqual(sm['4h'].main, 'spot'); assert.strictEqual(sm['4h'].spot.key, 'notr');   // son 6: 3 alış + 3 satış
  assert.strictEqual(sm['1d'].spot.key, 'birikim'); assert.strictEqual(sm['4h'].futures.key, 'birikim');
  assert.strictEqual(flow.summary('NOSPOTUSDT')['1d'].main, 'futures');
  ok(`İlk yükleme: coin başına 5 pencere geçmişi (1s dahil) (spot ${reqs.spot.length} + futures ${reqs.futures.length} istek), devam eden pencere yok, 1000PEPE → PEPE spot, spotu olmayan coin hatırlanıyor`);

  // Aynı pencere içinde tekrar tur: istek yok
  const n0 = reqs.spot.length + reqs.futures.length;
  now += 10 * 60_000;
  r = await flow.tick();
  assert.deepStrictEqual(r.due, []); assert.strictEqual(reqs.spot.length + reqs.futures.length, n0);

  // 16:00 kapanışı: kesinleşme payı (90 sn) dolmadan çekilmez, sonra yalnız 4s güncellenir (son 3 mum)
  now = Date.UTC(2026, 9, 21, 16, 0, 30);
  r = await flow.tick();
  assert.deepStrictEqual(r.due, []);
  now = Date.UTC(2026, 9, 21, 16, 2);
  r = await flow.tick();
  assert.deepStrictEqual(r.due, ['1h', '4h']);
  assert.deepStrictEqual(reqs.spot.slice(-2), ['PEPEUSDT 1h 6', 'PEPEUSDT 4h 3']);   // 1s: 12:00'dan beri 4 pencere kaçtı → 4 + 2
  assert.strictEqual(flow.rowsOf('ETHUSDT', 'spot', '4h', 500).length, HISTORY['4h'] + 1);
  ok('Kapanış güncellemesi: aynı pencerede istek yok, kapanıştan 90 sn sonra yalnız biten pencereler (son 3 mum, kaçan 1s pencereleri dahil, upsert)');

  // 12:00 penceresi de satışla kapandı → son 6: 2 alış + 4 satış → CVD −%4 → Dağıtım
  assert(r.changed.some(c => c.symbol === 'ETHUSDT' && c.tf === '4h' && c.old === 'notr' && c.new === 'dagitim'));
  now = Date.UTC(2026, 9, 21, 20, 2); await flow.tick();
  now = Date.UTC(2026, 9, 22, 0, 2); r = await flow.tick();
  assert(r.due.includes('4h') && r.due.includes('1d'));
  sm = flow.summary('ETHUSDT');
  assert.strictEqual(sm['4h'].spot.key, 'dagitim');
  assert(sm['4h'].diverge, 'spot satış + futures alış = ayrışma');
  const ch = flow.changes({ symbol: 'ETHUSDT' });
  assert.deepStrictEqual(ch.filter(c => c.tf === '4h').map(c => `${c.old}>${c.new}`), ['notr>dagitim']);
  assert(flow.changes({ since: 0 }).length >= 2);
  ok('Etiket değişikliği: Nötr → Dağıtım bir kez kaydedildi (aynı etiket tekrar yazılmıyor), spot/futures ayrışması');

  // Metinler
  const txt = flowText('ETHUSDT', sm, ch, {}, true);
  assert(txt.includes('<b>4s</b> · ⚠️ spot/futures ayrışması') && txt.includes('Spot: <b>🔴 Dağıtım</b>') && txt.includes('Güncellemeler') && txt.includes('Nötr → 🔴 Dağıtım'));
  const txt2 = flowText('NOSPOTUSDT', flow.summary('NOSPOTUSDT'), [], {}, false);
  assert(!txt2.includes('Spot:') && txt2.includes('spotu yok') && txt2.includes('Henüz etiket değişikliği yok'));
  assert(changesText(flow.changes({ since: 0 })).includes('<b>ETHUSDT</b> 4s:'));
  assert(changesText([]).includes('değişen coin yok'));
  ok('Metin: /akis ETH (5 pencere, spot/futures satırı, güncellemeler), spotsuz coin, argümansız değişiklik listesi');

  // Evrenden çıkan coin yeniden eklenince geçmişi tekrar yüklenir
  syms = ['ETHUSDT'];
  now = Date.UTC(2026, 9, 22, 4, 2); await flow.tick();
  syms = ['ETHUSDT', 'NOSPOTUSDT'];
  const before = reqs.futures.length;
  now = Date.UTC(2026, 9, 22, 4, 30); await flow.tick();
  assert(reqs.futures.slice(before).includes(`NOSPOTUSDT 4h ${HISTORY['4h'] + 1}`));
  ok('Evrene geri dönen coinin geçmişi yeniden yükleniyor');

  // CSV
  const fakeStore = { since: () => [], touchesSince: () => [] };
  const { files, counts, cleanup } = await buildExports(fakeStore, 30, now, { flow });
  assert(counts.akis > 0 && files.length === 1); cleanup();
  const rowsCsv = flow.rowsSince(now - 30 * DAY);
  const e = rowsCsv.find(x => x.symbol === 'ETHUSDT' && x.market === 'spot' && x.tf === '4h');
  assert(e && e.vol_usd === 1000 && Number.isFinite(e.buy_pct) && 'net_usd' in e && e.time.endsWith('Z'));
  const plain = await buildExports(fakeStore, 30, now);
  assert.strictEqual(plain.counts.akis, undefined); plain.cleanup();
  ok(`CSV: akis.csv ${counts.akis} satır (toplam/alış/satış/net $, alış %), flow verilmezse eklenmiyor`);

  // Ö-1: akis.csv akıtılarak yazılır; başlık ve satırlar eski colsOf(rowsSince) çıktısıyla birebir aynı
  const { colsOf } = require('../src/exportData'), { FLOW_EXPORT_COLS } = require('../src/spotFlow');
  const { csvHeader, csvLine } = require('../src/eventLog');
  const all = flow.rowsSince(now - 30 * DAY);
  assert.deepStrictEqual([...flow.iterateSince(now - 30 * DAY)], all, 'iterateSince = rowsSince');
  assert.deepStrictEqual(Object.keys(all[0]), FLOW_EXPORT_COLS, 'sabit kolon listesi = satır anahtarları');
  const oldCols = colsOf(all);
  const zf0 = await buildExports(fakeStore, 30, now, { flow }); const zf = require('./unzip')(zf0.files[0].buf)['akis.csv']; zf0.cleanup();
  const hdr = csvHeader(oldCols);
  assert.strictEqual(zf, hdr + all.map(r => csvLine(r, oldCols)).join(''), 'akis.csv eski colsOf(rows) çıktısıyla bayt bayt aynı');
  const hdrCols = hdr.replace(/^\uFEFF/, '').trim().split(',');
  // (a) akış kolonları literal ve sıralı kilitli (başlığın ilk 17 kolonu)
  const FLOW_LITERAL = 'symbol,market,tf,time,vol_usd,buy_usd,sell_usd,net_usd,buy_pct,open,close,chg_pct,trades,big_buy_n,big_buy_usd,big_sell_n,big_sell_usd'.split(',');
  assert.deepStrictEqual(FLOW_EXPORT_COLS, FLOW_LITERAL, 'FLOW_EXPORT_COLS literal liste');
  assert.deepStrictEqual(hdrCols.slice(0, FLOW_LITERAL.length), FLOW_LITERAL, 'başlığın ilk 17 kolonu akış kolonları');
  // (b) tam başlık exportData'nın colsOf çıktısıyla aynı; kuyruk boş akış başlığıyla aynı (ek kolonlar PR'larda eklenebilir)
  assert.strictEqual(hdr, csvHeader(colsOf([Object.fromEntries(FLOW_EXPORT_COLS.map(k => [k, null]))])), 'tam başlık = csvHeader(colsOf(...))');
  const emptyCols = colsOf([]);
  assert.deepStrictEqual(hdrCols.slice(FLOW_LITERAL.length), emptyCols, 'başlık kuyruğu = colsOf([]) (derece/ek kolonlar)');
  ok(`CSV akıtma: başlık/kolon sırası kilitli (${FLOW_EXPORT_COLS.length}+16), ${all.length} satır eski çıktıyla birebir`);

  // Sayfalama: küçük parça (7) sınırlarında da çıktı bayt bayt aynı
  for (const flowChunk of [1, 7, all.length, 5000]) {
    const zc0 = await buildExports(fakeStore, 30, now, { flow, flowChunk }); const zc = require('./unzip')(zc0.files[0].buf)['akis.csv']; zc0.cleanup();
    assert.strictEqual(zc, zf, `flowChunk=${flowChunk}: çıktı aynı`);
  }
  // Boş akış: eski davranış korunur (akis.csv yazılır, başlık colsOf([]) = yalnız derece kolonları, sayaç 0)
  {
    const fe = createSpotFlow({ file: path.join(dir, 'empty.db'), fetchFn: null, futuresKlines, getSymbols: () => [], now: () => now, logger: quiet });
    const ee = await buildExports(fakeStore, 30, now, { flow: fe });
    assert.strictEqual(ee.counts.akis, 0);
    assert.strictEqual(require('./unzip')(ee.files[0].buf)['akis.csv'], csvHeader(colsOf([]))); ee.cleanup();
    fe.close();
  }
  ok('Sayfalama: parça 1/7/tümü/5000 aynı bayt, boş akışta akis.csv eski başlıkla yazılıyor (sayaç 0)');

  // Parçalar arasında bağlantı serbest: iterate sürerken save() (tick) ve recordBig() 'busy' hatası vermez
  {
    const rowsBefore = flow.stats.rows, errBefore = flow.stats.errors;
    let seen = 0, wrote = false;
    for (const r of flow.iterateSince(now - 30 * DAY, 7)) {
      seen++;
      if (seen === 10 && !wrote) {
        wrote = true;
        await new Promise(res => setTimeout(res, 5));          // event loop'a dön (zipWriter flush gibi)
        flow.recordBig([{ symbol: 'ETHUSDT', t: Date.UTC(2026, 9, 22, 8), buyN: 2, buyUsd: 5e5, sellN: 1, sellUsd: 2e5 }]);
        now += 4 * HOUR; await flow.tick();
      }
    }
    assert(wrote && seen >= 20);
    assert.strictEqual(flow.stats.errors, errBefore, 'save() hata almadı');
    assert(flow.stats.rows > rowsBefore, 'tick satır yazdı');
    assert.strictEqual(flow.bigSum('ETHUSDT', Date.UTC(2026, 9, 22, 8), Date.UTC(2026, 9, 22, 9)).buyN, 2, 'recordBig yazıldı');
    ok('Dışa aktarma sürerken save() ve recordBig() hata vermiyor, satırlar yazılıyor');
  }

  // Ö-2: save tek transaction; bozuk mumda grup geri alınır, bot durmaz
  {
    const bad = [], warns = [];
    const f2 = createSpotFlow({
      file: path.join(dir, 'tx.db'), fetchFn: null, getSymbols: () => ['TXUSDT'], spotGapMs: 0, now: () => now,
      logger: { log() {}, warn: m => warns.push(m), error() {} },
      futuresKlines: async (sym, tf, limit) => {
        const k = klines('futures', tf, limit);
        if (tf === '4h') { bad.push(1); k[k.length - 3][0] = 'x'; }   // t = NaN → NOT NULL ihlali, satırlar ortasında
        return k;
      },
    });
    const r2 = await f2.tick();
    assert(!r2.skipped && bad.length === 1 && f2.stats.errors >= 1 && warns.length >= 1, 'hata loglandı, tur bitti');
    assert.strictEqual(f2.rowsOf('TXUSDT', 'futures', '4h', 500).length, 0, '4s grubu tümden geri alındı');
    assert(f2.rowsOf('TXUSDT', 'futures', '1d', 500).length > 0, 'diğer pencereler yazıldı');
    f2.close();
    ok('save: tek transaction, bozuk mumda o grup geri alınır, hata loglanır, tur durmaz');
  }

  flow.close();
  console.log(R.join('\n'));
})().catch(err => { console.error('❌ BAŞARISIZ', err); process.exit(1); });

// ── Evren: botun hacim filtresinden bağımsız, spotu olan tüm futures pariteleri ──
(async () => {
  const { matchPairs } = require('../src/spotFlow');
  assert.deepStrictEqual(matchPairs(['ETHUSDT', '1000PEPEUSDT', 'ONLYFUTUSDT'], ['ETHUSDT', 'PEPEUSDT', 'BTCUSDT']), ['ETHUSDT', '1000PEPEUSDT']);
  let t = Date.UTC(2026, 9, 21, 12, 5), infoCalls = 0, futCalls = 0, failSpot = false;
  const spotList = ['ETHUSDT', 'PEPEUSDT', 'SOLUSDT'];
  const fetch2 = async url => {
    if (url.includes('exchangeInfo')) {
      infoCalls++;
      if (failSpot) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ symbols: [...spotList.map(symbol => ({ symbol, status: 'TRADING', quoteAsset: 'USDT' })), { symbol: 'OLDUSDT', status: 'BREAK', quoteAsset: 'USDT' }, { symbol: 'ETHBTC', status: 'TRADING', quoteAsset: 'BTC' }] }) };
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const d2 = path.join(__dirname, '.tmp', 'spot-flow-uni');
  fs.rmSync(d2, { recursive: true, force: true });
  const f2 = createSpotFlow({ file: path.join(d2, 'flow.db'), fetchFn: fetch2, futuresKlines: async () => [], spotGapMs: 0, now: () => t, logger: { log() {}, warn() {}, error() {} },
    getFuturesSymbols: async () => { futCalls++; return new Set(['ETHUSDT', '1000PEPEUSDT', 'OLDUSDT', 'ONLYFUTUSDT']); } });
  await f2.tick();
  assert.deepStrictEqual(f2.universe(), ['ETHUSDT', '1000PEPEUSDT']);
  t += 30 * 60_000; await f2.tick();
  assert.strictEqual(infoCalls, 1, 'evren saatte bir yenilenir');
  failSpot = true; t += 31 * 60_000; await f2.tick();
  assert.deepStrictEqual(f2.universe(), ['ETHUSDT', '1000PEPEUSDT'], 'hata olursa son liste');
  failSpot = false; spotList.push('ONLYFUTUSDT'); t += 6 * 60_000; await f2.tick();
  assert.deepStrictEqual(f2.universe(), ['ETHUSDT', '1000PEPEUSDT', 'ONLYFUTUSDT']);
  f2.close();
  console.log('✅ Evren: spotu olan tüm USDT perpetual\'lar (1000PEPE ↔ PEPE, kapalı/BTC paritesi yok), saatte bir yenileme, hata olursa son liste');
})().catch(err => { console.error('❌ BAŞARISIZ', err); process.exit(1); });

// ── 🐋 Büyük işlem sayacı: eşik (günlük spot hacmine göre), alış/satış yönü, saatlik kayıt, pencere toplamı, CSV ──
(async () => {
  const { createBigTrades } = require('../src/bigTrades');
  const d3 = path.join(__dirname, '.tmp', 'spot-flow-big');
  fs.rmSync(d3, { recursive: true, force: true });
  let t = Date.UTC(2026, 9, 21, 12, 5);
  const kl = (tf, limit, vol) => { const out = []; let s = windowStart(tf, t); for (let i = 0; i < limit; i++) { out.unshift([s, '1', '1', '1', '1', '0', s + (tf === '1d' ? DAY : 4 * HOUR) - 1, String(vol), 1, '0', String(vol / 2)]); s = windowStart(tf, s - 1); } return out; };
  const f3 = createSpotFlow({ file: path.join(d3, 'flow.db'), spotGapMs: 0, now: () => t, logger: { log() {}, warn() {}, error() {} }, getSymbols: () => ['BIGUSDT', 'SMALLUSDT'],
    getSettings: () => ({ flowBigPct: 0.05, flowBigMinUsd: 5000 }),
    fetchFn: async url => { const u = new URL(url); const sym = u.searchParams.get('symbol'), tf = u.searchParams.get('interval');
      if (tf !== '1d' && tf !== '4h') return { ok: true, status: 200, json: async () => [] };
      return { ok: true, status: 200, json: async () => kl(tf, Number(u.searchParams.get('limit')), sym === 'BIGUSDT' ? (tf === '1d' ? 200e6 : 30e6) : 2e6) }; },
    futuresKlines: async () => [] });
  await f3.tick();
  assert.strictEqual(f3.bigThreshold('BIGUSDT'), 100_000);    // 200M × %0.05
  assert.strictEqual(f3.bigThreshold('SMALLUSDT'), 5000);     // 2M × %0.05 = 1K → en az 5K
  const bt = createBigTrades({ getPairs: () => [['BIGUSDT', 'BIGUSDT'], ['SMALLUSDT', 'SMALLUSDT']], getThreshold: s => f3.bigThreshold(s), record: rows => f3.recordBig(rows), now: () => t });
  const T = t;
  bt._onTrade({ e: 'aggTrade', s: 'BIGUSDT', p: '10', q: '20000', m: false, T });        // 200K alış ✓
  bt._onTrade({ e: 'aggTrade', s: 'BIGUSDT', p: '10', q: '5000', m: false, T });         // 50K < 100K ✗
  bt._onTrade({ e: 'aggTrade', s: 'BIGUSDT', p: '10', q: '15000', m: true, T });         // 150K satış ✓
  bt._onTrade({ e: 'aggTrade', s: 'SMALLUSDT', p: '1', q: '6000', m: false, T });        // 6K ≥ 5K ✓
  bt._onTrade({ e: 'aggTrade', s: 'OTHERUSDT', p: '1', q: '1e9', m: false, T });         // evrende yok ✗
  assert.strictEqual(bt.flush(), 2);
  bt._onTrade({ e: 'aggTrade', s: 'BIGUSDT', p: '10', q: '30000', m: false, T: T + 60_000 });   // aynı saat, ikinci flush → üstüne eklenir
  bt._onTrade({ e: 'aggTrade', s: 'BIGUSDT', p: '10', q: '30000', m: false, T: T - 5 * HOUR });  // önceki 4s penceresi
  bt.flush();
  const live = f3.bigSum('BIGUSDT', windowStart('4h', t), t + 1);
  assert.deepStrictEqual({ ...live, hours: undefined }, { buyN: 2, buyUsd: 500_000, sellN: 1, sellUsd: 150_000, hours: undefined });
  t = Date.UTC(2026, 9, 21, 16, 3); await f3.tick();
  const sm = f3.summaryTf('BIGUSDT', '4h');
  assert.strictEqual(sm.big.buyN, 2); assert.strictEqual(sm.big.sellN, 1);              // 12:00 penceresi artık "son pencere"
  assert.strictEqual(f3.summaryTf('BIGUSDT', '1d').bigLive.buyN, 3);                     // bugün: 3 alım
  const txt = flowText('BIGUSDT', f3.summary('BIGUSDT'), [], { flowBigPct: 0.05, flowBigMinUsd: 5000 }, true);
  assert(txt.includes('🐋 Büyük işlem (son pencere): alım <b>2</b> (500.0K $) · satım <b>1</b> (150.0K $) · fark +350.0K $'), txt);
  const csv = f3.rowsSince(Date.UTC(2026, 9, 21)).find(r => r.symbol === 'BIGUSDT' && r.tf === '4h' && r.market === 'spot' && r.time === '2026-10-21T12:00:00.000Z');
  assert(csv && csv.big_buy_n === 2 && csv.big_sell_usd === 150000, JSON.stringify(csv));
  const tbl = f3.table();
  assert.strictEqual(tbl[0].symbol, 'BIGUSDT'); assert.strictEqual(tbl[0].bigToday.buyN, 3); assert.strictEqual(tbl[0].bigThreshold, 100000);
  f3.close();
  console.log('✅ 🐋 Büyük işlem: coin başına eşik (200M $ → 100K, 2M $ → en az 5K), alış/satış yönü, evren dışı yok sayılır, saatlik sayaç üstüne eklenir, son/devam eden pencere, /akis satırı, panel tablosu, CSV sütunları');
})().catch(err => { console.error('❌ BAŞARISIZ', err); process.exit(1); });

// ── 🐋 WebSocket: SUBSCRIBE (<sembol>@aggTrade), mesaj → sayaç, evren değişince UNSUBSCRIBE/SUBSCRIBE ──
(async () => {
  const WebSocket = require('ws');
  const { createBigTrades } = require('../src/bigTrades');
  const wss = new WebSocket.Server({ port: 18391 });
  const log = []; let sock = null;
  wss.on('connection', s => { sock = s; s.on('message', raw => { const m = JSON.parse(raw); log.push(`${m.method} ${m.params.join(',')}`); }); });
  let pairs = [['ETHUSDT', 'ETHUSDT'], ['PEPEUSDT', '1000PEPEUSDT']];
  const got = [];
  const bt = createBigTrades({ url: 'ws://127.0.0.1:18391', getPairs: () => pairs, getThreshold: () => 1000, record: rows => got.push(...rows), logger: { log() {}, warn() {}, error() {} } });
  bt.start();
  const wait = async (pred, ms = 3000) => { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error('zaman aşımı'); await new Promise(r => setTimeout(r, 20)); } };
  await wait(() => log.length >= 1);
  assert.strictEqual(log[0], 'SUBSCRIBE ethusdt@aggTrade,pepeusdt@aggTrade');
  sock.send(JSON.stringify({ stream: 'pepeusdt@aggTrade', data: { e: 'aggTrade', s: 'PEPEUSDT', p: '0.00001', q: '300000000', m: false, T: Date.UTC(2026, 9, 21, 12, 30) } }));
  await wait(() => bt.stats.big === 1);
  bt.flush();
  assert.strictEqual(got[0].symbol, '1000PEPEUSDT'); assert.strictEqual(got[0].buyN, 1); assert.strictEqual(got[0].t, Date.UTC(2026, 9, 21, 12));
  pairs = [['ETHUSDT', 'ETHUSDT'], ['SOLUSDT', 'SOLUSDT']];
  await bt.refresh();
  await wait(() => log.length >= 3);
  assert.deepStrictEqual(log.slice(1), ['UNSUBSCRIBE pepeusdt@aggTrade', 'SUBSCRIBE solusdt@aggTrade']);
  bt.stop(); wss.close();
  console.log('✅ 🐋 WebSocket: aggTrade aboneliği, spot PEPE → 1000PEPEUSDT kaydı (saat başı), evren değişince UNSUBSCRIBE/SUBSCRIBE');
})().catch(err => { console.error('❌ BAŞARISIZ', err); process.exit(1); });

// ── 🐋 flow_big saklama: 1d turunda 180 günden eski saatlik sayaçlar silinir, 180 gün içindekiler kalır ──
(async () => {
  const d4 = path.join(__dirname, '.tmp', 'spot-flow-purge-big');
  fs.rmSync(d4, { recursive: true, force: true });
  const t = Date.UTC(2026, 9, 21, 12, 5);
  const f4 = createSpotFlow({ file: path.join(d4, 'flow.db'), spotGapMs: 0, now: () => t, logger: { log() {}, warn() {}, error() {} }, getSymbols: () => [],
    getSettings: () => ({ flowBigPct: 0.05, flowBigMinUsd: 5000 }), fetchFn: null, futuresKlines: async () => [] });
  const h = Math.floor((t - 181 * DAY) / HOUR) * HOUR, k = Math.floor((t - 179 * DAY) / HOUR) * HOUR;   // 181 ve 179 gün önce (saat başı)
  f4.recordBig([{ symbol: 'PURGEUSDT', t: h, buyN: 1, buyUsd: 10000, sellN: 0, sellUsd: 0 }, { symbol: 'PURGEUSDT', t: k, buyN: 2, buyUsd: 20000, sellN: 0, sellUsd: 0 }]);
  assert.strictEqual(f4.bigSum('PURGEUSDT', 0, t + 1).hours, 2, 'purge öncesi 2 saat');
  await f4.tick();                                       // ilk tur 1d'yi de vadeli sayar → purge çalışır
  const after = f4.bigSum('PURGEUSDT', 0, t + 1);
  assert.strictEqual(after.hours, 1, 'purge sonrası yalnız 179 günlük saat kalır');
  assert.strictEqual(after.buyN, 2, '179 günlük satır (buyN 2) korunur');
  assert.strictEqual(f4.bigSum('PURGEUSDT', h, h + HOUR), null, '181 günlük satır silindi (kayıt yok → null)');
  f4.close();
  console.log('✅ 🐋 flow_big saklama: 1d turunda 181 günlük saatlik sayaç silinir, 179 günlük kalır (KEEP_BIG_DAYS = 180)');
})().catch(err => { console.error('❌ BAŞARISIZ', err); process.exit(1); });
