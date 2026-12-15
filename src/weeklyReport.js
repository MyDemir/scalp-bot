'use strict';

/**
 * Haftalık istatistik dosyası — her Pazartesi 03:01 (TSİ) gruba gönderilir, sonra veritabanından silinir.
 *
 *   Dosya    : veri-<yıl>-H<hafta>.zip (tek belge) — haftalik-<yıl>-H<hafta>.md (okunur özet + olay listesi) · tepeler.csv (tüm tepe adayları) · kartlar.csv · temaslar.csv
 *              · dipler.csv (dip defteri) · destekler.csv (destek temasları) — ikisi kayıt varsa (Sheets / Excel / Python)
 *              Her zip < 30 MB; aşarsa (sınır 28 MB'ta kapanır) kalan satırlar veri-…-2.zip'e geçer.
 *   Bellek   : tepe adayları (haftada on binlerce, 214 sütun) ve seviye temasları (haftada ~50 bin) veritabanından PARÇA
 *              PARÇA okunur, CSV satırı doğrudan zip'e sıkıştırılır; özet sayaçlarla / yalnız özetin kullandığı alanlarla
 *              hesaplanır — hiçbir anda tüm hafta bellekte tutulmaz. (Temaslar önceden tümüyle okunup CSV için düz
 *              kopyası çıkarılıyordu: +300 MB heap → 2026-10-26 03:01'de 512 MB makinede heap taşması.)
 *   Kapsam   : rapor anından 5 saat öncesine kadarki TÜM kayıtlar (son 5 saat bir sonraki haftaya kalır). Önceki raporda
 *              gönderilemeyenler de girer. Gerekçe başta kartın / düşüşün 240 dk takibinin dolmasıydı; 02.12.2026'dan beri takip
 *              60 dk'da bitiyor (240 kolonları boş), kapsam ve silme mantığı bilerek AYNI bırakıldı (eski haftalarla kıyas bozulmasın).
 *   Silme    : dosyaların HEPSİ gruba gittikten sonra kapsamdaki kartlar, temaslar, düşüşler, dipler ve destek temasları silinir (VACUUM ile
 *              disk geri kazanılır). Gönderim başarısızsa hiçbir şey silinmez, 10 dk sonra tekrar denenir.
 *   Zaman    : son "Pazartesi 03:01 TSİ" geçmiş ve daha önce yapılmamışsa çalışır (bot o saatte kapalıysa açılınca).
 *              İlk kurulumda durum dosyası yoksa ilk rapor bir SONRAKİ Pazartesi'dir (deploy anında veri silinmez).
 *   Durum    : <veri klasörü>/weekly-state.json  { lastSlot, attemptSlot, attempts, attemptVer, purgeCutoff? }
 *   Silinemezse: gönderim başarılıysa lastSlot yine ilerler (rapor tekrar gitmez); purgeCutoff (ms) yazılır, sonraki
 *              tick'lerde en az 10 dk arayla silme yeniden denenir, başarıda alan silinir.
 *   Sigorta  : build başlamadan attempts+1 yazılır (çökme/OOM'da sayaç kalır); gönderim+silme sonrası sıfırlanır.
 *              Aynı slot için attempts >= 3 ise otomatik deneme durur (veri silinmez, Telegram mesajı yok).
 *              attemptVer = imaj sürümü (FLY_IMAGE_REF): sürüm değişince (yeni deploy) sayaç 0 sayılır, rapor yeniden denenir.
 *   Alt süreç: infoBot raporu src/reportWorker.js'te (bellek sınırlı, kısa ömürlü) üretir; o süreç ölürse bot yaşar, hata
 *              normal yoldan döner (sayaç geri alınır, 10 dk sonra tekrar). Aynı slotta art arda 3 alt süreç hatasında
 *              (state.workerFail) otomatik deneme durur. Silme (purge) ve durum kaydı ana süreçte, aynı sırayla.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { rowToTouch, PATH_COLS, pathRow } = require('./cardStore');
const { createSetupAcc } = require('./setupTable');
const { flatDrop, dropCols, teyitText, createTeyitAcc, createDropAcc, DEFAULTS: DROP_DEFAULTS, slimDrop, csvLine, csvHeader } = require('./eventLog');
const { createZipSet, ZIP_MAX_BYTES } = require('./zipWriter');
const { createTouchAcc } = require('./infoStats');
const { flatten, writeCardsCsv, writeLongsCsv, eachCard } = require('./exportData');
const { flatDip, dipCols } = require('./dipLog');
const { stouchRow, STOUCH_COLS } = require('./supportTouch');

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, WEEK = 7 * DAY, MONDAY0 = 4 * DAY;
const TZ = process.env.DISPLAY_TZ || 'Europe/Istanbul';
const LAG_MS = 5 * HOUR;

/** Saat dilimi farkı (ms): yerel = UTC + off */
function tzOffset(t, tz = TZ) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t)).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
  } catch { return 3 * HOUR; }
}

/** En son geçmiş "Pazartesi 03:01" (yerel) anı — UTC ms */
function lastSlot(now = Date.now(), tz = TZ) {
  const off = tzOffset(now, tz);
  const L = now + off;
  let slot = Math.floor((L - MONDAY0) / WEEK) * WEEK + MONDAY0 + 3 * HOUR + MIN;
  if (L < slot) slot -= WEEK;
  return slot - off;
}

/** ISO hafta etiketi (yerel tarih): 2026-H41 */
function weekLabel(t, tz = TZ) {
  const L = new Date(t + tzOffset(t, tz));
  const d = new Date(Date.UTC(L.getUTCFullYear(), L.getUTCMonth(), L.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const wk = Math.ceil(((d - y0) / DAY + 1) / 7);
  return `${d.getUTCFullYear()}-H${String(wk).padStart(2, '0')}`;
}

const fmt = (t, tz = TZ) => { const L = new Date(t + tzOffset(t, tz)); return `${String(L.getUTCDate()).padStart(2, '0')}.${String(L.getUTCMonth() + 1).padStart(2, '0')} ${String(L.getUTCHours()).padStart(2, '0')}:${String(L.getUTCMinutes()).padStart(2, '0')}`; };
const plain = html => html.replace(/<blockquote expandable>/g, '\n').replace(/<\/blockquote>/g, '').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const pS = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}%${Math.abs(v).toFixed(d)}`);
const n0 = v => (v == null || !Number.isFinite(v) ? '—' : String(Math.round(v)));
const sg = v => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}σ`);

