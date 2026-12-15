# Scalp Bilgi Botu

> Binance USDT-M Futures — **bilgi / sınıflandırma botu**. Koşulları sağlayan coinler için Telegram'a
> bilgi kartı gönderir; **işleme girme kararı kullanıcıdadır** (otomatik işlem yok).
> Eski SHORT sinyal botu ve eski backtest (Mert varyantları) kaldırıldı; git geçmişinde `4fa2e01` ve öncesinde duruyor.

---

## Bilgi Botu

### Ne izler
Tüm USDT perpetual pariteler, **24s hacim ≥ 3 milyon $** (stabil coinler hariç). Liste saatte bir
yenilenir: yeni coinler eklenir, hacmi eşiğin %80'inin altına düşenler çıkar.

Veri: coin başına **tek WebSocket akışı** (1m kline, yalnızca kapanışlar işlenir). 3m/5m/15m/1h/4h/1d
mumları botun kendisi 1m'lerden üretir (`src/series.js`) → tüm market tek bağlantıya sığar.
Başlangıçta her zaman dilimi REST'ten yüklenir (birkaç dakika; hazır olan coin hemen değerlendirilir).

### Kart ne zaman gelir
Kontrol anı: **3m / 5m / 15m mum kapanışları** + **hacimli her 1m mum kapanışı**. Kart için:

| Şart | Varsayılan |
|---|---|
| 3m/5m/15m RSI | en az **2/3** dilimde **≥ 85** (kapanmamış dilimde devam eden mumla hesaplanır; RSI periyodu 14) |
| Seviye (zorunlu) | fiyatın üstünde en fazla **%2.5** uzakta bir seviye: 4h MA200 · 4h EMA200 · 1d MA200 · 1d EMA200 · 30 günlük tepe (son 30 **kapanmış** günün en yüksek 3 tepesinin ortalaması) · **7 / 30 günlük en yüksek** (gerçek tepe) · **1h / 4h tepe** (salınım tepesi: iki yanındaki 3 mumdan yüksek) · **Haftalık bölge** (günlük mumlar Binance haftasına — Pazartesi 00:00 UTC — toplanır; haftalık pivot tepe/diplerden %2 içinde ≥ 2 temas; `levelsWeeklyZone`) · **Günlük bölge** (son ~1 yılın günlük tepe/dip noktalarından ≥ 3 temas alan bölge — `zoneTouches`, menüden 2–6; eski destekler dahil; değer = bölgenin alt kenarı) · **Günlük trend çizgisi** (en yüksek günlük tepeden sonraki tepelere log ölçekte çizilen düşen çizgi, bugüne uzatılmış; kapanışlar üstüne çıkınca kırılmış sayılır) · **Fib 0.236 / 0.382 / 0.5 / 0.618 / 0.786** (1 SAATLİK geniş bacak: son ~2 haftanın 1h en yüksek tepesi ↔ en düşük dibi, yön otomatik — kart grafiğindeki Fib ile aynı). Birbirine %0.3'ten yakın seviyeler tek sayılır (çakışma Detay'da yazar). Yakında direnç yoksa bkz. **Fiyat keşfi** |
| Yeni veri | önceki karttan bu yana: RSI dilim sayısı değişti · bir dilim 95'i geçti · hacimli mum · seviye/bölge değişti (⭐ Dirençte'ye girdi, seviye kırıldı) · MACD ya da Stoch RSI kesişimi · 1m/3m negatif tepe arttı. **Yeni veri yoksa kart gitmez.** |

