'use strict';

/**
 * Bilgi botunun Telegram komutları ve buton işleyicileri.
 */

const { formatCard, summaryText, esc, px, pct, dayTime } = require('./infoCard');
const { evaluate, circles } = require('./infoEngine');
const { coinDiag } = require('./coinDiag');
const ta = require('./ta');
const { classTable, nLabel, median, touchText } = require('./infoStats');
const { rowToStat } = require('./cardStore');
const { dropText, teyitText, createTeyitAcc, slimDrop } = require('./eventLog');
const { buildExports } = require('./exportData');
const { buildWeekly } = require('./weeklyReport');
const cfgAll = require('./config');
const { flowText, changesText } = require('./spotFlow');
const chartTf = require('./chartTf');

const HOUR = 3_600_000;

const TOPICS = {
  kart:     'RSI kartları (tümü)',
  kart3:    '🔴🔴🔴 ve 🔴🔴🔴🔴 kartlar (ayrıca bu konuya; boşsa "kart" konusuna)',
  sistem:   'bot mesajları ("hazır" vb.)',
  backtest: 'backtest raporları (--telegram)',
  rapor:    'haftalık istatistik dosyaları (Pazartesi 03:01; boşsa "sistem" konusuna)',
};

function normSym(x) {
  const s = String(x || '').trim().toUpperCase().replace(/[^A-Z0-9一-鿿]/g, '');
  if (!s) return null;
  return s.endsWith('USDT') ? s : s + 'USDT';
}

const HEAVY_REJECTED = Symbol('heavy-rejected');
const HEAVY_BUSY_TEXT = '⏳ Başka bir rapor hazırlanıyor — birazdan tekrar dene.';

/**
 * Ağır-iş kilidi (haftalık rapor, /haftalik, /disaaktar, /kacan, /teyit aynı anda tek). `blocked()` dış koşuldur
 * (ör. başlangıç tohumlaması sürerken ağır rapor başlamaz). run(fn): doluysa HEAVY_REJECTED döner, değilse fn() sonucu.
 * @returns {{busy():boolean, blocked():boolean, run(fn):Promise<any>}}
 */
function createHeavyLock({ blocked = () => false } = {}) {
  let running = false;
  return {
    busy: () => running || !!blocked(),
    blocked: () => !!blocked(),
    async run(fn) {
      if (running || blocked()) return HEAVY_REJECTED;
      running = true;
      try { return await fn(); } finally { running = false; }
    },
  };
}