function dropLine(r) {
  const f = r.feat || {};
  const rsi = ['1m', '3m', '5m', '15m', '1h', '4h'].map(tf => n0(f[`rsi_${tf}`])).join('/');
  const pk = f.pkLv ? `${f.pkLv} (${pS(f.pkLvDist, 2)}${f.pkLvTouches != null ? ` · ${f.pkLvTouches} temas` : ''})` : 'seviye yok';
  const tr = f.trLv ? `${f.trLv}${f.trLvTouches != null ? ` (${f.trLvTouches} temas)` : ''}` : (f.trEma && f.trEma !== 'yok' ? f.trEma : 'destek yok');
  return `- ${fmt(r.t)} **${r.symbol}** tepe ${+(+r.price).toPrecision(6)} · pompa ${pS(f.pumpPct, 1)} (${n0(f.pumpMin)} dk) · RSI 1/3/5/15dk/1s/4s ${rsi}`
    + ` · tepki: ${pk} · VWAP gün ${sg(f.vwD_sig)} / hafta ${sg(f.vwW_sig)} / 90dk ${pS(f.vw90_pct)}`
    + ` · dip ${pS(f.trPct)} (${n0(f.trMin)} dk) ${tr}${f.trEma && f.trEma !== 'yok' && f.trLv ? ` · EMA21: ${f.trEma}` : ''}`
    + ` · ${r.card ? `kart ✅ (derece ${r.cardGrade ?? '—'})` : `kart ❌${f.fails ? ` eksik: ${f.fails.replace(/\|/g, ', ')}` : ' (şart vardı)'}`}`
    + ` · en düşük 5/15/30/60dk ${[5, 15, 30, 60].map(w => pS(r.out?.[w]?.low)).join(' / ')}`;   // 240 dk: 02.12.2026'dan beri takip yok (satırdan çıkarıldı)
}

function cardLine(r) {
  const rsi = r.rsi ? ['3m', '5m', '15m'].map(tf => n0(r.rsi[tf])).join('/') : '—';
  const lv = r.level ? `${r.level.name} ${pS(r.level.dist, 2)}${r.level.touches != null ? ` (${r.level.touches} temas)` : ''}` : 'seviye yok';
  const f60 = r.fwd?.[60];
  return `- ${fmt(r.t)} **${r.symbol}** #${r.seq ?? '—'} derece ${r.grade ?? '—'} · RSI 3/5/15dk ${rsi} · ${lv}`
    + `${r.sfp ? ` · sahte kırılım (${r.sfp.level})` : ''}${r.discovery ? ` · fiyat keşfi (${r.discovery.broken})` : ''}`
    + ` · 60dk en düşük ${pS(f60?.low)} / en yüksek ${pS(f60?.high)}${r.partial ? ' · (takip eksik)' : ''}`;
}

const MD_DROP_LINES = 300;          // MD'deki düşüş satırı sınırı (tamamı CSV'de)

// pb0 / belowMin en sona (time'dan sonra): mevcut kolonların sırası değişmez
const touchRow = r => { const { pb0, belowMin, ...q } = r; return flatten({ ...q, time: new Date(r.t).toISOString(), pb0, belowMin }); };
const TOUCH_COLS = Object.keys(touchRow(rowToTouch({ t: 0 })));

