'use strict';

require('dotenv').config();
const { USDMClient } = require('binance');
const { createStreamClient } = require('./streamClient');
const { oiChange1h } = require('./marketData');

// İstek başına zaman aşımı. Kütüphane varsayılanı 5 dk (axios timeout 300000): Binance yanıt vermeyince her istek
// 3 tekrarla ~15 dk asılı kalıyor, boşluk doldurma ve kuyruk birikiyordu (05.12.2026 canlı: ardından OOM).
// Gidiş-dönüş ≈ 0,35 sn; 20 sn bol pay. Bekleme sırası (limited) zaman aşımına dahil değil.
const REST_TIMEOUT_MS = Math.max(1000, Number(process.env.BINANCE_REST_TIMEOUT_MS) || 20_000);

// REST istemcisi — kullanılan uç noktaların hepsi public (key gerektirmez)
const restClient = new USDMClient({
  api_key:    process.env.BINANCE_API_KEY,
  api_secret: process.env.BINANCE_API_SECRET,
  // Yalnızca test için (yerel sahte sunucu). Üretimde tanımlanmaz → Binance'in varsayılan adresi.
  ...(process.env.BINANCE_REST_BASE_URL ? { baseUrl: process.env.BINANCE_REST_BASE_URL } : {}),
}, { timeout: REST_TIMEOUT_MS });

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── REST hız sınırlayıcı ───────────────────────────────────────────────────
// Binance USDⓈ-M: IP başına 2400 weight/dk. Bot bütçesi %75 = 1800 weight/dk.
// Tüm istekler sıraya girer, her biri weight'i kadar "süre" tüketir.

const WEIGHT_PER_MIN = Number(process.env.BINANCE_REST_WEIGHT_PER_MIN || 1800);
let nextSlotAt = 0;

async function limited(weight, fn) {
  const now   = Date.now();
  const start = Math.max(now, nextSlotAt);
  nextSlotAt  = start + weight * (60_000 / WEIGHT_PER_MIN);
  if (start > now) await sleep(start - now);
  return fn();
}

/**
 * Rate limit (Binance kodu -1003 / Retry-After başlığı) gelirse bekleyip tekrar dener.
 * Diğer hatalar olduğu gibi fırlatılır.
 */
/**
 * Geçici ağ/sunucu hatası mı? (bağlantı koptu, zaman aşımı, 5xx) — kısa beklemeyle tekrar denenir.
 * 418 (IP ban) ve diğer 4xx istemci hataları tekrar DENENMEZ.
 */
function isTransient(err) {
  const code = err?.code;
  if (typeof code === 'string' && /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|ENETUNREACH|UND_ERR)/.test(code)) return true;
  if (/socket hang up|network|timeout|ECONNRESET/i.test(String(err?.message ?? err))) return true;
  const status = Number(err?.status ?? err?.response?.status ?? code);
  return status >= 500 && status < 600;
}

async function withRetry(fn, label, maxRetries = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const retryAfter  = Number(err?.headers?.['retry-after']);
      const rateLimited = err?.code === -1003 || Number.isFinite(retryAfter);
      if (!rateLimited && isTransient(err) && attempt < maxRetries) {
        const waitMs = 2000 * 2 ** attempt;   // 2 sn, 4 sn, 8 sn
        console.warn(`[REST] ${label}: geçici hata (${err?.code ?? ''} ${err?.message ?? err}) — ${waitMs / 1000} sn sonra tekrar (${attempt + 1}/${maxRetries})`);
        await sleep(waitMs);
        continue;
      }
      if (!rateLimited || attempt >= maxRetries) throw err;
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60;
      console.warn(`[REST] ${label}: rate limit — ${waitSec} sn bekleniyor (tekrar ${attempt + 1}/${maxRetries})`);
      nextSlotAt = Math.max(nextSlotAt, Date.now() + waitSec * 1000);   // diğer istekler de beklesin
      await sleep(waitSec * 1000);
    }
  }
}

const call = (weight, label, fn) => withRetry(() => limited(weight, fn), label);
/** REST kuyruğunda bekleyen süre (ms) — istatistik zenginleştirmesi kuyruk doluysa atlanır */
const restBacklogMs = () => Math.max(0, nextSlotAt - Date.now());

// Binance futures klines weight: limit <100 → 1, <500 → 2, ≤1000 → 5, >1000 → 10
function klineWeight(limit) {
  return limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10;
}

// ── REST Yardımcıları ──────────────────────────────────────────────────────

/** @returns ham Binance kline dizisi: [[openTime, o, h, l, c, v, closeTime, ...], ...] */
function fetchKlines(symbol, interval, limit = 200) {
  return call(klineWeight(limit), `klines ${symbol} ${interval}`,
    () => restClient.getKlines({ symbol, interval, limit }));
}

