'use strict';
// Arbitraj tablosu (src/arb.js + src/arbExchanges.js): eşleme (önek çarpanı, takma ad, dışlama, en az 2 borsa),
// hesap (yön, fark %, filtreler, bayat bacak, şüpheli eşleşme, funding 8s normalize), borsa hatasında diğerleri sürer,
// ARAYÜZ biçimi (snapshot / mapSummary), eski ayar dosyasıyla varsayılanlar. Ağ yok: fetchFn ve binance taklit.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = 'test';
const { createArb, canonical, buildMap, computeRows, rollNext, DEFAULTS, MAX_ROWS, MAX_OPEN_KEYS } = require('../src/arb');
const { ADAPTERS } = require('../src/arbExchanges');
const cfgAll = require('../src/config');

const quiet = { log() {}, warn() {}, error() {} };
const H = 3_600_000;

// ── 1) Kanonik ad ──
assert.deepStrictEqual(canonical('1000PEPE'), { coin: 'PEPE', mult: 1000 });
assert.deepStrictEqual(canonical('1000000MOG'), { coin: 'MOG', mult: 1e6 });
assert.deepStrictEqual(canonical('10000LADYS'), { coin: 'LADYS', mult: 10000 });
assert.deepStrictEqual(canonical('1MBABYDOGE'), { coin: 'BABYDOGE', mult: 1e6 });
assert.deepStrictEqual(canonical('btc'), { coin: 'BTC', mult: 1 });
assert.deepStrictEqual(canonical('1INCH'), { coin: '1INCH', mult: 1 }, '1INCH is a real name, no multiplier');
assert.deepStrictEqual(canonical('SHIB1000', 'bybit', { 'bybit:SHIB1000': { coin: 'shib', mult: 1000 } }), { coin: 'SHIB', mult: 1000 }, 'exchange alias');
assert.deepStrictEqual(canonical('XYZ', 'gate', { XYZ: 'abc' }), { coin: 'ABC', mult: 1 }, 'global string alias');

// ── 2) Eşleme: en az 2 borsa, dışlama, sayaçlar ──
const lists = {
  binance: [{ symbol: '1000PEPEUSDT', base: '1000PEPE' }, { symbol: 'BTCUSDT', base: 'BTC' }, { symbol: 'ONLYBUSDT', base: 'ONLYB' }, { symbol: 'FOOUSDT', base: 'FOO' }],
  bybit: [{ symbol: 'PEPEUSDT', base: 'PEPE' }, { symbol: 'BTCUSDT', base: 'BTC' }, { symbol: 'FOOUSDT', base: 'FOO' }],
  gate: [{ symbol: 'BTC_USDT', base: 'BTC' }, { symbol: 'FOO_USDT', base: 'FOO' }],
};
const m1 = buildMap(lists);
assert.deepStrictEqual([...m1.coins.keys()].sort(), ['BTC', 'FOO', 'PEPE'], 'ONLYB (1 exchange) dropped');
assert.deepStrictEqual(m1.coins.get('PEPE').get('binance'), { symbol: '1000PEPEUSDT', mult: 1000, ih: null, next: null });
assert.deepStrictEqual(m1.perExchange, { binance: { listed: 4, matched: 3 }, bybit: { listed: 3, matched: 3 }, gate: { listed: 2, matched: 2 } });
const m2 = buildMap(lists, { exclude: ['FOO', 'gate:BTC'] });
assert(!m2.coins.has('FOO'), 'exclude coin');
assert.deepStrictEqual([...m2.coins.get('BTC').keys()].sort(), ['binance', 'bybit'], 'exclude on one exchange only');
// aynı borsada çarpanlı ve çarpansız sembol: çarpansız kalır
const m3 = buildMap({ a: [{ symbol: '1000XUSDT', base: '1000X' }, { symbol: 'XUSDT', base: 'X' }], b: [{ symbol: 'XUSDT', base: 'X' }] });
assert.strictEqual(m3.coins.get('X').get('a').mult, 1);