/** MD'nin sonundaki "Sütunlar (CSV)" notu (metin değişmez) */
const MD_COLUMNS_NOTE = [
    '## Sütunlar (CSV)',
    '- tepeler.csv: her satır bir pompa tepe adayı; outcome = düştü / devam / yatay (CSV\'de süzerek düşüşleri ayır); tepe high\'ından ölçülür, ilk eşik; contPct 0 olduğundan \'devam\' = sonraki mumda herhangi bir yeni high, tepenin ayakta kaldığı anlamına gelmez',
    '- Ek: cvd*, wick_/clv_/body_<tf> (mum yapısı), greens_*, volTrend15, volPeakX, neg5/neg15/neg1h, bbB_/bbW_<tf> (Bollinger), spd15/accel/pumpAtr (hız), breadth80/pumping/btc5/btc15/btcRsi15 (piyasa), hourTR/dow/session/minToFunding (zaman), ageDays/athDist/fromLow30, dayChg/dayPos, trend_/ema200_<1h|4h>, ichiPos/ichiDist, samples24h/drops24h/cards24h/lastOutcome/minsSinceDrop (coin geçmişi)',
    '- Binance: basisPct (mark−endeks), liqShort*/liqLong* (likidasyon USDT, liqShortPct15 = 15 dk hacmine oran), oiChg15/oiChg60/oiUsd (açık pozisyon), lsTopAcc/lsTopPos/lsGlobal/takerLS (long/short), obBid1/obBid2 (emir defteri alış payı), spotPrem/spotShare60 (spot)',
    '- Sonuç: outcome, upBeforeDrop (düşmeden önce en fazla yükseliş %), t1/t2/t3 (−%1/−%2/−%3\'e dk), c5Red/c5Engulf/c5BelowPrev/c5ClosePct/c5Next60Low (ilk tam 5dk teyit mumu)',
    '- rsi_<tf> · ema21_<tf> (EMA21\'e uzaklık %) · macd_<tf> (down/up/zayıf/güçlü) · hist_<tf> (% fiyat) · stk_/std_<tf> (Stoch RSI) · atr_<tf> (%) · volx_<tf> (son mum hacmi / önceki 20 ortalama) · buy_<tf> (taker alış %) — tf: 1m 3m 5m 15m 1h 4h',
    '- VWAP: vwD/vwW/vwM_pct ve _sig (günlük/haftalık/aylık; % ve σ), vw90_pct/_sig (kayan 90 dk), vw24h_pct, vw7d_pct, avwLow_pct (pompa dibinden sabitlenmiş)',
    '- Tepe: pkLv / pkLvKind / pkLvDist / pkLvTouches (tepki seviyesi ve önceki ~100 günde kaç kez test edildiği), pkNear (%0.5 içindeki tüm seviyeler) · Dip: trPct, trMin, trLv, trLvDist, trLvTouches, trNear, trEma (3/5/15dk EMA21 merdiveni), trFalling',
    '- yollar.csv: her tepe adayının sonraki 60 dk 1m yolu (02.12.2026\'dan önce 15 dk: o satırlarda h/l/c16–60 boş); entry = tepe anı 1dk kapanışı, h/l/c<k> = k. dakikanın en yüksek/en düşük/kapanış değişimi (% , entry\'ye göre), n = kaydedilen dakika (<60 ise eksik; eski satırlarda <15). Kolonlar h1,l1,c1 … h15,l15,c15 aynı yerde, h16 … c60 sonda. t < cutoff kapsamındaki adaylar; haftalık rapordan sonra diğer kayıtlarla silinir (en fazla 60 gün)',
    '- temaslar.csv: lvTouches = seviyenin önceki ~100 günde (4s mumlar) kaç ayrı kez test edildiği · kartlar.csv: level_touches',
    '- tepeler.csv doğruluk sütunları (sonda): sameBar, cardWhen, contSkipped, rsi15c/rsi1hc/rsi4hc/rsi3c/rsi5c (kapanmış mumlu RSI), sep3c/sep5c, cfg* (kayıt anı ayarı; cfgVer = package.json sürümü; dataVer = el ile artırılan kayıt/derece sürümü), wick_/clv_ 5mc/15mc, bar5Pct/bar15Pct, volPeakXc (tepe 1dk hacmi / pompa süresindeki mumların ortalaması; payda gerçek mum sayısı), miss60, futQ60t/spotQ60/spotShare60t, dropC15/lowC15/closeC60 (girişe göre), atr2C15 (en sonda; 1: giriş kapanışından 15 dk içinde 2×ATR(5m)% kadar düştü, 0: düşmedi, boş: lowC15 ya da atr5Pct yok; eski satırlarda boş), incTf/inc5/inc15 (eksik 1m\'li mum), lvZoneHiN/lvZoneLoN, pkLvTouchUp/pkLvTouchDn',
    '- v3 kurulum puanı (tepeler.csv, atr2C15\'ten sonra, derece bunu kullanmaz; v3B kuralı 25.11–15.12.2026 arası ⭐ kurulum kartını tetikliyordu (setupCards; 01.12\'den beri kapalıydı, 15.12.2026\'da kaldırıldı), artık yalnız kayıt; dataVer 2026.11.25-2 ve sonrası, eski satırlarda boş; v3_stoch5 dataVer 2026.11.30-1 öncesinde kesişim yoksa boştu): v3_rsi1m (1dk RSI ≥ 85), v3_bb15 (15dk Bollinger %B > 1), v3_stoch5 (5dk Stoch RSI aşağı kesişim; 1/0, Stoch hesaplanamadıysa boş), v3_vol3 (3dk hacim ≥ 3 kat), v3_liq (son 15 dk short likidasyon > 0; backtest\'te boş) — 1/0, alan yoksa boş; v3S = bayrakların toplamı (hepsi boşsa boş); v3B = 1: v3S ≥ 4 ve pumpPct ≥ 5 ve aynı pompada (sembolde adaylar arası < 60 dk) daha önce v3B=1 olmayan ilk aday. Kayıtta cfgSetupVer = 1',
    '- Derece alanları (tepeler.csv sonda; kartlar.csv kurulum 3 kolonundan önceki 16 kolon + en sondaki 8 kolon): grade = o anki kart derecesi. gradeVer 4 (02.12.2026 kullanıcı kararı, veriyle onaylı; dataVer 2026.12.02-2): n = g_sep + g_h1 + g_r15 + g_atr + g_macd + g_stoch + g_rsi3hi + g_rsiShort + g_emaBand + g_vwap (10 şart, 0–10); grade = 1 (n ≤ 2) · 2 (n = 3) · 3 (n = 4) · 4 (n ≥ 5); kaçak pompa (g_runaway) ve direnç yok tavanı artık uygulanmaz (g_runaway yine kaydedilir). gradeVer 3 (02.12.2026 kullanıcı kararı: eski şartlar + yeni 3 şart): 1 + g_sep + g_h1 + g_r15 + g_atr + g_macd + g_stoch + g_rsi3hi (eski v2 şartları, aynen) + g_rsiShort (3dk, 5dk ve 15dk RSI ≥ cfgGradeRsiShort) + g_emaBand (3dk, 5dk ve 15dk EMA21 uzaklığı cfgGradeEmaMin–cfgGradeEmaMax %) + g_vwap (günlük VWAP σ konumu ≥ cfgGradeVwapSigma), en fazla 4; kaçak pompada (g_runaway) en fazla 2; direnç yoksa en fazla 3. gradeV2 = aynı anın yeni 3 şart olmadan v2 formülüyle derecesi (1 + ayrışma + 1s + 15dk + ATR + MACD 5m + Stoch 5m + 3dk RSI; kaçak pompa en fazla 2). gradeVer 2 satırlarında grade = v2 formülü. gradeOld = v2 formülünde MACD/Stoch/3dk RSI şartsız. g_sep/g_h1/g_r15/g_atr/g_macd/g_stoch/g_rsi3hi/g_runaway (v2 şartları, 0/1; v3 derecesine de girer), cfgGradeRsi15m/cfgGradeAtr5Pct/cfgGradeMacd5m/cfgGradeStoch5m/cfgSepPct2/cfgGradeRsi3m (o andaki v2 ayarı). v3 kolonları (g_rsiShort, g_emaBand, g_vwap, gradeV2, cfgGradeRsiShort, cfgGradeEmaMin, cfgGradeEmaMax, cfgGradeVwapSigma) iki dosyada da en sonda. Eski satırlarda boş',
    '- Filtre dışı kart (kartlar.csv; mevcut kolonlardan sonra, derece alanlarından önce): snapOk (0/1: kart anında zorunlu filtreler sağlandı mı), snapFails (sağlanmayan şartlar, | ile), filterBypass (1: kart snapOk=0 iken SFP / seri patlaması / hareket yüzünden çıktı), bypassBy (sfp | burst | move | setup). Yalnız kayıt, kural değişmedi; eski satırlarda boş. MD satırındaki "aşağı" = 60 dk kapanış < 0 (tam pencereli kartlar, n parantezde)',
    '- ⭐ v3 B kurulum kartı (kartlar.csv en son 3 kolon, 25.11.2026; eski satırlarda boş): setup (1: kart v3 B kurulumu ile çıktı ya da aynı mumdaki karta ⭐ eklendi, 0: değil), setupS (v3S, 0–5), setupPump (pumpPct %). Kural tepeler.csv v3B ile aynı (aday anında karar); filtre dışı çıkan kurulum kartında bypassBy = setup',
    '- seriesLevel (kartlar.csv EN SON kolon, 03.12.2026; eski satırlarda boş): 1 = kart seri direnç istisnasıyla çıktı (#SERIDIRENC: seride derece yükselmeden, serideki son karttan farklı yeni dirence dayanıp son karttan ≥ seriesLevelUpPct % yukarıda), 0 = değil. Yalnız kayıt; filterBypass/bypassBy değişmez',
    '- v3S (kartlar.csv en son kolon, 25.11.2026; eski satırlarda boş): her kartta kart anındaki v3 puanı (0–5; 1dk RSI ≥85, 15dk BB %B>1, 5dk Stoch aşağı, 3dk hacim ≥3 kat, short likidasyon; tepeler.csv v3S ile aynı hesap). Yalnız bilgi: derece ve kontrol listesi puanına girmez; setupS yalnız kurulum kartında dolu, v3S her kartta. Alan yoksa (ör. backtest\'te likidasyon) mevcut bayraklarla toplanır',
    '- temaslar.csv: pb0, belowMin (sonda)',
    '- Fiyat yapısı (dipler.csv ve destekler.csv sonunda, yalnız kapanmış mum): ms_<5m|15m|1h> (son iki pivot: HH-HL / LH-LL / karışık; pivot ±3 mum), bos_/bosMin_/choch_<tf> (son yapı kırılımı up/down, kaç dk önce, 1 = öncekinin tersi), dblBot_/dblTop_/hl_<15m|5m> (ikili dip/tepe fark ≤ %0.5 ve arada ≥ %1; son pivot dip yüksek), fvgBullDist_/fvgBullSize_/fvgBullAge_/inFvgBull_/fvgBearDist_<5m|15m|1h> (doldurulmamış FVG; altta boğa / üstte ayı, %), e2150_/e2150X_/e2150Gap_<1m|3m> (EMA21>EMA50, işaretli kesişim yaşı, fark %), tk_/tkX_/tkGap_/tkCloud_<5m|15m|1h> (Tenkan>Kijun, işaretli kesişim yaşı, fark %, buluta göre üst/içinde/alt)',
    '- tepeler.csv en son 3 kolon (v3B\'den sonra; 25.11.2026, eski satırlarda boş): breadth20 (evrende 15dk RSI ≤ 20 coin %), dumping (60 dk\'da ≥ %3 düşen coin sayısı), q24h (son 24 kapanmış 1s mumun USDT hacmi); backtest\'te breadth20/dumping boş',
    '- dipler.csv: her satır bir düşüş dip adayı (tepeler.csv\'nin aynası). Baş: id, symbol, time, dip (adayın 1m low\'u), outcome (döndü = 15 dk içinde önce dibin %1.5 üstü · devam = önce dibin altı · yatay = ikisi de değil; aynı mumda ikisi: kapanış > açılış ise döndü, sameBar=1), bounceMin, card, cardGrade · low/high/close 5–240 (dibe göre %; takip 60 dk\'da biter, 02.12.2026\'dan beri 240 ve closeC240 boş) · ardından tepeler.csv ile aynı adlı ve aynı anlamlı gösterge kolonları (rsi_<tf>, vwD_sig, cvdNet15, cvdDiv (ayı ayrışması, anlamı değişmedi), funding, liqLong15, btc1h …)',
    '- dipler.csv dipe özel: dumpPct/dumpMin (4s tepeden düşüş % ve dk), dpLv/dpLvKind/dpLvDist/dpLvTouches/dpNear/dpLvTouchUp/dpLvTouchDn (dibin %0.3 içindeki en yakın seviye), rbPct/rbMin/rbLv… (dipten sonraki 60 dk\'nın tepesi ve oradaki en yakın direnç), downBeforeBounce (dönmeden önce dibin en fazla ne kadar altı, %, ≤ 0), u1/u2/u3 (dipten +%1/+%2/+%3\'e dk), c5Green/c5Engulf (boğa yutan)/c5AbovePrev/c5ClosePct/c5Next60High (ilk tam 5dk mum), highC15/lowC60/closeC60/closeC240/bounceC15 (giriş = aday 1m kapanışı), avwHigh_pct (düşüşün 4s tepesinden sabitlenmiş VWAP; avwLow_pct dipte boş), cvdDivBull (boğa CVD ayrışması), bounces24h/minsSinceBounce (drops24h/minsSinceDrop dipte boş), pumpAtr = dumpPct / 1s ATR %, volPeakX/volPeakXc = dip 1dk hacmi / düşüş süresi ortalaması, cfgDumpPct/cfgBouncePct/cfgBounceWindowMin/cfgSampleGapMin, dipVer, breadth20/dumping/q24h',
    '- destekler.csv: her satır bir desteğe ÜSTTEN temas (önceki 1m kapanış seviyenin %0.3 üstünde, mumun dibi %0.3 yakınında ya da altında; aynı seviye 60 dk\'da bir). name (Fib oranı adı içinde), kind, value, lvTouches · card/dip (±5 dk kart / dip adayı) · rsi3/rsi5/rsi15, emaGap (3dk EMA21\'e %), funding, btc1h · wick0 (temas mumu dibinden kapanışa %), aboveMin (seviyenin altına indikten sonra 1m kapanışın üstüne döndüğü ilk dk), brokeMin (5dk kapanış seviyenin %0.3 altında), held (60. dk kapanış üstte), rally/rallyMin (o ana kadarki dipten en yüksek tepki %) · up/dn/c <5,15,30> ve up/dn/c60 (seviyeye göre %) · temas anı göstergeleri (rsi_<tf>, VWAP, likidasyon, bbB_*, cvdNet15/60, breadth*, q24h …)',
    '- uzunlar.csv (15.12.2026): long kurulum kaydı — yalnız kayıt, Telegram\'a gitmez. Her satır Günlük VWAP −2σ ya da −3σ bandına üstten temas eden 1m mum (mum başına 1; iki bant birden: derin olan, bands = "2|3"). price = temas mumunun kapanışı (giriş) · name/level/sigma · LS = L_s3 (−3σ) + L_first (coinde son 60 dk\'nın ilk long adayı) + L_slow (son 5 dk içinde dip adayı yok; dip5 = 1 varsa) + L_bb5 (5dk %B ≤ −0.22) + L_rsi15 (15dk RSI ≤ 24.7); eşikler H50\'den dondurulmuş, longVer = 1 · lvDist (girişin seviyeye %), lvTouches, below, wick0, rsi3/5/15, emaGap, bbB_5m/15m, rsi_1h, vwD_sig, funding, btc1h, btc15, breadth20, dumping, q24h · low/high/close <5,15,30,60>: GİRİŞE göre % (kazanç/kayıp değil, yalnız fiyat değişimi) · partial = 1 takip yarım kaldı (yeniden başlatma) · buy_1h (en sonda, 15.12.2026): son kapanmış 1s mumun taker alış payı %, L puanına girmez',
    '- Kart şartı: rsiOk, hits, ok, fails (rsi|seviye…), score, checkOk · sonrası: low/high/close 5, 15, 30, 60 (tepeye göre %); low/high/close240 kolonu kalır ama takip 60 dk\'da bittiği için 02.12.2026\'dan beri boş (dataVer 2026.12.02-1). kartlar.csv fwd_240_* de aynı şekilde boş',
];