function fetchExchangeInfo() {
  return call(1, 'exchangeInfo', () => restClient.getExchangeInfo());
}

function fetch24hTickers() {
  return call(40, 'ticker/24hr', () => restClient.get24hrChangeStatistics());
}

/** Tüm sembollerin en iyi alış/satış fiyatı (/fapi/v1/ticker/bookTicker, sembolsüz, weight 5) — arbitraj tablosu (src/arb.js) */
function fetchBookTickers() {
  return call(5, 'ticker/bookTicker', () => restClient.getSymbolOrderBookTicker());
}

/** Funding aralığı ayarlanmış semboller (/fapi/v1/fundingInfo, weight 0; listede olmayan sembol 8 saat) — src/arb.js saatte bir */
function fetchFundingInfo() {
  return call(0, 'fundingInfo', () => restClient.getFundingRates());
}

/**
 * Tüm sembollerin funding oranı + bir sonraki funding zamanı (premiumIndex, tek istek, weight 10)
 * @returns {Map<string, {rate:number, next:number|null}>}
 */
async function fetchPremium() {
  const rows = await call(10, 'premiumIndex', () => restClient.getMarkPrice());
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : [rows]) {
    const fr = parseFloat(r.lastFundingRate);
    const mark = parseFloat(r.markPrice), index = parseFloat(r.indexPrice);
    if (r.symbol && Number.isFinite(fr)) out.set(r.symbol, { rate: fr, next: Number(r.nextFundingTime) || null, mark: Number.isFinite(mark) ? mark : null, index: Number.isFinite(index) ? index : null });
  }
  return out;
}

/** Son 1 saatteki açık pozisyon değişimi (%) — openInterestHist 5m × 13 (hesap: marketData.oiChange1h, backtest ile ortak) */
async function fetchOIChange1h(symbol) {
  const rows = await call(1, `openInterestHist ${symbol}`, () => restClient.getOpenInterestStatistics({ symbol, period: '5m', limit: 13 }));
  return oiChange1h(rows);
}

// ── Geçmiş (yalnız backtest) ───────────────────────────────────────────────

const DAY_MS = 86_400_000;
/** Binance openInterestHist yalnız son 30 günü verir; sınırdan 10 dk içeride kalınır (saat farkı payı) */
const OI_HIST_DAYS = 30;
const oiHistFloor = (now = Date.now()) => now - OI_HIST_DAYS * DAY_MS + 10 * 60_000;

/**
 * [startTime, endTime] arası ödenmiş funding oranları (/fapi/v1/fundingRate, limit 1000, sayfalı, eskiden yeniye).
 * @param {{delayMs?:number}} o  sayfalar arası bekleme (bu uç IP başına 500 istek / 5 dk ile sınırlı)
 * @returns {Promise<{symbol:string, fundingTime:number, fundingRate:string, markPrice:string}[]>}
 */
async function fundingRateHistory(symbol, startTime, endTime, { delayMs = 0 } = {}) {
  const out = [];
  let t = startTime;
  while (t <= endTime) {
    const rows = await call(1, `fundingRate ${symbol}`, () => restClient.getFundingRateHistory({ symbol, startTime: t, endTime, limit: 1000 }));
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) { const ft = Number(r.fundingTime); if (ft >= t && ft <= endTime && (!out.length || ft > Number(out[out.length - 1].fundingTime))) out.push(r); }
    const next = Number(rows[rows.length - 1].fundingTime) + 1;
    if (!(next > t) || rows.length < 1000) break;
    t = next;
    if (delayMs) await sleep(delayMs);
  }
  return out;
}

/**
 * [startTime, endTime] arası 5m açık pozisyon geçmişi (/futures/data/openInterestHist, period 5m, limit 500, sayfalı).
 * Binance yalnız son 30 günü verir: daha eski kısım için istek atılmaz (o kısım boş kalır).
 * @returns {Promise<{timestamp:number, sumOpenInterest:string, sumOpenInterestValue:string}[]>}  eskiden yeniye
 */
async function openInterestHistRange(symbol, startTime, endTime, { delayMs = 0, now = Date.now() } = {}) {
  const out = [];
  let t = Math.max(startTime, oiHistFloor(now));
  while (t <= endTime) {
    const rows = await call(1, `openInterestHist ${symbol}`, () => restClient.getOpenInterestStatistics({ symbol, period: '5m', startTime: t, endTime, limit: 500 }));
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) { const ts = Number(r.timestamp); if (ts >= t && ts <= endTime && (!out.length || ts > Number(out[out.length - 1].timestamp))) out.push(r); }
    const next = Number(rows[rows.length - 1].timestamp) + 1;
    if (!(next > t) || rows.length < 500) break;
    t = next;
    if (delayMs) await sleep(delayMs);
  }
  return out;
}

