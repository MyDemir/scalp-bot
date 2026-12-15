'use strict';

/**
 * /coin ikinci mesajı: "kart şartları" özeti. Saf fonksiyon, yan etkisiz (tracker.news yalnız aktif seride çağrılır;
 * aktif değilse çağrılmaz, çünkü news() yeni kayıt açar). Kart / derece kuralı BURADA hesaplanmaz: infoEngine'in
 * gradeConds / gradeOf / rsiGrade fonksiyonları ve snap alanları okunur.
 */

const ta = require('./ta');
const { esc, hhmm, dayTime, px } = require('./infoCard');
const { gradeConds, gradeOf, rsiGrade, circles, movePct, seriesLevelCheck, RSI_TFS } = require('./infoEngine');

const MIN = 60_000;
const MAX_LEN = 3900;

const f1 = v => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(1));
const f2 = v => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(2));
const mark = ok => (ok ? '✅' : '❌');

function agoText(ms) {
  const m = Math.max(0, Math.round(ms / MIN));
  if (m < 60) return `${m} dk önce`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} sa ${r} dk önce` : `${h} sa önce`;
}

/** now'dan sonraki ilk 3m/5m/15m kapanışları (saat damgası) */
function nextCloses(now) {
  return RSI_TFS.map(tf => {
    const ms = parseInt(tf, 10) * MIN;
    return { tf, t: (Math.floor(now / ms) + 1) * ms };
  }).sort((a, b) => a.t - b.t);
}

function coinDiag({ sym, sr, snap, s, tracker, now = Date.now(), muted = false, mutedUntil = null, followed = false, lastCard = null, topics = {}, vol24 = null } = {}) {
  const rsiMin = s.rsiMin, minTFs = s.minTFs;
  const maxGrade = tracker ? tracker.maxGrade(sym) : 0;
  const active = tracker ? tracker.active(sym) : false;
  const closes = nextCloses(now);
  const closesTxt = closes.map(c => `${c.tf} ${hhmm(c.t)}`).join(' · ');
  const nextTxt = closes.slice(0, 3).map(c => hhmm(c.t)).join(' / ');

  // ── a) Kart şartları ──
  const A = [];
  const rsiTxt = RSI_TFS.map(tf => `${tf} ${f1(snap.rsi?.[tf]?.v)}${snap.rsi?.[tf]?.live ? ' (canlı)' : ''}`).join(' · ');
  A.push(`${mark(snap.rsiOk)} RSI: ${rsiTxt} — ${snap.hits}/3 ≥ ${rsiMin}, gereken ${minTFs}`);

  if (!s.levelRequired) {
    A.push(`➖ Direnç: zorunlu değil${snap.level ? ` (${esc(snap.level.name)} ${f2(snap.level.dist)}%)` : ''}`);
  } else if (snap.level) {
    A.push(`✅ Direnç: ${esc(snap.level.name)} · uzaklık ${f2(snap.level.dist)}% (izin −${s.levelMaxPct}% … +${s.dipAbovePct}%)`);
  } else if (snap.discovery) {
    A.push(`✅ Direnç: yakında direnç yok, fiyat keşfi (${esc(snap.discovery.broken?.name)} kırıldı) kabul`);
  } else {
    const up = (snap.levels || []).filter(L => L.dist < -s.levelMaxPct).sort((a, b) => b.dist - a.dist)[0];
    A.push(`❌ Direnç: yakında direnç yok (izin −${s.levelMaxPct}% … +${s.dipAbovePct}%)${up ? ` · en yakın üstteki: ${esc(up.name)} ${f2(up.dist)}%` : ''}`);
  }
  if (s.levelRequired && snap.level && snap.discovery) A.push(`➖ Fiyat keşfi: ${esc(snap.discovery.broken?.name)} kırıldı`);

  if (s.sepRequired) {
    const a3 = snap.sepPct?.['3m'], a5 = snap.sepPct?.['5m'];
    A.push(`${mark(snap.sepOk)} Ayrışma (EMA21 uzaklığı): 3m ${f2(a3)}% · 5m ${f2(a5)}% ≥ ${s.sepPct2 ?? 3}%`);
  }
  if (s.confRequired) {
    const h1 = snap.conf?.h1, h4 = snap.conf?.h4;
    A.push(`${mark((snap.conf?.score ?? 0) >= 1)} Destek (1s/4s RSI ≥ ${s.confRsi}, en az biri): 1s ${f1(h1)} · 4s ${f1(h4)}`);
  }
  if (s.macdRequired) {
    const w = Boolean(snap.macd?.['5m']?.weakening);
    A.push(`${mark(w)} MACD 5m zayıflıyor: ${w ? 'evet' : 'hayır'}`);
  }
  A.push(`${mark(snap.ok)} Sonuç: kart şartları ${snap.ok ? 'sağlanıyor' : `sağlanmıyor (${(snap.fails || []).join(', ')})`}`);

  // ── b) Kart neden gelmeyebilir ──
  const B = [];
  const blockers = [];   // ilk engelleyen özet için, sırayla
  const note = (ok, txt, block) => { B.push(`${mark(ok)} ${txt}`); if (!ok && block) blockers.push(block); };

  note(!muted, muted ? `Susturma: açık${mutedUntil ? ` · ${hhmm(mutedUntil)} TSİ'ye kadar` : ''}` : 'Susturma: yok', muted ? `${esc(sym)} susturulmuş${mutedUntil ? ` (${hhmm(mutedUntil)} TSİ'ye kadar)` : ''}` : null);

  B.push(`🕒 Tetik: değerlendirme 3m/5m/15m kapanışında, hacimli 1m mumda, sahte kırılımda (5m) ya da 1 dk ≥ %${s.moveAlertPct} hareketle yapılır. Sonraki kapanışlar (TSİ): ${closesTxt}`);

  let rsi15c = null, rsi15cLive = null;
  try { rsi15cLive = ta.rsiLast(sr.col('15m', 'c', true), s.rsiPeriod); rsi15c = ta.rsiLast(sr.col('15m', 'c', false), s.rsiPeriod); } catch { /* seri yok */ }

  let move1 = null;
  try {
    const d = sr.d['1m'], i = d.c.length - 1;
    if (i >= 1) move1 = movePct(d.c[i - 1], d.t[i - 1], { t: d.t[i], o: d.o[i], c: d.c[i] });
  } catch { /* yok */ }

  let moveBypass = null;   // şart tutmasa da step() `move && snap.rsiOk` iken ⚡ kartı çıkarır
  if (!snap.ok) {
    const failTxt = `şart: ${(snap.fails || []).map(f => (f === 'rsi' ? `RSI (${snap.hits}/3 &lt; ${minTFs})` : f)).join(', ')}`;
    const moveOk0 = Boolean(s.moveAlertPct > 0 && snap.rsiOk && move1 != null && Math.abs(move1) >= s.moveAlertPct);
    if (moveOk0) moveBypass = failTxt; else blockers.push(failTxt);
    const seriesBurstOk = Boolean(s.seriesBursts && active && (rsi15cLive ?? 0) >= (s.seriesMinRsi15m ?? 85));
    B.push(`${mark(seriesBurstOk)} Seri patlaması yolu: seriesBursts ${s.seriesBursts ? 'açık' : 'kapalı'} · seri ${active ? 'aktif' : 'yok'} · 15m RSI ${f1(rsi15cLive)} ≥ ${s.seriesMinRsi15m ?? 85} (hacimli 1m mum gerekir)`);
    const moveOk = Boolean(s.moveAlertPct > 0 && snap.rsiOk && move1 != null && Math.abs(move1) >= s.moveAlertPct);
    B.push(`${mark(moveOk)} ⚡ hareket yolu: RSI şartı ${snap.rsiOk ? 'tamam' : 'yok'} · son 1 dk ${move1 == null ? '—' : (move1 > 0 ? '+' : '') + f2(move1)}% (gereken ≥ %${s.moveAlertPct})`);
    B.push(`${mark(Boolean(s.sfpCards !== false && snap.rsiOk))} Sahte kırılım (SFP) yolu: sfpCards ${s.sfpCards !== false ? 'açık' : 'kapalı'} · RSI şartı ${snap.rsiOk ? 'tamam' : 'yok'}`);
  }

  if (active && maxGrade > 0) {
    const gradePass = snap.grade > maxGrade;
    const sl = seriesLevelCheck(tracker, sym, snap, s);
    const pass = gradePass || sl.ok;
    B.push(`${mark(pass)} Seri kuralı: seri içinde yeni kart yalnız derece serideki en yüksek (${maxGrade}) geçilirse (hacimli mum/SFP/⚡ hariç) · şimdiki derece ${snap.grade}`);
    if (!gradePass) {
      B.push(sl.on
        ? `${mark(sl.ok)} seri direnç istisnası: dirençte ${mark(sl.dip)} · yeni seviye ${mark(sl.fresh)} · son karttan ${sl.pct == null ? '—' : (sl.pct >= 0 ? '+' : '') + f2(sl.pct) + '%'} ≥ %${sl.minPct}`
        : 'ℹ️ seri direnç istisnası: kapalı (seriesLevelUpPct 0)');
    }
    if (!pass && snap.ok) blockers.push(`seri sürüyor, derece ${snap.grade} ≤ serideki en yüksek (${maxGrade})`);
  } else {
    B.push(`✅ Seri kuralı: seri ${active ? 'aktif ama en yüksek derece 0' : 'yok'} (ilk kart)`);
  }

  B.push(`ℹ️ Seri sıfırlanması: kapanmış 15m RSI ${f1(rsi15c)} · ${s.resetRsi} altına inince kart no. ve seri sıfırlanır (${rsi15c != null && rsi15c < s.resetRsi ? 'şu an altında: sonraki 15m kapanışında seri sıfırlanır' : 'şu an üstünde'})`);

  if (active && tracker) {
    let news = [];
    try { news = tracker.news(sym, snap, { tfs: ['3m'], burst: null, inSeries: false, sfp: null, move: null }, s); } catch { news = []; }
    const has = news.length > 0;
    B.push(`${mark(has)} Yeni bilgi: ${has ? esc(news.slice(0, 3).join(' · ')) : 'önceki karttan bu yana yeni bilgi yok → kart gitmez'}`);
    if (!has && snap.ok) blockers.push('önceki karttan bu yana yeni bilgi yok');
  } else {
    B.push('✅ Yeni bilgi: seri yok → ilk kart sayılır');
  }

  const silent = !(s.cardSound !== false || snap.grade >= 3 || followed);
  const wantsK3 = snap.grade >= 3 && topics.kart3;
  B.push(`${silent ? '🔕' : '🔔'} Ses: kart ${silent ? 'sessiz' : 'sesli'} (cardSound ${s.cardSound !== false ? 'açık' : 'kapalı'}${followed ? ' · takipte' : ''}) · konu: ${wantsK3 ? 'kart3' : topics.kart ? 'kart' : 'konu ayarlı değil (genel)'}`);

  // ── c) Derece v5 (bölge + tetik); v4'ün 10 şartı altta kayıt olarak ──
  const C = [];
  const c = gradeConds(snap, s);
  const rS = s.gradeRsiShort ?? 90, eMin = s.gradeEmaMin ?? 6, eMax = s.gradeEmaMax ?? 10, vS = s.gradeVwapSigma ?? 1.5;
  const h1 = snap.conf?.h1, h4 = snap.conf?.h4;
  const rv = tf => f1(snap.rsi?.[tf]?.v);
  const ev = tf => f2(snap.sepPct?.[tf]);
  const atrOn = (s.gradeAtr5Pct ?? 1.2) > 0, r3On = (s.gradeRsi3m ?? 90) > 0;
  const rows = [
    [c.sep, `EMA21 ayrışma 3m ${ev('3m')}% · 5m ${ev('5m')}% ≥ ${s.sepPct2 ?? 3}%`],
    [c.h1, `1s RSI ${f1(h1)} (${s.gradeRsi1h ?? 80} ≤ x &lt; ${s.gradeRsi1hMax ?? 88})`],
    [c.r15, `15m RSI ${rv('15m')} ≥ ${s.gradeRsi15m ?? 85}`],
    [c.atr, atrOn ? `5m ATR ${f2(snap.atr5Pct)}% ≥ ${s.gradeAtr5Pct ?? 1.2}%` : '5m ATR şartı kapalı'],
    [c.macd, (s.gradeMacd5m ?? true) !== false ? `5m MACD zayıflıyor: ${snap.macd?.['5m']?.weakening ? 'evet' : 'hayır'}` : '5m MACD şartı kapalı'],
    [c.stoch, (s.gradeStoch5m ?? true) !== false ? `5m Stoch RSI aşağı kesişim: ${snap.stoch?.cross === 'down' ? 'evet' : 'hayır'}` : '5m Stoch şartı kapalı'],
    [c.rsi3hi, r3On ? `3m RSI ${rv('3m')} ≥ ${s.gradeRsi3m ?? 90}` : '3m RSI şartı kapalı'],
    [c.rsiShort, `3/5/15m RSI ${rv('3m')}/${rv('5m')}/${rv('15m')} ≥ ${rS}`],
    [c.emaBand, `3/5/15m EMA21 uzaklığı ${ev('3m')}/${ev('5m')}/${ev('15m')}% (${eMin}–${eMax}%)`],
    [c.vwap, `Günlük VWAP σ ${f2(snap.vwap?.pos)} ≥ ${vS}`],
  ];
  const zE = s.gradeZoneEma ?? 5, zEH = s.gradeZoneEmaHi ?? 8, zR = s.gradeZoneRsi1h ?? 80, zRH = s.gradeZoneRsi1hHi ?? 85;
  const m1 = snap.macd?.['1m'], m3 = snap.macd?.['3m'];
  C.push(`${mark(c.zone)} 5m EMA21 uzaklığı ${ev('5m')}% ≥ ${zE}%`);
  C.push(`${mark(c.zoneHi)} 5m EMA21 uzaklığı ${ev('5m')}% ≥ ${zEH}% (4 daire)`);
  C.push(`${mark(c.h1Zone)} 1s RSI ${f1(h1)} ≥ ${zR}`);
  C.push(`${mark(c.h1ZoneHi)} 1s RSI ${f1(h1)} ≥ ${zRH} (4 daire)`);
  C.push(`${mark(c.macdTurn)} MACD zayıflıyor: 1m ${m1 ? (m1.weakening ? 'evet' : 'hayır') : '—'} · 3m ${m3 ? (m3.weakening ? 'evet' : 'hayır') : '—'}`);
  const calc = gradeOf(snap, s), cardG = rsiGrade(snap, s);
  C.push(`→ ${calc} daire (4: EMA ≥ ${zEH}% + 1s RSI ≥ ${zRH} + MACD zayıflıyor · 3: EMA ≥ ${zE}% + 1s RSI ≥ ${zR} · 2: EMA ≥ ${zE}% · 1: diğer; kaçak pompa kısıtlamaz)`);
  C.push('Kayıt (dereceye girmez), v4 şartları:');
  for (const [ok, txt] of rows) C.push(`${mark(ok)} ${txt}`);
  C.push(`v4 sayısı ${rows.filter(r => r[0]).length}/10`);
  C.push(`Hesaplanan derece: <b>${calc}</b> · kart derecesi: ${snap.hits >= minTFs ? `${circles(cardG)} ${cardG}` : '0 (RSI şartı tutmuyor)'}`);

  // ── d) Son kart ──
  let last;
  if (lastCard && lastCard.t != null) {
    const t = lastCard.t, age = now - t;
    last = `Son kart: #${esc(lastCard.seq ?? '–')} · ${age > 20 * 3_600_000 ? dayTime(t) : hhmm(t)} TSİ (${agoText(age)})`;
  } else last = 'Son kart: kayıtlı kart yok';
  if (active) last += ` · seri sürüyor, en yüksek derece ${maxGrade}`;

  // ── e) Özet ──
  let head;
  if (blockers.length) head = `Şu an: kart ÇIKMAZ — neden: ${blockers[0]}`;
  else if (moveBypass) head = `Şart tutmuyor (${moveBypass.replace(/^şart: /, '')}) ama son 1 dk ⚡ hareketi kart yolunu açıyor — bu mumda kart çıkabilir`;
  else head = `Şartlar sağlanıyor — sonraki 3m/5m/15m kapanışında (${nextTxt}) kart çıkabilir`;
  if (blockers.length > 1) head += `\n<i>Diğer engeller: ${blockers.slice(1).join(' · ')}</i>`;

  const price = snap.price != null ? ` · fiyat ${px(snap.price)}` : '';
  const vol = vol24 != null && Number.isFinite(vol24) ? ` · 24s hacim ${(vol24 / 1e6).toFixed(1)}M $` : '';
  const parts = [
    `🔎 <b>${esc(sym)} kart şartları</b>${price}${vol}`,
    head,
    `<b>Kart şartları</b>\n${A.join('\n')}`,
    `<b>Kart neden gelmeyebilir</b>\n${B.join('\n')}`,
    `<b>Derece v5</b>\n${C.join('\n')}`,
    last,
  ];
  // 3900 sınırı: bölüm bölüm; en son bölümlerden kısalt (etiketler satır içinde kapalı olduğundan satır kesmek güvenli)
  let out = parts.join('\n\n');
  if (out.length > MAX_LEN) {
    const lines = out.split('\n');
    while (lines.join('\n').length > MAX_LEN - 20 && lines.length > 8) lines.splice(lines.length - 3, 1);
    out = lines.join('\n') + '\n…';
  }
  return out;
}

module.exports = { coinDiag, nextCloses };