const tick = () => new Promise(res => setImmediate(res));
const bump = (o, v) => { if (v === 1 || v === 2 || v === 3 || v === 4) o[v]++; };

/** Zip dosyalarından tek girdinin SIKIŞTIRILMIŞ baytları (yalnız o girdi diskten okunur; tüm zip belleğe alınmaz) → Buffer | null */
function zipEntryRaw(files, name) {
  for (const f of files) {
    const fd = fs.openSync(f.path, 'r');
    try {
      const size = fs.fstatSync(fd).size, tailLen = Math.min(size, 65557), tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, size - tailLen);
      let e = tailLen - 22;
      while (e >= 0 && tail.readUInt32LE(e) !== 0x06054b50) e--;
      if (e < 0) continue;
      const n = tail.readUInt16LE(e + 10), cdLen = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
      const cd = Buffer.alloc(cdLen); fs.readSync(fd, cd, 0, cdLen, cdOff);
      let p = 0;
      for (let i = 0; i < n; i++) {
        const csize = cd.readUInt32LE(p + 20), nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32), off = cd.readUInt32LE(p + 42);
        if (cd.slice(p + 46, p + 46 + nl).toString('utf8') === name) {
          const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, off);
          const data = Buffer.alloc(csize); fs.readSync(fd, data, 0, csize, off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28));
          return data;
        }
        p += 46 + nl + xl + cl;
      }
    } finally { fs.closeSync(fd); }
  }
  return null;
}