// ── 3) Hesap (saf) ──
const T = 1_800_000_000_000;
const cfg = { ...DEFAULTS };
const tk = (bid, ask, vol = 5e6, extra = {}) => ({ bid, ask, last: (bid + ask) / 2, vol, fr: null, next: null, ih: null, ...extra });
{
  const coins = buildMap({
    binance: [{ symbol: '1000PEPEUSDT', base: '1000PEPE' }, { symbol: 'BTCUSDT', base: 'BTC' }, { symbol: 'LOWUSDT', base: 'LOW' }, { symbol: 'SAMEUSDT', base: 'SAME' }],
    bybit: [{ symbol: 'PEPEUSDT', base: 'PEPE' }, { symbol: 'BTCUSDT', base: 'BTC' }, { symbol: 'LOWUSDT', base: 'LOW' }, { symbol: 'SAMEUSDT', base: 'SAME' }],
    okx: [{ symbol: 'BTC-USDT-SWAP', base: 'BTC' }],
    gate: [{ symbol: 'BTC_USDT', base: 'BTC', ih: 8, next: T - 1000 }, { symbol: 'SAME_USDT', base: 'SAME' }],
  }).coins;
  const prices = {
    // PEPE: Binance 1000PEPE 0.0100/0.0101 → normalize 0.00001/0.0000101; Bybit PEPE 0.0000103/0.0000104 → fark (1.03e-5 − 1.01e-5)/1.01e-5 = %1.98
    binance: { at: T - 5000, data: new Map([['1000PEPEUSDT', tk(0.0100, 0.0101)], ['BTCUSDT', tk(100, 100.1, 1e9, { fr: 0.0001, ih: 8 })], ['LOWUSDT', tk(1, 1.001, 500_000)], ['SAMEUSDT', tk(10, 10.01)]]) },
    bybit: { at: T - 5000, data: new Map([['PEPEUSDT', tk(0.0000103, 0.0000104)], ['BTCUSDT', tk(101, 101.1, 2e9, { fr: 0.0001, ih: 4, next: T + H })], ['LOWUSDT', tk(1.02, 1.021)], ['SAMEUSDT', tk(10, 10.01)]]) },
    // OKX BTC bayat (61 sn); Gate SAME: 1000 kat farklı fiyat (aynı ad farklı token) → şüpheli
    okx: { at: T - 61_000, data: new Map([['BTC-USDT-SWAP', tk(200, 200.1)]]) },
    gate: { at: T - 1000, data: new Map([['BTC_USDT', tk(99.5, 99.6, 3e8, { fr: -0.0002 })], ['SAME_USDT', tk(10_000, 10_010)]]) },
  };
  let r = computeRows(coins, prices, { market: 'perp', cfg, now: T });
  const by = c => r.rows.find(x => x.coin === c);
  const pepe = by('PEPE');
  assert.strictEqual(pepe.buyEx, 'binance'); assert.strictEqual(pepe.sellEx, 'bybit');
  assert.strictEqual(pepe.buyAsk, 0.0101 / 1000, 'ask normalized by multiplier');
  assert.strictEqual(pepe.sellBid, 0.0000103);
  assert.strictEqual(pepe.spreadPct, +((0.0000103 - 0.0000101) / 0.0000101 * 100).toFixed(4));
  assert.strictEqual(pepe.minVol, 5e6);
  assert.strictEqual(pepe.ageSec, 5);
  const btc = by('BTC');
  assert.strictEqual(btc.buyEx, 'gate', 'cheapest ask = gate'); assert.strictEqual(btc.sellEx, 'bybit', 'highest bid = bybit (stale okx 200 ignored)');
  assert.strictEqual(btc.spreadPct, +((101 - 99.6) / 99.6 * 100).toFixed(4));
  // funding 8s normalize: gate −0.0002 / 8 s → −%0.02; bybit 0.0001 / 4 s → +%0.02; fark = pahalı − ucuz = +%0.04
  // yıllık = 8s × 3 × 365: −0.02 → −%21.9; fark 0.04 → %43.8
  assert.deepStrictEqual(btc.funding, { buy8h: -0.02, sell8h: 0.02, diff8h: 0.04, buyNext: T - 1000 + 8 * H, sellNext: T + H, buyApr: -21.9, sellApr: 21.9, diffApr: 43.8 }, 'funding 8h + rolled next: ' + JSON.stringify(btc.funding));
  assert.strictEqual(btc.minVol, 3e8);
  // Tahmini net (perp, açılış + kapanış): fark − 2 × (gate 0.05 + bybit 0.055)
  assert.strictEqual(btc.netPct, +(btc.spreadPct - 2 * (0.05 + 0.055)).toFixed(4), 'perp net: ' + btc.netPct);
  assert.strictEqual(pepe.netPct, +(pepe.spreadPct - 2 * (0.05 + 0.055)).toFixed(4));
  // komisyonu tanımsız borsa → net yok (uydurulmaz)
  const noFee = computeRows(coins, prices, { market: 'perp', cfg: { ...cfg, takerFeePct: { binance: { perp: 0.05 } } }, now: T }).rows.find(x => x.coin === 'BTC');
  assert.strictEqual(noFee.netPct, null);
  assert(!by('ONLY'), 'nothing invented');
  // SAME: gate sapması şüpheli (3 bacakta medyan normal bacaklarda), binance↔bybit kalır
  assert(r.suspicious.some(s => s.coin === 'SAME' && s.ex === 'gate' && s.market === 'perp' && s.symbol === 'SAME_USDT' && s.devPct > 10), 'suspicious gate leg: ' + JSON.stringify(r.suspicious));
  assert(!r.suspicious.some(s => s.coin === 'SAME' && s.ex !== 'gate'), 'normal legs not flagged');
  const same = by('SAME');
  assert(same && same.buyEx !== 'gate' && same.sellEx !== 'gate', 'suspicious leg excluded from calc');
  // filtreler: SAME fark < 0 (ask > bid) → filtre dışı; LOW hacmi 500K < 1M → filtre dışı
  assert.strictEqual(same._ok, false);
  assert.strictEqual(by('LOW')._ok, false, 'min volume filter');
  assert(by('LOW').spreadPct > 0.3);
  assert.strictEqual(pepe._ok, true); assert.strictEqual(btc._ok, true);
  assert.deepStrictEqual(r.rows.map(x => x.spreadPct), [...r.rows.map(x => x.spreadPct)].sort((a, b) => b - a), 'sorted by spread desc');
  // spot: funding alanı yok
  r = computeRows(coins, prices, { market: 'spot', cfg, now: T });
  assert(!('funding' in r.rows[0]), 'spot rows have no funding');
  // Tahmini net (spot): fark − (ucuz + pahalı); BTC spot: gate 0.2 + bybit 0.1
  const sb = r.rows.find(x => x.coin === 'BTC');
  assert.strictEqual(sb.buyEx, 'gate'); assert.strictEqual(sb.sellEx, 'bybit');
  assert.strictEqual(sb.netPct, +(sb.spreadPct - (0.2 + 0.1)).toFixed(4), 'spot net: ' + sb.netPct);
  // tüm bacaklar bayatsa satır yok
  assert.strictEqual(computeRows(coins, prices, { market: 'perp', cfg, now: T + 120_000 }).rows.length, 0, 'stale legs dropped');
  // 0 / NaN bacak atılır
  const bad = { binance: { at: T, data: new Map([['BTCUSDT', tk(0, 100)]]) }, bybit: { at: T, data: new Map([['BTCUSDT', tk(NaN, 101)]]) } };
  assert.strictEqual(computeRows(coins, bad, { market: 'perp', cfg, now: T }).rows.length, 0, 'zero/NaN legs dropped');
}
assert.strictEqual(rollNext(T - 1, 8, T), T - 1 + 8 * H);
assert.strictEqual(rollNext(T + 5, 8, T), T + 5);
assert.strictEqual(rollNext(null, 8, T), null);