// ── Sembol listesi ─────────────────────────────────────────────────────────

/**
 * Kripto dışı (TradFi) kontrat mı — hisse, ETF, altın/gümüş, döviz.
 * Binance bunları contractType "TRADIFI_PERPETUAL" ile listeler; ileride alan değişirse diye
 * underlyingType / underlyingSubType işaretlerine de bakılır.
 */
const TRADFI_TYPES = new Set(['EQUITY', 'STOCK', 'ETF', 'COMMODITY', 'METAL', 'FX', 'FOREX']);
function isTradfiInfo(s) {
  if (s.contractType === 'TRADIFI_PERPETUAL') return true;
  if (TRADFI_TYPES.has(String(s.underlyingType || '').toUpperCase())) return true;
  return Array.isArray(s.underlyingSubType) && s.underlyingSubType.some(x => /tradfi/i.test(String(x)));
}
const tradfiSet = new Set();         // son exchangeInfo'daki kripto dışı semboller
function isTradfi(symbol) { return tradfiSet.has(symbol); }

/**
 * İşlem gören USDT-margined perpetual sözleşmeler (exchangeInfo)
 * @param {{tradfi?:boolean}} o  tradfi: kripto dışı kontratlar da dahil (varsayılan hayır)
 */
async function getTradableSymbols(excludeBaseAssets = [], { tradfi = false } = {}) {
  const info = await fetchExchangeInfo();
  const exclude = new Set(excludeBaseAssets.map(s => s.toUpperCase()));
  const live = info.symbols.filter(s => s.status === 'TRADING' && s.quoteAsset === 'USDT');
  tradfiSet.clear();
  for (const s of live) if (isTradfiInfo(s)) tradfiSet.add(s.symbol);
  return new Set(
    live
      .filter(s => (tradfiSet.has(s.symbol) ? tradfi : s.contractType === 'PERPETUAL'))
      .filter(s => !exclude.has(String(s.baseAsset).toUpperCase()))
      .map(s => s.symbol),
  );
}

/**
 * Backtest evreni: DÖNEM BAŞINDAN ÖNCEKİ 24 saatin (start-1g .. start, UTC günü) USDT hacmine göre en likit perpetual'lar.
 * Bugünkü 24s hacim kullanılmaz (hayatta kalma yanlılığını azaltır). Canlı evren (getLiquidSymbols) değişmez.
 *  - Aday: exchangeInfo'daki USDT PERPETUAL, status TRADING ya da SETTLING (kapanış sürecindeki coin dönemde hâlâ vardı).
 *  - Elenir: onboardDate > start - 1 gün (dönem başında listelenmemiş ya da önceki gün tam 24 saat yok: look-ahead olurdu),
 *    deliveryDate < start (dönem başında zaten kapanmış). deliveryDate sürekli kontratlarda çok ileri bir tarihtir, etkisizdir.
 *  - Hacim: start öncesi tam 1 günlük (1d) mumun quoteVolume'u, aday başına 1 istek (weight 1; ~550 aday ≈ 550 weight, bütçe içinde).
 *  - Binance listeden çıkmış (DELISTED) sembolleri exchangeInfo'da genelde vermez: onlar adaya girmez (bkz. LIMITS).
 * @returns {Promise<{symbols:string[], stats:{candidates:number, eligible:number, failed:number, requests:number}}>}
 */