/**
 * @param {object} store  cardStore
 * @returns {Promise<{label, md (tembel: istenince açılır), files:{name, type, buf}[], counts, cutoff, from, dips, stouches, cleanup()}>}  (zip geçici diskte; cleanup() çağrılmalı)
 */
// opts.dir: zip'lerin yazılacağı klasör (alt süreç: ana sürecin açtığı geçici klasör); verilmezse kendi mkdtemp klasörü
async function buildWeekly(store, opts = {}) {
  const zip = createZipSet(`veri-${weekLabel(opts.cutoff ?? ((opts.now ?? Date.now()) - LAG_MS))}`, { maxBytes: opts.maxZipBytes ?? ZIP_MAX_BYTES, dir: opts.dir || null });
  try {
    const w = await buildWeeklyInner(store, opts, zip);
    w.cleanup = () => zip.cleanup();                   // çağıran finally içinde çağırır (geçici zip dosyaları)
    return w;
  } catch (err) { zip.cleanup(); throw err; }
}

async function buildWeeklyInner(store, { now = Date.now(), s = {}, E = {}, cutoff = now - LAG_MS } = {}, zip) {
  const label = weekLabel(cutoff);
  const counts = { cards: 0, touches: 0, drops: 0, peaks: 0 };
  let from = cutoff;
  const E2 = { ...DROP_DEFAULTS, ...E };

  // Kartlar: iki geçişli akıtma (1. geçiş yalnız kolon kümesi + özet sayaçları, 2. geçiş CSV satırları); satırlar bellekte tutulmaz
  const cg = { 1: 0, 2: 0, 3: 0, 4: 0 }, og = { 1: 0, 2: 0, 3: 0, 4: 0 }, v2g = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let oldN = 0, v2N = 0, snapN = 0, bypN = 0, bypFullN = 0, bypDown = 0;
  const bypBy = { sfp: 0, burst: 0, move: 0, setup: 0 };
  await writeCardsCsv(store, h => zip.entry('kartlar.csv', h), { until: cutoff }, {
    partialFirst: true,
    onFirstPass: r => {
      counts.cards++;
      if (r.t < from) from = r.t;
      bump(cg, r.grade);
      if (r.gradeOld != null) { oldN++; bump(og, r.gradeOld); }
      if (r.gradeV2 != null) { v2N++; bump(v2g, r.gradeV2); }   // derece v3 kartlarında yeni 3 şart olmadan v2 formülüyle derece (kıyas)
      if (r.snapOk != null) {                                  // alanı olmayan eski kartlar sayılmaz
        snapN++;
        if (r.filterBypass === 1) {
          bypN++;
          if (Object.prototype.hasOwnProperty.call(bypBy, r.bypassBy)) bypBy[r.bypassBy]++;
          if (r.fwd?.[60]?.close != null && r.fwd[60].full !== false) { bypFullN++; if (r.fwd[60].close < 0) bypDown++; }
        }
      }
    },
  });

  // Seviye temasları: parça parça oku → CSV satırı zip'e; özet artımlı sayaçla (satırlar tutulmaz)
  const touchAcc = createTouchAcc({ s });
  const tz = zip.entry('temaslar.csv', csvHeader(TOUCH_COLS));
  const onTouch = async r => {
    counts.touches++;
    if (r.t < from) from = r.t;
    touchAcc.add(r);
    await tz.write(csvLine(touchRow(r), TOUCH_COLS));
  };
  if (store.forEachTouch) await store.forEachTouch({ until: cutoff }, onTouch);
  else if (store.touchesSince) for (const r of store.touchesSince(0)) if (r.t < cutoff) await onTouch(r);
  await tz.end();

  // Tepe adayları: parça parça oku → CSV satırı zip'e, teyit / kurulum / düşüş sayaçları; MD'ye yalnız ilk MD_DROP_LINES düşüş (t sırasıyla)
  const acc = createTeyitAcc();
  if (E.dropPct) acc.setDropPct(E.dropPct);
  const setup = createSetupAcc({ s });
  const dropAcc = createDropAcc({ s, E: E2, sortByT: true });
  const top = [];                                     // t'ye göre ilk MD_DROP_LINES düşüş (eşit t'de gelme sırası), sade biçimde
  const dcols = dropCols(), te = zip.entry('tepeler.csv', csvHeader(dcols));
  if (store.forEachEvent) {
    await store.forEachEvent({ until: cutoff }, async r => {
      counts.peaks++;
      if (r.t < from) from = r.t;
      acc.add(r);
      setup.add(r);
      if ((r.outcome || 'düştü') === 'düştü') {
        counts.drops++;
        dropAcc.add(r);
        if (top.length < MD_DROP_LINES || r.t < top[top.length - 1].t) {
          let lo = 0, hi = top.length;                // üst sınır: t'si <= r.t olanların arkasına (eşit t'de gelme sırası korunur)
          while (lo < hi) { const m = (lo + hi) >> 1; if (top[m].t <= r.t) lo = m + 1; else hi = m; }
          top.splice(lo, 0, slimDrop(r));
          if (top.length > MD_DROP_LINES) top.pop();
        }
      }
      await te.write(csvLine(flatDrop(r), dcols));
    });
  }
  await te.end();
  // Yollar (tepe sonrası 1m): kapsam diğerleri gibi t < cutoff
  if (store.forEachPath) {
    let pe = null;   // yol yoksa dosya açılmaz
    await store.forEachPath({ until: cutoff }, async r => {
      if (!pe) pe = zip.entry('yollar.csv', csvHeader(PATH_COLS));
      await pe.write(csvLine(pathRow(r), PATH_COLS));
    });
    if (pe) await pe.end();
  }
  // Dip adayları ve destek temasları: parça parça → CSV satırı doğrudan zip'e (kayıt yoksa dosya açılmaz); bellekte yalnız sayaçlar
  const dipOc = { döndü: 0, devam: 0, yatay: 0 };
  let nDips = 0, nST = 0, stHeld = 0;
  if (store.forEachDip) {
    let de = null; const dc = dipCols();
    await store.forEachDip({ until: cutoff }, async r => {
      if (!de) de = zip.entry('dipler.csv', csvHeader(dc));
      nDips++; if (r.t < from) from = r.t;
      if (r.outcome in dipOc) dipOc[r.outcome]++;
      await de.write(csvLine(flatDip(r), dc));
    });
    if (de) await de.end();
  }
  if (store.forEachSTouch) {
    let se = null;
    await store.forEachSTouch({ until: cutoff }, async r => {
      if (!se) se = zip.entry('destekler.csv', csvHeader(STOUCH_COLS));
      nST++; if (r.t < from) from = r.t; if (r.held) stHeld++;
      await se.write(csvLine(stouchRow(r), STOUCH_COLS));
    });
    if (se) await se.end();
  }
  // Long kurulum kaydı (cards kind 'long'; yalnız kayıt, Telegram'a gitmez) → uzunlar.csv
  const lg = { n: 0, s3: 0, up15: 0, n15: 0, up60: 0, n60: 0 };
  await writeLongsCsv(store, h => zip.entry('uzunlar.csv', h), { until: cutoff }, r => {
    lg.n++; if (r.t < from) from = r.t; if (r.sigma === 3) lg.s3++;
    if (r.fwd?.[15]) { lg.n15++; if (r.fwd[15].close > 0) lg.up15++; }
    if (r.fwd?.[60]) { lg.n60++; if (r.fwd[60].close > 0) lg.up60++; }
  });
  await tick();
  const pc = (a, n) => (n ? `%${Math.round(a / n * 100)}` : '—');

  const grade = g => cg[g], gradeOld = g => og[g], gradeV2 = g => v2g[g];
  const bypLine = snapN ? `Filtre dışı kart: ${bypN} (SFP ${bypBy.sfp} · patlama ${bypBy.burst} · hareket ${bypBy.move} · kurulum ${bypBy.setup}); 60 dk sonra aşağı ${bypFullN ? '%' + (bypDown / bypFullN * 100).toFixed(0) : '—'} (${bypFullN}); kayıtlı ${snapN} kart` : null;
  const oc = { düştü: counts.drops, devam: acc.oc('devam'), yatay: acc.oc('yatay') };
  const mdTop = [
    `# Haftalık istatistik — ${label}`,
    '',
    `Kapsam: ${fmt(from)} → ${fmt(cutoff)} (TSİ) · ${counts.cards} kart · ${counts.peaks} tepe adayı (${counts.drops} düştü) · ${counts.touches} seviye teması`,
    '',
    'Bu dosya botun kaydettiği olayların dökümüdür; kazanç/kayıp hesabı yoktur, "eşlik eden durum"dur. Sayısal analiz için bu zip içindeki CSV dosyalarını kullan.',
    '',
    '## Kartlar',
    `Derece: 🔴 ${grade(1)} · 🔴🔴 ${grade(2)} · 🔴🔴🔴 ${grade(3)} · 🔴🔴🔴🔴 ${grade(4)}`,
    oldN ? `Eski derece (MACD 5m, Stoch 5m ve 3dk RSI şartsız, gradeOld; ${oldN} kart): 🔴 ${gradeOld(1)} · 🔴🔴 ${gradeOld(2)} · 🔴🔴🔴 ${gradeOld(3)} · 🔴🔴🔴🔴 ${gradeOld(4)}` : null,
    v2N ? `v2 derece (gradeV2; derece v3 kartlarında yeni 3 şart olmadan, ${v2N} kart): 🔴 ${gradeV2(1)} · 🔴🔴 ${gradeV2(2)} · 🔴🔴🔴 ${gradeV2(3)} · 🔴🔴🔴🔴 ${gradeV2(4)}` : null,
    bypLine,
    '',
    '## Düşüş defteri (özet)',
    '```',
    plain(dropAcc.text({ title: `${counts.drops} düşüş`, counts: oc })),
    '```',
    '',
    '## Teyit adayları (tüm tepe adayları: düştü / devam / yatay)',
    '```',
    plain(teyitText(acc, { title: `${counts.peaks} tepe adayı`, E })),
    '```',
    '',
    '## Kurulum tablosu (pompa başına ilk aday, giriş 1dk kapanış)',
    setup.text(),
    '',
    '## Dip defteri (özet)',
    `Dip adayı: ${nDips} · döndü ${dipOc.döndü} (${pc(dipOc.döndü, nDips)}) · devam ${dipOc.devam} (${pc(dipOc.devam, nDips)}) · yatay ${dipOc.yatay} (${pc(dipOc.yatay, nDips)}) — tamamı dipler.csv'de`,
    `Destek teması: ${nST} · 60. dk kapanışı seviyenin üstünde ${stHeld} (${pc(stHeld, nST)}) — tamamı destekler.csv'de`,
    `Long kurulum kaydı (günlük VWAP −2σ/−3σ teması): ${lg.n} (−3σ ${lg.s3}) · girişin üstünde 15 dk ${pc(lg.up15, lg.n15)} (${lg.n15}) · 60 dk ${pc(lg.up60, lg.n60)} (${lg.n60}) — tamamı uzunlar.csv'de`,
    'Yalnız kayıt: kart, derece ve bildirim bunları kullanmaz. "Döndü" yalnız fiyatın dipten belirli bir yüzde yükseldiğini anlatır; kazanç/kayıp değildir.',
    '',
    '## Seviye tepkisi (özet)',
    '```',
    plain(touchAcc.text({ title: `${counts.touches} temas` })),
    '```',
    '',
    `## Düşüşler (${counts.drops})`,
    'Her satır: tepe zamanı · coin · tepe fiyatı · pompa (4 saatlik dipten) · tepe anında RSI 1/3/5/15dk/1s/4s · tepkinin geldiği seviye (tepenin %0.3 içi) · tepede VWAP (σ) · tepeden sonraki 60 dk\'nın dibi ve orada en yakın destek · kart durumu · tepeye göre 5/15/30/60/240 dk en düşük',
    '',
    ...top.map(dropLine),
    ...(counts.drops > MD_DROP_LINES ? [`- … ve ${counts.drops - MD_DROP_LINES} düşüş daha — tamamı tepeler.csv'de (outcome = düştü)`] : []),
    '',
    `## Kartlar (${counts.cards})`,
  ].filter(x => x != null);

  // MD de zip'in içinde (tek belge), bölüm bölüm yazılır (dev bir string kurulmaz); özet en sonda bilindiği için girdi en son kapanır
  const mz = zip.entry(`haftalik-${label}.md`);
  await mz.write(mdTop.join('\n') + '\n');
  await eachCard(store, { until: cutoff }, async r => { if (r.kind === 'card') await mz.write(cardLine(r) + '\n'); });
  await mz.write(['', ...MD_COLUMNS_NOTE].join('\n') + '\n');
  await mz.end();
  const files = await zip.finish();
  const out = { label, files, counts, cutoff, from, dips: { n: nDips, ...dipOc }, stouches: nST, longs: lg.n };
  // md: yalnız testler için; açık metin tutulmaz, istenince sıkıştırılmış girdiden açılır
  const mdRaw = zipEntryRaw(files, `haftalik-${label}.md`);        // yalnız sıkıştırılmış MD (~yüzlerce KB) elde kalır; cleanup() sonrası da okunur
  Object.defineProperty(out, 'md', { enumerable: true, get: () => (mdRaw ? zlib.inflateRawSync(mdRaw).toString('utf8') : null) });
  return out;
}