// ── 4) Ayrıştırıcılar: alan adları, string → sayı, OKX SWAP hacmi, Bybit sayfalama ──
async function adapterChecks() {
  const ctx = (routes) => ({ json: async url => { const k = Object.keys(routes).find(p => url.includes(p)); if (!k) throw new Error('no route ' + url); return typeof routes[k] === 'function' ? routes[k](url) : routes[k]; }, state: {}, now: () => T });
  const okx = await ADAPTERS.okx.perp.tickers(ctx({ 'instType=SWAP': { code: '0', data: [{ instId: 'BTC-USDT-SWAP', bidPx: '100', askPx: '100.1', last: '100', volCcy24h: '1500' }] } }));
  assert.deepStrictEqual(okx.get('BTC-USDT-SWAP'), { bid: 100, ask: 100.1, last: 100, vol: 150000, fr: null, next: null, ih: null }, 'OKX SWAP vol = base × last, funding empty');
  const okxs = await ADAPTERS.okx.spot.tickers(ctx({ 'instType=SPOT': { code: '0', data: [{ instId: 'BTC-USDT', bidPx: '100', askPx: '100.1', last: '100', volCcy24h: '2500000', vol24h: '25000' }] } }));
  assert.strictEqual(okxs.get('BTC-USDT').vol, 2500000, 'OKX SPOT volCcy24h is quote');
  const okxi = await ADAPTERS.okx.perp.instruments(ctx({ 'instType=SWAP': { code: '0', data: [
    { instId: 'BTC-USDT-SWAP', settleCcy: 'USDT', ctValCcy: 'BTC', state: 'live', ctType: 'linear' },
    { instId: 'BTC-USD-SWAP', settleCcy: 'BTC', ctValCcy: 'USD', state: 'live', ctType: 'inverse' },
    { instId: 'OLD-USDT-SWAP', settleCcy: 'USDT', ctValCcy: 'OLD', state: 'suspend' }] } }));
  assert.deepStrictEqual(okxi, [{ symbol: 'BTC-USDT-SWAP', base: 'BTC' }]);
  await assert.rejects(ADAPTERS.okx.spot.tickers(ctx({ 'instType=SPOT': { code: '50011', msg: 'Too Many Requests' } })), /Too Many/);

  let pages = 0;
  const byb = await ADAPTERS.bybit.perp.instruments(ctx({ 'instruments-info': url => {
    pages++;
    return url.includes('cursor=c2')
      ? { retCode: 0, result: { list: [{ symbol: '1000PEPEUSDT', baseCoin: '1000PEPE', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', fundingInterval: 240 }], nextPageCursor: '' } }
      : { retCode: 0, result: { list: [{ symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', fundingInterval: 480 },
        { symbol: 'BTCPERP', baseCoin: 'BTC', quoteCoin: 'USDC', status: 'Trading', contractType: 'LinearPerpetual' },
        { symbol: 'BTCUSDT-26DEC', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearFutures' }], nextPageCursor: 'c2' } };
  } }));
  assert.strictEqual(pages, 2, 'cursor pagination');
  assert.deepStrictEqual(byb, [{ symbol: 'BTCUSDT', base: 'BTC', ih: 8 }, { symbol: '1000PEPEUSDT', base: '1000PEPE', ih: 4 }]);
  const bybt = await ADAPTERS.bybit.perp.tickers(ctx({ 'tickers?category=linear': { retCode: 0, result: { list: [{ symbol: 'BTCUSDT', bid1Price: '100', ask1Price: '100.1', lastPrice: '100', turnover24h: '9000000', fundingRate: '0.0001', nextFundingTime: String(T + H), fundingIntervalHour: '4' }] } } }));
  assert.deepStrictEqual(bybt.get('BTCUSDT'), { bid: 100, ask: 100.1, last: 100, vol: 9e6, fr: 0.0001, next: T + H, ih: 4 });

  const gi = await ADAPTERS.gate.perp.instruments(ctx({ contracts: [
    { name: 'BTC_USDT', funding_interval: 28800, funding_next_apply: T / 1000, in_delisting: false },
    { name: 'BYE_USDT', funding_interval: 28800, in_delisting: true }] }));
  assert.deepStrictEqual(gi, [{ symbol: 'BTC_USDT', base: 'BTC', ih: 8, next: T }]);
  const gt = await ADAPTERS.gate.perp.tickers(ctx({ 'futures/usdt/tickers': [{ contract: 'BTC_USDT', highest_bid: '99', lowest_ask: '99.1', last: '99', volume_24h_quote: '123456', funding_rate: '0.0003' }] }));
  assert.deepStrictEqual(gt.get('BTC_USDT'), { bid: 99, ask: 99.1, last: 99, vol: 123456, fr: 0.0003, next: null, ih: null });
  const gs = await ADAPTERS.gate.spot.instruments(ctx({ currency_pairs: [{ id: 'BTC_USDT', base: 'BTC', quote: 'USDT', trade_status: 'tradable' }, { id: 'X_USDT', base: 'X', quote: 'USDT', trade_status: 'untradable' }, { id: 'BTC_ETH', base: 'BTC', quote: 'ETH', trade_status: 'tradable' }] }));
  assert.deepStrictEqual(gs, [{ symbol: 'BTC_USDT', base: 'BTC' }]);
  await assert.rejects(ADAPTERS.gate.spot.tickers(ctx({ 'spot/tickers': { label: 'TOO_MANY_REQUESTS', message: 'slow down' } })), /slow down/);

  // Binance spot: sembol listesi bookTicker'dan (…USDT, bid/ask > 0); exchangeInfo çağrılmaz
  const urls = [];
  const bs = await ADAPTERS.binance.spot.instruments({ ...ctx({ 'ticker/bookTicker': [{ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.1' }, { symbol: 'ETHBTC', bidPrice: '0.05', askPrice: '0.0501' }, { symbol: 'DEADUSDT', bidPrice: '0', askPrice: '0' }] }), json: async u => { urls.push(u); return [{ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.1' }, { symbol: 'ETHBTC', bidPrice: '0.05', askPrice: '0.0501' }, { symbol: 'DEADUSDT', bidPrice: '0', askPrice: '0' }]; } });
  assert.deepStrictEqual(bs, [{ symbol: 'BTCUSDT', base: 'BTC' }]);
  assert(urls.every(u => !u.includes('exchangeInfo')), 'no spot exchangeInfo');
}

// ── 5) Uçtan uca: createArb + sahte borsalar; bir borsa hata verince diğerleri sürer ──
function fakeWorld() {
  const w = { now: T, fail: new Set(), calls: [], binCalls: { info: 0, book: 0, t24: 0, fi: 0 }, backlog: 0 };
  const okx = (data) => ({ code: '0', data });
  const routes = [
    ['bybit.com/v5/market/instruments-info?category=linear', () => ({ retCode: 0, result: { list: [
      { symbol: 'PEPEUSDT', baseCoin: 'PEPE', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', fundingInterval: 480 },
      { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', fundingInterval: 480 }] } })],
    ['bybit.com/v5/market/instruments-info?category=spot', () => ({ retCode: 0, result: { list: [{ symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading' }] } })],
    ['bybit.com/v5/market/tickers?category=linear', () => ({ retCode: 0, result: { list: [
      { symbol: 'PEPEUSDT', bid1Price: '0.0000103', ask1Price: '0.0000104', lastPrice: '0.0000103', turnover24h: '50000000', fundingRate: '0.0001', nextFundingTime: String(T + H) },
      { symbol: 'BTCUSDT', bid1Price: '100', ask1Price: '100.1', lastPrice: '100', turnover24h: '900000000', fundingRate: '0.0001', nextFundingTime: String(T + H) },
      { symbol: 'NOTMATCHEDUSDT', bid1Price: '1', ask1Price: '1.1' }] } })],
    ['bybit.com/v5/market/tickers?category=spot', () => ({ retCode: 0, result: { list: [{ symbol: 'BTCUSDT', bid1Price: '102', ask1Price: '102.1', turnover24h: '9000000' }] } })],
    ['okx.com/api/v5/public/instruments?instType=SWAP', () => okx([{ instId: 'BTC-USDT-SWAP', settleCcy: 'USDT', ctValCcy: 'BTC', state: 'live', ctType: 'linear' }])],
    ['okx.com/api/v5/public/instruments?instType=SPOT', () => okx([{ instId: 'BTC-USDT', baseCcy: 'BTC', quoteCcy: 'USDT', state: 'live' }])],
    ['okx.com/api/v5/market/tickers?instType=SWAP', () => okx([{ instId: 'BTC-USDT-SWAP', bidPx: '99.9', askPx: '100', last: '100', volCcy24h: '20000' }])],
    ['okx.com/api/v5/market/tickers?instType=SPOT', () => okx([{ instId: 'BTC-USDT', bidPx: '100', askPx: '100.05', last: '100', volCcy24h: '8000000' }])],
    ['gateio.ws/api/v4/futures/usdt/contracts', () => [{ name: 'BTC_USDT', funding_interval: 14400, funding_next_apply: (T + 2 * H) / 1000 }]],
    ['gateio.ws/api/v4/spot/currency_pairs', () => [{ id: 'BTC_USDT', base: 'BTC', quote: 'USDT', trade_status: 'tradable' }]],
    ['gateio.ws/api/v4/futures/usdt/tickers', () => [{ contract: 'BTC_USDT', highest_bid: '99', lowest_ask: '99.05', last: '99', volume_24h_quote: '400000000', funding_rate: '0.0002' }]],
    ['gateio.ws/api/v4/spot/tickers', () => [{ currency_pair: 'BTC_USDT', highest_bid: '100', lowest_ask: '100.1', last: '100', quote_volume: '7000000' }]],
    ['api.binance.com/api/v3/ticker/24hr', () => [{ symbol: 'BTCUSDT', quoteVolume: '600000000' }]],
    ['api.binance.com/api/v3/ticker/bookTicker', () => [{ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.01' }, { symbol: 'ETHBTC', bidPrice: '0.05', askPrice: '0.0501' }]],
  ];
  w.fetchFn = async (url, opts) => {
    w.calls.push(url);
    assert(opts && opts.signal, 'every request has a timeout signal');
    const ex = ['bybit', 'okx', 'gate', 'binance'].find(e => url.includes(e));
    if (w.fail.has(ex)) return { ok: false, status: 503, json: async () => ({}) };
    const r = routes.find(([p]) => url.includes(p));
    if (!r) throw new Error('unexpected url ' + url);
    return { ok: true, status: 200, json: async () => r[1]() };
  };
  w.binance = {
    fetchExchangeInfo: async () => { w.binCalls.info++; return { symbols: [
      { symbol: '1000PEPEUSDT', baseAsset: '1000PEPE', quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING' },
      { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING' },
      { symbol: 'AAPLUSDT', baseAsset: 'AAPL', quoteAsset: 'USDT', contractType: 'TRADIFI_PERPETUAL', status: 'TRADING' },
      { symbol: 'BTCUSDT_261225', baseAsset: 'BTC', quoteAsset: 'USDT', contractType: 'CURRENT_QUARTER', status: 'TRADING' }] }; },
    fetchBookTickers: async () => { w.binCalls.book++; return [{ symbol: '1000PEPEUSDT', bidPrice: '0.0100', askPrice: '0.0101' }, { symbol: 'BTCUSDT', bidPrice: '100.2', askPrice: '100.3' }]; },
    fetch24hTickers: async () => { w.binCalls.t24++; return [{ symbol: '1000PEPEUSDT', quoteVolume: '80000000' }, { symbol: 'BTCUSDT', quoteVolume: '9000000000' }]; },
    fetchFundingInfo: async () => { w.binCalls.fi++; return [{ symbol: 'BTCUSDT', fundingIntervalHours: 4 }]; },
    restBacklogMs: () => w.backlog,
  };
  w.premium = new Map([['BTCUSDT', { rate: 0.0001, next: T + 30 * 60_000 }], ['1000PEPEUSDT', { rate: -0.0003, next: T + H }]]);
  return w;
}

async function e2e() {
  const w = fakeWorld();
  const arb = createArb({ config: cfgAll.arb, binance: w.binance, getPremium: () => w.premium, fetchFn: w.fetchFn, now: () => w.now, logger: quiet });
  assert.strictEqual(typeof arb.start, 'function'); assert.strictEqual(typeof arb.stop, 'function');
  assert.deepStrictEqual(arb.snapshot('perp'), { market: 'perp', updatedAt: null, exchanges: arb.snapshot('perp').exchanges, rows: [] }, 'empty before first tick');

  w.fail.add('okx');                 // OKX hata veriyor: liste alınamaz, diğerleri sürer
  await arb._tick('perp');
  await arb._tick('spot');
  let ms = arb.mapSummary();
  assert.deepStrictEqual(Object.keys(ms).sort(), ['coins', 'perExchange', 'suspicious', 'updatedAt']);
  assert.deepStrictEqual(ms.perExchange['binance:perp'], { listed: 2, matched: 2 }, 'binance perp: tradfi + quarterly excluded, 1000PEPE↔PEPE matched');
  assert.deepStrictEqual(ms.perExchange['okx:perp'], { listed: 0, matched: 0 }, 'failed exchange has no list');
  assert.deepStrictEqual(ms.coins, { perp: 2, spot: 1 });
  assert(arb.stats.errors >= 2 && /okx/.test(arb.stats.lastError), 'error logged: ' + arb.stats.lastError);

  let s = arb.snapshot('perp', { all: true });
  assert.deepStrictEqual(Object.keys(s).sort(), ['exchanges', 'market', 'rows', 'updatedAt']);
  assert.strictEqual(s.exchanges.okx.ok, false);
  assert.strictEqual(s.exchanges.bybit.ok, true); assert.strictEqual(s.exchanges.bybit.count, 2, 'only matched symbols kept'); assert.strictEqual(s.exchanges.bybit.ageSec, 0);
  const pepe = s.rows.find(r => r.coin === 'PEPE');
  assert.deepStrictEqual(Object.keys(pepe).sort(), ['ageSec', 'buyAsk', 'buyEx', 'coin', 'funding', 'minVol', 'netPct', 'openSec', 'sellBid', 'sellEx', 'spreadPct']);
  assert.strictEqual(pepe.openSec, 0, 'just opened');
  assert.strictEqual(pepe.funding.diffApr, +(0.04 * 3 * 365).toFixed(2), 'APR in api');
  assert.strictEqual(pepe.buyEx, 'binance'); assert.strictEqual(pepe.sellEx, 'bybit');
  assert.strictEqual(pepe.minVol, 50_000_000);
  // Binance funding premium'dan (ek istek yok), fundingInfo'da olmayan 1000PEPE → 8 s; BTC fundingInfo 4 s
  assert.strictEqual(pepe.funding.buy8h, -0.03); assert.strictEqual(pepe.funding.sell8h, 0.01); assert.strictEqual(pepe.funding.diff8h, 0.04);
  assert.strictEqual(pepe.funding.buyNext, T + H);
  const btc = s.rows.find(r => r.coin === 'BTC');
  assert.strictEqual(btc.buyEx, 'gate'); assert.strictEqual(btc.sellEx, 'binance');
  assert.strictEqual(btc.funding.buy8h, 0.04, 'gate 4h interval → ×2'); assert.strictEqual(btc.funding.sell8h, 0.02, 'binance fundingInfo 4h → ×2');
  assert.strictEqual(btc.funding.buyNext, T + 2 * H);
  // filtreli: BTC fark (100.2 − 99.05)/99.05 = %1.16 ≥ 0.3, hacim ≥ 1M; PEPE %1.98
  s = arb.snapshot('perp');
  assert.deepStrictEqual(s.rows.map(r => r.coin), ['PEPE', 'BTC']);

  // spot: Binance bookTicker'dan liste, OKX yok; filtre: hacim (Binance 600M, Bybit 9M, Gate 7M)
  const sp = arb.snapshot('spot', { all: true });
  assert.strictEqual(sp.market, 'spot');
  assert.strictEqual(sp.rows.length, 1);
  assert.strictEqual(sp.rows[0].sellEx, 'bybit'); assert.strictEqual(sp.rows[0].buyEx, 'binance');
  assert(!('funding' in sp.rows[0]));
  assert(w.calls.every(u => !u.includes('/api/v3/exchangeInfo')), 'binance spot exchangeInfo never fetched');

  // OKX düzelir: 5 dk sonra liste yeniden denenir
  w.fail.delete('okx');
  w.now += 5 * 60_000 + 1;
  await arb._tick('perp');
  ms = arb.mapSummary();
  assert.deepStrictEqual(ms.perExchange['okx:perp'], { listed: 1, matched: 1 }, 'missing exchange list retried after 5 min');
  s = arb.snapshot('perp', { all: true });
  assert.strictEqual(s.exchanges.okx.ok, true);
  // spot 5 dk çekilmedi → spot bacakları bayat, satır yok; borsa ok=false
  const sp2 = arb.snapshot('spot', { all: true });
  assert.strictEqual(sp2.rows.length, 0, 'stale spot legs dropped');
  assert.strictEqual(sp2.exchanges.bybit.ok, false);

  // Binance REST kuyruğu doluysa Binance perp fiyatı atlanır (kart / tohumlama öncelikli), diğerleri sürer
  const book0 = w.binCalls.book;
  w.backlog = 60_000; w.now += 61_000;
  await arb._tick('perp');
  assert.strictEqual(w.binCalls.book, book0, 'skipped under backlog');
  assert(arb.stats.skippedBacklog >= 1);
  s = arb.snapshot('perp', { all: true });
  assert.strictEqual(s.exchanges.binance.ok, false, 'binance stale'); assert.strictEqual(s.exchanges.bybit.ok, true);
  assert(s.rows.every(r => r.buyEx !== 'binance' && r.sellEx !== 'binance'), 'stale binance leg not used');
  // 24s hacmi 5 dk'da bir (weight 40): 3 perp turunda en fazla 2 kez
  assert(w.binCalls.t24 <= 2, 't24 calls: ' + w.binCalls.t24);

  // Şüpheli eşleşme: Gate BTC 1000 kat → map özetinde listelenir, hesapta yok
  w.backlog = 0;
  const arb2 = createArb({ config: { ...cfgAll.arb, exchanges: ['bybit', 'gate', 'okx'] }, fetchFn: async (u, o) => {
    if (u.includes('futures/usdt/tickers')) return { ok: true, json: async () => [{ contract: 'BTC_USDT', highest_bid: '99000', lowest_ask: '99010', volume_24h_quote: '1e9' }] };
    return w.fetchFn(u, o);
  }, now: () => w.now, logger: quiet });
  await arb2._tick('perp');
  const sus = arb2.mapSummary().suspicious;
  assert(sus.some(x => x.coin === 'BTC' && x.ex === 'gate' && x.market === 'perp' && x.symbol === 'BTC_USDT' && x.devPct > 10), 'suspicious: ' + JSON.stringify(sus));
  assert(arb2.snapshot('perp', { all: true }).rows.every(r => r.buyEx !== 'gate' && r.sellEx !== 'gate'));

  // Açık kalma süresi: eşik üstünde birikir, eşik altına düşünce sıfırlanır
  {
    const w3 = fakeWorld();
    let bybitBtcBid = '101';
    const ff = async (u, o) => {
      if (u.includes('tickers?category=linear')) return { ok: true, json: async () => ({ retCode: 0, result: { list: [{ symbol: 'BTCUSDT', bid1Price: bybitBtcBid, ask1Price: String(Number(bybitBtcBid) + 0.1), turnover24h: '9e8' }] } }) };
      return w3.fetchFn(u, o);
    };
    const a3 = createArb({ config: { ...cfgAll.arb, exchanges: ['bybit', 'gate'] }, fetchFn: ff, now: () => w3.now, logger: quiet });
    const btcRow = () => a3.snapshot('perp', { all: true }).rows.find(r => r.coin === 'BTC');
    await a3._tick('perp');
    assert.strictEqual(btcRow().openSec, 0);
    w3.now += 45_000; await a3._tick('perp');
    assert.strictEqual(btcRow().openSec, 45, 'open duration accumulates');
    w3.now += 15_000; await a3._tick('perp');
    assert.strictEqual(btcRow().openSec, 60);
    bybitBtcBid = '99.1';                                    // fark %0.05 < 0.3 → süre silinir
    w3.now += 15_000; await a3._tick('perp');
    assert.strictEqual(btcRow().openSec, null, 'below threshold → no duration');
    assert.strictEqual(a3._openSince.size, 0, 'key removed');
    bybitBtcBid = '101';
    w3.now += 15_000; await a3._tick('perp');
    assert.strictEqual(btcRow().openSec, 0, 'restarts from zero');
    w3.now += 120_000;                                       // bacaklar bayat → satır yok, anahtar silinir
    assert.strictEqual(btcRow(), undefined);
    assert.strictEqual(a3._openSince.size, 0, 'stale → key removed');
  }
  // Anahtar sınırı 2000: aşılırsa en eski atılır
  {
    const n = 2100, lst = Array.from({ length: n }, (_, k) => ({ symbol: 'C' + k, base: 'C' + k }));
    const big = createArb({ config: { exchanges: ['bybit', 'gate'] }, fetchFn: async (u) => {
      if (u.includes('instruments-info?category=linear')) return { ok: true, json: async () => ({ retCode: 0, result: { list: lst.map(x => ({ symbol: x.symbol + 'USDT', baseCoin: x.base, quoteCoin: 'USDT', status: 'Trading' })) } }) };
      if (u.includes('tickers?category=linear')) return { ok: true, json: async () => ({ retCode: 0, result: { list: lst.map(x => ({ symbol: x.symbol + 'USDT', bid1Price: '1.02', ask1Price: '1.021', turnover24h: '9e6' })) } }) };
      if (u.includes('futures/usdt/contracts')) return { ok: true, json: async () => lst.map(x => ({ name: x.symbol + '_USDT' })) };
      if (u.includes('futures/usdt/tickers')) return { ok: true, json: async () => lst.map(x => ({ contract: x.symbol + '_USDT', highest_bid: '0.999', lowest_ask: '1', volume_24h_quote: '9e6' })) };
      return { ok: false, status: 404 };
    }, now: () => T, logger: quiet });
    await big._tick('perp');
    assert.strictEqual(big._openSince.size, MAX_OPEN_KEYS, 'open keys capped at 2000');
  }

  // start/stop: zamanlayıcılar açılıp kapanır, çökmez
  arb.start(); arb.stop();
}

// ── 5b) Geri çekilme (403 / 429 / limit kodu) ve user-agent ──
async function backoffChecks() {
  const w = fakeWorld();
  const uas = [];
  const hdr = v => ({ get: k => (k.toLowerCase() === 'retry-after' ? v : null) });
  w.status = {}; w.retryAfter = {}; w.bodyOverride = {};
  const base = w.fetchFn;
  const ff = async (url, opts) => {
    uas.push(opts.headers['user-agent']);
    assert.strictEqual(opts.headers.accept, 'application/json', 'accept kept');
    const ex = ['bybit', 'okx', 'gate', 'binance'].find(e => url.includes(e));
    if (w.status[ex]) return { ok: false, status: w.status[ex], headers: hdr(w.retryAfter[ex] ?? null), json: async () => ({}) };
    if (w.bodyOverride[ex]) return { ok: true, status: 200, json: async () => w.bodyOverride[ex] };
    return base(url, opts);
  };
  const cnt = ex => w.calls.filter(u => u.includes(ex)).length;
  const mk0 = () => createArb({ config: { ...cfgAll.arb, exchanges: ['bybit', 'okx', 'gate'] }, fetchFn: ff, now: () => w.now, logger: quiet });
  // Eşleme sağlıklı kurulur; hata fiyat turunda gelir (liste isteği de geri çekilmeye uyar: ayrı kontrol aşağıda)
  const mk = async () => { const a = mk0(); await a._tick('perp'); w.now += 20_000; return a; };

  // 403 → 10 dk istek yok, diğer borsalar etkilenmez, sonra yeniden
  let arb = await mk();
  w.status.bybit = 403;
  await arb._tick('perp');
  let s = arb.snapshot('perp', { all: true });
  assert.strictEqual(s.exchanges.bybit.ok, false);
  assert(/geri çekildi: HTTP 403 .*10 dk sonra yeniden/.test(s.exchanges.bybit.error), s.exchanges.bybit.error);
  assert.strictEqual(s.exchanges.gate.ok, true, 'gate unaffected'); assert.strictEqual(s.exchanges.gate.error, null);
  const b0 = cnt('bybit.com'), g0 = cnt('gateio.ws');
  w.status.bybit = 0;
  w.now += 5 * 60_000; await arb._tick('perp');
  assert.strictEqual(cnt('bybit.com'), b0, 'no bybit request during backoff');
  assert(cnt('gateio.ws') > g0, 'gate keeps polling');
  s = arb.snapshot('perp'); assert.strictEqual(s.exchanges.bybit.ok, false); assert(/5 dk sonra yeniden/.test(s.exchanges.bybit.error), s.exchanges.bybit.error);
  w.now += 5 * 60_000 + 1000; await arb._tick('perp');
  assert(cnt('bybit.com') > b0, 'bybit retried after 10 min');

  // Retry-After 120 → 2 dk (429); 10 sn verilirse en az 60 sn; uç değer 99999 → en çok 30 dk
  for (const [ra, expectMin, text] of [[120, 2, /2 dk sonra/], [10, 1, /1 dk sonra/], [99999, 30, /30 dk sonra/]]) {
    arb = await mk(); w.status.gate = 429; w.retryAfter.gate = ra;
    await arb._tick('perp');
    s = arb.snapshot('perp');
    assert(/geri çekildi: HTTP 429/.test(s.exchanges.gate.error) && text.test(s.exchanges.gate.error), `RA ${ra}: ` + s.exchanges.gate.error);
    const g1 = cnt('gateio.ws'); w.status.gate = 0;
    w.now += (expectMin * 60_000) - 1000; await arb._tick('perp');
    assert.strictEqual(cnt('gateio.ws'), g1, `RA ${ra}: still backing off`);
    w.now += 2000; await arb._tick('perp');
    assert(cnt('gateio.ws') > g1, `RA ${ra}: retried`);
  }
  // Retry-After yok, 429 → 2 dk
  arb = await mk(); w.status.gate = 429; w.retryAfter.gate = null;
  await arb._tick('perp');
  assert(/2 dk sonra/.test(arb.snapshot('perp').exchanges.gate.error));
  w.status.gate = 0;

  // OKX 50011 (gövde) → geri çekilme 2 dk; spot piyasası ayrı anahtar
  arb = await mk(); w.bodyOverride.okx = { code: '50011', msg: 'Too many requests', data: [] };
  await arb._tick('perp');
  s = arb.snapshot('perp');
  assert.strictEqual(s.exchanges.okx.ok, false); assert(/geri çekildi: OKX code 50011.*2 dk sonra/.test(s.exchanges.okx.error), s.exchanges.okx.error);
  assert.strictEqual(s.exchanges.gate.ok, true);
  const o1 = cnt('okx.com'); w.bodyOverride.okx = null;
  w.now += 60_000; await arb._tick('perp');
  assert.strictEqual(cnt('okx.com'), o1, 'okx quiet for 2 min');
  w.now += 61_000; await arb._tick('perp');
  assert(cnt('okx.com') > o1, 'okx retried after 2 min');
  // Bybit retCode 10006
  arb = await mk(); w.bodyOverride.bybit = { retCode: 10006, retMsg: 'Too many visits', result: {} };
  await arb._tick('perp');
  assert(/geri çekildi: Bybit retCode 10006/.test(arb.snapshot('perp').exchanges.bybit.error));
  w.bodyOverride.bybit = null;
  // Sıradan hata (503) geri çekilme açmaz
  arb = await mk(); w.status.okx = 503; await arb._tick('perp'); w.status.okx = 0;
  const o2 = cnt('okx.com'); w.now += 1000; await arb._tick('perp');
  assert(!/geri çekildi/.test(arb.snapshot('perp').exchanges.okx.error || ''), 'plain 503 is not a backoff');

  assert(uas.length > 0 && uas.every(u => u === 'scalp-bot/1.0 (+market data reader)'), 'user-agent on every request');
}

// ── 6) Satır sınırı (all=1 en fazla 300) ──
async function maxRows() {
  const n = 400, list = i => Array.from({ length: n }, (_, k) => ({ symbol: 'C' + k + 'USDT', base: 'C' + k }));
  const coins = buildMap({ a: list(), b: list() }).coins;
  const data = () => new Map(Array.from({ length: n }, (_, k) => ['C' + k + 'USDT', tk(1, 1.001)]));
  const r = computeRows(coins, { a: { at: T, data: data() }, b: { at: T, data: data() } }, { market: 'spot', cfg, now: T });
  assert.strictEqual(r.rows.length, n);
  assert.strictEqual(MAX_ROWS, 300);
}

// ── 7) Eski ayar dosyası ve eksik arb anahtarları: varsayılanlar ──
function defaultsCheck() {
  assert(cfgAll.arb && cfgAll.info, 'config has arb next to info');
  for (const k of Object.keys(DEFAULTS)) assert(k in cfgAll.arb, 'config.arb.' + k);
  assert.deepStrictEqual(cfgAll.arb.exchanges, ['binance', 'bybit', 'okx', 'gate']);
  assert.deepStrictEqual(cfgAll.arb.takerFeePct, DEFAULTS.takerFeePct, 'fee defaults');
  assert.strictEqual(MAX_OPEN_KEYS, 2000);
  const a = createArb({ config: { minSpreadPct: 'x' }, fetchFn: async () => ({ ok: false }), logger: quiet });
  assert.strictEqual(a.cfg.minSpreadPct, 0.3, 'invalid → default');
  assert.strictEqual(a.cfg.staleSec, 60); assert.strictEqual(a.cfg.minVolUsd, 1_000_000); assert.deepStrictEqual(a.cfg.aliases, {});
  // Eski /data/info-settings.json (arb anahtarı yok, hiç olmadı): ayarlar yüklenir, arb ayarları config varsayılanından gelir
  const TMP = path.join(__dirname, '.tmp', 'arb');
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, 'info-settings.json');
  fs.writeFileSync(file, JSON.stringify({ values: { rsiMin: 86, minVolumeM: 5 }, mutes: {}, follows: [], topics: {} }));
  const { createSettings } = require('../src/infoSettings');
  const st = createSettings({ file, persist: true });
  st.load();
  assert.strictEqual(st.get().rsiMin, 86);
  assert(!('arb' in st.get()) && !('minSpreadPct' in st.get()), 'arb is not a Telegram setting');
  fs.rmSync(TMP, { recursive: true, force: true });
}

(async () => {
  // varsayılan kapalı (03.12.2026): ARB_ENABLED verilmezse arb.enabled false, '1' ise true
  { const { execFileSync } = require('child_process');
    const rd = env => execFileSync(process.execPath, ['-e', "process.stdout.write(String(require('./src/config').arb.enabled))"], { env: { ...process.env, ARB_ENABLED: env }, encoding: 'utf8' });
    assert.strictEqual(rd(''), 'false', 'arb default off'); assert.strictEqual(rd('1'), 'true', 'ARB_ENABLED=1 on'); }
  await adapterChecks();
  await e2e();
  await backoffChecks();
  await maxRows();
  defaultsCheck();
  console.log('PASS: arb (canonical names, ≥2 exchange map, exclude/alias, direction, filters, stale legs, suspicious, funding 8h, exchange failure isolation, parsers, interface shape)');
})().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
