'use strict';

module.exports = {

  info: {
    rsiMin:        85,
    rsiMin2:       90,
    rsiEntryMax:   100,
    confluencePct: 0.5,

    // Derece v5 (gradeVer 5; 09.12.2026 kullanıcı kararı, veriyle onaylı): bölge + tetik.
    //   4: 5dk EMA21 uzaklığı ≥ gradeZoneEmaHi VE 1s RSI ≥ gradeZoneRsi1hHi VE 1dk/3dk MACD zayıflıyor · 3: ≥ gradeZoneEma VE 1s RSI ≥ gradeZoneRsi1h · 2: ≥ gradeZoneEma · 1: diğer.
    //   Aşağıdaki v4 şartları (10 şart) artık dereceye girmez; yalnız kayıt/kıyas (g_* kolonları) için hesaplanır.
    gradeZoneEma:     5,     // v5: 5dk EMA21 uzaklığı % en az (2 ve 3 daire)
    gradeZoneEmaHi:   8,     // v5: 4 daire için 5dk EMA21 uzaklığı % en az
    gradeZoneRsi1h:   80,    // v5: 3 daire için 1s RSI en az
    gradeZoneRsi1hHi: 85,    // v5: 4 daire için 1s RSI en az
    // Derece v4 (gradeVer 4; 02.12.2026 kullanıcı kararı): 10 şart AYNEN; n = sağlanan şart → n ≤ 2: 1 · 3: 2 · 4: 3 · ≥ 5: 4 daire —
    //   eski: EMA21 ayrışma · 1s RSI gradeRsi1h–gradeRsi1hMax · 15dk RSI · 5dk ATR · 5dk MACD · 5dk Stoch · 3dk RSI;
    //   yeni: 3/5/15dk RSI · 3/5/15dk EMA21 bandı · günlük VWAP σ;
    //   kaçak pompa ve direnç yok tavanı v4 derecesine uygulanmaz (gradeRunawayMax / gradeNoLevelMax gradeV2 / gradeOld kaydı için kalır)
    gradeRsiShort:  90,      // 3m, 5m VE 15m RSI ≥
    gradeEmaMin:    6,       // 3m, 5m VE 15m EMA21 uzaklığı en az % …
    gradeEmaMax:    10,      // … en fazla %
    gradeVwapSigma: 1.5,     // günlük VWAP σ konumu ≥ (kartlar.csv vwapSigma)
    // Aşağıdaki eski (v2) derece anahtarlarının hepsi v3/v4 derecesine de girer (gradeV2 = yeni 3 şart olmadan v2 formülü).
    // v2: 1 + sağlanan şart (EMA21 ayrışma · 1s RSI ≥ gradeRsi1h · 15m RSI ≥ gradeRsi15m …)
    //   18–20.10 verisi (769 kart, 60 dk sonra aşağıda): 0 şart %14 · 1 → %28 · 2 → %61 · 3 → %72 (kontrol listesi skoru 3 → %47)
    gradeRsi1h:    80,
    gradeRsi15m:   85,
    gradeAtr5Pct:  1.2,      // derece şartı: 5dk ATR (fiyatın %'si) en az; 0 = kapalı
    gradeRsi3m:    90,       // derece şartı: 3dk RSI ≥ (0 = kapalı)
    gradeMacd5m:   true,     // derece şartı: 5dk MACD zayıflıyor (histogram düşüyor / ≤ 0, aşağı kesişim dahil) → +1 daire
    gradeStoch5m:  true,     // derece şartı: 5dk Stoch RSI aşağı kesişim (son kapanmış mumda) → +1 daire
    gradeRsi1hMax: 88,      // sart3: 1s RSI bu ve üstü ya da 4s RSI ≥ gradeRsi4hMax → kaçak pompa (0 = kapalı)
    gradeRsi4hMax: 80,
    gradeRunawayMax: 2,     // gradeV2 / gradeOld (kayıt/kıyas): kaçak pompada en fazla bu kadar daire; v4 derecesine etkisi yok
    gradeNoLevelMax: 3,     // gradeV2 / gradeOld (kayıt/kıyas): %2.5 içinde direnç yoksa (fiyat keşfi) en fazla bu kadar daire; v4 derecesine etkisi yok

    minTFs:        2,
    strongRsi:     95,
    rsiPeriod:     14,
    levelMaxPct:   2.5,
    dipBelowPct:   0.5,
    dipAbovePct:   0.5,    // SFP + Dirençte üst payı %0.5
    levelRequired: true,

    levelsSwing:   true,
    swingBars:     3,
    zoneTouches:   3,
    levelsFib:     true,
    levelsWeeklyZone: true,  // YENİ: haftalık bölge

    sfpCards:      true,
    sfpBars:       6,
    sfpAbovePct:   0.5,      // YENİ: SFP kırılım eşiği %0.5

    discoveryCards: true,
    setupCards:    false,   // 1.12.2026 kullanıcı isteğiyle kapalı (kayıt sürer: tepeler.csv v3S/v3B). ⭐ v3 B kurulum kartı (v3 S ≥ 4 + pompa ≥ %5, pompada ilk aday; her zaman sesli) — false: kartlar eskisi gibi
    burstPct1:     1.0,
    burstPct2:     1.5,
    volMult:       2.0,
    volAvgN:       20,
    takerBuyPct:   55,
    takerSellPct:  45,
    volGrade2X:    3,
    dirGrade3Pct:  65,
    windowMin:     60,
    shortWindowMin: 15,
    resetRsi:      75,      // kart no. sıfırlama: kapanmış 15m RSI bunun altına inince

    seriesBursts:  true,
    seriesMinRsi15m: 85,     // seri içi için o an 15m RSI ≥ 85
    seriesLevelUpPct: 2,     // 03.12.2026 kullanıcı kararı: seri içi yeni dirence dayanma istisnası (son karttan ≥ %2 yukarıda, farklı seviye; 0 = kapalı)

    // EMA21 yüzde ayrışma (güven skoru kademeli)
    sepPct2:       3,       // EMA21 ayrışma eşiği (3m ve 5m, %) — derece şartı; 24.11.2026'da 2 → 3
    sepPct5:       5,
    sepPct10:      10,
    sepRequired:   false,

    confRsi:       80,
    confRequired:  false,
    macdRequired:  false,


    // 🌊 Spot/futures akış takibi (src/spotFlow.js) — yalnız /akis komutu ve panel, kartı etkilemez
    flowK:         6,       // etiket için son … pencere (fiyat eğimi + CVD)
    flowCvdPct:    3,       // CVD (net akış / hacim) ±% eşiği
    flowPricePct:  2,       // fiyat ±% altı = yatay
    flowStrongX:   1.5,     // hacim katı ≥ → "güçlü"
    flowWeakX:     0.7,     // hacim katı < → "zayıf hacim"
    flowBuyPct:    55,      // son pencere alış ≥ % → 🟢
    flowSellPct:   45,      // son pencere alış ≤ % → 🔴
    // 🐋 büyük alım/satım (src/bigTrades.js): coin başına eşik = max(flowBigMinUsd, son günlük spot hacmi × flowBigPct / 100)
    flowBigPct:    0.05,    // ör. 10M $ günlük hacim → 5K $, 100M $ → 50K $, 1B $ → 500K $
    flowBigMinUsd: 5000,

    minVolumeM:    3,
    tradfi:        false, // kripto dışı kontratlar (hisse · ETF · emtia · döviz — Binance TRADIFI_PERPETUAL) izlensin mi
    tradfiMinVolumeM: 0.5, // kripto dışı kontratlar için ayrı 24s hacim eşiği (milyon $); minVolumeM yalnız kriptoya uygulanır
    moveAlertPct:  2,
    cardSound:     true,
    chart:         true,   // RSI kartları ve /coin
    chartTf:       '1h',
    chartFib:      true,
    chartIchi:     true,
    chartMinTouches: 4,      // grafik içi çizgiler yalnız en az bu kadar test edilmiş dirençler (4h mumlar ~100 gün); sağ üst liste hepsi (★ = güçlü); kartın direnci hep görünür
    ichiTenkan:    10,
    ichiKijun:     30,
    ichiChikou:    30,
    ichiSenkouB:   60,
    ichiShift:     30,
  },

  // Düşüş defteri (src/eventLog.js) — yalnız kayıt/istatistik, kartı etkilemez
  events: {
    pumpPct:        3,     // tepe, son 4 saatin dibinden en az bu kadar % yukarıda (pompa)
    pumpLookbackMin: 240,
    localHighMin:   60,    // tepe = son 60 dk'nın en yükseği
    peakWindowMin:  15,    // düşüş tepeden sonra en geç bu kadar dk içinde
    dropPct:        1.5,   // tepeden en az bu kadar % düşüş
    sampleGapMin:   5,     // "devam" eden adaylar (pompa sürerken) en fazla bu kadar dk'da bir kaydedilir; düştü/yatay hep
    cardBeforeMin:  15,    // "kartlı": tepeden 15 dk önce …
    cardAfterMin:   5,     // … ile düşüşten 5 dk sonrası arasında kart
    windows:        [5, 15, 30, 60, 240],   // sonrası pencereleri (dk) — cards.db sütunları (cardStore EVENT_WINDOWS) ile aynı olmalı
    trackMin:       60,    // takip bu dakikada biter, kayıt yazılır (02.12.2026: 240 → 60; 240 kolonu kalır, boş)
  },

  // Dip defteri (src/dipLog.js) — yalnız kayıt/istatistik, kartı etkilemez; Telegram ayarı yok
  // (src/dipLog.js DIP_DEFAULTS ile aynı değerler; config dipLog'u require etmez — döngüsel yükleme olmasın)
  dips: {
    dumpPct:         3,     // dip, son 4 saatin tepesinden en az bu kadar % aşağıda (düşüş)
    dumpLookbackMin: 240,
    localLowMin:     60,    // dip = son 60 dk'nın en düşüğü
    bounceWindowMin: 15,    // dönüş dipten sonra en geç bu kadar dk içinde
    bouncePct:       1.5,   // dipten en az bu kadar % yükseliş = döndü
    contPct:         0,     // dibin bu kadar % altı = devam
    sampleGapMin:    5,     // "devam" eden adaylar en fazla bu kadar dk'da bir kaydedilir; döndü/yatay hep
    cardBeforeMin:   15,
    cardAfterMin:    5,
    windows:         [5, 15, 30, 60, 240],   // cardStore EVENT_WINDOWS ile aynı olmalı
    trackMin:        60,    // takip bu dakikada biter (02.12.2026: 240 → 60; 240 kolonu ve closeC240 boş)
  },

  autoFilter: {
    excludeBaseAssets: ['USDC', 'FDUSD', 'TUSD', 'USDP', 'BUSD', 'DAI', 'USDE', 'USD1', 'USDS', 'PYUSD', 'RLUSD'],
  },

  // Borsalar arası fiyat farkı tablosu (src/arb.js) — salt bilgi: yalnız panel "Arbitraj" sayfası; Telegram, kayıt, işlem yok.
  // Telegram menüsü yok. VARSAYILAN KAPALI (03.12.2026, MyD: geliştirme aşamasında); açmak için ARB_ENABLED=1.
  // Kapalıyken createArb hiç kurulmaz: dış istek ve zamanlayıcı yok.
  arb: {
    enabled:         ['1', 'true', 'on'].includes(String(process.env.ARB_ENABLED ?? '').toLowerCase()),
    exchanges:       ['binance', 'bybit', 'okx', 'gate'],
    perpEveryMs:     15_000,     // perp fiyatları
    spotEveryMs:     30_000,     // spot fiyatları
    minSpreadPct:    0.3,        // filtreli görünüm: fark % ≥ (komisyon düşülmez)
    minVolUsd:       1_000_000,  // filtreli görünüm: iki bacakta da 24s hacim ≥ $
    maxDeviationPct: 10,         // normalize orta fiyatların medyanından bu kadar % sapan bacak "şüpheli eşleşme", hesaba girmez
    staleSec:        60,         // bu kadar sn'den eski fiyat hesaba girmez
    aliases:         {},         // elle takma ad: { 'bybit:SHIB1000': { coin: 'SHIB', mult: 1000 }, 'XYZ': 'ABC' }
    exclude:         [],         // dışlanan coinler: ['ABC'] ya da tek borsada ['gate:ABC']
    // Tahmini net fark için taker komisyonu (%, VIP0 tahmini) — DOĞRULANMADI, borsaların güncel ücretine göre ayarla.
    // Spot: net = fark − (ucuz + pahalı); perp (açılış + kapanış): net = fark − 2 × (ucuz + pahalı). Transfer / slippage hariç.
    takerFeePct: {
      binance: { spot: 0.1, perp: 0.05 },
      bybit:   { spot: 0.1, perp: 0.055 },
      okx:     { spot: 0.1, perp: 0.05 },
      gate:    { spot: 0.2, perp: 0.05 },
    },
  },

  ws: {
    streamsPerConnection: 800,
    staleMs:              60_000,
  },

  heartbeatMs: 5 * 60 * 1000,
  telegramMinIntervalMs: 3_100,
};