/**
 * Zamanlayıcı. send(files, caption) → Promise<boolean> (hepsi gittiyse true). purge(cutoff) veritabanını temizler.
 * build(opts) → buildWeekly ile aynı sonuç (varsayılan: bu süreçte buildWeekly(store, opts); infoBot: alt süreçte, src/reportRunner.js).
 *   build hatası err.worker === true ise (alt süreç öldü / zaman aşımı / alt süreçte hata) aynı slot için art arda sayılır
 *   (state.workerFail = { slot, ver, n }); n >= maxAttempts olunca otomatik deneme durur. Başarılı build sayacı siler.
 * @returns {{tick(now?): Promise<string|null>, state}}
 */
function createWeeklyJob({ store, file, send, purge, getSettings = () => ({}), E = {}, logger = console, canRun = () => true, maxAttempts = 3, version = process.env.FLY_IMAGE_REF || '', build = null }) {
  const doBuild = build || (opts => buildWeekly(store, opts));
  let state = null;
  let retryAt = 0, running = false, warned = false, purgeRetryAt = 0;
  const load = (now = Date.now()) => {
    if (state) return state;
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch {
      state = { lastSlot: lastSlot(now) };                            // ilk kurulum: ilk rapor bir sonraki Pazartesi
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(state)); } catch { /* yok */ }
    }
    return state;
  };
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(state)); } catch (err) { logger.error(`[HAFTALIK] durum yazılamadı: ${err.message}`); } };

  /** purge(cutoff) → null/false ya da istisna = silinemedi (kayıt hatası botu durdurmaz) */
  const tryPurge = cutoff => {
    try { const r = purge(cutoff); return r !== null && r !== false; }
    catch (err) { logger.error(`[HAFTALIK] silme hatası: ${err?.message || err}`); return false; }
  };

  async function tick(now = Date.now()) {
    load(now);
    const slot = lastSlot(now);
    // Gönderilmiş ama silinememiş kapsam: en az 10 dk arayla yeniden silmeyi dene (rapor tekrar gönderilmez)
    if (!running && state.purgeCutoff != null && now >= purgeRetryAt && canRun()) {
      if (tryPurge(state.purgeCutoff)) {
        logger.log(`[HAFTALIK] bekleyen silme tamamlandı (${new Date(state.purgeCutoff).toISOString()} öncesi)`);
        delete state.purgeCutoff; save();
      } else {
        purgeRetryAt = now + 10 * MIN;
        logger.warn('[HAFTALIK] bekleyen silme yine başarısız — 10 dk sonra tekrar');
      }
    }
    if (running || slot <= state.lastSlot || now < retryAt) return null;
    if (!canRun()) return null;                                          // tohumlama / başka ağır rapor sürüyor: sonra tekrar
    // Yeni imaj (deploy) = düzeltilmiş kod olabilir: başka sürümde yarıda kalan denemeler sayılmaz, rapor kendiliğinden yeniden denenir
    const prev = state.attemptSlot === slot && (state.attemptVer || '') === version ? (Number(state.attempts) || 0) : 0;
    // Alt süreç hatası (rapor süreci öldü / zaman aşımı): bot yaşar, ama aynı slotta art arda maxAttempts kez olursa durulur
    const wf = state.workerFail && state.workerFail.slot === slot && (state.workerFail.ver || '') === version ? (Number(state.workerFail.n) || 0) : 0;
    if (prev >= maxAttempts || wf >= maxAttempts) {
      if (!warned) { warned = true; logger.error(`[HAFTALIK] ${new Date(slot).toISOString()} raporu ${Math.max(prev, wf)} kez yarıda kaldı, otomatik deneme durdu; veri silinmedi`); }
      return null;
    }
    // Sayaç yalnız SÜREÇ ÖLÜMÜNÜ sayar: gönderim hatası ya da build istisnası (süreç yaşıyor) sayacı geri alır, 10 dk'lık yeniden deneme sürer
    const rollback = () => { if (prev > 0) state.attempts = prev; else { delete state.attemptSlot; delete state.attempts; delete state.attemptVer; } save(); };
    running = true;
    let w = null;
    try {
      state.attemptSlot = slot; state.attempts = prev + 1; state.attemptVer = version; save();         // build ÖNCE yazılır: süreç ölürse (OOM) sayaç kalır
      w = await doBuild({ now, s: getSettings(), E });
      if (state.workerFail) { delete state.workerFail; save(); }                                           // art arda sayılır: başarılı build sıfırlar
      const caption = `📦 <b>Haftalık istatistik</b> · ${w.label}\n${w.counts.cards} kart · ${w.counts.drops} düşüş · ${w.counts.touches} seviye teması`;
      const ok = await send(w.files, caption);
      if (!ok) { rollback(); retryAt = now + 10 * MIN; logger.warn('[HAFTALIK] gönderilemedi — 10 dk sonra tekrar, veri silinmedi'); return 'fail'; }
      const purged = tryPurge(w.cutoff);
      state.lastSlot = slot; delete state.attemptSlot; delete state.attempts; delete state.attemptVer; delete state.workerFail;
      if (purged) delete state.purgeCutoff;
      else { state.purgeCutoff = Math.max(Number(state.purgeCutoff) || 0, w.cutoff); purgeRetryAt = now + 10 * MIN; }
      save();
      if (purged) logger.log(`[HAFTALIK] ${w.label} gönderildi (${w.counts.cards} kart, ${w.counts.drops} düşüş, ${w.counts.touches} temas) ve veritabanından silindi`);
      else logger.error(`[HAFTALIK] ${w.label} gönderildi, SİLİNEMEDİ (${w.counts.cards} kart, ${w.counts.drops} düşüş, ${w.counts.touches} temas) — 10 dk arayla yeniden denenecek`);
      return 'sent';
    } catch (err) {
      if (err && err.worker) state.workerFail = { slot, ver: version, n: wf + 1 };                        // rollback'in save()'i ile birlikte yazılır
      rollback();
      retryAt = now + 10 * MIN;
      logger.error(`[HAFTALIK] hata: ${err?.stack || err}`);
      return 'fail';
    } finally { running = false; try { w?.cleanup?.(); } catch { /* yok */ } }
  }
  return { tick, get state() { return load(); } };
}

module.exports = { buildWeekly, createWeeklyJob, lastSlot, weekLabel, tzOffset, LAG_MS };