async function getPeriodLiquidSymbols({ minVolume24hUSDT, minVolumeTradfiUSDT, maxCoins = 0, excludeBaseAssets = [], tradfi = false, start }) {
  if (!Number.isFinite(start)) throw new Error('getPeriodLiquidSymbols: start (ms) gerekli');
  const info = await fetchExchangeInfo();
  const exclude = new Set(excludeBaseAssets.map(s => String(s).toUpperCase()));
  const cand = info.symbols.filter(s => s.quoteAsset === 'USDT' && (s.status === 'TRADING' || s.status === 'SETTLING')
    && (isTradfiInfo(s) ? tradfi : s.contractType === 'PERPETUAL')
    && !exclude.has(String(s.baseAsset).toUpperCase()));
  const eligible = cand.filter(s => !(Number(s.onboardDate) > start - DAY_MS) && !(Number(s.deliveryDate) < start));
  const vols = []; let failed = 0;
  for (const s of eligible) {
    try {
      const rows = await call(klineWeight(1), `periodVolume ${s.symbol}`,
        () => restClient.getKlines({ symbol: s.symbol, interval: '1d', startTime: start - DAY_MS, endTime: start - 1, limit: 1 }));
      const r = Array.isArray(rows) ? rows[0] : null;
      if (!r || Number(r[0]) !== start - DAY_MS) continue;       // o gün mum yok → hacim bilinmiyor, seçilmez
      const qv = parseFloat(r[7]);
      const minV = isTradfiInfo(s) && Number.isFinite(minVolumeTradfiUSDT) ? minVolumeTradfiUSDT : minVolume24hUSDT;
      if (Number.isFinite(qv) && qv >= minV) vols.push([s.symbol, qv]);
    } catch (err) {
      failed++;
      console.warn(`[evren] ${s.symbol}: dönem öncesi hacim alınamadı — ${err?.message || err}`);
    }
  }
  vols.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const list = vols.map(v => v[0]);
  return { symbols: maxCoins > 0 ? list.slice(0, maxCoins) : list, stats: { candidates: cand.length, eligible: eligible.length, failed, requests: 1 + eligible.length } };
}

/**
 * Production: hacme göre en likit perpetual'lar.
 * Eski sürüm 'UP' gibi kelimeleri alt dize olarak arıyordu → JUPUSDT, SUPERUSDT yanlışlıkla eleniyordu.
 * Artık exchangeInfo'dan PERPETUAL + TRADING + USDT filtreleniyor, hariç tutma baz varlıkta TAM eşleşme.
 * @param {{minVolume24hUSDT:number, maxCoins:number, excludeBaseAssets:string[]}} filterCfg  maxCoins 0 = sınırsız
 */
async function getLiquidSymbols(filterCfg) {
  const { minVolume24hUSDT, maxCoins, excludeBaseAssets = [], tradfi = false } = filterCfg;
  const tradable = await getTradableSymbols(excludeBaseAssets, { tradfi });
  const tickers  = await fetch24hTickers();

  const list = tickers
    .filter(t => tradable.has(t.symbol) && parseFloat(t.quoteVolume) >= minVolume24hUSDT)
    .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
    .map(t => t.symbol);

  return maxCoins > 0 ? list.slice(0, maxCoins) : list;
}

/**
 * İşlemdeki USDT perpetual'ların 24s hacmi (USDT).
 * @returns {Map<string, number>}
 */
async function getSymbolVolumes(excludeBaseAssets = [], { tradfi = false } = {}) {
  const tradable = await getTradableSymbols(excludeBaseAssets, { tradfi });
  const tickers  = await fetch24hTickers();
  const out = new Map();
  for (const t of tickers) if (tradable.has(t.symbol)) out.set(t.symbol, parseFloat(t.quoteVolume) || 0);
  return out;
}

// ── WebSocket ──────────────────────────────────────────────────────────────

let stream = null;

/**
 * @param {string[]} symbols
 * @param {string[]} timeframes
 * @param {function} onKline  (symbol, tf, kline, isFinal)
 * @param {object}   [opts]   { onGap, options }
 */
function startWebSocket(symbols, timeframes, onKline, opts = {}) {
  if (stream) stream.stop();
  stream = createStreamClient({ symbols, timeframes, onKline, onGap: opts.onGap, options: opts.options });
  stream.start();
  return stream;
}

/** Belirli sembollerin WebSocket stream aboneliğini yeniler. */
function resubscribeWsSymbols(symbols) {
  return stream ? stream.resubscribeSymbols(symbols) : [];
}

/** Çalışan WebSocket'in sembol listesini değiştirir (bağlantıyı koparmadan) */
function setWsSymbols(symbols) {
  return stream ? stream.setSymbols(symbols) : { added: [], removed: [] };
}

function stopWebSocket() {
  stream?.stop();
  stream = null;
}

function getWsStats() {
  return stream ? stream.getStats() : null;
}

function takeWsStats() {
  return stream ? stream.takeStats() : null;
}

module.exports = {
  getPeriodLiquidSymbols,
  restClient,
  REST_TIMEOUT_MS,
  call,
  restBacklogMs,
  withRetry,
  fetchKlines,
  fetchExchangeInfo,
  fetch24hTickers,
  fetchBookTickers,
  fetchFundingInfo,
  fetchPremium,
  fetchOIChange1h,
  fundingRateHistory,
  openInterestHistRange,
  OI_HIST_DAYS,
  oiHistFloor,
  getTradableSymbols,
  isTradfi,
  getLiquidSymbols,
  getSymbolVolumes,
  startWebSocket,
  setWsSymbols,
  resubscribeWsSymbols,
  stopWebSocket,
  getWsStats,
  takeWsStats,
};