// buildWeekly(opts) / buildExports(days, now, opts): /haftalik ve /disaaktar üreticisi (infoBot: alt süreçte, src/reportRunner.js);
// verilmezse bu süreçte yerel çağrı (testler)
function installInfoTelegram({ telegram, settings, tracker, store = null, details = null, getSeries, ctx, status, chartFor = null, cardChartFor = null, flow = null, heavyLock = null, buildWeekly: buildWeeklyFn = null, vol24 = null, isTradfi = null, buildExports: buildExportsFn = null }) {
  const defs = settings.defs;

  const DEF = Object.fromEntries(defs.map(d => [d.key, d]));
  const SECTIONS = [
    { id: 'rsi', title: '📊 Kart', keys: ['rsiMin', 'minTFs', 'seriesBursts', 'seriesLevelUpPct', 'setupCards', 'cardSound', 'moveAlertPct'],
      sum: v => `eşik ${v.rsiMin} · ${v.minTFs}/3 dilim · seri ${v.seriesBursts ? 'açık' : 'kapalı'} · seri direnç ${v.seriesLevelUpPct > 0 ? `+%${v.seriesLevelUpPct}` : 'kapalı'} · ⭐ kurulum ${v.setupCards !== false ? 'açık' : 'kapalı'} · kart ${v.cardSound ? 'sesli' : 'sessiz'} · ⚡ ${v.moveAlertPct > 0 ? `1 dk ≥ %${v.moveAlertPct}` : 'kapalı'}` },
    { id: 'lvl', title: '🎯 Direnç', keys: ['levelRequired', 'levelMaxPct', 'sfpCards', 'discoveryCards', 'levelsWeeklyZone', 'levelsFib'],
      sum: v => `${v.levelRequired ? 'şart açık' : 'şart kapalı'} · %${v.levelMaxPct} içinde · haftalık bölge ${v.levelsWeeklyZone ? 'açık' : 'kapalı'} · Fib ${v.levelsFib ? 'açık' : 'kapalı'} · SFP ${v.sfpCards ? 'açık' : 'kapalı'} · fiyat keşfi ${v.discoveryCards ? 'açık' : 'kapalı'}` },
    { id: 'grd', title: '🏅 Derece', keys: ['gradeZoneEma', 'gradeZoneEmaHi', 'gradeZoneRsi1h', 'gradeZoneRsi1hHi', 'sepPct2', 'gradeRsi1h', 'gradeRsi1hMax', 'gradeRsi15m', 'gradeAtr5Pct', 'gradeRsi3m', 'gradeMacd5m', 'gradeStoch5m', 'gradeRsiShort', 'gradeEmaMin', 'gradeEmaMax', 'gradeVwapSigma', 'gradeRsi4hMax'],
      sum: v => `derece v5 (bölge + tetik): 2 daire = 5dk EMA21 uzaklığı ≥ %${v.gradeZoneEma ?? 5} · 3 = + 1s RSI ≥ ${v.gradeZoneRsi1h ?? 80} · 4 = 5dk EMA21 ≥ %${v.gradeZoneEmaHi ?? 8} + 1s RSI ≥ ${v.gradeZoneRsi1hHi ?? 85} + 1dk/3dk MACD zayıflıyor; kaçak pompa dereceyi kısıtlamaz. Aşağıdakiler (v4: eski 7 şart + 3 yeni şart) artık dereceye girmez, yalnız kayıt için hesaplanır: ayrışma ≥ %${v.sepPct2 ?? 3} · 1s RSI ${v.gradeRsi1h ?? 80}–${v.gradeRsi1hMax ?? 88} · 15dk RSI ≥ ${v.gradeRsi15m ?? 85} · 5dk ATR ≥ %${v.gradeAtr5Pct ?? 1.2} · 3dk RSI ≥ ${v.gradeRsi3m ?? 90} · 5dk MACD ${v.gradeMacd5m === false ? 'kapalı' : 'açık'} · 5dk Stoch ${v.gradeStoch5m === false ? 'kapalı' : 'açık'} · RSI 3/5/15dk ≥ ${v.gradeRsiShort ?? 90} · EMA21 3/5/15dk %${v.gradeEmaMin ?? 6}–${v.gradeEmaMax ?? 10} · VWAP ≥ ${v.gradeVwapSigma ?? 1.5}σ · kaçak pompa 1s ≥ ${v.gradeRsi1hMax ?? 88} / 4s ≥ ${v.gradeRsi4hMax ?? 80}` },
    { id: 'cht', title: '🖼 Grafik', keys: ['chart', 'chartTf'],
      sum: v => (v.chart ? `RSI kartı · ${v.chartTf}${v.chartIchi ? ' · Ichimoku' : ''}${v.chartFib ? ' · Fibonacci' : ''}` : 'kapalı') },
    { id: 'uni', title: '🌐 İzlenen coinler', keys: ['minVolumeM', 'tradfi', 'tradfiMinVolumeM'],
      sum: v => `24s hacim ≥ ${v.minVolumeM}M $ · hisse/emtia ${v.tradfi ? `açık (≥ ${v.tradfiMinVolumeM ?? 0.5}M $)` : 'kapalı'}` },
  ];
  const SEC = Object.fromEntries(SECTIONS.map(x => [x.id, x]));
  const secOf = key => SECTIONS.find(x => x.keys.includes(key));
  const val = (d, v) => (d.type === 'bool' ? (v ? 'açık' : 'kapalı') : String(v));
  const num = x => String(+x.toFixed(4));
  const pairs = btns => { const kb = []; for (let i = 0; i < btns.length; i += 2) kb.push(btns.slice(i, i + 2)); return kb; };
  const ADMIN_NOTE = '<i>Değiştirmek yalnızca yöneticilere açık. Değişiklik anında geçerli ve kalıcı.</i>';

  function menu() {
    const v = settings.get();
    const text = `⚙️ <b>Bilgi botu ayarları</b>\n\n${SECTIONS.map(x => `<b>${x.title}</b>\n${esc(x.sum(v))}`).join('\n\n')}\n\n${ADMIN_NOTE}`;
    return { text, keyboard: [...pairs(SECTIONS.map(x => ({ text: x.title, callback_data: `g:${x.id}` }))), [{ text: '↺ Tümünü varsayılana döndür', callback_data: 'r:all' }]] };
  }

  /** Varsayılana döndürme onayı: id = 'all' ya da bölüm */
  function resetMenu(id) {
    if (id !== 'all' && !SEC[id]) return menu();   // eski menüden kalan bölüm (vol/mov/snd/flw/etc): hiçbir şey sıfırlanmaz
    const x = id === 'all' ? null : SEC[id];
    const keys = x ? x.keys : Object.keys(settings.defaults());
    const v = settings.get(), def = settings.defaults();
    const diff = keys.filter(k => k in def && v[k] !== def[k]);
    const name = x ? x.title : 'tüm ayarlar';
    const back = { text: '↩️ Vazgeç', callback_data: x ? `g:${x.id}` : 'g:main' };
    if (!diff.length) return { text: `⚙️ <b>${esc(name)}</b> zaten varsayılan değerlerde.`, keyboard: [[back]] };
    const lines = diff.slice(0, 25).map(k => `• ${esc(DEF[k]?.short || k)}: ${esc(val(DEF[k] || {}, v[k]))} → <b>${esc(val(DEF[k] || {}, def[k]))}</b>`);
    const more = diff.length > 25 ? `\n… ve ${diff.length - 25} ayar daha` : '';
    return { text: `↺ <b>${esc(name)}</b> varsayılana dönsün mü?\n\nDeğişecek ${diff.length} ayar:\n${lines.join('\n')}${more}\n\n<i>Susturulan ve takipteki coinler, konu bağlantıları etkilenmez.</i>`,
      keyboard: [[{ text: '✅ Evet, varsayılana döndür', callback_data: `r:${id}:ok` }, back]] };
  }

  function sectionMenu(id) {
    const x = SEC[id];
    if (!x) return menu();
    const v = settings.get();
    const lines = x.keys.map(k => `• ${esc(DEF[k].label)}: <b>${esc(val(DEF[k], v[k]))}</b>`);
    let extra = '';
    if (id === 'cht') extra = `\n\nFibonacci ${v.chartFib ? 'açık' : 'kapalı'} · Ichimoku ${v.chartIchi ? 'açık' : 'kapalı'} — değiştirmek için <code>/ayar chartFib kapat</code> · <code>/ayar chartIchi kapat</code>\nIchimoku: ${v.ichiTenkan}/${v.ichiKijun}/${v.ichiChikou}/${v.ichiSenkouB}/${v.ichiShift} — değiştirmek için <code>/ayar ichiTenkan 9</code> gibi`;
    const text = `⚙️ <b>${x.title}</b>\n\n${lines.join('\n')}${extra}\n\nDeğiştirmek istediğin ayara dokun.\n${ADMIN_NOTE}`;
    const btns = x.keys.map(k => {
      const d = DEF[k];
      return d.type === 'bool'
        ? { text: `${v[k] ? '✅' : '▫️'} ${d.short}`, callback_data: `t:${k}` }
        : { text: `${d.short}: ${v[k]}`, callback_data: `e:${k}` };
    });
    return { text, keyboard: [...pairs(btns), [{ text: '↺ Bu bölümü varsayılana döndür', callback_data: `r:${id}` }, { text: '↩️ Ayarlar', callback_data: 'g:main' }]] };
  }

  function editMenu(key) {
    const d = DEF[key];
    if (!d || d.type === 'bool') return sectionMenu(secOf(key)?.id);
    const x = secOf(key);
    const v = settings.get()[key], def = settings.defaults()[key];
    const back = [{ text: `↺ Varsayılan (${def})`, callback_data: `z:${key}` }, { text: `↩️ ${x ? x.title : 'Ayarlar'}`, callback_data: x ? `g:${x.id}` : 'g:main' }];
    if (d.type === 'enum') {
      const text = `⚙️ ${x ? `${x.title} › ` : ''}<b>${esc(d.label)}</b>\n\nŞu an: <b>${esc(v)}</b> · varsayılan ${esc(def)}\n\n${ADMIN_NOTE}`;
      return { text, keyboard: [d.options.map(o => ({ text: o === v ? `✓ ${o}` : o, callback_data: `v:${key}:${o}` })), back] };
    }
    const text = `⚙️ ${x ? `${x.title} › ` : ''}<b>${esc(d.label)}</b>\n\nŞu an: <b>${v}</b> · varsayılan ${def} · aralık ${d.min}–${d.max}\n\n${ADMIN_NOTE}`;
    const st = d.step;
    return { text, keyboard: [[
      { text: `−${num(5 * st)}`, callback_data: `s:${key}:-5` },
      { text: `−${num(st)}`, callback_data: `s:${key}:-1` },
      { text: `+${num(st)}`, callback_data: `s:${key}:1` },
      { text: `+${num(5 * st)}`, callback_data: `s:${key}:5` },
    ], back] };
  }

  const show = async (cq, m) => { await telegram.editMessage(cq.message.chat.id, cq.message.message_id, m.text, m.keyboard); };

  const denied = { text: 'Bu işlem için grup yöneticisi olmalısın.', alert: true };
  // Grup üyelerinin de açıp kapatabildiği ayarlar (yalnız grafik görünümü — sinyal şartlarını değiştirmez).
  const OPEN_KEYS = new Set(['chart']);
  const isOpenSet = (kind, key) => (kind === 't' || kind === 'v' || kind === 'z') && OPEN_KEYS.has(key);
  const detailSent = new Map();
  function detailFor(id) {
    const html = details ? details.get(id) : null;
    if (!html) return null;
    const sym = id.split('-')[0];
    const sr = getSeries(sym);
    return `${html}\n\n<i>${esc(summaryText(sym, tracker.log(sym), sr ? sr.price() : null))}</i>`;
  }

  if (telegram.onPrivateStart) {
    telegram.onPrivateStart(async (param, msg) => {
      if (!(await telegram.isMember(msg.from?.id))) return 'Bu bot yalnızca grup üyeleri içindir.';
      if (!param.startsWith('d_')) return 'Merhaba! Gruptaki kartlarda <b>📋 Detay</b> butonuna bastığında ayrıntılar buraya, yalnızca sana gelir.';
      return detailFor(param.slice(2)) || 'Bu kartın ayrıntıları artık yok (bot yeniden başladı).';
    });
  }

  // Kart grafiği dilim geçişi (5m/15m/1h/4h): yalnız görüntüyü değiştirir, ayar değil → grup üyelerine açık.
  // Yeni mesaj yok: aynı mesajın fotoğrafı yerinde değişir; açıklama ve diğer düğmeler aynen kalır.
  const tfPressed = new Map();
  async function switchChartTf(cq, id, tf) {
    const msg = cq.message;
    if (!msg || !chartTf.CHART_TFS.includes(tf)) return null;
    if (!Array.isArray(msg.photo) || !msg.photo.length) return { text: 'Bu mesajda grafik yok.' };
    const kb = msg.reply_markup?.inline_keyboard || [];
    if (chartTf.activeOf(kb) === tf) return { text: `Grafik zaten ${tf}.` };
    const key = `${msg.chat?.id}:${msg.message_id}`;
    const last = tfPressed.get(key) || 0;
    if (Date.now() - last < 3000) return { text: 'Grafik hazırlanıyor, birkaç saniye sonra tekrar dene.' };
    tfPressed.set(key, Date.now());
    if (tfPressed.size > 500) tfPressed.delete(tfPressed.keys().next().value);
    let photo = null;
    try { photo = cardChartFor ? cardChartFor(id, tf) : null; }
    catch (err) { console.warn(`[GRAFİK] ${tf} grafiği çizilemedi: ${err.message}`); return { text: 'Grafik çizilemedi.' }; }
    if (!photo) return { text: 'Kart eski, grafik yenilenemiyor.' };
    try {
      await telegram.editMessageMedia(msg.chat.id, msg.message_id, photo, {
        caption: msg.caption ?? null, captionEntities: msg.caption_entities || null, keyboard: chartTf.withActive(kb, id, tf),
      });
    } catch (err) {
      if (err.code === 429) return { text: `Telegram sınırı — ${err.retryAfter ?? 5} sn sonra tekrar dene.` };
      if (/not modified/i.test(err.message)) return null;
      console.warn(`[TELEGRAM] grafik dilimi değiştirilemedi: ${err.message}`);
      return { text: 'Grafik değiştirilemedi.' };
    }
    return { text: `Grafik: ${tf}` };
  }

  async function onCallback(cq) {
    const data = String(cq.data || '');
    const uid = cq.from?.id;
    if (data === 'n') return null;

    const [kind, a, b] = data.split(':');
    if (kind === 'd') {
      const id = data.slice(2);
      const html = detailFor(id);
      if (!html) return { text: 'Bu kartın ayrıntıları artık yok (bot yeniden başladı).', alert: true };
      const key = `${uid}:${id}`, last = detailSent.get(key) || 0;
      if (Date.now() - last < 10_000) return { text: '📋 Detay az önce özel mesajla gönderildi.' };
      if (await telegram.sendPrivate(uid, html)) {
        detailSent.set(key, Date.now());
        if (detailSent.size > 1000) detailSent.delete(detailSent.keys().next().value);
        return { text: '📋 Detay özel mesajla gönderildi.' };
      }
      const bot = telegram.getBotUsername ? telegram.getBotUsername() : null;
      if (!bot) return { text: 'Önce botla özel sohbeti başlat (bota /start yaz), sonra tekrar bas.', alert: true };
      return { url: `https://t.me/${bot}?start=d_${id}` };
    }
    if (kind === 'c') return switchChartTf(cq, a, b);
    if (kind === 'o') {
      const sr = getSeries(a);
      return { text: summaryText(a, tracker.log(a), sr ? sr.price() : null), alert: true };
    }
    if (kind === 'g') { await show(cq, a === 'main' ? menu() : sectionMenu(a)); return null; }
    if (kind === 'e') { await show(cq, editMenu(a)); return null; }
    if (kind === 'cmd' && a === 'panelyay') {
      try {
        const admins = await telegram.getGroupAdminIds();
        if (!admins.map(String).includes(String(uid || ''))) return denied;
      } catch (err) {
        console.error('[PANEL-YAYIN] Canlı Telegram yöneticileri doğrulanamadı:', err.message);
        return { text: 'Telegram yönetici listesi alınamadı. /adminyenile komutunu dene.', alert: true };
      }
      const { notifyWebPanelToAdmins } = require('./webUrl');
      const sender = cq.from?.username ? `@${cq.from.username}` : (uid || 'Yönetici');
      notifyWebPanelToAdmins(telegram, { note: 'Telegram Butonu ile Gönderildi', triggeredBy: sender, broadcastToGroup: true })
        .catch(err => console.warn('[PANEL-YAYIN]', err.message));
      return { text: '✅ Web paneli linki gruba ve yöneticilere başarıyla iletiliyor!', alert: true };
    }
    if (!isOpenSet(kind, a) && !(await telegram.isAdmin(uid))) return denied;

    if (kind === 'm') {
      settings.mute(a, HOUR);
      console.log(`[AYAR] ${a} 1 saat susturuldu (kullanıcı ${uid})`);
      return { text: `🔕 ${a} 1 saat susturuldu. Açmak için: /sustur ${a.replace(/USDT$/, '')} 0` };
    }
    if (kind === 'f') {
      const on = settings.toggleFollow(a);
      return { text: on ? `⭐ ${a} takipte — kartları her zaman sesli gelir.` : `☆ ${a} takipten çıkarıldı.` };
    }
    if (kind === 'r') {
      if (a !== 'all' && !SEC[a]) { await show(cq, menu()); return { text: 'Bu bölüm artık yok; ayarlar menüsü yenilendi, hiçbir ayar sıfırlanmadı.', alert: true }; }
      if (b !== 'ok') { await show(cq, resetMenu(a)); return null; }
      const x = a === 'all' ? null : SEC[a];
      const n = settings.reset(x ? x.keys : null);
      console.log(`[AYAR] ${x ? x.title : 'tüm ayarlar'} varsayılana döndü (${n} ayar, kullanıcı ${uid})`);
      await show(cq, x ? sectionMenu(x.id) : menu());
      return { text: n ? `↺ ${n} ayar varsayılana döndü.` : 'Zaten varsayılandaydı.' };
    }
    if (kind === 's' || kind === 't' || kind === 'z' || kind === 'v') {
      const r = kind === 's' ? settings.bump(a, Number(b))
        : kind === 't' ? settings.bump(a, 0)
          : kind === 'z' ? settings.set(a, settings.defaults()[a])
            : settings.set(a, b);
      if (!r.ok) return { text: r.error, alert: true };
      console.log(`[AYAR] ${a} = ${r.value} (kullanıcı ${uid})`);
      await show(cq, kind === 't' ? sectionMenu(secOf(a)?.id) : editMenu(a));
      return { text: `${DEF[a]?.short || a}: ${val(DEF[a] || {}, r.value)}` };
    }
    return null;
  }

  // Büyük veri okuyan raporlar (/kacan, /teyit, /disaaktar, /haftalik) aynı anda tek tane — bellek ve mum gecikmesi için
  // heavyLock (infoBot) haftalık zamanlayıcı ve tohumlamayla paylaşılır; verilmezse yerel kilit
  const lock = heavyLock || createHeavyLock();
  const heavy = async fn => {
    if (lock.busy()) return HEAVY_BUSY_TEXT;
    const r = await lock.run(fn);
    return r === HEAVY_REJECTED ? HEAVY_BUSY_TEXT : r;
  };
  const adminOnly = fn => async (args, msg) => ((await telegram.isAdmin(msg.from?.id)) ? fn(args, msg) : 'Bu komut için grup yöneticisi olmalısın.');

  const help = () => `
<b>Bilgi Botu — Komutlar</b>

/ayarlar — ayarları gör / butonlarla değiştir
/ayar anahtar değer — tek ayarı değiştir (ör. <code>/ayar rsiMin 95</code>) · <code>/ayar sifirla</code>
/ayar liste — (yönetici) menüde olmayanlar dahil tüm ayarlar ve güncel değerleri
/coin ETH — coinin anlık durumu + kart şartları (neden kart yok)
/sustur [ETH [dk]] — argümansız: susturulanlar · ETH [dk]: sustur (varsayılan 60 dk) · ETH 0: susturmayı aç
/takip [ETH] — takip listesi / ekle-çıkar (takip edilenlerin kartları sesli gelir)
/gecmis ETH [adet] — coinin son kartları ve sonrasında fiyat
/akis [ETH] — spot/futures alım-satım akışı 1s/4s/günlük/haftalık/aylık ve Toplanıyor/Dağıtım etiketi · argümansız: son etiket değişiklikleri
/istatistik [gün] — kart sınıfları ve sonrasında fiyat (varsayılan 7 gün)
/seviye [gün] [ad] — dirence alttan temastan sonraki 60 dk: geri çekilme, 3dk EMA21'e dönüş, kırılım (ör. <code>/seviye 7 fib</code>)
/tepe [gün] — düşüş defteri: pompa tepesinden düşüşler, kartlı/kartsız, kartsızlarda eksik şart
/tepe teyit [gün] — teyit adayları: her pompa tepe adayında hangi durum varken daha sık düştü (varken / yokken düşüş oranı)
/disaaktar [gün] — (yönetici) istatistik verisi CSV olarak özelden: düşüşler, kartlar, temaslar, dipler, destekler, akış
/haftalik — (yönetici) haftalık dosyanın ön izlemesi özelden (silmez). Asıl dosya her Pazartesi 03:01'de gruba gider ve veritabanı temizlenir
/konu [ad] — konulu grupta yönlendirme (konunun içinde yaz: /konu kart · /konu sistem · /konu kart3 · /konu backtest · /konu rapor)
/durum — bot durumu

<i>Yönetici notu: /adminyenile — Telegram yönetici listesini canlı yenile · /benkimim — Telegram kullanıcı ID'n</i>

<b>Derece daireleri</b>
Kart: daireler hep 🔴 = short olgunluğu; derece v5 = bölge + tetik: 5dk EMA21 uzaklığı ≥ %${settings.get().gradeZoneEma ?? 5} → 2 daire · + 1s RSI ≥ ${settings.get().gradeZoneRsi1h ?? 80} → 3 · 5dk EMA21 ≥ %${settings.get().gradeZoneEmaHi ?? 8} + 1s RSI ≥ ${settings.get().gradeZoneRsi1hHi ?? 85} + 1dk/3dk MACD zayıflıyor → 4; diğer 1. Kaçak pompa ve direnç yokluğu dereceyi kısıtlamaz (🔴🔴🔴 ve üstü sesli). v4'ün 10 şartı Detay'da "kayıt (dereceye girmez)" olarak durur. Kaçak pompa, 15 dk yön ve 3dk/5dk RSI ≥ ${settings.get().strongRsi} (🔥) yalnız Detay'da
Hacimli mum / ⚡: 1 daire temel · 2 daire hacim ≥ ${settings.get().volGrade2X}× · 3 daire + yön uyumu ≥ %${settings.get().dirGrade3Pct} — 🟢 alış/yükseliş · 🔴 satış/düşüş · ⚪ nötr
RSI periyodu: ${settings.get().rsiPeriod}

Kart ne zaman gelir: 3m/5m/15m'den en az <b>${settings.get().minTFs}</b> tanesinde RSI ≥ <b>${settings.get().rsiMin}</b>${settings.get().levelRequired ? ` ve fiyatın üstünde en fazla <b>%${settings.get().levelMaxPct}</b> uzakta bir seviye (4h/1d MA200 · EMA200 · 30 günlük tepe)` : ''}. Kontrol: 3m/5m/15m kapanışları + hacimli her 1m mum. Önceki karttan bu yana yeni veri yoksa kart gitmez.${settings.get().seriesBursts ? ' Seri sürerken (15m RSI ' + (settings.get().seriesMinRsi15m ?? 85) + ' üzerinde) gelen hacimli mumlar şart aranmadan kart olur (#SERI).' : ''}${settings.get().seriesLevelUpPct > 0 ? ` Seri sürerken fiyat serideki son kartın seviyesinden farklı yeni bir dirence dayanır ve son karttan ≥ %${settings.get().seriesLevelUpPct} yukarıdaysa derece yükselmese de kart gelir (#SERIDIRENC).` : ''}${settings.get().setupCards !== false ? '\n\n⭐ Kurulum (#KURULUM): pompa tepe adayında v3 puanı S ≥ 4/5 (1dk RSI ≥85 · 15dk BB %B>1 · 5dk Stoch aşağı · 3dk hacim ≥3 kat · short likidasyon) ve pompa ≥ %5 ise, pompadaki ilk aday için sesli kart; aynı mumda kart varsa ona ⭐ eklenir. Kapatmak: <code>/ayar setupCards false</code>' : ''}${settings.get().moveAlertPct > 0 ? `\n\n⚡ İzlenen coinde 1 dakikada ≥ %${settings.get().moveAlertPct} fiyat değişimi: RSI şartı sağlanıyorsa RSI kartına eklenir; bugünkü ▲/▼ sayısı 📋 Detay'da.` : ''}`.trim();

  /** /ayar liste: tüm anahtarlar (menüdekiler + gizli), kısa ad ve güncel değer; 4000 karakteri aşmaz */
  function settingsList() {
    const v = settings.get();
    const inMenu = new Set(SECTIONS.flatMap(x => x.keys));
    const groups = [...SECTIONS.map(x => ({ title: x.title, keys: x.keys })), { title: '🔧 Menüde olmayan (yalnız /ayar ile)', keys: defs.filter(d => !inMenu.has(d.key)).map(d => d.key) }];
    const build = full => groups.map(g => `<b>${g.title}</b>\n${g.keys.map(k => `<code>${esc(k)}</code> ${full ? `${esc(DEF[k].short)}: ` : ''}<b>${esc(val(DEF[k], v[k]))}</b>`).join(full ? '\n' : ' · ')}`).join('\n\n');
    const head = '⚙️ <b>Tüm ayarlar</b> — değiştirmek: <code>/ayar anahtar değer</code>\n\n';
    let body = build(true);
    if (head.length + body.length > 3900) body = build(false);
    return (head + body).slice(0, 3990);
  }

  const commands = {
    help, yardim: help, start: help,

    ayarlar: () => menu(),

    ayar: async (args, msg) => {
      const [k, ...rest] = args.split(/\s+/).filter(Boolean);
      const openKey = k && [...OPEN_KEYS].find(x => x.toLowerCase() === k.toLowerCase());
      if (!(openKey && rest.length) && !(await telegram.isAdmin(msg.from?.id))) return 'Bu komut için grup yöneticisi olmalısın.';
      if (!k || ['liste', 'list'].includes(k.toLowerCase())) return settingsList();
      if (['sifirla', 'sıfırla', 'reset'].includes(k.toLowerCase())) { const n = settings.reset(); return `↩️ Tüm ayarlar varsayılana döndü (${n} ayar değişti).`; }
      const d = defs.find(x => x.key.toLowerCase() === k.toLowerCase());
      if (!d) return `Bilinmeyen ayar: <code>${esc(k)}</code>. Liste: ${defs.map(x => x.key).join(', ')}`;
      const r = settings.set(d.key, rest.join(' '));
      return r.ok ? `✅ ${esc(d.label)} = <b>${r.value}</b>` : `❌ ${esc(r.error)}`;
    },

    coin: (args) => {
      const sym = normSym(args);
      if (!sym) return 'Kullanım: /coin ETH';
      const sr = getSeries(sym);
      if (!sr) {
        const v = vol24 ? vol24(sym) : undefined;
        const tf = Boolean(isTradfi && isTradfi(sym));
        const key = tf ? 'tradfiMinVolumeM' : 'minVolumeM';
        const min = settings.get()[key];
        if (Number.isFinite(v)) return `${esc(sym)} izlenmiyor: 24s hacim ${(v / 1e6).toFixed(1)} M $ < ${key} ${min} M $.`;
        return `${esc(sym)} izlenmiyor (hacim filtresi dışında ya da yok).`;
      }
      if (!sr.ready()) return `${esc(sym)} için veri henüz hazır değil.`;
      const s = settings.get();
      const snap = evaluate(sr, s, ctx(), true);
      const card = {
        id: `${sym}-${snap.t}-coin`, symbol: sym, seq: '–', t: snap.t, price: snap.price, snap,
        news: [`Anlık durum (kart değil) · şart: ${snap.ok ? 'sağlanıyor ✅' : `sağlanmıyor (${snap.fails.join(', ')})`}`],
        tags: [`#${sym}`], followed: settings.isFollowed(sym),
      };
      try { card.rsi1d = ta.rsiLast(sr.col('1d', 'c', true), s.rsiPeriod); } catch { card.rsi1d = null; }   // ⚠️ aşırı alım satırı (yalnız /coin)
      const out = formatCard(card, s, { now: Date.now() });
      details?.set(card.id, out.details);
      const photo = chartFor ? chartFor(sym, snap.level, snap.levels || []) : null;
      // İkinci mesaj: kart şartları özeti (yalnız okur; kart/derece mantığı değişmez)
      let more;
      try {
        const now = Date.now();
        const mu = settings.mutedList(now).find(([k]) => k === sym);
        let lastCard = null;
        const lg = tracker.log(sym);
        if (lg.length) lastCard = lg[lg.length - 1];
        else { try { const r = store?.cardsBy?.({ symbol: sym, kind: 'card', limit: 1 })?.[0]; if (r) lastCard = { t: r.t, seq: r.seq ?? r.no }; } catch { /* kayıt okunamadı */ } }
        more = [coinDiag({
          sym, sr, snap, s, tracker, now, muted: Boolean(mu), mutedUntil: mu ? mu[1] : null, followed: settings.isFollowed(sym), lastCard,
          topics: { kart: settings.topic('kart'), kart3: settings.topic('kart3') }, vol24: vol24 ? vol24(sym) : null,
        })];
      } catch (err) { console.error(`[COIN] kart şartları özeti hazırlanamadı: ${err?.message || err}`); }
      const res = photo ? { ...out, photo } : out;
      return more ? { ...res, more } : res;
    },

    sustur: async (args, msg) => {
      const [x, m] = args.split(/\s+/);
      if (!x) {
        const l = settings.mutedList();
        if (!l.length) return 'Susturulan coin yok. Susturmak için: /sustur ETH [dk] · açmak: /sustur ETH 0';
        return '🔕 <b>Susturulanlar</b>\n' + l.map(([s, u]) => `${esc(s)} — ${Math.ceil((u - Date.now()) / 60000)} dk kaldı`).join('\n');
      }
      if (!(await telegram.isAdmin(msg.from?.id))) return 'Bu komut için grup yöneticisi olmalısın.';
      const sym = normSym(x);
      if (!sym) return 'Kullanım: /sustur [ETH [dakika]] · /sustur ETH 0 = susturmayı aç';
      if (m !== undefined && /^0+$/.test(m)) {
        settings.unmute(sym);
        return `🔔 ${esc(sym)} susturması kaldırıldı.`;
      }
      const min = Math.max(1, Math.min(7 * 1440, Number(m) || 60));
      settings.mute(sym, min * 60_000);
      return `🔕 ${esc(sym)} ${min} dk susturuldu.`;
    },

    ac: adminOnly((args) => {
      const sym = normSym(args);
      if (!sym) return 'Kullanım: /ac ETH';
      settings.unmute(sym);
      return `🔔 ${esc(sym)} susturması kaldırıldı.`;
    }),

    sessiz: () => commands.sustur('', {}),

    takip: async (args, msg) => {
      const sym = normSym(args);
      if (!sym) {
        const l = settings.followList();
        return l.length ? '⭐ <b>Takip</b>\n' + l.map(esc).join('\n') : 'Takip listesi boş. Eklemek için: /takip ETH';
      }
      if (!(await telegram.isAdmin(msg.from?.id))) return 'Bu komut için grup yöneticisi olmalısın.';
      return settings.toggleFollow(sym) ? `⭐ ${esc(sym)} takibe alındı.` : `☆ ${esc(sym)} takipten çıkarıldı.`;
    },

    akis: (args) => {
      const f = typeof flow === 'function' ? flow() : flow;
      if (!f || !f.enabled()) return 'Akış takibi kapalı ya da henüz başlamadı.';
      const x = String(args || '').trim();
      if (!x) return changesText(f.changes({ since: Date.now() - 24 * HOUR, limit: 30 }), 24);
      const sym = normSym(x);
      if (!sym) return 'Kullanım: /akis ETH';
      const sm = f.summary(sym);
      if (!Object.values(sm).some(v => v.spot || v.futures)) return `${esc(sym)} için akış verisi yok (izlenmiyor ya da henüz yüklenmedi).`;
      return flowText(esc(sym), sm, f.changes({ symbol: sym, limit: 8 }), settings.get(), f.hasSpot(sym));
    },

    gecmis: (args) => {
      if (!store || !store.enabled()) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const [x, nArg] = args.split(/\s+/);
      const sym = normSym(x);
      if (!sym) return 'Kullanım: /gecmis ETH [adet]';
      const n = Math.max(1, Math.min(30, Number(nArg) || 10));
      const rows = store.recent(sym, n).map(rowToStat);
      if (!rows.length) return `${esc(sym)} için kayıtlı kart yok.`;
      const lines = rows.map(r => {
        const dips = [5, 15, 30, 60].filter(x => r.fwd[x]).map(x => `${x}dk ${pct(r.fwd[x].low, 1)}`);
        const w = r.fwd[60] ? `dip ${dips.join(' · ')} · 60dk tepe ${pct(r.fwd[60].high, 1)} · sonra ${pct(r.fwd[60].close, 1)}`
          : dips.length ? `dip ${dips.join(' · ')} · 60dk bekleniyor` : r.partial ? '60dk: eksik (yeniden başlatma)' : 'bekleniyor';
        if (r.kind === 'tepe') return r.conds ? `${dayTime(r.t)} 🔻 Tepe kurulumu ${r.score ?? r.seq ?? '—'}/3${r.trendDown ? ' ⭐' : ''} → ${w}` : `${dayTime(r.t)} 🔻 Tepe reddi ${r.score ?? r.seq ?? '—'}/4 → ${w}`;
        if (r.kind === 'move') return `${dayTime(r.t)} ⚡${circles(r.grade || 1, r.movePct > 0 ? 'green' : 'red')} ${pct(r.movePct)} → ${w}`;
        const cls = [`RSI ${r.hits}/3`, r.level?.zone === 'dip' ? 'dirençte' : r.level ? 'yaklaşıyor' : null, r.burst ? `${r.burst.dir === 'sell' ? '▼' : r.burst.dir === 'buy' ? '▲' : '◆'}patlama` : null, r.inSeries ? 'seri içi' : null].filter(Boolean).join(' · ');
        return `${dayTime(r.t)} ${r.grade != null ? circles(r.grade) + ' ' : ''}#${r.seq} ${cls} → ${w}`;
      });
      return `🗂 <b>${esc(sym)}</b> — son ${rows.length} kayıt (karttaki fiyata göre: 5/15/30/60 dk içindeki en düşük · 60 dk en yüksek · 60. dk)\n${lines.join('\n')}`;
    },

    istatistik: (args) => {
      if (!store || !store.enabled()) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const days = Math.max(1, Math.min(90, Number(args) || 7));
      const rows = store.since(Date.now() - days * 86_400_000).map(rowToStat);
      const cards = rows.filter(r => r.kind === 'card'), moves = rows.filter(r => r.kind === 'move');
      if (!rows.length) return `Son ${days} günde kayıt yok.`;
      const cls = classTable(cards).filter(r => r.n > 0).map(r =>
        `${esc(r.name.trim())}: <b>${nLabel(r)}</b> · dip 5/15/30/60 ${[r.low5, r.low15, r.low30, r.low60].map(v => pct(v, 1)).join(' / ')} · tepe60 ${pct(r.high60, 1)} · son60 ${pct(r.close60, 1)}`);
      const mv = [['▲ yükseliş', moves.filter(m => m.movePct > 0)], ['▼ düşüş', moves.filter(m => m.movePct < 0)]].map(([k, a]) => {
        const f = a.filter(m => m.fwd[60]);
        return `${k}: <b>${a.length}</b> · 60dk sonra medyan ${pct(median(f.map(m => m.fwd[60].close)))} (en düşük ${pct(median(f.map(m => m.fwd[60].low)))} / en yüksek ${pct(median(f.map(m => m.fwd[60].high)))})`;
      });
      const pending = cards.filter(c => !c.fwd[60]).length;
      return `📊 <b>Son ${days} gün</b> · ${cards.length} kart
<i>Karttan sonra fiyat, kart anındaki fiyata göre (medyan): dip = 5 / 15 / 30 / 60 dk içindeki en düşük, tepe60 = 60 dk en yüksek, son60 = 60. dk. 5 ve 30 dk yeni kayıtlarda. Kazanç/kayıp değildir.${pending ? ` 60 dk'sı dolmamış ${pending} kart hariç.` : ''}</i>

<b>Kart sınıfları</b>
${cls.join('\n') || '—'}${moves.length ? `

<b>⚡ Eski 1 dk hareket uyarıları</b> (artık ayrı kart yok)
${mv.join('\n')}` : ''}`.slice(0, 4000);
    },

    seviye: (args) => {
      if (!store || !store.enabled() || !store.touchesSince) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const parts = args.split(/\s+/).filter(Boolean);
      const dIdx = parts.findIndex(x => /^\d+$/.test(x));
      const days = Math.max(1, Math.min(60, dIdx >= 0 ? Number(parts.splice(dIdx, 1)[0]) : 7));
      const rows = store.touchesSince(Date.now() - days * 86_400_000);
      return touchText(rows, { title: `son ${days} gün · ${rows.length} temas`, filter: parts.join(' '), s: settings.get() });
    },

    kacan: (args) => heavy(async () => {
      if (!store || !store.enabled() || !store.forEachEvent) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const days = Math.max(1, Math.min(60, Number(String(args).trim()) || 7));
      const since = Date.now() - days * 86_400_000;
      const counts = store.eventCounts({ since });
      const rows = [];                                   // yalnız "düştü"ler, rapor alanlarıyla (bellek)
      await store.forEachEvent({ since, outcome: 'düştü' }, r => { rows.push(slimDrop(r)); });
      rows.sort((a, b) => a.t - b.t);
      return dropText(rows, { title: `son ${days} gün · ${rows.length} düşüş`, s: settings.get(), E: { ...require('./eventLog').DEFAULTS, ...(cfgAll.events || {}) }, counts });
    }),

    teyit: (args) => heavy(async () => {
      if (!store || !store.enabled() || !store.forEachEvent) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const days = Math.max(1, Math.min(60, Number(String(args).trim()) || 7));
      const E = { ...require('./eventLog').DEFAULTS, ...(cfgAll.events || {}) };
      const acc = createTeyitAcc(); acc.setDropPct(E.dropPct);
      await store.forEachEvent({ since: Date.now() - days * 86_400_000 }, r => acc.add(r));   // satırlar tutulmaz, yalnız sayaçlar
      return teyitText(acc, { title: `son ${days} gün · ${acc.n} tepe adayı`, E });
    }),

    // /tepe [gün] = /kacan · /tepe teyit [gün] = /teyit (eski komutlar gizli alias; aynı heavy() kilidi)
    tepe: (args, msg) => {
      const [first, ...rest] = String(args || '').trim().split(/\s+/);
      return first && first.toLowerCase() === 'teyit' ? commands.teyit(rest.join(' '), msg) : commands.kacan(args, msg);
    },

    disaaktar: adminOnly((args, msg) => heavy(async () => {
      if (!store || !store.enabled()) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const days = Math.max(1, Math.min(90, Number(String(args).trim()) || 30));
      const uid = msg.from?.id;
      const { files, counts, cleanup } = await (buildExportsFn ? buildExportsFn(days, Date.now(), { base: `veri-son${days}gun` }) : buildExports(store, days, Date.now(), { base: `veri-son${days}gun`, flow: typeof flow === 'function' ? flow() : flow }));
      try {
      for (const [k, f] of files.entries()) {
        const ok = await telegram.sendDocumentPrivate(uid, f.name, f.buf, k === 0 ? `📤 son ${days} gün · tepeler ${counts.tepeler} · kartlar ${counts.kartlar} · temaslar ${counts.temaslar} · yollar ${counts.yollar ?? 0} · akış ${counts.akis ?? 0} satır (zip içinde CSV)` : null, f.type);
        if (!ok) {
          const bot = telegram.getBotUsername?.();
          return `❌ Özelden gönderemedim. Önce bota özelden bir kez /start yaz${bot ? `: https://t.me/${bot}` : ''} — sonra tekrar /disaaktar.`;
        }
      }
      } finally { cleanup?.(); }
      return `📤 ${files.length} zip özelden gönderildi (son ${days} gün): tepeler.csv ${counts.tepeler} · kartlar.csv ${counts.kartlar} · temaslar.csv ${counts.temaslar} · yollar.csv ${counts.yollar ?? 0} · akis.csv ${counts.akis ?? 0}`;
    })),

    haftalik: adminOnly((args, msg) => heavy(async () => {
      if (!store || !store.enabled()) return 'Kart geçmişi kapalı (veritabanı açılamadı).';
      const wOpts = { s: settings.get(), E: { ...require('./eventLog').DEFAULTS, ...(cfgAll.events || {}) } };
      const w = await (buildWeeklyFn ? buildWeeklyFn({ now: Date.now(), ...wOpts }) : buildWeekly(store, wOpts));
      try {
      for (const [k, f] of w.files.entries()) {
        const ok = await telegram.sendDocumentPrivate(msg.from?.id, f.name, f.buf, k === 0 ? `📦 Ön izleme · ${w.label} · ${w.counts.cards} kart · ${w.counts.peaks} tepe adayı (${w.counts.drops} düştü) · ${w.counts.touches} temas (silinmedi)` : null, f.type);
        if (!ok) { const bot = telegram.getBotUsername?.(); return `❌ Özelden gönderemedim. Önce bota özelden bir kez /start yaz${bot ? `: https://t.me/${bot}` : ''}.`; }
      }
      } finally { w.cleanup?.(); }
      return `📦 Haftalık ön izleme özelden gönderildi (${w.files.length} dosya). Asıl rapor Pazartesi 03:01'de gruba gider, ardından veritabanı temizlenir.`;
    })),

    konu: async (args, msg) => {
      const [a0, a1] = args.split(/\s+/).filter(Boolean).map(x => x.toLowerCase());
      const list = () => {
        const t = settings.topics();
        return '🧵 <b>Konu yönlendirme</b>\n' + Object.entries(TOPICS).map(([k, d]) => `• <b>${k}</b> — ${d}: ${t[k] ? `konu #${t[k]}` : '<i>genel akış</i>'}`).join('\n') +
          '\n\nBağlamak için ilgili konunun içinde yaz: <code>/konu kart</code> · kaldırmak: <code>/konu sil kart</code>';
      };
      if (!a0) return list();
      if (!(await telegram.isAdmin(msg.from?.id))) return 'Bu komut için grup yöneticisi olmalısın.';
      if (a0 === 'sil') {
        if (!TOPICS[a1]) return `Bilinmeyen konu adı. Seçenekler: ${Object.keys(TOPICS).join(', ')}`;
        settings.clearTopic(a1);
        return `🧵 <b>${a1}</b> artık genel akışa gidiyor.`;
      }
      if (!TOPICS[a0]) return `Bilinmeyen konu adı. Seçenekler: ${Object.keys(TOPICS).join(', ')}`;
      if (!msg.is_topic_message || !msg.message_thread_id) {
        return 'Bu komutu bağlamak istediğin <b>konunun içinde</b> yaz (grup konulu olmalı: Grup ayarları → Konular).';
      }
      settings.setTopic(a0, msg.message_thread_id);
      console.log(`[AYAR] konu ${a0} → #${msg.message_thread_id} (kullanıcı ${msg.from?.id})`);
      return `🧵 <b>${a0}</b> (${TOPICS[a0]}) bu konuya bağlandı.`;
    },

    durum: () => status(),

    adminyenile: async (args, msg) => {
      const userId = String(msg.from?.id || '');
      try {
        const ids = await (telegram.refreshGroupAdminIds ? telegram.refreshGroupAdminIds() : telegram.getGroupAdminIds());
        const currentIds = ids.map(String);
        if (!currentIds.includes(userId)) return '⛔ Güncel Telegram yönetici listesinde görünmüyorsun. TELEGRAM_CHAT_ID değerini ve grup yöneticiliğini kontrol et.';
        return `✅ Telegram yönetici listesi canlı olarak yenilendi. Güncel yönetici sayısı: <b>${currentIds.length}</b>. Bu kontrol için TELEGRAM_ADMIN_IDS gerekmez.`;
      } catch (err) {
        console.error('[ADMIN-YENILE] Telegram yönetici listesi alınamadı:', err.message);
        return '❌ Telegram yönetici listesi alınamadı. TELEGRAM_CHAT_ID değerini, botun doğru grupta olduğunu ve gruptaki yönetici erişimini kontrol et.';
      }
    },

    panel: async (args, msg) => {
      try {
        const admins = await telegram.getGroupAdminIds();
        if (!admins.map(String).includes(String(msg.from?.id || ''))) return 'Bu komut için yapılandırılmış Telegram grubunun yöneticisi olmalısın.';
      } catch (err) {
        console.error('[PANEL] Canlı Telegram yöneticileri doğrulanamadı:', err.message);
        return '❌ Telegram yöneticileri doğrulanamadı. /adminyenile komutunu dene ve TELEGRAM_CHAT_ID ile botun grup erişimini kontrol et.';
      }
      const { getWebPanelUrl, notifyWebPanelToAdmins } = require('./webUrl');
      const url = getWebPanelUrl();
      const sub = String(args || '').trim().toLowerCase();
      if (['bildir', 'gonder', 'duyur', 'admin'].includes(sub)) {
        const sender = msg?.from?.username ? `@${msg.from.username}` : (msg?.from?.id || 'Yönetici');
        notifyWebPanelToAdmins(telegram, {
          note: 'Yönetici Talebiyle Gönderildi',
          triggeredBy: sender,
          broadcastToGroup: true
        }).catch(err => console.warn('[PANEL-BILDIR]', err.message));
        return '📢 Panel bildirimi, yönetici talebinle gruba ve yöneticilere özel mesajla gönderiliyor.';
      }
      const text = `⚡ <b>Scalp Terminal & Web Paneli</b>\n\n` +
        `🌐 <b>Canlı Web Paneli:</b> <a href="${url}">${url}</a>\n\n` +
        `• Canlı Sinyal Akışı & Kartlar\n` +
        `• Bot Merkezi (Multi-Bot Hub)\n` +
        `• Hata & Sistem Teşhis Günlüğü\n` +
        `• Anlık Motor Ayarları & Testler\n\n` +
        `<i>Bu bağlantı yalnızca sana özel mesajla gönderilir. Gruba açıkça duyurmak için /panel gonder yaz.</i>`;
      const keyboard = [
        [{ text: '🌐 Web Panelini Aç', url }],
        [{ text: '📲 Linki Gruba & Adminlere İlet', callback_data: 'cmd:panelyay' }]
      ];
      const sent = await telegram.sendPrivate(msg.from.id, text, keyboard);
      if (!sent) return 'Panel bağlantısını özelden gönderemedim. Önce bota özelden /start yazıp tekrar dene.';
      return '🌐 Panel bağlantısını Telegram özel mesajına gönderdim.';
    },

    panelligonder: async (args, msg) => commands.panel('gonder', msg),
    panelbildir: async (args, msg) => commands.panel('gonder', msg),
    web: (args, msg) => commands.panel(args, msg),

    benkimim: (args, msg) => {
      const userId = msg.from?.id;
      const chatId = msg.chat?.id;
      const senderChatId = msg.sender_chat?.id;
      return [
        `👤 Kullanıcı ID: <code>${userId ?? 'Telegram bu mesajda kullanıcı ID\'sini paylaşmıyor'}</code>`,
        `💬 Sohbet/Kanal ID: <code>${chatId ?? '—'}</code>`,
        ...(senderChatId != null ? [`📣 Mesaj adına gönderilen kanal/sohbet ID: <code>${senderChatId}</code>`, 'ℹ️ Mesaj kanal veya anonim yönetici adına gönderildiği için gerçek kullanıcı ID\'si Telegram tarafından gizlenmiş olabilir.'] : []),
      ].join('\n');
    },
  };

  telegram.setCommands(commands);
  const MENU = [
    ['ayarlar', 'Ayar menüsü (bölümler → ayar → −/+)'],
    ['panel', '🌐 Canlı Web Paneli bağlantısı ve durum'],
    ['coin', 'Coinin anlık durumu + kart şartları (neden kart yok) · örn. /coin ETH'],
    ['yardim', 'Komutlar ve derece dairelerinin anlamı'],
    ['durum', 'Bot durumu: izlenen coin, bağlantı, kart sayısı'],
    ['gecmis', 'Coinin son kartları ve sonrasında fiyat · örn. /gecmis ETH'],
    ['akis', 'Spot/futures alım-satım akışı ve Toplanıyor/Dağıtım etiketi · örn. /akis ETH'],
    ['istatistik', 'Kart sınıfları ve kart sonrası fiyat · örn. /istatistik 7'],
    ['seviye', 'Seviye tepkisi: temastan sonra çekilme / EMA21 / kırılım · örn. /seviye 7 fib'],
    ['tepe', 'Düşüş defteri (pompa tepesi) · /tepe 7 · teyit adayları: /tepe teyit 7'],
    ['disaaktar', '(yönetici) İstatistik verisi CSV olarak özelden · örn. /disaaktar 30'],
    ['haftalik', '(yönetici) Haftalık dosyanın ön izlemesi özelden (silmez)'],
    ['takip', 'Takip listesi / ekle-çıkar (kartları hep sesli) · örn. /takip ETH'],
    ['sustur', 'Susturulanlar · coini sustur: /sustur ETH 30 · aç: /sustur ETH 0'],
    ['ayar', 'Tek ayarı yazarak değiştir · örn. /ayar rsiMin 90'],
    ['konu', 'Konulu grupta yönlendirme · konunun içinde /konu kart'],
    ['benkimim', 'Telegram kullanıcı ID\'n (TELEGRAM_ADMIN_IDS için)'],
    ['adminyenile', '(yönetici) Telegram yönetici listesini canlı yenile'],
  ].filter(([c]) => commands[c]).map(([command, description]) => ({ command, description }));
  if (telegram.publishCommands) telegram.publishCommands(MENU).catch(() => {});
  telegram.onCallback(onCallback);
  return { menu, onCallback, commands, normSym };
}

module.exports = { installInfoTelegram, createHeavyLock, HEAVY_REJECTED, normSym, px };