**Kurulum kontrol listesi** (Detay'da ✅/▫️). 9 madde, puanla; yalnızca bilgi — kartı engellemez, varsayılan derece hesabında da kullanılmaz (bkz. Derece):

1. Günlük / haftalık direnç yakın (1d MA200 / 1d EMA200 / 30 günlük tepe / 7–30 günlük en yüksek / günlük–haftalık bölge, üstte ≤ %2.5) — 1 puan
2. Çakışan direnç (başka bir seviye %0.5 içinde ve o da direnç tarafında: ana seviyeyle aynı yön/mesafe süzgeci) — 1 puan
3. 3m ya da 5m RSI 95–100 (`rsiEntryMax`) — 1 puan
4. 15m RSI ≥ 95 — 1 puan
5. 5m ve 15m birlikte ≥ 95 — 1 puan
6. 1h ve 4h RSI ≥ 80 (şişkin) — 1 puan
7. EMA21 ayrışma: fiyat 3m **ve** 5m EMA21'in **üstünde** (ikisinin küçüğü puanlanır, dereceyle aynı) %3 / %5 / %10 → 1 / 2 / 3 puan (`sepPct2/5/10`; altındaysa 0) — yoksa "⚠️ RSI 95 üstü ama EMA21 yakın"
8. 1m ya da 3m'de ≥ 2 negatif tepe — 1 puan
9. 3m ya da 5m MACD sat (aşağı) kesişimi — 1 puan

Detay'da 📏 hedef: 3m EMA21 ve 5m EMA21 uzaklığı. Kontrol listesi Detay'da bilgi olarak durur.

**Derece (v5, `gradeVer = 5`, `dataVer 2026.12.09-1`; 09.12.2026 kullanıcı kararı, veriyle onaylandı): "bölge + tetik".** `ema5` = fiyatın 5dk EMA21'e uzaklığı % (canlı fiyatlı; `tepeler.csv` `ema21_5m`/`sep5` ile aynı), `h1` = 1s RSI, `macdTurn` = 1dk ya da 3dk MACD zayıflıyor (histogram düşüyor ya da ≤ 0, aşağı kesişim dahil). **4 daire:** `ema5 ≥ gradeZoneEmaHi` (8) VE `h1 ≥ gradeZoneRsi1hHi` (85) VE `macdTurn` · **3:** `ema5 ≥ gradeZoneEma` (5) VE `h1 ≥ gradeZoneRsi1h` (80) · **2:** `ema5 ≥ gradeZoneEma` · **1:** diğer. Sayı yoksa şart sağlanmamış sayılır. Kaçak pompa (1s ≥ 88 / 4s ≥ 80) v5'i kısıtlamaz; 1s RSI'nin üst sınırı yok. Kart giriş kapısı (`hits ≥ minTFs`, yoksa derece 0) aynen. v4'ün 10 şartı ve `g_*` kayıtları kıyas için yazılmaya devam eder (dereceye girmez; yeni CSV/SQLite kolonu yok, `gradeVer 5` ile ayırt edilir). **Sesli = 🔴🔴🔴 ve üstü** kuralı aynı, ama anlamı değişti: artık `ema5 ≥ 5` ve `1s RSI ≥ 80` (v4'te n ≥ 4 şart). 1dk MACD hesabı yalnız derece içindir (anlık, kalıcı dizi yok); yenilik listesine, kart metnine ya da kayıt alanlarına 1dk MACD kesişimi eklenmedi.
Gerekçe: kullanıcının haftalık veri analizi (09.12.2026 kararı; ayrıntı Claude projesinde, depoda tutulmaz). Bedel: kart tepeden erken gelebilir. Canlıdaki sonuç haftalık rapordaki `grade` / `gradeVer` ile izlenir.

**Derece v4 (`gradeVer 4` satırları için; `dataVer 2026.12.02-2`; 02.12.2026 kullanıcı kararı, veriyle onaylandı: 10 şart AYNEN, hiçbiri çıkmadı; yalnız eşleme değişti):** daireler hep 🔴 (short olgunluğu);
`n = sep + h1 + r15 + atr + macd + stoch + rsi3hi + rsiShort + emaBand + vwap` (sağlanan şart sayısı, 0–10); **derece: n ≤ 2 → 1 · n = 3 → 2 · n = 4 → 3 · n ≥ 5 → 4** (`infoEngine.js` `GRADE_V4_CUTS = [3, 4, 5]`, `gradeFromCount`; ayar değil, sabit). Kaçak pompa ve direnç yok tavanı v4 derecesine artık UYGULANMAZ (`gradeRunawayMax` /ayarlar menüsünden çıktı; yalnız `gradeV2` kaydında kullanılır; eski ayar dosyası aynen çalışır). Sesli (🔴🔴🔴 ve üstü) = n ≥ 4. Aşağıdaki v3 anlatımı (1 + şart, tavanlar) `gradeVer` 3 satırları içindir.
- **Eski 7 şart** (v2, aşağıdaki "Derece v2" paragrafıyla birebir aynı): EMA21 ayrışma 3m ve 5m ≥ `sepPct2` (%3) · 1s RSI `gradeRsi1h`–`gradeRsi1hMax` (80–88; 88 ve üstü kaçak pompadır, şart sayılmaz) · 15dk RSI ≥ `gradeRsi15m` (85) · 5dk ATR ≥ `gradeAtr5Pct` (%1.2) · 5dk MACD zayıflıyor (`gradeMacd5m`) · 5dk Stoch RSI aşağı kesişim (`gradeStoch5m`) · 3dk RSI ≥ `gradeRsi3m` (90) — her biri +1
- **Yeni 3 şart:**
- **RSI 3/5/15dk:** 3dk, 5dk **ve** 15dk RSI'nin üçü de ≥ `gradeRsiShort` (90) → +1 (aynı anda 15dk ≥ 85 ve 3dk ≥ 90 eski şartları da sayılır; şartlar örtüşür)
- **EMA21 uzaklığı:** fiyatın 3dk, 5dk **ve** 15dk EMA21'e uzaklığının (%, canlı fiyat ve yarım mumla, `sep3`/`sep5` ile aynı hesap) üçü de `gradeEmaMin`–`gradeEmaMax` (%6–10, uçlar dahil) aralığında → +1
- **Günlük VWAP:** fiyatın günlük VWAP'a σ cinsinden konumu (`kartlar.csv` `vwapSigma` / `tepeler.csv` `vwapSig` ile aynı değer; kayıtta 2 haneye yuvarlanır, şart yuvarlanmamış değerle sınanır) ≥ `gradeVwapSigma` (1.5σ) → +1

**🚀 Kaçak pompa** (1s RSI ≥ `gradeRsi1hMax` 88 ya da 4s RSI ≥ `gradeRsi4hMax` 80): v4'te derece tavanı YOKTUR (`runaway` bayrağı ve `g_runaway` kaydı sürer; kaçak pompada 1s RSI şartı sayılmaz). v3'te en fazla `gradeRunawayMax` (2), direnç yoksa en fazla `gradeNoLevelMax` (3) idi; bu iki tavan yalnız `gradeV2` ve `gradeOld` kayıtlarında sürer. (01.12.2026'daki ilk v3 taslağında eski şartlar çıkarılmıştı; 02.12.2026 kullanıcı kararıyla hepsi geri geldi, canlıya çıkmadan.) RSI kart şartı (`minTFs` dilimde RSI ≥ `rsiMin`) sağlanmıyorsa derece 0 (aynen); kartın ne zaman geldiği değişmedi. v4 eşlemesi kullanıcı tarafından 02.12.2026'da veriyle onaylandı (tepeler.csv, `card` = 1, H43/H46/H47/H48, n = 2019: ≥ 5 şartta 5/15/30/60 dk sonra aşağıda 66/64/66/63 %, taban 55/49/50/47 %; ayrıntı `analiz/derece-sayim-onerisi.md`). Canlıdaki sonucu haftalık rapordaki `grade` / `gradeV2` kıyası ve `g_*` kolonlarıyla izlenir; geçmiş veri bir kural tutacağının garantisi değildir. **Not:** seri içinde 3m/5m/15m kapanışından gelen yeni kart yalnız derece serideki en yükseği geçince gider (aşağıda) ve 🔴🔴🔴 ve üstü sesli; v4 derecesi `gradeV2`'den düşük ya da yüksek olabilir; sesli = n ≥ 4; kart ve sesli kart sayısı değişebilir (önceden tahmin edilmedi).

**Derece v2 (24.11–30.11.2026; v3'ün eski 7 şartı; yeni 3 şart olmadan aynı formül `gradeV2` kolonunda):** 1 + sağlanan şart sayısı — EMA21 ayrışma (3m ve 5m ≥ `sepPct2`, varsayılan %3; 24.11.2026'da 2 → 3) ·
1s RSI `gradeRsi1h`–`gradeRsi1hMax` (80–88) · 15dk RSI ≥ `gradeRsi15m` (85) · 5dk ATR ≥ `gradeAtr5Pct` (%1.2) · 3dk RSI ≥ `gradeRsi3m` (90; 0 = kapalı) · 5dk MACD zayıflıyor (`gradeMacd5m`, açık; histogram bir önceki mumdan düşük ya da ≤ 0, aşağı kesişim dahil) · 5dk Stoch RSI aşağı kesişim (`gradeStoch5m`, açık; yalnız son kapanmış 5dk mumda, K/D ≥ 80 bölgesinden; kesişimden sonraki ilk 5dk mum kapanışında kalkar) — 7 şart, en fazla 4. **🚀 Kaçak pompa** (1s RSI ≥ 88 ya da 4s RSI ≥ `gradeRsi4hMax` 80):
en fazla `gradeRunawayMax` (2) daire — bu durumda tepe çoğu zaman sürdü (60 dk sonra %27–39 aşağıda, önce medyan +%11–12).
Direnç yoksa (fiyat keşfi) en fazla `gradeNoLevelMax` (3) daire. Kartta ek etiket yok: 3dk/5dk RSI ≥ 95 (`🔥`, tek başına sonucu
ayırmadığı için dereceye girmez) ve son 15 dk yönü (▲/▼) yalnız Detay'da; kaçak pompa Detay'ın 🏅 Derece bölümünde (🚀 satırı; v4'te tavan notu yok). Eski formül (`gradeVer` 1, 4 şart) ve aynı veride: 🔴 %14 · 🔴🔴 %29 · 🔴🔴🔴 %63 · 🔴🔴🔴🔴 %82 aşağıda
(eski kontrol listesi derecesi: 🔴 %27 · 🔴🔴 %50 · 🔴🔴🔴 %30). Tavansız ilk sürüm: 18–20.10 verisinde (769 kart, 60 dk sonra fiyat kart anının altında):

| Sağlanan şart | Kart | 60 dk sonra aşağıda | Medyan dip (60 dk) |
|---|---|---|---|
| 0 → 🔴 | 310 | %14 | −%0.1 |
| 1 → 🔴🔴 | 296 | %28 | −%0.4 |
| 2 → 🔴🔴🔴 | 99 | %61 | −%1.2 |
| 3 → 🔴🔴🔴🔴 | 64 | %72 | −%4.1 |

Aynı veride 3m/5m RSI eşikleri, tetik TF'si, günlük/çakışan direnç, negatif tepe, MACD, Stoch ve VWAP σ sonucu ayırmadı
(kontrol listesi skoru 3 → %47). Veri iki günlük; yeni dışa aktarmayla yeniden bakılmalı.
`sepOk` / #AYRISMA'da ayrışma eşiği de `sepPct2` (%3) (24.11.2026'da 2 → 3). Eski `gradeBy = liste` modu (kontrol listesi puanıyla derece) ve `grade2Min` / `grade3Min` / `grade4Min` ayarları 30.11.2026'da kaldırıldı (eski `/data/info-settings.json`'daki bu anahtarlar yok sayılır); kontrol listesi hesaplanmaya ve Detay'da gösterilmeye devam eder, dereceye girmez. 🔴🔴🔴 ve 🔴🔴🔴🔴 sesli (kart sesi kapalıyken bile) ve `/konu kart3`'e gider.
**Derece sürümü (24.11.2026, `gradeVer = 2`):** üç şart (3dk RSI ≥ 90, MACD 5m, Stoch 5m) eklendi ve `sepPct2` 2 → 3 oldu (kullanıcı kararları). Kart derecesi bu yüzden eskisinden yüksek çıkabilir; "derece önceki en yükseği geçerse yeni kart" kuralı yeni dereceyle çalıştığından kart ve sesli kart (🔴🔴🔴 ve üstü) sayısı DEĞİŞEBİLİR (önceden tahmin edilmedi). `sepRequired` açıksa `sepPct2` kart filtresini de sıkılaştırır. `kartlar.csv` ve `tepeler.csv`: `grade` = o anki kart derecesi (yeni formül, `gradeVer` 2; eski haftalarda `gradeVer` boş = eski formül). Karşılaştırma için sonda (bu sırayla) `gradeOld` (3dk RSI / MACD / Stoch şartsız eski formülle aynı anın derecesi; ayrışma eşiği güncel `sepPct2`; yalnız kayıt, kart metni/ses/seri yeni dereceyi kullanır), `g_sep`, `g_h1`, `g_r15`, `g_atr`, `g_macd`, `g_stoch`, `g_rsi3hi`, `g_runaway` (0/1), `cfgGradeRsi15m`, `cfgGradeAtr5Pct`, `cfgGradeMacd5m`, `cfgGradeStoch5m`, `cfgSepPct2`, `cfgGradeRsi3m` (kayıt anındaki ayar) ve `gradeVer`. Haftalık MD'de eski derece dağılımı satırı ve kurulum tablosunda "MACD 5m zayıf" / "Stoch 5m aşağı" / "3dk RSI ≥ 90" grupları (3dk grubu eşiği `gradeRsi3m`); `/teyit`'te aynı üç aday. Kurulum tablosu bellek: aday başına +1 bayt (grup maskesi Uint16).

**Derece sürümü 3 (01.12.2026, `gradeVer = 3`, `dataVer 2026.12.01-1`):** `grade` = v3 derecesi (eski şartlar + yeni 3 şart). v2 şartları dereceye girer ve `g_sep` … `g_runaway`, `cfgGrade*` kolonlarına yazılmaya devam eder; `gradeOld` anlamı aynı (v2 formülünde 3dk RSI / MACD / Stoch şartsız). Yeni kolonlar `kartlar.csv` ve `tepeler.csv`'nin **en sonunda** (önceki kolonların adı ve sırası değişmedi; eski satırlarda boş): `g_rsiShort`, `g_emaBand`, `g_vwap` (0/1), `gradeV2` (aynı anın yeni 3 şart olmadan v2 formülüyle derecesi, kaçak pompa tavanı dahil; RSI kart şartı yoksa 0), `cfgGradeRsiShort`, `cfgGradeEmaMin`, `cfgGradeEmaMax`, `cfgGradeVwapSigma` (kayıt anındaki ayar). v3 derecesi kayıttan yeniden kurulur: `grade = min(4, 1 + g_sep + g_h1 + g_r15 + g_atr + g_macd + g_stoch + g_rsi3hi + g_rsiShort + g_emaBand + g_vwap)`, `g_runaway` = 1 ise en fazla 2 (`gradeRunawayMax`), direnç yoksa en fazla 3. Haftalık MD'de "Derece:" satırının altında "v2 derece (gradeV2 …)" dağılımı (yalnız v3 kartları sayılır). Kart anındaki 15dk EMA21 uzaklığı (`snap.sepPct['15m']`) mevcut 15dk mum dizisinden hesaplanır; coin başına yeni dizi ya da önbellek yok.

Eşikler `/ayarlar → 🏅 Derece` (v5: önce `gradeZoneEma` (5), `gradeZoneEmaHi` (8), `gradeZoneRsi1h` (80), `gradeZoneRsi1hHi` (85); alt eşik üst eşiği geçemez, `/ayar` reddeder; eski ayar dosyasında yoksa varsayılanı alır. Aşağıdaki v4 anahtarları artık yalnız kayıt içindir; toplam 17 ayar; önceki 13 ayar: `gradeRunawayMax` 02.12.2026'da menüden çıktı, yalnız `/ayar` ile): `sepPct2` (3; kontrol listesi ve `sepRequired` filtresinde de kullanılır), `gradeRsi1h` (80), `gradeRsi1hMax` (88), `gradeRsi15m` (85), `gradeAtr5Pct` (1.2; 0 = kapalı), `gradeRsi3m` (90; 0 = kapalı), `gradeMacd5m` (açık), `gradeStoch5m` (açık), `gradeRsiShort` (90), `gradeEmaMin` (6), `gradeEmaMax` (10; alt sınır üst sınırı geçemez, `/ayar` reddeder), `gradeVwapSigma` (1.5), `gradeRsi4hMax` (80). Eski `/data/info-settings.json` değerleri korunur, yeni 4 anahtar dosyada yoksa varsayılanı alır. Menüde olmayan (yalnız `/ayar anahtar değer` ile): `gradeRunawayMax` (2; v4 derecesine etkisi yok, yalnız `gradeV2`), `gradeNoLevelMax` (3; aynı), `strongRsi`, `rsiEntryMax`, `confRsi`, `confluencePct`, `sepPct5`, `sepPct10`.
Hacim/⚡ daireleri: 1 temel · 2 hacim ≥ 3× · 3 + yön uyumu ≥ %65; renk yönü gösterir (🟢 alış/yükseliş · 🔴 satış/düşüş · ⚪ nötr).

**Seri içinde yeni kart:** bir coinde ilk karttan sonra seri sürerken (kapanmış 15m RSI 75'in altına
inmeden) 3m/5m/15m kapanışından gelen yeni kart **yalnız derece serideki en yüksek dereceyi geçince** gönderilir; RSI, MACD, negatif tepe,
direnç değişiklikleri sonraki karta birikir. Sahte kırılım, hacimli mum ve ⚡ hareket her zaman kart olur. 18–20.10 verisinde
769 kart → 196 (seri başına medyan 3 → 1); atlanan kartlar dereceyi değiştirmeyen tekrarlardı.
**İstisna (03.12.2026, `seriesLevelUpPct`, varsayılan 2, 0 = kapalı; `/ayarlar` → 📊 Kart → Seri direnç %):** derece yükselmese de kart gönderilir, eğer zorunlu şartlar sağlanıyorsa (`snap.ok`), fiyat bir dirence dayandıysa (DİPTE), bu seviye serideki son kartın seviyesinden farklıysa ve fiyat son kartın fiyatından en az %2 yukarıdaysa. "Son karttan beri" satırlarında `⭐ Seride yeni dirence dayandı: <seviye> · son karttan +%x`, etiket `#SERIDIRENC`; derece ve diğer kurallar değişmez, "yeni bilgi yoksa kart yok" kuralı da aynen geçerlidir. `/coin` "Seri kuralı" altında `seri direnç istisnası` satırını gösterir. Gerekçe: 02.12 NEARUSDT vakası (fiyat 4h EMA200/MA200'e dayandı, derece 2 ≤ serideki 3, kart gitmedi); 1 Eki–2 Ara 60 coin arşiv testinde bu kurala uyan 10 kart vardı (örnek küçük, H50+ ile ölçülecek).

**Kart neden gelmedi?** `/coin ETH` kartın ardından ikinci bir mesaj ("🔎 ETHUSDT kart şartları") gönderir. En üstteki satır ilk engeli söyler (susturma, RSI/direnç şartı, seri kuralı, yeni bilgi yok) ya da "şartlar sağlanıyor" der ve sonraki 3m/5m/15m kapanış saatlerini (TSİ) yazar. Altında her şart ✅/❌ ve gerçek değer + eşikle sıralanır; derece v5 şartları (bölge + tetik; v4'ün 10 şartı altta kayıt olarak) da aynı biçimde listelenir. Mesaj yalnız okur: kart ve derece kuralları değişmez.

**Seri içi patlama:** bir coinde kart gittikten sonra seri sürerken (kapanmış 15m RSI 75'in altına inmeden)
gelen hacimli 1m mum, o an **15m RSI ≥ 85** ise (`seriesMinRsi15m`) şart aranmadan kart olur (`#SERI`). 15m RSI 85'in altına
inmişse (sert satış mumu RSI'ı düşürdüyse) kart gelmez — sürekli hacim bildirimi olmasın diye. `/ayarlar` → "Seri patlama" ile kapatılabilir.

Seviye kırılırsa (fiyat seviyenin %0.3'ten fazla üstünde) o seviye sayılmaz, bir üstteki aranır.
Çakışan direnç maddesinde Fib ve 1h tepe sayılmaz (yalnız MA/EMA200, günlük tepeler, 4h tepe).

**🚀 Fiyat keşfi** (`/ayarlar` → 🎯 Direnç → Fiyat keşfi): RSI şartı sağlanıyor ama %2.5 içinde direnç yok
ve fiyat son 24 saatte bir seviyeyi (Fib hariç) yukarı kırmış → kart engellenmez. Kartta kırılan seviye, en yakın üst seviye
(varsa) ve son 1h bacağın **Fib uzantı** hedefleri (1.272 / 1.618; fiyat geçtiyse 2 / 2.618) yazılır · `#FIYATKESFI`.

**⚠️ Sahte kırılım (SFP)** (`/ayarlar` → 🎯 Direnç → Sahte kırılım; SFP süresi `sfpBars` yalnız `/ayar` ile): her 5m kapanışında, fiyatın kırdığı seviyeler izlenir.
Kırılım = 5m mum seviyenin %0.3'ten fazla üstünde kapanır **ve** o an RSI kart şartı sağlanıyor (3m/5m/15m'den en az 2'si ≥ 85).
Kart da yalnızca **geri dönüş anında RSI kart şartı hâlâ sağlanıyorsa** gelir (sağlanmıyorsa bildirim yok). Kartın Direnç satırı ve ⭐, kırılan seviyeye göredir.
Yalnızca güçlü seviyeler izlenir: MA200/EMA200, 30 günlük tepe, 7/30 günlük en yüksek, günlük bölge, günlük trend çizgisi, 4h tepe (1h tepe ve Fib izlenmez).
Kırılımdan sonraki **6 mum (30 dk)** içinde bir 5m mum seviyenin **altında kapanırsa** — ya da aynı 5m mumun fitili seviyeyi
**≥ %0.5** aşıp gövdesi **≥ %0.2 altında** kapanırsa ve mumun hacmi önceki 20 mumun ortalamasının üstündeyse (fitil türü) — kart gelir.
Kartta 🔔 satırı `⚠️ Sahte kırılım` (ya da `⚠️ Sahte kırılım (fitil)`), altındaki satır ayrıntı (başlık tekrarlanmaz) ve daireler hep 🔴: `⚠️ Sahte kırılım: 30 günlük tepe 0.7646 · 20 dk önce üstüne çıktı, şimdi altında kapandı`
· `#SAHTEKIRILIM`. Derece aynı hesapla. Aynı coinde bir SFP kartından sonra 30 dk yeni SFP kartı gelmez.
Aynı coinde kartlar **#1, #2 …** diye numaralanır; kapanmış 15m RSI 75'in altına inince numara sıfırlanır.

**⭐ v3 kurulum kartı kaldırıldı (15.12.2026, kullanıcı kararı):** 25.11–15.12.2026 arasında v3 B kuralıyla (v3 S ≥ 4/5 + pompa ≥ %5) ek kart çıkaran `setupCards` ayarı (1.12.2026'dan beri kapalıydı), `#KURULUM` / `#KURULUMSONRASI` etiketleri ve `⭐ Kurulum` / `⭐ Kurulum sonrası` satırları koddan çıktı. Yerine **long kurulum kaydı** geldi (yalnız kayıt, bkz. "Long kurulum kaydı"). v3 puanı kayıtta sürer: `tepeler.csv` `v3S`/`v3B` ve kart anı `v3S` (Detay'daki v3 satırı). `kartlar.csv`'deki `setup`, `setupS`, `setupPump` kolonları eski haftalarla kıyas için yerinde kalır; yeni satırlarda `setup` 0, diğerleri boştur. Eski ayar dosyasındaki `setupCards` anahtarı açılışta yok sayılır.

### Kartın içeriği
Hızlı okunsun diye kısa ve her şey açıkta (açılır kutu yok):
```
🔴🔴 #CVXUSDT — RSI                 ← daire sayısı = derece (v5: 5dk EMA21 ≥ %5 → 2 · + 1s RSI ≥ 80 → 3 · EMA ≥ %8 + 1s RSI ≥ 85 + 1dk/3dk MACD zayıf → 4; tavan yok)
🔔: Kart 3 · ⭐ Dirençte   ← kaçıncı kart ve dirençte mi (sahte kırılımda "⚠️ Sahte kırılım", seri içinde "Seri sürüyor (şart dışı)")
⚠️ Sahte kırılım: … / 🚀 Fiyat keşfi: …   ← yalnız özel olay varsa (en fazla 2 satır)
RSI 3dk: 86.1
RSI 5dk: 88.4
RSI 15dk: 85.2
RSI 1s: 75.7
RSI 4s: 67.9

Direnç: 4h MA200 2.3664 (%0.36 kala)
Fiyat: 2.358
Funding: −%0.0050 · 40dk sonra       ← funding oranı ve sonraki ödemeye kalan süre
🟢🟢 Hacimli yükselen mum: +%1.6 · hacim 3.9 kat · alış %61   ← yalnız varsa (⚡ 1 dk hareket satırı da burada)
⏱: 29.09 09:35
```
1 dk ≥ %2 hareket ayrı kart değildir: RSI şartı sağlanan coinde RSI kartına `⚡…` satırı olarak girer (bkz. aşağıda).

**Butonlar:** 📈 TradingView · 🟡 Binance / **📋 Detay** · 🔕 1s sustur · ☆ Takip.
**Grafik zaman dilimi:** grafikli kartta en üstte `5m · 15m · ✓ 1h · 4h` satırı vardır (açılış dilimi `/ayar chartTf`,
✓ aktif dilim). Basınca **yeni mesaj gönderilmez**, aynı kartın fotoğrafı yerinde değişir; açıklama ve diğer butonlar aynı kalır.
Grafik **kart anında kesilir** (kart anından sonraki mumlar çizilmez, kart anındaki yarım mum o anki haliyle). Seviye çizgileri,
Fibonacci bacağı ve `Kart N` başlığı ilk grafikle aynıdır. Diğer dilimler yalnız basılınca bellekteki mumlardan çizilir:
veritabanına kayıt yok, Binance'e ek istek yok. Bellekte son 300 kartın küçük kaydı tutulur; bot yeniden başlarsa eski kartlarda
"Kart eski, grafik yenilenemiyor" yanıtı gelir. Herkes basabilir (yalnız görüntü değişir); grupta ortak mesaj olduğu için
fotoğraf herkeste değişir. Aynı karta 3 sn içinde ikinci basış beklenir. Açıklaması 1024 karaktere sığmayıp fotoğrafı ayrı giden
kartta ve grafiksiz kartta bu satır yoktur.
**📋 Detay** yalnızca **basan kişiye özel mesajla** gelir; grupta hiçbir şey görünmez. Botu daha önce özel sohbette
başlatmamış kullanıcıda buton botla özel sohbeti açar (bir kez **Başlat**), Detay hemen gelir; sonrakiler doğrudan gelir.
Özel sohbette yalnızca bu istek kabul edilir ve yalnızca grup üyelerine gönderilir. Detay'ın bölümleri (bu sırayla; boş bölüm yazılmaz):
- 📋 başlık — coin · kart no · saat · fiyat
- 🆕 **Son karttan beri** (ilk kartta **Durum**) — kartta görünmeyen yenilikler: RSI eşik geçişleri, derece değişimi, negatif tepe,
  MACD/Stoch kesişimi, yeni / kırılan direnç. Seri içinde atlanan kapanışların değişiklikleri de burada birikir
- 🏅 **Derece x/4** (v5) — önce v5 şartları değeriyle: `5dk EMA21 uzaklığı ≥ %5` · `≥ %8` · `1s RSI ≥ 80` · `≥ 85` · `MACD zayıflıyor (1dk ya da 3dk)`; ardından "Kayıt (dereceye girmez):" notuyla v4'ün 10 şartı (aşağıdaki biçim). `/coin` teşhisi aynı sırayla. Her şart kendi satırında, değeriyle (✅ sağlandı · ▫️ sağlanmadı · — veri yok). v4 kayıt satırları: eski 7 şart eski biçimiyle: `▫️ EMA21 ayrışma: 3dk +%2.4 · 5dk +%1.9 (≥ %3)` ·
  `✅ 1s RSI 84.9 (80–88)` · `✅ 15dk RSI 90.6 (≥ 85)` · `▫️ 5dk ATR %0.80 (≥ %1.2)` · `✅ 5dk MACD zayıflıyor: …` · `▫️ 5dk Stoch RSI aşağı kesişim: K … · D …` · `✅ 3dk RSI 93.4 (≥ 90)` (kapalı şartın satırı çıkmaz); ardından yeni 3 şart:
  `✅ RSI 3/5/15dk ≥ 90: 3dk 93.4 · 5dk 91.8 · 15dk 90.6` · `✅ EMA21 uzaklık %6–10: 3dk +%7.2 · 5dk +%8.1 · 15dk +%9.4` ·
  `▫️ Günlük VWAP ≥ 1.5σ: +1.20σ`; v4'te başlıkta tavan notu yok, kaçak pompada 🚀 satırı
- 📈 **Momentum** — son 15 dk yön (▲/▼), 🔥 3dk/5dk RSI ≥ 95, MACD 3/5/15dk, 5dk Stoch RSI, negatif tepe sayısı, 3dk EMA21 durumu
  (izliyor / koptu / serbest), günlük VWAP uzaklığı
- 🎯 **Direnç ve hedef** — direnç, kaç kez denendiği, çakışma, bölge / trend çizgisi / Fib bacağı, fiyat keşfinde kırılan seviye,
  sonraki direnç ve Fib uzantı, 🧱 majör direnç (eski destek), üstteki dirençler, 📏 hedef (3dk/5dk EMA21).
  **🧱 Majör direnç (eski destek)**: fiyatın üstünde (en fazla %50) kalan, haftalık ya da günlük pivot diplerinde **en az 2 kez destek
  olmuş** bölgelerin en yakını — destek iken aşağı kırılıp dirence dönmüş bölge. Bölge aralığı, uzaklık, haftalık/günlük, kaç kez
  destek/direnç olduğu ve son temas tarihi yazılır. Aynı bölge kart grafiğinin sağ üst listesinde ilk satırda sarı
  **★ Majör direnç (eski destek)** notu olarak da yazılır (⭐ emojisi grafik yazı tipinde olmadığı için ★). %50 sınırı fiyattan ölçülür; biçim: `🧱 Majör direnç (eski destek): <alt>–<üst> (%<fiyattan uzaklık> yukarıda) · haftalık|günlük ·
  <n> kez destek · <m> kez direnç · son temas <gg.aa.yy>`. Yalnız bilgidir: kart oluşumu ve dereceye girmez; aynı bölge "Üstteki dirençler"de tekrar yazılmaz
- 📊 **Hacim ve alış–satış** — 15 dk / 1 saat / 4 saat / 24 saat: USDT hacim · normaline oranı (15 dk ve 1 saat için son 24 saat,
  4 ve 24 saat için son 7 gün ortalaması) · alış % / satış % (taker) · net (alış − satış $) · hacimli mum sayısı (1 saat) ·
  `Bugün 1 dk ≥ %2: ▲ 5 · ▼ 3 · fark +2`; kartı 1 dk hareket doğurduysa onun ayrıntısı
- 🧭 **Piyasa** — açık pozisyon (1 saat), funding, BTC (1 saat)
- ⚠️ **Short'a karşı** — 4s gizli PU, günlük golden cross (varsa)
- 📝 **Kontrol listesi x/9** — bilgi; sağlanan maddeler değerleriyle, eksikler tek satırda, varsa ⚠️ uyarı
  - Son satır `v3 S x/5: 1dk RSI ≥85 ✅ · 15dk BB %B>1 ▫️ · 5dk Stoch aşağı · 3dk hacim ≥3 kat · short likidasyon` (25.11.2026): her kartta kart anındaki v3 puanı, yalnız bilgi (kontrol listesi puanına ve dereceye girmez). ✅ sağlandı, ▫️ sağlanmadı, — veri yok (Stoch için: hesaplanamadı; kesişim yoksa ▫️, 30.11.2026) (ör. backtest'te likidasyon; S mevcut bayrakların toplamı). Hesap tepe kaydıyla aynıdır (`setupScore`, `peakFeatures.v3Features`); kart anındaki eldeki mumlarla, gelecek mum okunmaz.
Ayrıntılar bellekte tutulur (son 3000 kart); bot yeniden başlayınca eski kartların Detay'ı "artık yok" der.

- **EMA21** 3m/5m: fiyata uzaklığı (%) ve ATR cinsinden ayrışma (geri çekilme hedefleri)
- **Negatif tepe** (1m/3m): fiyat eşit ya da daha yüksek tepe yaparken RSI daha düşük tepe — ardışık sayı
  ("2–3 tepe negatif yapıp çakarsa"). Son tepe 6 mumdan eskiyse sayılmaz. ≥2 ise `#NEGTEPE`.
- **Hacim sayacı** (60 dk ve 15 dk): 1m gövde ≥ %1 / ≥ %1.5 ve hacim ≥ 2× (önceki 20 **dakikadaki** mumların ortalaması; veri boşluğunda bulunan mumlara bölünür, pencerenin yarısından az mum varsa sayılmaz);
  taker alış > %55 → alım, < %45 → satış, arası nötr. Art arda gelen patlama mumları tek patlama sayılır.
- Hashtag'ler (Detay mesajında; dokununca o sınıftaki tüm kartlar listelenir): `#COIN #DERECE1/2/3/4 #DIRENCTE/#YAKLASIYOR #HACIM #SERI #SAHTEKIRILIM #FIYATKESFI #NEGTEPE #AYRISMA #TAKIP`
- **Bildirim:** her yeni kart sesli gelir (`/ayarlar` → "Kart sesli" kapatılırsa yalnız 🔴🔴🔴 ve takipteki coinler sesli).

### Grafik
Kartlar ve ⚡ uyarılar **grafikli** gelir (fotoğraf + açıklama). Varsayılan **1 saatlik** grafik (son 100 mum ≈ 4 gün):
- **Fibonacci düzeltme seviyeleri** (0 · 0.236 · 0.382 · 0.5 · 0.618 · 0.786 · 1) — 1 SAATLİK geniş bacak (son ~2 haftanın 1h en
  yüksek tepesi ↔ en düşük dibi; dip sonra geldiyse tepe → dip, düşüşte seviyeler dirençtir). TradingView'deki gibi 1 = bacağın başı,
  0 = sonu; tepe ve dip noktaları işaretli. Grafik bacağın başladığı mumdan itibaren çizilir (en fazla 240 mum). Motorun direnç
  listesiyle aynı bacak. 0.618 kalın.
- **Sağ üst liste — yalnız önemli, henüz geçilmemiş dirençler (en fazla 5):** her türden **yalnız en yakını** (4 günlük bölge
  değil, fiyatın önce test edeceği 1 tane). Önem sırası H42 temas verisinden (60 dk'da kırılmama oranı, oynaklığa göre):
  MA/EMA200 (%66–67) → günlük/haftalık bölge, 4h tepe → 1h tepe, trend çizgisi, Fib → 7/30 günlük en yüksek, 30 günlük
  tepe (%48–58, sık kırılır). Kartın direnci her zaman listede. Liste fiyata göre sıralı:
  `↑ ★ Günlük bölge 0.39294 (+%7.0 · 6 temas)` — ★ ve açık renk = en az 4 temas.
- **Grafik içi çizgiler yalnız güçlü dirençler:** kesikli çizgiler her türden fiyatın üstünde ve altında yalnız en yakını, en az **4 kez test edilmiş** dirençler (`chartMinTouches`,
  `/ayarlar` → 🖼 Grafik). Temas = kapanmış 4h mumlarda (~100 gün) tepe seviyeye %0.5 yaklaşıp kapanışın üstünde kalmaması;
  art arda değen mumlar tek temas; MA/EMA200 ve trend çizgisi kendi o anki değeriyle. Kartın direnci her zaman çizilir
  (`4h tepe 0.37164 · 2 temas`). Detay'da "Direnç testi: … N kez denendi".
- **Ichimoku bulutu** (KivancOzbilgic parametreleri, varsayılan 10/30/30/60/30; Senkou A ≥ B yeşil, A < B kırmızı)
- Yakındaki direnç seviyeleri (kartın direnci turuncu, diğerleri gri — fiyatın altındakilerin yanında temas sayısı), hacim, son fiyat etiketi
- 5m grafik seçilirse 3m EMA21 (beyaz) ve 5m EMA21 (sarı) çizgileri de çizilir

`/ayarlar` → 🖼 Grafik: **Grafik TF** (5m / 15m / 1h / 4h), Fibonacci, Ichimoku, **Grafik RSI** (RSI kartları ve /coin; herkes değiştirebilir).
Evren dışı pariteler için grafik verisi o an REST'ten çekilir. Açıklama 1024 karakteri aşarsa "Detaylar" sondan kırpılır.
Çizim `@napi-rs/canvas` ile, yazı tipi repo içinde (`src/assets/fonts`, DejaVu); grafikler diske yazılmaz.

### ⚡ 1 dakikalık hareket (RSI kartının içinde)
Ayrı hareket kartı **yok**. Yalnızca **izlenen** coinlerde (24s hacim ≥ 3M $) 1m kapanış, bir önceki 1m kapanışa göre
**≥ %2** değişirse:
- **RSI şartı sağlanıyorsa** RSI kartı gelir; kartın altında (⏱ satırının üstünde) `⚡🟢🟢🟢 1 dk +%3.29 · hacim 34.0 kat · alış %70`
  (daire sayısı = hacim derecesi, rengi = yön). Aynı mum hacimli mum da sayılıyorsa yalnız ⚡ satırı yazılır. `#HAREKET`
- **RSI şartı yoksa** kart gelmez; hareket yalnızca günlük sayaca yazılır.
- **📋 Detay**'da: hareketin ayrıntısı (eski → yeni fiyat, hacim katı, alış/satış) ve
  `Bugün 1 dk ≥ %2 hareket: ▲ 5 · ▼ 3 · fark +2`. Sayaç bellekte tutulur (diske yazılmaz), gece yarısı (İstanbul) sıfırlanır,
  bot yeniden başlayınca sıfırdan başlar.
- İzlenen liste dışındaki pariteler dinlenmez (bildirim yok).
Ayar: `/ayarlar` → 📊 Kart → Hareket % (`moveAlertPct`, 0 = kapalı).

**⚠️ Short'a karşı** (yalnız 📋 Detay'da, dereceyi etkilemez): **4s gizli PU** — son iki 4 saatlik dipte fiyat daha yüksek dip,
RSI daha düşük dip (ikinci dip son 10 mum içinde) · **günlük golden cross** — SMA50, SMA200'ün altında ama fark ≤ %2 ve 5 günde daralıyor
("yakın") ya da son 10 günde kesti ("oldu").

**⭐ Dirençte** (yalnız 🔔 satırında): fiyat en yakın direncin en fazla %0.5 altında ya da %0.3 üstünde (fitil payı). Daha yukarısı = seviye kırıldı.
Detay'da direnç ayrıntısı: günlük bölgenin aralığı ve temas sayısı, trend çizgisinin iki tepesi, günlük Fib bacağı, çakışan seviyeler.

**3dk EMA21 durumu** (yalnız 📋 Detay'da): *izliyor (trend)* — son 10 mumun ≥ 6'sında fiyat EMA21'e değdi;
*koptu* — önceki 10 mumun ≥ 6'sında değmişken son 3 mumda değmedi ve fiyat ≥ 1.5 ATR yukarıda; aksi *serbest*.

### 🔻 Tepe kurulumu bildirimi (kaldırıldı)
🔻 Tepe kurulumu bildirimi 24.11.2026'da kaldırıldı (H46–H47'de tabandan farksız: 89 pompada %55 vs taban %59; 112 pompada %55 vs %62); tepe defteri kaydı sürüyor (`/tepe`, `/tepe teyit`, `tepeler.csv`, haftalık rapor). Eski `kind = tepe` kartları `/gecmis`'te görünmeye devam eder; eski `/data/info-settings.json`'daki `peakAlert*` / `chartPeak` anahtarları ve `/konu tepe` bağlantısı yok sayılır.

### Kart geçmişi
Her kart ve ⚡ uyarı `/data/cards.db`'ye (SQLite) yazılır; sonrasında fiyat 5 / 15 / 30 / 60 dk izlenir
(en düşük / en yüksek / kapanış değişimi, kart anındaki fiyata göre — kazanç/kayıp değil). 90 gün saklanır.
**Takip 60 dk'da biter** (02.12.2026, kullanıcı kararı; önceden 240 dk): kayıt 60. dakikada tamamlanır (`done = 1`). `low/high/close240`
sütunları ve `kartlar.csv`'deki `fwd_240_*` kolonları silinmedi, yerleri aynı; yeni satırlarda boş. Yeniden başlatmada yarım kalan
(60 dk'sı dolmamış) takipler "eksik" işaretlenir; 240'ın boş olması kartı eksik yapmaz.

**Kayıt biçimi ve disk (06.12.2026):** `events`, `dips` ve `stouches` tablolarında gösterge alanı (`data`) yeni satırlarda değer
dizisi olarak yazılır (`[ksId, v1, v2, …]`); alan adları `keysets` tablosunda bir kez durur (satır ~%60 küçülür). Eski satırlar
(JSON nesne) okunmaya devam eder; CSV dosyaları (tepeler / dipler / destekler) ve kolonları aynı. Bot açılışında eski biçim satır
ya da 50 MB'tan fazla boş sayfa varsa veritabanı geçici klasörde (`VACUUM INTO`) kopyalanır, eski satırlar dönüştürülür, kopya
küçültülüp `cards.db` ile takas edilir (tek seferlik; geçici klasörde ya da `/data`'da yer yoksa atlanır ve loglanır; `/data`
dar ama kaynak silinince sığıyorsa "RİSKLİ takas" logu ile eski dosya silinip kopya yazılır). Haftalık silmeden sonra normal
VACUUM disk dolu yüzünden başarısız olursa aynı yol denenir. Haftalık rapor gittiği halde silme başarısız olursa rapor tekrar
gönderilmez; log "gönderildi, SİLİNEMEDİ" der, `weekly-state.json`'a `purgeCutoff` yazılır ve silme 10 dk arayla yeniden
denenir (başarıda alan silinir). Dönüştürmeden sonra bu sürümden ÖNCEKİ bir imaja dönülürse tepeler / dipler / destekler gösterge kolonları boş çıkar
(eski kod dizi biçimini okuyamaz); geri dönmeden önce Fly hacim anlık görüntüsü kullanılmalı.
- `/gecmis ETH [adet]` — coinin son kartları + sonrasında fiyat
- `/istatistik [gün]` — kart sınıfları (dip 5/15/30/60 dk · 60 dk tepe · 60. dk) (RSI 2/3–3/3, Dirençte, hacim, seri içi, negatif tepe …) ve ⚡ uyarılar için
  "sonraki 60 dk" medyanları — backtest'teki tablonun canlı hali
  Sınıf satırındaki sayı kart sayısıdır; 60 dk penceresi tam olan kart daha azsa "3 (60dk: 2)" biçiminde yazılır
  (60 dk medyanı yalnız o 2 karttan hesaplanır; 60 dk'sı dolmamış ya da backtest dönem sonuna taşan kartlar dışarıdadır).

### Seviye tepkisi (/seviye)
İzlenen her coinde fiyat bir dirence **alttan** değdiğinde (önceki 1m kapanış seviyenin %0.3'ten fazla altında, bu
mumun tepesi %0.3 yakınında ya da üstünde) sonraki **60 dk** kaydedilir — kart çıksın çıkmasın. Seviyeler kartlardakiyle
aynı (Fib 0.236–0.786, günlük bölge / trend çizgisi, 7/30g en yüksek, MA200/EMA200, 1h/4h tepe). Aynı seviye için
60 dk içinde ikinci temas yazılmaz. Kartı etkilemez; `/data/cards.db` → `touches` tablosu, 60 gün saklanır.
- Temasta: 3m/5m/15m RSI (RSI kart şartı sağlanıyor mu), ±5 dk içinde kart çıktı mı, fiyatın 3dk EMA21'e uzaklığı
- **Kısa pencereler:** 5 / 15 / 30 dk anındaki en derin çekilme, seviyeye göre en düşük ve kapanış da kaydedilir (`pb5/dn5/c5` …);
  `/seviye` raporunda "⏱ 5 / 15 / 30 / 60 dk: kırılmadı % · çekilme %" satırları.
- 60 dk'da: **çekilme** (o ana kadarki en yüksekten en derin geri çekilme, %) · **EMA21'e dönüş** (1m mum 3dk EMA21'e
  indi mi, kaç dk sonra) · **kırdı** (5dk kapanış seviyenin %`dipAbovePct` üstünde; EMA21'e döndükten sonra mı) ·
  **üstte kaldı** (60. dk kapanışı seviyenin üstünde)
- **Nerede durdu:** ret yiyen (seviyeyi kıramadan geri çekilen) temasta en derin çekilmenin dibi, o andaki hareketli
  ortalamalarla kıyaslanır — 3dk / 5dk / 15dk EMA21 (grafikte görünen, canlı mum dahil).
  Dip bir ortalamanın ±%0.5'inde durduysa o ortalama (ör. "5dk EMA21"); birini %0.5'ten fazla delip alttakine inmediyse
  "5dk–15dk EMA21 arası"; 15dk EMA21'i de deldiyse "15dk EMA21 altı"; hiçbirine inmediyse "ortalamaya inmedi".
- **pb0 / belowMin (temaslar.csv, en sonda):** `pb0` = temas mumunun tepesinden kapanışına geri çekilme
  (%, (h − c) / h × 100, 3 ondalık; mum içi dibin sırası bilinmediği için tepe→kapanış). `belowMin` = temastan sonra
  1m kapanışın seviyenin ALTINDA kaldığı ilk dakika (temas mumu altında kapandıysa 0; 60 dk içinde hiç yoksa boş).
  `pb` ve `held` ANLAMI DEĞİŞMEDİ (pb yalnız temas sonrası mumlardan; held yalnız 60. dk kapanışı). Eski kayıtlarda boş.
- **Seviye gücü:** her temasta seviyenin daha önce kaç kez test edildiği (`lvTouches`); `/seviye` raporunda "💪 Seviye gücüne
  göre" (4+ kez / 1–3 kez / ilk kez: ret %, çekilme, kırıp kalan), `/kacan`'da "Tepki seviyesinin gücü".
- `/seviye [gün] [ad]` — telefona göre kısa satırlar: 🔥 **Pompa (RSI 85+)**: temas · ret / kırdı (hangisi önce) ·
  ret çekilmesi · dibe kaç dk · 🛑 **ret sonrası nerede durdu** dağılımı · kırıp üstte kalan; 💤 RSI şartı yokken kısa
  özet; 📊 seviyelere göre (pompa, 5+ örnekli seviyeler; azı tek satırda); tanımlar en altta açılır blokta.
  Ör. `/seviye 7 fib`, `/seviye 14 bölge`. Kazanç/kayıp değildir. Backtest aynı tabloyu geçmiş veriden hemen verir (aşağıda).

### Tepe defteri (/tepe, /tepe teyit) ve veri dışa aktarma (/disaaktar)
Kart çıksın çıkmasın, **pompadaki her tepe adayı** kaydedilir — "o an her şey nasıldı, sonra düştü mü?" Amaç: short teyidi
için hangi durumların düşüşe eşlik ettiğini veriden bulmak. Fotoğraftaki "son N dakika" pencereleri (CVD, buyChg, volTrend15,
spd15 vb.) zamana göre alınır; 1m akışında boşluk varsa yarıdan az mum olan alan boş kalır.
- **Tepe adayı:** 1 dk mumun tepesi son 60 dk'nın en yükseği ve son 4 saatin dibinden ≥ %3 yukarıda. O dakikada tüm
  göstergelerin fotoğrafı alınır.
- **Sonuç (15 dk içinde, hangisi önce):** **düştü** (tepenin %1.5 altı) · **devam** (daha yüksek tepe → o mum yeni aday) ·
  **yatay** (ikisi de değil). Düştü ve yatay hep kaydedilir; devam en fazla 5 dk'da bir (`sampleGapMin`) — pompa boyunca örnek.
- Ek sonuç alanları: `upBeforeDrop` (düşmeden önce tepenin ne kadar üstüne çıktı), `t1/t2/t3` (−%1 / −%2 / −%3'e kaç dk),
  **5dk teyit mumu** (tepeden sonraki ilk tam 5dk mum: kırmızı mı, yutan ayı mı, önceki dibi kırdı mı, sonraki 60 dk dibi).
- **Kartlı / kartsız:** o coinde tepeden 15 dk önce ile düşüşten 5 dk sonrası arasında kart çıktı mı.
- **Tepe fotoğrafı (214 sütun):**
  - **1m / 3m / 5m / 15m / 1h / 4h** her biri için: RSI, EMA21'e uzaklık %, MACD (kesişim / zayıf / güçlü) ve histogram,
    Stoch RSI K/D, ATR %, son mumun hacim katı, taker alış %
  - **VWAP:** günlük / haftalık / aylık (UTC gün, Pazartesi, ay başı) % ve σ (±1/2/3σ bantları seviye olarak; σ en az 6 mumdan sonra
    ve VWAP'ın %0.01'inden büyükse — gün/hafta başında σ ≈ 0 çıkıp seviyeler fiyata yapışıyordu),
    kayan 90 dk / 24 saat / 7 gün, pompa dibinden sabitlenmiş VWAP
  - **Tepki seviyesi:** (+ `pkLvTouches`: o seviyenin önceki ~100 günde kaç kez test edildiği) tepenin %0.3 içindeki en yakın seviye (Fib, günlük/haftalık bölge, trend çizgisi, 7/30g en yüksek,
    MA200/EMA200, 1s/4s/15dk tepe, VWAP ve bantları, EMA21 3/5/15dk/1s) + %0.5 içindeki tüm seviyeler
  - Kart şartları (`fails`), kontrol listesi, en yakın direnç, negatif tepe, hacim pencereleri, funding, BTC 1s, pompa büyüklüğü/süresi
  - **CVD / alış:** 15 ve 60 dk net taker alış ($), fiyat yükselirken CVD düşüyor mu (`cvdDiv`), alış payı değişimi
  - **Mum yapısı:** 1m/5m/15m üst fitil, kapanış konumu (CLV), gövde; art arda yeşil mum sayısı
  - **Hacim / hız:** 15 dk hacim eğilimi, tepe mumunun hacim katı, 5m/15m/1h negatif tepe, son 15 dk hızı / önceki 15 dk, ivme, pompa ATR cinsinden
  - **Bollinger** %B ve genişlik (5m / 15m / 1h)
  - **Piyasa:** coinlerin yüzde kaçında 15m RSI ≥ 80, kaç coin pompada, BTC 5/15 dk ve 15m RSI
  - **Zaman:** TSİ saat, haftanın günü, seans (Asya/Avrupa/ABD/Gece), funding'e kalan dk
  - **Coin / trend:** listelenme yaşı, ATH'ye uzaklık, 30 gün dibinden yükseliş, günlük değişim ve gün içi konum,
    1h/4h trend ve EMA200, Ichimoku bulutuna göre konum
  - **Coin geçmişi (24 saat):** aday sayısı, düşüş sayısı, kart sayısı, son sonuç, son düşüşten beri dk
  - **Binance ek verisi** (tepe anına hizalı): açık pozisyon 15/60 dk değişim ve $ · en büyük trader'lar long/short (hesap ve
    pozisyon) · tüm hesaplar long/short · taker alış/satış oranı · **emir defteri** (tepe anında, %1/%2 içi alış payı) ·
    **spot** prim ve spot hacim payı · **baz** (mark − endeks) · **likidasyon** (15/60 dk short/long $, tüm piyasa akışından).
    REST kuyruğu doluysa atlanır (kartlar öncelikli); kartı etkilemez.
- **Dip:** tepeden sonraki 60 dk'nın en düşüğü — kaç % / kaç dk, %0.3 içindeki en yakın destek (aynı seviye listesi) ve
  3/5/15dk EMA21 merdiveninde nereye indiği; 55. dk'dan sonraysa "hâlâ düşüyor".
- **Sonrası:** tepeye göre 5 / 15 / 30 / 60 dk en düşük / en yüksek / kapanış (%). **Takip 60 dk'da biter, kayıt 60. dakikada yazılır** (02.12.2026, `dataVer 2026.12.02-1`; önceden 240 dk). `low/high/close240` kolonları kalır, yeni satırlarda boş. `src/config.js` → `events.trackMin` (60). Haftalık raporun 5 saatlik kapsam payı (`LAG_MS`) ve silme mantığı bilerek aynı bırakıldı.
- Kartı ve tetik kurallarını etkilemez. `/data/cards.db` → `events` tablosu (haftalık raporla temizlenir). Eşikler `src/config.js` → `events`.

`/tepe [gün]` (eski adı `/kacan`, gizli alias) — yalnız **düştü** sonuçlu adaylar: kartlı/kartsız sayısı, kartsızlarda eksik şart dağılımı ("RSI 85+ yok %62 ·
direnç yok %20 · şart vardı, kart çıkmadı %18"), kartsızların tepe RSI'ı, kartlı/kartsız karşılaştırma, tepeden sonraki düşüş.
Başlıkta tüm adayların dağılımı (düştü / devam / yatay). Tanımlar açılır blokta.

`/tepe teyit [gün]` (eski adı `/teyit`, gizli alias) — **tüm** adaylar üzerinde ~38 koşul (üst fitil, CVD ayrışması, Bollinger dışı, açık pozisyon artışı, short
likidasyonu, funding, spot prim, piyasa geneli …): o koşul **varken / yokken** adayların yüzde kaçı düştü, farka göre sıralı
(📈 varken daha sık düşüyor · 📉 varken daha az — devam riski) + 5dk teyit mumu oranları. Her koşul en az 5 örnekle;
ilk günlerde az örnek olur, backtest hemen geçmiş veriden verir.

`/disaaktar [gün]` (yönetici) — tek **zip** **özelden** gelir (önce bota özelden bir kez /start yaz); içinde CSV'ler:
`tepeler.csv` (tüm tepe adayları + `outcome`, tüm göstergeler), `kartlar.csv` (kartlar + kart anı göstergeleri — funding, 5dk ATR, 3/5dk ayrışma, OI 1s, 1s trend dahil — + 5/15/30/60 dk sonrası; `fwd_240_*` kolonu kalır, 02.12.2026'dan beri boş),
`temaslar.csv` (seviye tepkisi), `dipler.csv` (dip defteri; kayıt varsa), `destekler.csv` (destek teması; kayıt varsa), `uzunlar.csv` (long kurulum kaydı; kayıt varsa), varsa `yollar.csv`, `akis.csv` (alım-satım akışı pencereleri + 🐋 büyük işlem sayıları; akış kapalıysa yok). UTF-8, virgülle ayrılmış, ondalık nokta → Google Sheets / Excel / Python (pandas).
Her zip dosyası 30 MB'ın (30.000.000 bayt) altında kalır (parça 28 MB'ta kapanır, kalan pay başlık/kuyruk içindir; Telegram sınırı 50 MB); aşarsa kalan satırlar `…-2.zip`'e geçer (`tepeler-2.csv`).

`yollar.csv` (zipte yalnız yol kaydı varsa; haftalık raporda da) — her kaydedilen tepe adayının tepeden sonraki **60 dakikasının** 1dk yolu (02.12.2026'dan önce 15 dk), stop/hedef sırası ve giriş gecikmesi ölçülebilsin diye. Yol takip bitişinde (60. dk) tamamlanır.
Sütunlar: `id` (tepeler.csv ile aynı), `symbol`, `time` (UTC ISO), `entry` (giriş = tepe anındaki 1dk kapanışı, tepe fiyatı değil), `n` (kaydedilen dakika; 60'tan azsa takip eksiktir, kalan sütunlar boş; eski 15 dk kayıtlarda n ≤ 15 ve 16–60 boş),
sonra `h1,l1,c1 … h60,l60,c60` (`h1 … c15` eski yerinde, `h16 … c60` sona eklendi): k. dakikanın en yüksek / en düşük / kapanış değişimi (%, `entry`'ye göre). Kazanç/kayıp değildir. Seyreltmeyle atlanan devam adaylarının ve tepeden sonra hiç 1dk mumu gelmeyen (n=0) adayların satırı yoktur.
Kayıt `/data/cards.db` → `paths` tablosu (`id, symbol, t, entry, n, data` — `data` Float32 BLOB, aday başına ≤720 bayt; 02.12.2026 öncesi ≤180); **haftalık rapordan sonra diğer kayıtlarla birlikte silinir (gönderim başarısızsa silinmez); en fazla 60 gün** saklanır.
Haftalık rapor zip'ine kapsamdaki (`t < cutoff`) tüm yollar girer; `/disaaktar` istenen gün sayısı kadarını verir.

`tepeler.csv` veri doğruluğu sütunları (hep en sonda; eski kayıtlarda boş):
- `sameBar` — 1: sonucu belirleyen 1dk mumda hem düşüş eşiği hem devam şartı vardı (sonuç mum rengine göre verilir); 0: değil / yatay
- `cardWhen` — kartlı kayıtlarda en erken kartın zamanı: `önce` (kart ≤ tepe) · `arada` (tepe < kart ≤ düşüş anı; düşüş yoksa pencere sonu) · `sonra` (sonrası, `cardAfterMin` içinde); kart yoksa boş
- `contSkipped` — bu kayıttan önce, son kayıttan beri `sampleGapMin` seyreltmesiyle kaydedilmeden atlanan "devam" adayı sayısı
- `rsi15c`, `rsi1hc`, `rsi4hc` — 15dk / 1s / 4s RSI, yalnız KAPANMIŞ mumlarla (`rsi15`, `rsi1h`, `rsi4h` kısmi mumludur)
- `rsi3c`, `rsi5c` — 3dk / 5dk RSI, yalnız KAPANMIŞ mumlarla; `sep3c`, `sep5c` — EMA21 ayrışması (%), son KAPANMIŞ 3dk / 5dk mum kapanışı ve kapanmış mumlarla EMA21'e göre (`sep3`, `sep5` canlı fiyatlı ve kısmi mumludur)
- `cfgPeakWindowMin`, `cfgSampleGapMin`, `cfgVer` — kayıt anındaki tepe penceresi (dk), devam örnekleme aralığı (dk) ve `package.json` sürümü (anlamı değişmedi). Ayrıca `tepeler.csv`'nin en sonunda (`gradeVer`'den sonra) `dataVer`: `eventLog.js` içindeki elle artırılan kayıt/derece sürümü (ör. `2026.11.24-3`; kayıt ya da derece davranışı değişince artırılır; `kartlar.csv`'de yok)
- `snapOk`, `snapFails`, `filterBypass`, `bypassBy` — yalnız `kartlar.csv` (mevcut kolonlardan sonra, derece alanlarından önce; eski satırlarda boş). Kart, zorunlu filtreleri (`snap.ok`) aşmadan SFP, seri içi patlama ya da ⚡ hareket yüzünden çıkabilir; bu kayıt bunu ölçer, kural değişmedi. `snapOk` (0/1), `snapFails` (sağlanmayan şartlar, `\|` ile), `filterBypass` (1 = kart `snapOk=0` iken çıktı), `bypassBy` (`sfp` / `burst` / `move`; öncelik bu sırayla; ⭐ kurulum kartında `setup`). Haftalık MD'de "Filtre dışı kart: N (SFP a · patlama b · hareket c · kurulum d); 60 dk sonra aşağı %x (n)" satırı (aşağı = 60 dk kapanış < 0, tam pencereli kartlar)
- `seriesLevel` — yalnız `kartlar.csv`, EN SON kolon (`gradeV2`/`cfgGradeVwapSigma`'dan sonra; kartın `data` JSON'unda da durur, SQL kolonu yok; 03.12.2026; eski satırlarda boş). 1 = kart seri direnç istisnasıyla çıktı (`#SERIDIRENC`: seride derece yükselmeden, yeni dirence dayanıp son karttan ≥ `seriesLevelUpPct` yukarıda), 0 = değil. `filterBypass`/`bypassBy` bu kart için değişmez (`snapOk` = 1).
- `setup`, `setupS`, `setupPump` — yalnız `kartlar.csv`, en son 3 kolon (derece alanlarından sonra; `cards` tablosunda da sonda, 25.11.2026; eski satırlarda boş). `setup` = 1: kart ⭐ v3 kurulumu ile çıktı ya da aynı mumdaki karta ⭐ eklendi, 0: değil; `setupS` = kurulum anındaki `v3S`; `setupPump` = `pumpPct` (%). `tepeler.csv`'de `dataVer 2026.11.25-3` ve sonrasında ⭐ kurulum kartları da kart sayılır (`card`, `cardGrade`, `cardWhen`, `cards24h`).
- `v3S` — yalnız `kartlar.csv`, en son kolon (`setup/setupS/setupPump`'tan sonra; `cards` tablosunda da sonda, 25.11.2026; eski satırlarda boş). Her kartın (RSI, SFP, patlama, hareket, kurulum) kart anındaki v3 puanı, 0–5 (kontrol listesindeki `v3 S x/5` satırı); `tepeler.csv` `v3S` ile aynı hesap. `setupS` yalnız ⭐ kurulum kartında dolu kalır, anlamı değişmedi.
- `atr2C15` (`dataVer`'den sonra; ardından v3 kolonları gelir) — 1: `lowC15 <= -2 × atr5Pct` (giriş kapanışından 15 dk içinde 2×ATR(5m)% kadar düştü); 0: değil; boş: `lowC15` ya da `atr5Pct` yok (eski satırlar dahil). `outcome` = düştü / devam / yatay tepe high'ından, ilk eşikle ölçülür; `contPct` 0 olduğundan `devam` = sonraki mumda herhangi bir yeni high, tepenin ayakta kaldığı anlamına gelmez.
- **v3 kurulum puanı (25.11.2026; `dataVer 2026.11.25-2`):** `tepeler.csv`'nin en son 7 kolonu, `atr2C15`'ten sonra: `v3S, v3_rsi1m, v3_bb15, v3_stoch5, v3_vol3, v3_liq, v3B`. Derece kuralı bunları kullanmaz; `v3B` kuralı ⭐ v3 kurulum kartını tetikler (bkz. "Kart ne zaman gelir"). `src/setupScore.js` `setupScore(feat, s)` saf fonksiyonudur. Bayraklar 1/0: `v3_rsi1m` (`rsi_1m` ≥ 85), `v3_bb15` (`bbB_15m` > 1), `v3_stoch5` (`stochCross` = `down` → 1; 5dk Stoch hesaplandı [`stochK` var] ama kesişim yoksa 0; hiç hesaplanamadıysa boş — 30.11.2026'dan beri, `dataVer 2026.11.30-1`; önceden kesişimsiz de boştu, `v3S` toplamı aynı), `v3_vol3` (`volx_3m` ≥ 3), `v3_liq` (`liqShortPct15` > 0; backtest'te boş). Alan yoksa bayrak boş ve S'ye 0 katar; beşi de boşsa `v3S` boş. `v3S` = bayrakların toplamı. `v3B` = 1: `v3S` ≥ 4 ve `pumpPct` ≥ 5 ve aynı pompada (sembolde kayıtlı adaylar arası < 60 dk) daha önce `v3B` = 1 olmamış ilk aday; aksi 0 (`v3S` boşsa boş). Aynı çağrıda biten örnekler (1m boşluğu) `t` artan sırada işlenir, yani v3B pompanın şartı ilk sağlayan adayına yazılır. Not: pompa takibi bellekte tutulur; bot yeniden başlarsa süren pompada ikinci v3B=1 çıkabilir (gölge kayıt sapması). Eşikler ayar değildir (`setupScore.js` `SETUP_DEFAULTS`: rsi1m 85, vol3 3, pumpMin 5, min 4); sürüm `cfgSetupVer: 1` yalnız `events.data` JSON'unda durur, CSV kolonu değildir. Eski satırlarda 7 kolon da boş. `kartlar.csv`'de bu 7 kolon yoktur: kart anı fotoğrafında 5 girdi ayrı kolon değildir; kart anı toplam puanı `v3S` olarak `kartlar.csv` en son kolonuna yazılır (aşağıdaki `v3S` maddesi).
- **Piyasa geneli ve coin büyüklüğü (25.11.2026):** `tepeler.csv`'nin en son 3 kolonu, `v3B`'den sonra (önceki kolonların sırası değişmedi): `breadth20` (evrende 15dk RSI ≤ 20 olan coin %), `dumping` (60 dk'da ≥ %3 düşen coin sayısı) — ikisi `breadth80` / `pumping`'in aynası, backtest'te boş; `q24h` (son 24 kapanmış 1s mumun quote hacmi toplamı, USDT; 24 mum yoksa boş). Eski satırlarda boş; `dataVer` artırılmadı (kayıt davranışı değişmedi, yalnız kolon eklendi).
- **Derece v3 (01.12.2026; `dataVer 2026.12.01-1`):** `tepeler.csv`'nin en son 8 kolonu (`q24h`'den sonra) ve `kartlar.csv`'nin en son 8 kolonu (`v3S`'den sonra), önceki kolonların sırası değişmedi: `g_rsiShort` (3/5/15dk RSI ≥ `cfgGradeRsiShort`), `g_emaBand` (3/5/15dk EMA21 uzaklığı `cfgGradeEmaMin`–`cfgGradeEmaMax` %), `g_vwap` (günlük VWAP σ ≥ `cfgGradeVwapSigma`) — 1/0; `gradeV2` = aynı anın v2 formülüyle derecesi (kıyas için); `cfgGradeRsiShort`, `cfgGradeEmaMin`, `cfgGradeEmaMax`, `cfgGradeVwapSigma` = kayıt anındaki ayar. `grade` bu satırlarda v3 derecesidir (`gradeVer` 3). Eski satırlarda 8 kolon boş. `dipler.csv`'nin kolonları değişmedi: 01.12.2026'dan sonraki satırlarda `gradeVer` = 3 yazılır ve `grade` v3 derecesidir, ama v3 bayrak kolonları (`g_rsiShort`, `g_emaBand`, `g_vwap`, `gradeV2`, `cfgGrade*` v3) dipler.csv'de **yoktur**; v2 bayrakları (`g_sep` … `g_runaway`) ve `gradeOld` eskisi gibi yazılır.
- `dropC15` — 1: tepeden sonraki 15 dk içinde fiyat GİRİŞ KAPANIŞININ (`price` sütunu; `peak` sütunu tepe high'ıdır) `cfgDropPct` altına indi (sıra fark etmez); 0: inmedi; pencere eksikse boş. `lowC15` (15 dk en düşük) ve `closeC60` (60 dk kapanış): giriş kapanışına göre %. `outcome` (düştü/devam/yatay) TEPE high'ından ve ilk eşikle ölçülür; giriş kapanışından ölçü için dropC15/lowC15/closeC60.
- `incTf`, `inc5`, `inc15` — eksik 1m ile kapanmış mum işareti: `incTf` son 14 KAPANMIŞ mumunda eksik mum bulunan TF'ler (`3m|5m|15m|1h|4h`, yoksa boş); `inc5` / `inc15` 5dk / 15dk'da son 14 mumdaki eksik sayısı. Eksik = veri boşluğunda (bazı 1dk mumlar hiç gelmedi) üst TF mumu beklenenden az 1dk ile kapandı. Dilim sınırına hizalı boşluk da sayılır (bir üst TF dilimi hiç 1dk almadıysa sonraki kapanan mum eksik işaretlenir). Göstergeler aynı hesaplanır, yalnız işaretlenir; seed (REST) mumları tam sayılır
- `lvZoneHiN`, `lvZoneLoN` — tepe anındaki en yakın seviye (`pkLv`) bölge ise bölgedeki tepe pivotu / dip pivotu sayısı (toplam = bölgedeki pivot sayısı, kartın bölge "N temas" sayısıyla aynı tanım; `pkLvTouches` ise 4s mum temas sayısıdır, farklıdır; kart seviyesinden (`lvName`) farklı seviye olabilir); destek-direnç karışmasını ölçmek için, kural değişmedi; bölge değilse boş
- `pkLvTouchUp`, `pkLvTouchDn` — `pkLvTouches`'in yönlü dökümü: sayılan her 4s temasta, temastan önceki mumun kapanışı seviyenin (bölgede alt kenarın) altındaysa `Up` (alttan yaklaşma = direnç testi), değilse `Dn` (üstten geri geliş); `Up + Dn = pkLvTouches`. Ölçüm amaçlı, sayım kuralı değişmedi; seviye yoksa boş
- `cfgMinTFs`, `cfgRsiMin`, `cfgDropPct`, `cfgContPct` — adayın oluştuğu andaki ayarlar (minTFs / rsiMin Telegram'dan değişebilir)
- `wick_5mc`, `clv_5mc`, `wick_15mc`, `clv_15mc` — son KAPANMIŞ 5dk / 15dk mumun üst fitili ve kapanış yeri (`wick_5m`, `clv_5m` vb. devam eden, kısmi mumdandır); `bar5Pct`, `bar15Pct` — tepe anında devam eden 5dk / 15dk mumun kaçta kaçı geçmişti (0–100; mum sınırına denk gelirse 100)
- `volPeakXc` — `volPeakX` gibi, ama payda gerçekte toplanan mum sayısıyla ve tepe mumu ortalamadan hariç (geçmiş kısaysa `volPeakX` düşük ortalama kullanır; o aynen kalır)
- `miss60` — tepe anından önceki 60 dk'da 1dk serisinde eksik dakika sayısı (60 − pencerede kayıtlı mum). `cvdNet60`, `volTrend15` gibi dizin tabanlı pencerelerde "boşluk vardı" bayrağı olarak oku (0 = boşluk yok)
- `futQ60t`, `spotQ60`, `spotShare60t` — futures ve spot 1dk quote hacmi, ikisi de AYNI aralıkta: açılışı tepe anından 60 dk önce … 1 dk önce olan 60 mum (tepe anında biter). `spotShare60t` = spotQ60 / (spotQ60 + futQ60t). Eski `spotShare60` farklıdır (futures kısmı kayıt anında, ~15 dk sonra, son 60 mumdan) ve değişmedi; spot alınamazsa yeni sütunlar boş
Komut satırından: `fly ssh console` → `cd /app && node src/exportData.js --days 30` → `/data/export/veri.zip`,
bilgisayara: `fly ssh sftp get /data/export/veri.zip`.

**Bellek:** tepe adayları haftada on binlerce satır (214 sütun) olabilir. `/tepe` (`/kacan`), `/tepe teyit` (`/teyit`), `/disaaktar`, `/haftalik` ve
haftalık rapor veritabanını **parça parça** okur (100 satır, araya olay döngüsü molası): CSV satırı doğrudan zip'e sıkıştırılır,
kartlar da `forEachCard` ile parça parça okunur (kolon kümesi için hafif ilk geçiş, ikinci geçişte satırlar), özetler (düşüş defteri, seviye tepkisi, teyit, kurulum) satır tutmayan sayaçlarla hesaplanır ve MD bölüm bölüm zip'e yazılır (sentetik 200 bin temas + 70 bin tepe + 20 bin kartlık haftada süreç belleği tepesi 505 MB → 187 MB; çıktı dosyaları bayt bayt aynı), `/kacan` yalnız "düştü"leri rapor alanlarıyla tutar. Zip içeriği bellekte değil geçici diskte (`os.tmpdir()`) tutulur ve gönderimden sonra silinir. **Alt süreç (30.11.2026):** haftalık rapor (Pazartesi ve `/haftalik`) ve `/disaaktar` botun içinde değil, ayrı ve kısa ömürlü bir alt süreçte (`src/reportWorker.js`, başlatan `src/reportRunner.js`) üretilir; alt sürecin JS belleği `REPORT_WORKER_HEAP_MB` ile sınırlıdır (varsayılan 128 MB; ana sürecin `NODE_OPTIONS` heap sınırı alt sürece geçmez). Alt süreç veritabanını yalnız okur; gönderim, silme ve durum kaydı botta aynı sırayla yapılır. Rapor belleği taşırırsa yalnız alt süreç ölür, bot çalışmaya devam eder: hata log'a yazılır, 10 dk sonra yeniden denenir; aynı Pazartesi için alt süreç art arda 3 kez başarısız olursa (`weekly-state.json`: `workerFail`) otomatik deneme aynı uyarıyla durur, veri silinmez. Bu raporlardan (Pazartesi'nin otomatik raporu dahil) aynı anda yalnız biri çalışır; başlangıçtaki mum tohumlaması sürerken haftalık rapor bekler ve `/kacan`, `/teyit`, `/disaaktar`, `/haftalik` "⏳ Başka bir rapor hazırlanıyor" der. Haftalık rapor aynı Pazartesi için 3 kez yarıda kalırsa (yalnız süreç ölümü sayılır, ör. bellek yetmeyip; Telegram gönderim hatası ve build istisnası sayılmaz, 10 dk'da bir yeniden denenir) otomatik deneme durur, veri silinmez; durma bir sonraki Pazartesi slotunda, yeni deploy'da (sayaç `attemptVer` = `FLY_IMAGE_REF` imaj sürümüyle birlikte yazılır; sürüm değişince önceki denemeler sayılmaz ve rapor kendiliğinden yeniden denenir) ya da `/data/weekly-state.json`'dan `attemptSlot`/`attempts` silinince kalkar (`weekly-state.json`: `attemptSlot`, `attempts`, `attemptVer`); log'da açık uyarı yazılır, ön izleme `/haftalik` ile alınabilir. Backtest de aynı defteri hesaplar
(`backtest-results/tepeler-*.csv`, gruba rapor + teyit tablosu).

**Haftalık rapor belgesi:** Pazartesi 03:01'de gruba tek belge gider: `veri-<yıl>-H<hafta>.zip`; içinde `haftalik-<yıl>-H<hafta>.md` (özet + olay listesi) ve CSV'ler (`kartlar`, `temaslar`, `tepeler`, varsa `yollar`, `dipler`, `destekler`). Çok büyük haftada zip parçalara bölünür (Telegram 50 MB sınırı; `veri-…-1.zip`, `-2.zip`…; MD özeti en son hazırlandığı için son parçadadır). Silme akışı aynı: hepsi gittikten sonra.

**Haftalık rapor "Kurulum tablosu"** (`src/setupTable.js`, "Teyit adayları"ndan sonra): tepe adayları aynı sembolde adaylar arası < 60 dk ise tek pompa sayılır; her grupta (tüm pompalar · pompa ≥ %5 · EMA21 ayrışma · 1s RSI bandı · 15dk RSI · bu 3 şarttan ≥ 2 · 3dk hacim ≥ 10 kat · MACD 5m zayıf · Stoch 5m aşağı · 3dk RSI ≥ 90 · v3 S≥4 + pompa≥%5 (kayıtlı `v3S` ≥ 4 ve pompa ≥ %5; eski satırlarda `v3S` yok, gruba girmez)) pompa başına gruba uyan İLK aday alınır. Ölçüler 1dk kapanıştan (giriş): n pompa, "60 dk sonra aşağıda" %, "60 dk sonra ≤ −%1" % (düşüşün büyüklüğü), medyan 60 dk, "15 dk içinde −%1,5" %, kapsamın ilk / ikinci yarısı ayrı "aşağıda" %. Eşikler ayardan (`sepPct2` 3, `gradeRsi1h` 80, `gradeRsi1hMax` 88, `gradeRsi15m` 85). n < 20 satır "(az örnek)"; 60 dk sonucu olmayan (eksik takip) aday ölçüye girmez, sayısı tablonun altında yazılır. Bu tablo "ilk eşleşen aday"dır. İkinci tablo "Pompanın ilk adayı (grup şartı pompanın ilk anında)": her pompada yalnız ilk aday alınır ve grup şartı o adayda sınanır (şart sağlanmıyorsa pompa o gruba girmez); böylece grup ve taban aynı anı ölçer, aynı sütunlar. Alt notta örnek küçükse ± güven aralığı uyarısı vardır (n=100'de ±10 puan, %95; sütun eklenmez). Yalnız ölçümdür; kural önerisi değildir. Bellek: aday başına ~24 bayt (maske Uint32) (ek ölçü yok, ≤ −%1 mevcut close60'tan hesaplanır) (haftada ~45 bin aday ≈ 1 MB).

### Dip defteri (`dipler.csv`) ve destek teması (`destekler.csv`)
Long kurulumlarını ölçmek için iki **yalnız kayıt** defteri (25.11.2026). Kart, derece, tetik, ses, bildirim ve Telegram komutu değişmez; mesaj gönderilmez. Kayıtlar `cards.db`'de `dips` ve `stouches` tablolarında 60 gün durur, haftalık rapordan sonra diğer kayıtlarla aynı `cutoff` ile silinir (gönderim başarısızsa silinmez). Haftalık zip'e, Telegram `/disaaktar` zip'ine ve komut satırı dışa aktarımına (`node src/exportData.js`) `dipler.csv` ve `destekler.csv` olarak girer (her dosya yalnız kayıt varsa açılır). Canlı ve backtest aynı kodu kullanır, ancak backtest bu iki defteri şimdilik çalıştırmaz. Ayarlar `src/config.js` → `dips` (Telegram ayarı değil): `dumpPct 3`, `dumpLookbackMin 240`, `localLowMin 60`, `bounceWindowMin 15`, `bouncePct 1.5`, `contPct 0`, `sampleGapMin 5`.

**Dip defteri** (`src/dipLog.js`, tepe defterinin aynası):
- Aday: kapanmış 1dk mumun **low**'u son 60 dk'nın en düşüğü ve son 4 saatin tepesinden ≥ %3 aşağıda. Kayıttaki dip her zaman gerçek diptir: daha düşük low önceki adayı `devam` ile kapatır, o mumda yeni aday açılır.
- Sonuç (adaydan sonraki 15 dk): `döndü` = önce dibin %1,5 üstüne çıktı · `devam` = önce dibin altına indi · `yatay` = ikisi de olmadı. Aynı mumda ikisi: kapanış > açılış ise döndü, değilse devam (`sameBar` = 1). Döndü ve yatay hep kaydedilir; devam en fazla 5 dk'da bir (`contSkipped` atlananlar).
- Ek veri: tepe defteriyle aynı kuyruk ve atlama kuralıyla açık pozisyon, long/short, taker, spot (enrich) ve emir defteri (coin başına dakikada en fazla 1).
- `dipler.csv` başı: `id, symbol, time, dip` (adayın 1dk low'u), `outcome, bounceMin, card, cardGrade`, `low/high/close` × 5/15/30/60/240 (dibe göre %; dip takibi de 60 dk'da biter, 02.12.2026'dan beri 240 ve `closeC240` boş, `dipVer 2026.12.02-1`). Ardından tepe adayıyla aynı fotoğraf: `tepeler.csv` ile **aynı adlı kolonlar aynı anlamdadır** (`rsi_<tf>`, `ema21_<tf>`, `vwD_sig`, `cvdNet15`, `cvdDiv` (ayı ayrışması), `funding`, `basisPct`, `liqLong15`, `oiChg15`, `btc1h`, `breadth80`, `grade`, `g_*` …).
- Dipte anlamı farklı ya da boş olanlar: `pumpAtr` = `dumpPct` / 1s ATR % · `volPeakX`/`volPeakXc` = dip 1dk hacmi / düşüş süresindeki 1dk ortalaması · `avwLow_pct` boş (pompa dibi yok); yerine `avwHigh_pct` (düşüşün 4s tepesinden sabitlenmiş VWAP'a uzaklık %) · `drops24h`, `minsSinceDrop` boş; yerine `bounces24h`, `minsSinceBounce` · `samples24h`, `lastOutcome` dip defterinin geçmişidir.
- Dipe özel: `dumpPct`, `dumpMin` (4s tepeden düşüş % ve dk) · `dpLv`, `dpLvKind`, `dpLvDist`, `dpLvTouches`, `dpNear`, `dpLvTouchUp`, `dpLvTouchDn`, `lvZoneHiN`, `lvZoneLoN` (dibin %0,3 içindeki en yakın seviye) · `rbPct`, `rbMin`, `rbLv`, `rbLvKind`, `rbLvDist`, `rbLvTouches`, `rbNear` (dipten sonraki 60 dk'nın tepesi ve %0,3 içindeki en yakın direnç) · `downBeforeBounce` (dönmeden önce dibin en fazla ne kadar altı, %, ≤ 0) · `u1`, `u2`, `u3` (dipten +%1/+%2/+%3'e dk) · `c5Green`, `c5Engulf` (boğa yutan), `c5AbovePrev` (önceki 5dk mumun tepesini aştı), `c5ClosePct`, `c5Next60High` (ilk tam 5dk mum ve kapanışından sonraki 60 dk'nın tepesi) · `highC15`, `lowC60`, `closeC60`, `closeC240`, `bounceC15` (giriş = adayın 1dk kapanışı; girişe göre %, `bounceC15` 1: 15 dk içinde girişin %1,5 üstü) · `cvdDivBull` (fiyat son 60 dk'nın önceki dibine indi ama o dipten beri net taker akışı pozitif) · `cardWhen` · `cfgDumpPct`, `cfgBouncePct`, `cfgBounceWindowMin`, `cfgSampleGapMin`, `cfgVer`, `dipVer` · `breadth20` (evrende 15dk RSI ≤ 20 coin %), `dumping` (60 dk'da ≥ %3 düşen coin sayısı), `q24h` (son 24 kapanmış 1s mumun USDT hacmi) · fiyat yapısı kolonları (aşağıda).

**Destek teması** (`src/supportTouch.js`, seviye tepkisinin aynası; REST yok):
- Temas: önceki 1dk kapanış seviyenin %0,3'ten fazla üstündeydi, bu mumun dibi seviyenin %0,3 yakınına geldi ya da altına indi. Aynı seviye 60 dk'da bir.
- Seviyeler: kartlardaki seviyeler (MA200/EMA200, 7/30 g en yüksek, günlük/haftalık bölge, trend çizgisi, 1s/4s tepe, Fib 0.236–0.786) + `30 günlük dip`, `7 günlük dip`, `4h dip`, `1h dip` (swing) + `Günlük VWAP` ve ±1/2/3σ. `lvTouches` 4s mumlarla ~100 günde test sayısı (seviye tepkisiyle aynı hesap; VWAP bandında o anki değer sabit kabul edilir).
- `destekler.csv`: `id, symbol, time, name` (Fib oranı adın içinde), `kind, value, lvTouches` · `card`, `dip` (±5 dk kart / dip adayı) · `rsi3, rsi5, rsi15` · `emaGap` (3dk EMA21'e %) · `funding, btc1h` · `wick0` (temas mumunun dibinden kapanışına %) · `aboveMin` (fiyat seviyenin altına indikten sonra 1dk kapanışın seviyenin üstüne döndüğü ilk dk; temas mumu altına iğne atıp üstünde kapandıysa 0; hiç altına inmediyse ya da dönmediyse boş) · `brokeMin` (5dk kapanış seviyenin %0,3 altında; dk) · `held` (60. dk kapanış seviyenin üstünde) · `rally`, `rallyMin` (o ana kadarki dipten en yüksek tepki %, dk) · `up/dn/c` 5, 15, 30 ve `up, dn, c60` (seviyeye göre en yüksek / en düşük / kapanış %) · temas anı fotoğrafı: `rsi_<tf>` … `buy_<tf>` (1m–4h), VWAP kolonları (`avwLow_pct` hep boş), `liq*`, `basisPct`, `bbB_5m/15m/1h`, `cvdNet15/60`, `fromLow30`, `dayChg`, `breadth80`, `pumping`, `btc5`, `btc15`, `breadth20`, `dumping`, `q24h`, fiyat yapısı kolonları.

### Long kurulum kaydı (`uzunlar.csv`)
15.12.2026'dan beri yalnız kayıt tutuluyor. Telegram'a kart ya da bildirim gitmiyor. Short kartı, derece ve ses değişmedi. `src/longSetup.js` bu kaydı canlı döngüde destek temasından (`supportTouch`) çıkarıyor. Backtest destek temasını çalıştırmadığı için long kaydını da çalıştırmıyor.

- **Tetik:** 1dk mum, **Günlük VWAP −2σ** ya da **−3σ** bandına üstten temas ediyor. Temas tanımı destekler.csv ile aynı. Her mum için en fazla 1 satır yazılıyor; iki bant birden değerse derin olan bant yazılıyor (`bands = 2|3`). Dayanak H50 (08–13.12.2026, analiz/h50-long-analiz.md): tabanı 4 dönemin 4'ünde geçen tek seviye bu bantlardı. Fark 15 dk'da −2σ için +6 puan, −3σ için +11 puan. Fib, EMA/MA200 ve swing dip/tepe tabanı geçmedi. Bu tek haftalık bir bulgu; kural değil, H51 ve sonrası için ölçüm.
- **L puanı** `LS` = 5 bayrağın toplamı. Eşikler H50'den donduruldu; ayar değil, kayıtta `longVer = 1`.
  - `L_s3`: temas −3σ bandında.
  - `L_first`: coinin son 60 dk'daki ilk long adayı.
  - `L_slow`: son 5 dk içinde (bu mum dahil) dip adayı yok. H50'de ±5 dk ölçülmüştü; canlıda ileriye bakılmadığı için yalnız geçmiş 5 dk sayılıyor. Dip adayı varsa `dip5 = 1`.
  - `L_bb5`: 5dk Bollinger %B ≤ −0.22.
  - `L_rsi15`: 15dk RSI ≤ 24.7.
- **Kayıt:** `cards.db` `cards` tablosuna `kind = 'long'` olarak giriyor; yeni tablo ya da kolon yok. `price`, temas mumunun 1dk kapanışı (giriş). Kartlarla aynı takip 5/15/30/60 dk en düşük, en yüksek ve kapanışı **girişe göre %** yazıyor. Bu yalnız fiyat değişimi; kazanç ya da kayıp değil. Saklama ve haftalık silme kartlarla aynı.
- **Görünürlük:** Long satırları `/gecmis`'te, `/istatistik`'te, panel kart listesinde ve takipte, `kartlar.csv`'de ve haftalık MD'nin "Kartlar" listesinde görünmüyor. Haftalık MD'nin dip defteri özetinde bir satır var: sayı, −3σ sayısı, 15 ve 60 dk sonra girişin üstünde %.
- **`uzunlar.csv` kolonları:** `id, symbol, time, price, name, level, sigma, bands, LS, L_s3, L_first, L_slow, L_bb5, L_rsi15, dip5, lvDist` (girişin seviyeye %) `, lvTouches, below, wick0, rsi3, rsi5, rsi15, emaGap, bbB_5m, bbB_15m, rsi_1h, vwD_sig, funding, btc1h, btc15, breadth20, dumping, q24h, low/high/close 5·15·30·60, partial, longVer, buy_1h` (son kapanmış 1s mumun taker alış payı %; 15.12.2026'da eklendi, L puanına girmez; H51 izleme: destekte `rsi_15m ≤ 31.4` ve `buy_1h ≤ 38`).
- **Yük:** Hesap, destek temasının zaten aldığı fotoğraftan yapılıyor; yeni REST çağrısı ya da Telegram mesajı yok. Bellekte coin başına 1 sayı tutuluyor (son long adayı zamanı). H50'deki temas sayısına göre haftada yaklaşık 10 bin satır bekleniyor; satır başına ~0.5 KB (JSON ~0.4 KB + kolonlar), yani haftada ~5 MB.

**Fiyat yapısı kolonları** (`src/structure.js`; yalnız kapanmış mumlar, dipler.csv ve destekler.csv'nin sonunda; tepeler.csv'de yok):
- `ms_<tf>` (5m, 15m, 1h): pivot = solundaki 3 mumdan kesin, sağındaki 3 mumdan eşit ya da yüksek tepe (dip aynası); pivot 3 mum sonra kesinleşir. Son iki pivot tepe ve dip: `HH-HL` (yükselen), `LH-LL` (düşen), `karışık`. `bos_<tf>`: son yapı kırılımı (`up` = kapanış o an bilinen son pivot tepenin üstünde, `down` = son pivot dibin altında; her pivot bir kez), `bosMin_<tf>` (kırılım mumunun kapanışından bu yana dk), `choch_<tf>` (1: son kırılım bir öncekinin tersi).
- `dblBot_<tf>`, `dblTop_<tf>` (15m, 5m): son iki pivot dip (tepe) son 40 mum içinde, fark ≤ %0,5 ve aralarında ≥ %1 tepki (geri çekilme); `hl_<tf>`: son pivot dip bir öncekinden yüksek.
- FVG (5m, 15m, 1h; son 100 mum): boğa = mum i'nin low'u > mum i−2'nin high'ı; sonraki mumlar boşluğu tamamen kapatmadıysa doldurulmamış. `fvgBullDist_<tf>` (fiyatın altındaki en yakın boğa FVG'nin üst kenarına %), `fvgBullSize_<tf>` (%), `fvgBullAge_<tf>` (mum), `inFvgBull_<tf>` (fiyat bir boğa FVG içinde), `fvgBearDist_<tf>` (üstteki en yakın ayı FVG'nin alt kenarına %).
- `e2150_<tf>` (1m, 3m; 1: EMA21 > EMA50), `e2150X_<tf>` (son kesişimden bu yana mum; + yukarı, − aşağı kesişim), `e2150Gap_<tf>` (%).
- Tenkan(9)/Kijun(26) (5m, 15m, 1h): `tk_<tf>` (1: Tenkan > Kijun), `tkX_<tf>` (işaretli kesişim yaşı, mum), `tkGap_<tf>` (%), `tkCloud_<tf>` (son kapanış 26 mum önce hesaplanan Senkou A/B bulutuna göre `üst` / `içinde` / `alt`). Mevcut `ichiPos`/`ichiDist` değişmedi.

Kartlar, ⚡ uyarılar, bot mesajları ve backtest raporları grubun **ayrı konularına** gönderilebilir.
1. Grup ayarları → **Konular**'ı aç (grup süpergrup olmalı; ID çoğunlukla değişmez). Yeni bir grup kullanacaksan
   botu ekle, gruba bir komut yaz ve `fly logs`'ta `Tanımsız sohbetten mesaj yok sayıldı: … ID -100…` satırındaki
   ID'yi `fly secrets set TELEGRAM_CHAT_ID=-100…` ile tanımla.
2. İstediğin konunun **içinde** (yönetici olarak) yaz: `/konu kart` · `/konu sistem` ·
   `/konu kart3` (🔴🔴🔴'ler ayrı konuya) · `/konu backtest` · `/konu rapor` (haftalık dosyalar) Bağlantı `/data`'da saklanır.
3. `/konu` listeyi gösterir, `/konu sil kart` kaldırır. Bağlanmamış tür genel akışa gider; konu silinirse mesajlar
   kaybolmaz, genel akışa düşer. Komut yanıtları, komutun yazıldığı konuya gelir.

### 🌊 Alım-satım akışı (/akis)
Kartı etkilemez; yalnız `/akis` komutu, panel (Raporlar → Alım-satım akışı, `/api/flow`) ve `/disaaktar` (`akis.csv`).
Botun hacim filtresinden (3M $) **bağımsız**: spotta USDT paritesi olan tüm USDT perpetual'lar (`1000PEPEUSDT` ↔ `PEPEUSDT` gibi eşleşmeyle; stabil coinler hariç, liste saatte bir yenilenir). Her parite için **spot ve futures** taker alış/satış dengesi **1s / 4s / günlük / haftalık / aylık** kapanmış pencerelerde
`/data/flow.db`'ye yazılır (`src/spotFlow.js`). Kaynak Binance klines: toplam quote hacmi ve taker alış hacmi
(satış = toplam − alış); 1m mum biriktirilmez. İlk açılışta (mum tohumlamasından sonra) coin başına geçmiş yüklenir
(1s 168 · 4s 120 · günlük 60 · haftalık 30 · aylık 12 pencere), sonra her pencere kapanışından ~90 sn sonra güncellenir. 1s satırları 30, 4s satırları 180 gün tutulur.

Etiket son `flowK` (6) pencerede fiyat değişimi ile CVD'nin (net akış / hacim %) birlikte okunmasıdır:

| Fiyat \ CVD | artıyor (≥ +%3) | yatay | düşüyor (≤ −%3) |
|---|---|---|---|
| yukarı (≥ +%2) | 📈 Trend teyitli (alım) | ⚪ Nötr | 🔴 Dağıtım |
| yatay | 🟢 Toplanıyor | ⚪ Nötr | 🔴 Dağıtım |
| aşağı (≤ −%2) | 🟢 Toplanıyor | ⚪ Nötr | 📉 Trend teyitli (satış) |

Son pencerenin hacmi önceki pencerelerin ortalamasının ≥ 1.5 katıysa "güçlü", 0.7'den azsa "zayıf hacim"; spot ve futures
CVD'si ters yöndeyse "⚠️ spot/futures ayrışması". Etiket değişince (ör. günlük Nötr → Toplanıyor) kayda geçer:
`/akis` (argümansız) son 24 saatin değişikliklerini, `/akis ETH` coinin 5 penceresini ve son değişikliklerini gösterir
(ayrı bildirim gönderilmez). Eşikler (menüde yok; `/ayar anahtar değer`): `flowK`, `flowCvdPct`, `flowPricePct`, `flowStrongX`, `flowWeakX`,
`flowBuyPct`, `flowSellPct`. Kapatmak için `SPOT_FLOW=0`.

**🐋 Büyük alım / satım** (`src/bigTrades.js`): aynı evrendeki spot paritelerin işlem akışı (`<sembol>@aggTrade`, tek WebSocket)
dinlenir; tek market emri coinin eşiğini geçerse alış ya da satış olarak sayılır. Eşik coine göre:
`max(flowBigMinUsd, son günlük spot hacmi × flowBigPct %)` — varsayılan %0,05 ve en az 5K $ (10M $ hacim → 5K $, 100M $ → 50K $,
1B $ → 500K $). Sayaçlar saat başına `flow_big` tablosuna yazılır (180 gün saklanır); `/akis`, panel ve `akis.csv` pencere toplamlarını gösterir.
Binance geçmiş büyük işlem listesi vermediği için sayım botun açılışından başlar. Kapatmak için `BIG_TRADES=0`.

**Panel → Akış sekmesi:** tüm pariteler tek tabloda (günlük hacim, alış-satış %, değişim %, 1s/4s/günlük/haftalık/aylık
etiket, bugünkü 🐋 alım/satım), coin arama ve günlük etiket filtresi; satıra tıklayınca pencere ayrıntısı (spot + futures) ve spot 4s
geçmişi, yanda son 7 günün etiket güncellemeleri. Taker alış "piyasa emriyle alan" demektir; etiket yorumdur, mal toplamanın kanıtı değildir.

### Telegram komutları
| Komut | Kim | |
|---|---|---|
| `/ayarlar` | herkes görür, yöneticiler değiştirir (Grafik RSI herkese açık) | ana sayfa: 5 bölüm + özet değerler (📊 Kart · 🎯 Direnç · 🏅 Derece · 🖼 Grafik · 🌐 İzlenen coinler; toplam 35 ayar) → bölüm: her ayar bir buton (aç-kapa ayarları tek dokunuşla) → sayısal ayar: kendi sayfasında −5/−1/+1/+5 adım ve ↺ Varsayılan · ana sayfada **↺ Tümünü varsayılana döndür**, bölümde **↺ Bu bölümü varsayılana döndür** (değişen ayarları listeleyip onay ister). Menüde olmayan ayarlar (hacimli mum, akış, Ichimoku, RSI periyodu …) silinmedi: `/ayar liste` ile görünür, `/ayar anahtar değer` ile değişir |
| `/ayar anahtar değer` · `/ayar liste` · `/ayar sifirla` | yönetici | ör. `/ayar rsiMin 95`, `/ayar chartFib kapat`; `/ayar` (argümansız) ya da `/ayar liste` menüdekiler dahil tüm anahtarları, kısa adı ve güncel değeri yazar (yalnız okuma); `sifirla` tüm ayarları varsayılana döndürür ve kaç ayarın değiştiğini yazar |
| `/coin ETH` | herkes | coinin anlık durumu (şart aranmadan; 15dk/1s/4s/1g RSI'lerden 90 üstü olanlar varsa "⚠️ Aşırı alım" satırı) + ikinci mesaj "🔎 kart şartları": RSI/direnç/ayrışma şartları, kart neden gelmeyebilir (susturma, seri kuralı, yeni bilgi yok, sonraki 3m/5m/15m kapanış saatleri), derece v5 şartları (bölge + tetik; v4'ün 10 şartı altta kayıt olarak) ve son kart. Yalnız okur; izlenmeyen coinde 24s hacim ve `minVolumeM` (hisse/emtiada `tradfiMinVolumeM`) yazar (/coin başına +1 mesaj) |
| `/sustur [ETH [dk]]` | liste herkes, sustur/aç yönetici | argümansız: susturulanlar listesi · `/sustur ETH 30`: sustur (varsayılan 60 dk) · `/sustur ETH 0`: susturmayı aç. Eski `/ac` ve `/sessiz` çalışır, menüde ve `/yardim`'da görünmez |
| `/takip [ETH]` | liste herkes, ekle-çıkar yönetici | takipteki coinlerin kartları her zaman sesli |
| `/gecmis ETH [adet]` · `/istatistik [gün]` | herkes | kart geçmişi ve sınıf istatistiği |
| `/akis [ETH]` | herkes | spot/futures alım-satım akışı (1s/4s/günlük/haftalık/aylık) ve Toplanıyor/Dağıtım etiketi; argümansız: son etiket değişiklikleri |
| `/tepe [gün]` | herkes | tepe defteri: pompa tepesinden düşüşler, kartlı/kartsız, kartsızlarda eksik şart |
| `/tepe teyit [gün]` | herkes | short teyidi: hangi koşul varken tepe adayları daha sık düştü (varken / yokken) |
| `/disaaktar [gün]` | yönetici | istatistik verisi CSV olarak özelden (tepeler, kartlar, temaslar, dipler, destekler, akış) |
| `/haftalik` | yönetici | haftalık dosyanın (MD'yi de içeren tek zip) ön izlemesi özelden (silmez); asıl dosya Pazartesi 03:01'de gruba gider |
| `/seviye [gün] [ad]` | herkes | seviye tepkisi: temastan sonra çekilme / 3dk EMA21'e dönüş / kırılım (ör. `/seviye 7 fib`) |
| `/konu [ad]` · `/konu sil ad` | liste herkes, bağlama yönetici | konulu grupta yönlendirme |
| `/durum` · `/yardim` · `/benkimim` · `/adminyenile` (yönetici) | herkes | `/durum`: izlenen/hazır coin, **geride kalan coinler** (son 3 dk'da 1m mumu gelmeyen), son 5 dk'da işlenen mum sayısı, **gecikme** (mum kapanışı → bot işledi; ort / en fazla, Binance ve yerel kısım ayrı) ve işlem yükü. Heartbeat ayrıca CPU %, steal % (paylaşımlı CPU kotası) ve event loop gecikmesini yazar. Gecikme 20 sn'yi aşarsa ya da geride coin varsa `fly logs`'ta `[UYARI]` |

Yönetici: `TELEGRAM_ADMIN_IDS` (virgüllü kullanıcı ID'leri; `/benkimim` ile öğrenilir, botla özel sohbette de çalışır; özel sohbetin menüsünde yalnız `/benkimim` görünür) tanımlıysa o liste,
değilse **grubun yöneticileri**. Ayarlar `/data/info-settings.json`'a yazılır → deploy sonrası korunur.
Varsayılanlar `src/config.js` → `info` bölümünde.

**🌐 Hisse / emtia (kripto dışı) — `tradfi`, varsayılan kapalı.** Binance'in kripto dışı vadelileri (hisse, ETF,
altın/gümüş, döviz; exchangeInfo'da `contractType: TRADIFI_PERPETUAL`) yalnız bu ayar açıkken evrene girer
(hisse hacimleri kriptoya göre çok düşük olduğu için onlara **ayrı 24s hacim eşiği** uygulanır: `tradfiMinVolumeM`, varsayılan
0.5 M $; `minVolumeM` yalnız kripto coinlere uygulanır). `/ayarlar → 🌐 İzlenen coinler → Hisse/emtia` ya da `/ayar tradfi aç` / `kapat`;
eşik: `/ayarlar → 🌐 İzlenen coinler → Hisse hacim M$` ya da `/ayar tradfiMinVolumeM 0.3` (ondalık olur);
değişiklik beklemeden uygulanır (kapatınca abonelikleri bırakılır). Kendi piyasası kapalıyken mum gelmeyebileceği için
bu semboller `/durum`'daki "geride" uyarısına sayılmaz; `/durum` açıkken kaç tanesinin izlendiğini gösterir.

### Bilgi botu backtest'i
Geçmişte bot çalışsaydı hangi kartlar gelirdi — **canlıyla aynı kod** (series + infoEngine + infoCard),
her 1m kapanışı sırayla oynatılır, look-ahead yok. Başlangıçta açık olan 3m–4h periyodunun kısmi mumu, başlangıçtan önceki 1m'lerden kurulur (ek istek yok), ilk periyot canlıdaki gibi olur. Kazanç/kayıp hesabı yoktur; her kart için yalnızca
sonraki 15/60 dk'da fiyatın en düşük / en yüksek / kapanış değeri tutulur (kart sınıflarını kıyaslamak için).

```bash
# Fly makinesinde (root@...:/app#)
node src/infoBacktest.js --days 7 --max-coins 50          # hızlı deneme (npm run backtest -- ... da olur)
node src/infoBacktest.js                                  # tüm evren, son 30 gün (uzun sürer)
node src/infoBacktest.js --symbol ETH,SOL --days 60 --ornek 5
node src/infoBacktest.js --ayar rsiMin=95,minTFs=3        # başka ayarla dene
node src/infoBacktest.js --canli-ayar --telegram          # Telegram'dan değiştirilmiş ayarlarla, sonucu gruba gönder
node src/infoBacktest.js --kanit --days 1 --max-coins 50  # kanıt modu (RSI 70) — yalnızca backtest
node src/infoBacktest.js --symbol ARK,ETH,SOL --days 30 --canli-ayar --seviye-filtre fib --telegram  # seviye tepkisi (yalnız Fib)
```
Çıktı: kart sayısı (günlük), seri sayısı, sesli/sessiz, Telegram yükü (en yoğun dakika/saat), sınıf
tablosu (RSI 2/3–3/3, Dirençte/yaklaşıyor, hacim tetikli, seri içi, ayrışma, destek, negatif tepe), listedeki
coinlerde 1 dk ≥ %2 hareket sayısı, **seviye tepkisi tablosu** (canlıdaki `/seviye` ile aynı; `--seviye-filtre fib`
ile süzülür) ve `backtest-results/info-*.json`. Varsayılan ayarlar canlıyla aynıdır.
**Kanıt modu:** `--kanit` yalnızca o backtest çalışmasında RSI eşiğini 70'e, sıfırlamayı 60'a indirir (çok kart →
motorun çalıştığı görülür); canlı bota ve ayar dosyasına dokunmaz. `--canli-ayar` ayar dosyasını yalnızca okur.
**Funding ve OI geçmişi:** coin başına bir kez `/fapi/v1/fundingRate` (limit 1000, sayfalı; dönem başından 2 gün
öncesinden) ve `/futures/data/openInterestHist` (5m, limit 500, sayfalı) çekilir; istekler REST weight bütçesinden
geçer. Her an yalnız o ana kadar bilinen değer kullanılır (look-ahead yok): funding = o andan önce son ödenen oran
(canlıdaki `premiumIndex` oranının geçmişteki en yakın karşılığı; "sonraki funding" son iki ödemenin aralığıyla
hesaplanır), OI = o ana kadar kapanmış son 13 adet 5m nokta. Kart "Açık pozisyon 1s" ve tepe kaydındaki
`oiChg15` / `oiChg60` / `oiUsd` canlıdakiyle aynı fonksiyonla (`marketData.js`) hesaplanır; 60 dk'yı tam
kapsamayan OI boş kalır. Binance OI geçmişini yalnız **son 30 gün** verir: daha eski kısım için istek atılmaz,
o kısımda OI alanları boştur. Ek istek (coin başına): funding `⌈(gün + 2) × günlük ödeme / 1000⌉` (8 saatlik coinde 365 güne kadar 1–2; 1 saatlik coinde 30 gün 1, 365 gün 9), OI `⌈(min(gün, 30) × 288 + 13) / 500⌉`
(7 gün → 5, 30 gün → 18); her biri weight 1. Örnek: 7 gün × 50 coin → 50 + 250 = 300 ek istek (300 weight).
**Funding notu:** funding = son ödenmiş oran; canlıdaki `premiumIndex` `lastFundingRate` o dönemin tahmini oranı olduğundan
backtest funding'i canlıya göre bir dönem geriden gelir (look-ahead'i önlemek için bilinçli). Funding aralığı değişen coinde
değişimden sonraki ilk dönemde `minToFunding` sapabilir.
**Evren seçimi** (`--symbol` verilmezse): dönem başından önceki 24 saatin (UTC günü) USDT hacmi, `--min-volume` (varsayılan
`minVolumeM`) ve `--max-coins` aynı anlamla uygulanır; `tradfi` açıksa hisse/emtia için `tradfiMinVolumeM` kullanılır; bugünkü 24s hacim kullanılmaz. Aday: exchangeInfo'daki USDT perpetual'lar
(`TRADING` ve kapanış sürecindeki `SETTLING`); `deliveryDate` dönem başından önceyse (zaten kapanmış) ve `onboardDate` dönem
başından 1 günden yakınsa (dönem başında listelenmemiş ya da önceki gün tam 24 saat yok; look-ahead olmasın diye) elenir.
Hacim, aday başına dönem başından önceki 1d mumun `quoteVolume`'u (1 istek, weight 1); ön süzgeç yok, yanlılık yok.
Ek REST maliyeti: 1 exchangeInfo + uygun aday sayısı kadar istek (~550 coin ≈ 550 weight ≈ bütçeyle ~20 sn); eski sürümdeki
tek `ticker/24hr` çağrısı (weight 40) kalktı. Örnek: 7 gün, `--max-coins 50` da dahil ~550 istek (seçim tüm adaylara bakar, sonra keser).
Sınır: listeden tamamen çıkmış (DELISTED) sembolleri Binance exchangeInfo'da vermez; onlar evrene giremez (kalan hayatta kalma yanlılığı).
**Canlıdan eksik bağlam** (konsolda tek satır, JSON'da `params.limits`): OI yalnız son 30 gün (daha eskisi boş);
baz (`basisPct`, mark − endeks) yok; likidasyon yok;
`breadth80` / `pumping` ve `breadth20` / `dumping` yok (evrenin aynı andaki durumu gerekir, backtest sembol sembol koşar → null; `q24h` hesaplanır);
spot / emir defteri / long-short oranları yok; sessize alma ve takip canlıdaki gibi işlemez; evren dönem başından önceki 24s hacme göre
(aşağıdaki "Evren seçimi"; Binance listeden tamamen çıkmış coinleri exchangeInfo'da vermediği için kalan hayatta kalma yanlılığı). Tepe kaydındaki `btc5`, `btc15`, `btcRsi15` ise zaten çekilen BTC 1m'den,
yalnız o andan önce kapanmış mumlarla hesaplanır (canlıyla aynı tanım; BTC verisinde o dakikanın mumu eksikse boş). `btcRsi15` dönem başında BTC 15m
geçmişi çekilmediği için ilk ~3 saat boş, sonraki ilk saatlerde ısınma farkı olabilir.
Süre: coin başına ~`gün × 0.7` sn veri çekme (30 gün ≈ 20–25 sn/coin); funding/OI sayfaları arasında da aynı bekleme var (30 gün ≈ +6–7 sn/coin).

### Duraklatma
`fly secrets set BOT_PAUSED=1` → makine açık kalır, bot hiçbir bağlantı açmaz (uzun backtest'ler için).
Devam: `fly secrets unset BOT_PAUSED`.

## Dosya Yapısı

```
src/
├── index.js          # Giriş (BOT_PAUSED kontrolü, kapanış)
├── infoBot.js        # Canlı çalışma: evren, 1m WS, tohum, boşluk doldurma, funding/OI, heartbeat
├── series.js         # 1m'den 3m/5m/15m/1h/4h/1d üretimi (canlı + backtest ortak)
├── infoEngine.js     # Şart, hacim sayacı, yeni veri tespiti, seri, numaralandırma (canlı + backtest ortak)
├── infoCard.js       # Kart metni (Telegram HTML) + butonlar + özet
├── infoTelegram.js   # /ayarlar, /coin, /sustur, /takip … + buton işleyicileri
├── infoSettings.js   # Ayarlar (varsayılan config.info, değişiklikler /data/info-settings.json)
├── infoStats.js      # Kart sınıfları + "sonrası" medyanları (backtest ve /istatistik ortak)
├── cardStore.js      # Kart geçmişi (SQLite /data/cards.db) + 5/15/30/60 dk takip (240 sütunu boş) + seviye tepkisi tablosu
├── eventLog.js       # Tepe defteri: pompa tepe adayı → düştü/devam/yatay, kartlı/kartsız, /tepe, /tepe teyit (canlı + backtest ortak)
├── peakFeatures.js   # Tepe adayı ek özellikleri: CVD, mum yapısı, Bollinger, hız, piyasa, zaman, coin geçmişi
├── marketData.js     # Binance ek verisi: açık pozisyon, long/short, emir defteri, spot, baz, likidasyon akışı
├── arb.js            # Borsalar arası fiyat farkı (Binance/Bybit/OKX/Gate): eşleme + hesap, bellekte; panel Arbitraj (/api/arb)
├── arbExchanges.js   # arb.js'in borsa uçları ve alan adı toleranslı ayrıştırıcıları (tek yer)
├── spotFlow.js       # Spot/futures alım-satım akışı (1s/4s/günlük/haftalık/aylık) → flow.db, Toplanıyor/Dağıtım etiketi, /akis
├── bigTrades.js      # Spot büyük alım/satım sayacı (aggTrade akışı, coin başına eşik) → flow.db
├── exportData.js     # CSV dışa aktarma (/disaaktar ve komut satırı)
├── marketSnap.js     # 1m–4h göstergeleri, VWAP seti, tepki/destek seviyesi eşleştirme (istatistik kaydı)
├── weeklyReport.js   # Haftalık tek zip (MD + CSV'ler; Pazartesi 03:01 TSİ) → gruba, sonra veritabanından silme
├── reportRunner.js   # Ağır raporu (haftalık, /haftalik, /disaaktar) bellek sınırlı alt süreçte çalıştırır (REPORT_WORKER_HEAP_MB)
├── reportWorker.js   # Rapor alt süreci: veritabanını salt okur, zip'i geçici klasöre yazar
├── zipWriter.js      # Küçük ZIP yazıcı (zlib): büyük CSV'ler satır satır sıkıştırılır, 28 MB'ta bölünür (her zip < 30 MB)
├── levelTouch.js     # Seviye tepkisi: dirence alttan temas → 60 dk çekilme / EMA21 / kırılım (canlı + backtest ortak)
├── dipLog.js         # Dip defteri: düşüşte dip adayı → döndü/devam/yatay, tam fotoğraf (dipler.csv; yalnız kayıt)
├── supportTouch.js   # Destek teması: desteğe üstten temas → 60 dk tepki / kırılım (destekler.csv; yalnız kayıt)
├── longSetup.js      # Long kurulum kaydı: günlük VWAP −2σ/−3σ teması + L puanı → cards kind 'long' (uzunlar.csv; yalnız kayıt)
├── structure.js      # Fiyat yapısı: pivot/BOS/CHoCH, ikili dip-tepe, FVG, EMA21/50, Tenkan/Kijun (kapanmış mum)
├── infoBacktest.js   # Bilgi botu backtest'i
├── levels.js         # 4h/1d MA200 · EMA200 · 30 günlük tepe · 7/30g en yüksek · 1h/4h tepe · Fib düzeltme/uzantı
├── ta.js             # RSI/EMA/ATR/MACD/Stoch RSI/VWAP
├── chart.js          # Grafik PNG: 5m mumlar + Ichimoku (Kıvanç düzeni) + hacim + seviye
├── assets/fonts/     # Grafik yazı tipi (DejaVu, lisansı yanında)
├── binanceClient.js  # REST (weight bütçeli kuyruk) + sembol/hacim listesi + funding/OI
├── streamClient.js   # Combined stream WS (≤800 stream/bağlantı, watchdog, dinamik abonelik)
├── telegram.js       # Gönderim kuyruğu (20 msj/dk, 429 tekrar) + komut/buton dinleme
└── config.js         # Varsayılan parametreler
test/
├── run.js            # Tüm testleri sırayla çalıştırır (npm test)
├── gen.js            # Sentetik mum üreteci
├── mockinfo.js       # Sahte Binance REST/WS + sahte Telegram sunucusu
└── test-*.js         # 17 test
```

## Testler
`npm test` — 17 test dosyası (`test/`), ağ gerekmez: Binance REST/WS ve Telegram sahte sunucularla taklit edilir.
Kart şartları, seviyeler, hacim sayacı, grafik, seviye tepkisi, tepe defteri, haftalık rapor, uçtan uca bot ve backtest denenir.
Yalnız bazıları: `node test/run.js drops weekly`. Geçici dosyalar ve loglar `test/.tmp/`'ye yazılır (git'e girmez).
Docker imajına girmez (Dockerfile yalnız `src/`'yi kopyalar).

## Kurulum (yerel)

```bash
npm install
cp .env.example .env   # düzenle
npm start
```

## Canlı Web Paneli (Port 3000)

Bot, aynı süreçte salt okunur bir web paneli çalıştırır. Sunucu `src/server.js`, panelin kendisi `src/panel/`
(`index.html`, `app.js`, `app.css`; derleme adımı, CDN ve harici yazı tipi yok, sistem fontu). Açık ve koyu tema
(sistem tercihine uyar, üstteki **Tema** düğmesiyle değişir). Saatler TSİ yazılır.

```bash
# Paneli başlat (veya npm run dev)
npm start
```
Tarayıcınızdan `http://localhost:3000` adresine gidin. Sekmeler:
* **Şimdi (varsayılan):** KPI şeridi (izlenen parite, bugünkü kart, veri akışı sağlığı, Telegram kuyruğu, hata/uyarı, bellek) ve son 50 kart. Her kartta Telegram'daki derece daireleri (🔴, derece 0 → ⚪), RSI 3dk/5dk/15dk/1s/4s, seviye (`Seviye: … (%x kala)`, ⭐ Dirençte / Yaklaşıyor), EMA21 ayrışma 3dk/5dk, 5dk ATR, funding / OI / BTC, derece v2 şart bayrakları (✓ sağlandı · sağlanmadı, kaçak pompa tavanı, eski formül; `gradeVer` ≥ 3 kayıtlarda v2 bayraklarının hepsi ve ardından yeni 3 bayrak: `RSI 3/5/15dk ≥90` · `EMA21 %6–10` · `VWAP ≥1.5σ`, eşikler kayıttaki `cfgGrade*` değerinden; kaçak pompa etiketi `gradeVer` ≥ 4'te tavansız ("Kaçak pompa"), eski kayıtlarda "Kaçak pompa: derece tavanı"; sürüm etiketi `derece v3 · v2 formül N`), 🔔 sesli / 🔕 sessiz ve kart sonrası 5/15/30/60 dk **fiyat değişimi** (takip 60 dk'da biter; 02.12.2026 öncesi kayıtlarda 240 de vardı, gösterilmez) (kart fiyatına göre kapanış %; kazanç/kayıp değildir). Takip yarım kaldıysa kayıt **eksik** işaretlenir, eksik pencere uydurulmaz. Kayıtta filtre dışı alanı varsa (`filterBypass`) **filtre dışı** rozeti çıkar. **Kart türü** süzgeci: ⚡ 1 dk hareket içeren, hacimli mum içeren, sahte kırılım, fiyat keşfi, seri içi, ⭐ dirençte, filtre dışı ve eski ⚡ uyarı kayıtları (`kind=move`). Kartın altındaki **📋 Detay** Telegram'daki ayrıntı metnini açar (bellekte son 3000 kart; yeniden başlatmada silinir). Coin adına dokununca coin sayfası açılır.
* **Takip:** sonrası hâlâ izlenen kartlar (kart zamanı, kart fiyatı, şimdiye kadarki fiyat değişimi, en düşük / en yüksek, dolan pencereler ✓ ve sıradaki pencereye kalan dakika), süren kart serileri (kart no, 24 saatteki kart sayısı, serideki en yüksek derece), bugünkü ⚡ 1 dk hareket sayıları (▲ / ▼), ⭐ takip listesi ve 🔕 susturulanlar (bitiş saatiyle). Takip ve susturma Telegram'dan yönetilir.
* **Piyasa:** piyasa geneli (15m RSI ≥ 80 coin oranı, 60 dk'da ≥ %3 yükselen coin sayısı, BTC 5/15 dk değişimi, BTC 15m RSI; botun dakikalık hesabı), 🐋 spot büyük işlemler (son 1 / 4 / 24 saat, coin başına alım ve satım adedi / $, net, toplam) ve son 60 dakikanın likidasyonları (short tasfiyesi = zorla alım, long tasfiyesi = zorla satış; 15 / 60 dk, USDT). Funding listesi: botun bellekteki son oranlarından en yüksek ve en düşük 10 pariteyi (% ve sonraki funding zamanı) gösterir; ek istek yapmaz.
* **Arbitraj (03.12.2026, varsayılan kapalı — `ARB_ENABLED=1` ile açılır):** Binance, Bybit, OKX ve Gate arasında aynı coinin anlık fiyat farkı — **yalnız bilgi**; Telegram mesajı, otomatik işlem ve veritabanı kaydı yok (tablo bellekte, `src/arb.js`). Önce her borsanın perp ve spot USDT enstrüman listesi saatte bir çekilip adlar eşlenir (önek çarpanı: `1000PEPE` = PEPE × 1000, fiyat çarpana bölünür; yalnız **en az 2 borsada** bulunan coinler), sonra fiyatlar perp 15 sn, spot 30 sn'de bir tek çağrıda çekilir. **Perp | Spot** ayrı (spot↔perp karışık yok); **Süzgeçli | Tümü** (tümü en çok 300 satır). Kolonlar: Coin, **Ucuz borsa** (ask), **Pahalı borsa** (bid), **Fark %** = (bid − ask) / ask × 100 (brüt; sıralama buna göre), **Tahmini net %** (komisyon tahmini, transfer/slippage hariç: spot fark − (ucuz + pahalı taker), perp açılış + kapanış fark − 2 × (ucuz + pahalı); net negatifse satır soluk), iki bacağın küçük 24s hacmi, perp'te **funding** iki bacak (8 saate normalize; OKX toplu funding vermediği için "—") ve **Funding farkı (8s)** = pahalı − ucuz ile yıllık değeri (8s × 3 × 365), **Süre** (fark eşiğin üstünde kaldığı süre; bot yeniden başlarsa sıfırlanır) ve veri yaşı. Süzgeç: fark ≥ `arb.minSpreadPct` (%0.3, brüt) ve iki bacakta 24s hacim ≥ `arb.minVolUsd` (1M $). Veri yaşı `arb.staleSec`'i (60 sn) geçen bacak hesaba girmez; hata veren borsa "bayat" görünür, diğerleri sürer. Üstte eşleme özeti (borsa başına eşleşen / liste) ve açılır **şüpheli eşleşmeler**: normalize orta fiyatı coinin borsalar arası medyanından `arb.maxDeviationPct`'ten (%10) fazla sapan bacak (aynı ad farklı token, ör. `1000SATS` türü adlar) hesaba girmez. 15 sn'de bir yenilenir. Uçlar: `GET /api/arb?market=perp|spot&all=0|1`, `GET /api/arb/map`.
* **Coin sayfası** (başlıktaki **Coin ara** kutusu ya da herhangi bir coin adı; adres `#coin/ETHUSDT`): `/coin` anlık durumu ve grafiği, özet (izleniyor mu, takip, susturma, seri, ⚡ bugün, likidasyon, izlenen kart, 🐋 24 s), son kartlar, son 7 günün tepe adayları ve seviye temasları, 24 saatlik büyük işlem saatleri ve alım-satım akışı.
* **Tepe defteri:** son 100 pompa tepesi adayı (kartlı ve kartsız): sonuç (Düştü / Devam etti / Yatay), düşüşe kadar dakika, kart derecesi, tepe anındaki derece, pompa %, RSI, tepe sonrası 15 dk dip ve 60 dk kapanış. Satıra dokununca göstergeler, derece bayrakları ve tepeden sonraki 60 dk 1m yolunun grafiği açılır (02.12.2026 öncesi kayıtlarda 15 dk). Sonrası sütunları 5/15/30/60 dk (240 takip edilmiyor, gösterilmez). `v3` önekli alanlar **gölge** etiketiyle gösterilir (karta ve dereceye girmez).
* **Seviyeler:** son 50 seviye teması (dirence alttan temas + 60 dk). Sonuç 60. dk kapanışına göredir: seviyenin üstündeyse **Kırıp üstte kaldı**, altındaysa **Altında kaldı (ret)**.
* **Akış:** spot + futures alım-satım akışı tablosu, coin ayrıntısı ve son 7 günün etiket değişiklikleri.
* **Raporlar:** Telegram'daki salt okunur komutların (`/istatistik`, `/gecmis`, `/coin`, `/akis`, `/seviye`, `/kacan`, `/teyit`, `/takip`, `/sessiz`, `/durum`) aynısı.
* **Sistem:** veri akışı sağlığı, Telegram kuyruğu, ek veri akışlarının sayaçları (likidasyon, spot büyük işlem, akış, tepe ek verisi) ve son gönderimler; yöneticiye ayrıca loglar (canlı + kalıcı günler, indirme), harici botlar, ayar aynası (salt okunur) ve harici bot nabız (webhook) bilgisi.

Her sayfanın üstünde kapsam şeridi vardır: "Kayıtlar dd.mm SS:DD TSİ'den beri · son haftalık rapor … · sonraki …".
Haftalık rapordan sonra kart, temas, tepe ve yol kayıtları silindiği için Pazartesi sabahı listeler boş görünebilir;
boş listede bu açıklama yazar. Akış kayıtları haftalık silmeye girmez.

**Erişim ve roller:** panel Telegram grubunun üyelerine açıktır. Giriş kodu botun **özel mesajıyla** gelir, bu yüzden
önce botla özel sohbet açıp `/start` gönderin. Üye kartları, tepe defterini, seviyeleri, akışı, raporları ve sistem
sağlığını görür; **loglar, harici botlar, ayar aynası ve webhook yalnız yöneticiye** açıktır (`/api/logs*`,
`/api/external-bots`, `/api/settings` üyeye 403 döner; panel bu bölümleri üyeye göstermez ve uçlarını çağırmaz).
Üstteki rozet rolü yazar (Üye / Yönetici). Takip, Piyasa, Arbitraj, Coin ve 📋 Detay uçları (`/api/tracking`,
`/api/market?hours=1|4|24`, `/api/arb?market=perp|spot&all=0|1`, `/api/arb/map`, `/api/coin/:symbol`, `/api/cards/:id/detail`, `/api/feeds`; `/api/cards?symbol=&kind=card|move|all`)
üyeye de açıktır, yalnız GET'tir ve LIMIT'lidir (en çok 100 satır).

**Telefonda:** sekmeler tek satırlık, yana kayan ve sayfa kayarken üstte kalan bir şerittir (9 sayfa alt çubuğa
sığmaz). Tablolar dar ekranda satır kartlarına dönüşür (her değerin etiketi yanında), düğme ve kutular en az 44 px'tir.

**Salt okunur:** panelden hiçbir ayar ya da durum değişmez; ayarlar yalnız Telegram'dan (`/ayarlar`). Oturumlu
kullanıcının `/api/*` yazma istekleri 405 döner; panelin yaptığı tek POST çıkıştır.

**Yenileme:** sekme arka plandayken panel hiç istek atmaz, öne gelince hemen yeniler. Yalnız açık sayfanın verisi
çekilir: durum/KPI 15 sn; arbitraj tablosu 15 sn (eşleme özeti 60 sn); kartlar, temaslar, tepe defteri, akış, piyasa ve coin sayfası 60 sn; takip ve ek akış sayaçları 30 sn; loglar 10 sn (yalnız log bölümü açıkken);
log günleri 5 dk.

**Arbitraj ayarları** (`src/config.js` → `arb`; Telegram menüsü yok, değişiklik koddan; **varsayılan kapalı**, `ARB_ENABLED=1` ile açılır; kapalıyken dış istek ve zamanlayıcı yok):

| Anahtar | Varsayılan | Anlamı |
|---|---|---|
| `enabled` | `false` (`ARB_ENABLED=1` ile açılır) | tablo açık mı (geliştirme aşamasında varsayılan kapalı) |
| `exchanges` | `['binance','bybit','okx','gate']` | izlenen borsalar |
| `perpEveryMs` / `spotEveryMs` | 15000 / 30000 | fiyat çekme aralığı |
| `minSpreadPct` | 0.3 | süzgeçli görünüm: brüt fark % ≥ |
| `minVolUsd` | 1000000 | süzgeçli görünüm: iki bacakta 24s hacim ≥ $ |
| `maxDeviationPct` | 10 | medyandan bu kadar % sapan bacak şüpheli eşleşme |
| `staleSec` | 60 | bundan eski fiyat hesaba girmez |
| `aliases` | `{}` | elle takma ad: `{ 'bybit:SHIB1000': { coin: 'SHIB', mult: 1000 }, 'XYZ': 'ABC' }` |
| `exclude` | `[]` | dışlama: `['ABC']` ya da tek borsada `['gate:ABC']` |
| `takerFeePct` | Binance spot 0.1 / perp 0.05 · Bybit 0.1 / 0.055 · OKX 0.1 / 0.05 · Gate 0.2 / 0.05 | tahmini net için taker komisyonu % (VIP0 tahmini, **doğrulanmadı**; borsanın güncel ücretine göre ayarlayın) |

Dış istekler (anahtarsız, herkese açık GET; her biri 8 sn zaman aşımı): dakikada ~24 istek. Binance futures weight
≈ 28/dk (bookTicker 5 × 4, 24s hacim 40 / 5 dk, fundingInfo 0 saatte bir; botun 1800/dk bütçesinin içinde; REST kuyruğu
15 sn'den doluysa Binance perp fiyatı o tur atlanır), Binance spot weight ≈ 24/dk. Binance funding botun zaten çektiği
premiumIndex'ten okunur (ek istek yok); `fundingInfo`'da olmayan sembolün aralığı 8 saat sayılır.

**Geri çekilme:** Bir borsa+piyasa HTTP 403 ya da 429 döndürürse, ya da gövdede limit kodu gelirse (OKX `50011`,
Bybit `retCode` 10006 / 10018) o borsa+piyasaya (enstrüman listesi dahil) istek atılmaz. `Retry-After` varsa o kadar
saniye (en az 60, en çok 1800); yoksa 403 için 10 dk, 429 / limit kodu için 2 dk. Süre boyunca `/api/arb`
`exchanges[ad].ok = false` ve `error` "geri çekildi: ... N dk sonra yeniden" yazar; diğer borsalar etkilenmez, süre bitince
normal tur sürer (liste alınamamışsa eşleme 5 dk'lık yeniden deneme düzenine uyar). Tüm dış isteklere
`user-agent: scalp-bot/1.0 (+market data reader)` eklenir. Sunucunun bölgesi bir borsada engelliyse (403) alternatif alan adı
ortam değişkeniyle verilir: `ARB_BYBIT_BASE_URL` (ör. `https://api.bytick.com`), `ARB_OKX_BASE_URL`
(ör. `https://openapi.okx.com`), `ARB_GATE_BASE_URL`. Varsayılanlar değişmez (`api.bybit.com`, `www.okx.com`, `api.gateio.ws`).

---

## Deploy Sonrası Web Panelini Telegram'dan Adminlere Gönderme

Bot deploy edildikten veya yeniden başlatıldıktan sonra web panelinin adresini Telegram grubuna ve tüm yöneticilere otomatik olarak iletir:

1. **Otomatik Deploy Bildirimi (Deploy-time Notification):**
   * Bot açılışında çalıştığı platformu ve URL'yi otomatik tespit eder:
     * **Fly.io:** `FLY_APP_NAME` üzerinden `https://<app>.fly.dev` adresini otomatik çözer.
     * **Özel Alan Adı:** `WEB_PANEL_URL` veya `APP_URL` tanımlıysa doğrudan onu kullanır.
     * **Render / Railway / Diğer:** İlgili platform ortam değişkenlerini destekler.
   * Gruba butonlu **"🚀 Scalp Terminal & Web Paneli Devrede!"** duyurusu iletilir.
   * Gruptaki tüm yetkili yöneticiler Telegram API (`getChatAdministrators`) ile otomatik bulunur; ayrıca `TELEGRAM_ADMIN_IDS` ile tanımlanan kullanıcılara özel mesajla (DM) doğrudan butonlu bildirim iletilir.

2. **Telegram Komutları (`/panel` ve `/panel gonder`):**
   * `/panel` veya `/web`: Bot anlık olarak panel adresini ve **"🌐 Web Panelini Aç"** butonunu döner.
   * `/panel gonder` (veya `/panelligonder`): Yöneticiler bu komutu yazdığında panel linki gruba ve tüm adminlere anında yeniden duyurulur.

3. **Fly.io 7/24 Kesintisiz Çalışma Yapılandırması:**
   * `fly.toml` dosyasında `[http_service]` aktif edilmiştir.
   * `auto_stop_machines = false` yapılandırması sayesinde web trafiği olmasa dahi makine uyutulmaz; Binance WebSocket ve Telegram botu kesintisiz 7/24 çalışmaya devam eder.

---

## Harici Telegram Botlarınızı Bu Panele Bağlama

Diğer GitHub depolarınızda veya bağımsız sunucularda çalışan botlarınıza küçük bir heartbeat (nabız) ekleyerek bu panelde görünmelerini sağlayabilirsiniz. Uç nokta yetki ister: sunucuda en az 16 karakterlik `EXTERNAL_BOT_KEY` tanımlayın ve isteğe `X-Bot-Key` başlığıyla ekleyin (anahtar yalnızca nabız gönderebilir, panel verisini okuyamaz):

```python
# Python Botu Örneği
import requests

def report_to_hub(error_msg=None):
    requests.post("https://<PANEL_ADRESI>/api/external-bots/heartbeat", headers={"X-Bot-Key": "<EXTERNAL_BOT_KEY>"}, json={
        "id": "ornek-bot",
        "name": "Örnek Bilgi Botu",
        "telegram": "@OrnekBot",
        "status": "error" if error_msg else "online",
        "error": error_msg,
        "lastSignal": "Son bildirim 14:05",
        "metrics": { "İzlenen coin": "120", "Bugünkü mesaj": "8" }
    }, timeout=5)
```

---

## Güvenilirlik & Dayanıklılık İyileştirmeleri (v2.5)

* **Kontrollü Kapanış:** `uncaughtException` veya `unhandledRejection` durumunda bağlantılar güvenle kapatılır ve süreç `exit(1)` ile yeniden başlatılır.
* **Telegram Kuyruk Koruması:** `TELEGRAM_MAX_QUEUE_LEN` (250) sınırı ve 20-30 dk üzeri bayat scalp sinyalleri için TTL temizliği (`droppedExpired`) ile OOM bellek patlamaları önlenir. Kullanıcı komut yanıtları önceliklidir (`kind: 'reply'`).
* **Mükerrer Mum Koruması:** WebSocket kopması sonrasında REST tamamlama (`backfillGap`) sırasında son işlenen mum zaman damgası (`lastT`) kontrol edilerek çift sinyal üretimi kesin olarak engellenir.
* **Deterministik Docker Derlemesi:** `package-lock.json` ile `COPY package*.json ./` ve `npm ci` kullanılır.
* **Panel API Güvenliği:** Tüm `/api/*` uçları Telegram OTP oturumu ister; kullanıcının grupta hâlâ yönetici olduğu 5 dakikada bir canlı doğrulanır (çıkarılan yöneticinin oturumu iptal edilir), panel salt okunurdur, farklı kaynaktan gelen yazma istekleri (CSRF) reddedilir, oturum yalnız HttpOnly çerezdedir (ayrıntı: "Web Paneli Güvenliği"). Harici bot alanları tür/uzunluk sınırıyla saklanır ve panelde HTML kaçışıyla gösterilir.
* **Sert Kuyruk Sınırı:** Telegram 429 sonrası yeniden deneme de `TELEGRAM_MAX_QUEUE_LEN` sınırını aşamaz.
* **Kontrollü Backfill:** Tohumlama (`SEED_CONCURRENCY`, varsayılan 4) ve boşluk doldurma (`GAP_FILL_CONCURRENCY`, varsayılan 8, en fazla 16) sınırlı paralellikle, REST weight bütçesi (`BINANCE_REST_WEIGHT_PER_MIN`) içinde çalışır. Her coin için doldurma sonrası eksik 1m mum ve son mum yaşı kontrol edilir; delik ya da eski veri kalırsa coin sinyalleri durdurulup kurtarma kuyruğuna alınır. Her Binance REST isteği en fazla `BINANCE_REST_TIMEOUT_MS` (varsayılan 20 sn) bekler; kütüphanenin 5 dakikalık varsayılanı Binance yanıt vermediğinde boşluk doldurmayı ~15 dk kilitliyordu (05.12.2026). Zaman aşımı geçici hata sayılır, 2/4/8 sn arayla 3 kez tekrar denenir.
* **Otomatik Test Paketi:** 30'dan fazla test (`npm test`) ve GitHub Actions CI iş akışı (`.github/workflows/test.yml`).

---

## Fly.io'ya Deploy

Fly.io'da hem arka plan scalp motoru hem de web paneli tek makinede çalıştırılabilir:

```bash
# 1. flyctl kur
curl -L https://fly.io/install.sh | sh

# 2. Giriş yap
fly auth login

# 3. fly.toml'daki app adını değiştir
#    "scalp-bot-vip" → "scalp-bot-senin-adin"

# 4. Uygulamayı oluştur
fly apps create scalp-bot-senin-adin

# 5. Kalıcı disk oluştur
fly volumes create scalp_data --region fra --size 1

# 6. Secrets tanımla
fly secrets set \
  BINANCE_API_KEY=xxx \
  BINANCE_API_SECRET=xxx \
  TELEGRAM_BOT_TOKEN=xxx \
  TELEGRAM_CHAT_ID=xxx \
  TELEGRAM_ADMIN_IDS=123456789

# 7. Deploy et
fly deploy
```

**Makine boyu (03.12.2026):** `shared-cpu-2x`, 512 MB (`fly.toml` `[[vm]]`). Fly paylaşımlı CPU'da her vCPU'ya sürenin %6,25'ini verir, fazlası birikmiş krediden harcanır; bot tek CPU'da bu kotayı sürekli doldurduğu için heartbeat'te `steal` %90'a çıkıyor, 1m mumlar 2 dakikaya kadar gecikiyor ve `/haftalik` 15 dk zaman aşımına düşüyordu. 2 CPU'da kota iki katıdır. Fly'da 2 CPU'nun en küçük bellek boyu 512 MB'dır. Ana sürecin heap sınırı `NODE_OPTIONS = '--max-old-space-size=320'` (224 denendi: 530 coinlik evrende canlı heap ~195 MB'a çıkıp ana süreç çöktü). Haftalık rapor alt süreci (128 MB heap) çekirdek OOM'unda önce öldürülür (`oom_score_adj` 1000), bot çalışmaya devam eder; heartbeat'in sonunda `bellek: <rss> MB (heap <kullanılan>/<sınır> MB)` yazar. Var olan makineyi boyutlandırmak için: `fly scale vm shared-cpu-2x --memory 512 --app scalp-bot-vip`.

Deploy tamamlandığında Telegram botunuz gruba ve adminlere doğrudan canlı panel bağlantısını butonlu mesaj olarak gönderecektir!


## Web Paneli Güvenliği

Web paneli bağlantısı Telegram'daki `/panel` komutuyla ve dağıtım bildirimi içindeki **🌐 Web Panelini Aç** butonuyla açılır. Panel/API erişimi tek kullanımlık Telegram doğrulama kodu ile açılan oturumla korunur.

Panel girişinde izin listesi elle tutmanız gerekmez: erişim `TELEGRAM_CHAT_ID` ile yapılandırılmış grubun üyelerine açıktır; yöneticiler Telegram Bot API `getChatAdministrators` üzerinden güncel olarak alınır ve yönetici bölümlerini (loglar, harici botlar, ayar aynası, webhook) yalnız onlar görür. Kod botun **özel mesajı** olarak gönderilir; bu yüzden önce botla özel sohbeti açıp `/start` gönderin, aksi durumda bot özel mesaj gönderemez. Bot, ilgili grupta yönetici olmalı ve `TELEGRAM_BOT_TOKEN` ile `TELEGRAM_CHAT_ID` doğru tanımlanmalıdır.

Kod 5 dakika geçerlidir; kod başına en fazla 5 doğrulama denemesi yapılabilir, yeniden kod gönderimi kullanıcı başına 60 saniyede bir sınırlıdır. Kaba kuvvete karşı ayrıca hız sınırı vardır: kullanıcı başına saatte en fazla 5 kod; 24 saatte 15 yanlış denemede o kullanıcı ID aynı IP'den 24 saat kilitlenir (kod isteme ve doğrulama 429; başka IP'den yapılan yanlışlar yöneticiyi kendi IP'sinden kilitlemez), ayrıca IP'den bağımsız olarak 24 saatte 60 yanlışta o ID için doğrulama 24 saat kapanır (yönetici Telegram'dan ayar yapmaya devam eder); `fly-client-ip` başlığına yalnız Fly ortamında güvenilir; IP başına 10 dakikada en fazla 20 giriş isteği. Oturum 8 saat sonra sona erer.

Oturum **yalnız HttpOnly çerezde** tutulur (SameSite=Lax, production'da Secure): belirteç adres çubuğuna (`?token=`), tarayıcı deposuna (localStorage) ya da sayfa HTML'ine yazılmaz; panel isteklerinde ayrıca bir belirteç başlığı gönderilmez. Oturum düşerse (401) panel giriş sayfasına döner. Panel sayfası (`/`) önbelleğe alınmaz (`Cache-Control: no-store`).

Tarayıcı kısıtları: sıkı Content-Security-Policy (`default-src 'self'; script-src 'self'`; satır içi betik ve olay özniteliği yok, harici CDN / yazı tipi yok, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, production'da HSTS. Dışarıdan gelen her metin (harici bot alanları, loglar, coin adları) HTML kaçışından geçer; rapor metninde yalnız `b/i/u/code/pre` etiketleri açılır.
