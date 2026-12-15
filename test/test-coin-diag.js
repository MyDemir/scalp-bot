'use strict';
// /coin ikinci mesajı: kart şartları özeti (src/coinDiag.js) — saf fonksiyon, sentetik seri
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert');
const { Series } = require(`${REPO}/src/series`); const eng = require(`${REPO}/src/infoEngine`);
const cfg = require(`${REPO}/src/config`); const { coinDiag } = require(`${REPO}/src/coinDiag`);
const { gen, agg, MIN } = require('./gen');
const R = []; const ok = x => R.push('✅ ' + x);

function mkSeries(name, pumps) {
  const D = 1440, start = Date.UTC(2026, 0, 1), days = 42;
  const m1 = gen({ seed: 21, days, start, p0: 100, pumps });
  const T0 = start + (days * D - 60) * MIN;
  const S = new Series(name);
  for (const [tf, m] of Object.entries({ '1d': 1440, '4h': 240, '1h': 60, '15m': 15, '5m': 5, '3m': 3 })) S.seed(tf, agg(m1, m * MIN, T0));
  S.seed('1m', m1.filter(c => c.t < T0).slice(-240));
  return { S, now: T0 };
}
const pumped = mkSeries('PUMPUSDT', [{ at: 41 * 1440 - 300, len: 340, rate: 0.0011, vol: 3, dumpLen: 0 }]);
const flat = mkSeries('FLATUSDT', []);
const base = { ...cfg.info, levelRequired: false, sepRequired: false, confRequired: false, macdRequired: false };
// Telegram HTML parse_mode: '<' yalnız izinli etiket açar, '&' yalnız varlık başlatır
// (15.12.2026: "RSI (1/3 < 2)" → 400 "Unsupported start tag" ve mesaj atlandı)
const assertTgHtml = html => {
  const bad = html.match(/<(?!\/?(b|i|u|s|code|pre|a)[\s>])|&(?!(lt|gt|amp|quot|#\d+);)/g);
  assert(!bad, `kaçışlanmamış HTML karakteri: ${bad && bad.join(' ')}`);
};
const run = (x, s, extra = {}) => {
  const snap = eng.evaluate(x.S, s, {}, true);
  const tracker = extra.tracker || eng.createTracker();
  const html = coinDiag({ sym: x.S.symbol, sr: x.S, snap, s, now: x.now, topics: {}, ...extra, tracker });
  assertTgHtml(html);
  return { snap, html, tracker };
};

// (i) RSI şartı tutmayan coin
{
  const s = { ...base, rsiMin: 99, minTFs: 3 };
  const { snap, html } = run(flat, s);
  assert(!snap.rsiOk && !snap.ok);
  const head = html.split('\n')[2];
  assert(/kart ÇIKMAZ/.test(head) && /RSI/.test(head), head);
  assert(/❌ RSI:/.test(html) && /Hesaplanan derece/.test(html) && /0 \(RSI şartı tutmuyor\)/.test(html));
  ok('RSI şartı tutmayan coin: özet "kart ÇIKMAZ — neden: şart: RSI"; kart derecesi 0');
}

// (ii) şartlar tutuyor + seri aktif + derece ≤ maxGrade
const sOk = { ...base, rsiMin: 40, minTFs: 1 };
let okRes;
{
  const snap0 = eng.evaluate(pumped.S, sOk, {}, true);
  assert(snap0.ok, 'pompa serisinde şartlar tutmalı: ' + JSON.stringify(snap0.fails));
  const free = run(pumped, sOk);
  assert(/Şartlar sağlanıyor — sonraki 3m\/5m\/15m kapanışında/.test(free.html), 'seri yokken kart çıkabilir: ' + free.html.split('\n')[2]);
  const tracker = eng.createTracker();
  tracker.commit('PUMPUSDT', snap0, sOk);
  const mg = tracker.maxGrade('PUMPUSDT');
  assert(tracker.active('PUMPUSDT') && mg >= snap0.grade);
  okRes = run(pumped, sOk, { tracker, lastCard: { t: pumped.now - 7 * MIN, seq: 3 } });
  const head = okRes.html.split('\n')[2];
  assert(/kart ÇIKMAZ/.test(head) && /seri sürüyor/.test(head), head);
  assert(/❌ Seri kuralı/.test(okRes.html) && /Son kart: #3 · .* TSİ \(7 dk önce\) · seri sürüyor/.test(okRes.html), 'son kart satırı');
  ok(`Seri aktif ve derece ${snap0.grade} ≤ serideki en yüksek ${mg}: seri kuralı engel; son kart satırı`);
}

// (ii-b) seri direnç istisnası: yeni seviye + son karttan ≥ %2 → seri kuralı engel sayılmaz, istisna satırı
{
  const s = { ...sOk, dipBelowPct: 3 };
  const snap0 = eng.evaluate(pumped.S, s, {}, true);
  assert(snap0.ok && snap0.level?.zone === 'dip');
  const mk = (up, over = {}) => { const tr = eng.createTracker();
    tr.commit('PUMPUSDT', { ...snap0, grade: 4, price: snap0.price / (1 + up / 100), level: { ...snap0.level, name: 'Eski', value: snap0.level.value * 0.9 } }, s);
    return run(pumped, { ...s, ...over }, { tracker: tr }).html; };
  const yes = mk(2.5), no = mk(1.5);
  assert(/seri direnç istisnası: dirençte ✅ · yeni seviye ✅ · son karttan \+2\.50% ≥ %2/.test(yes), yes);
  assert(/✅ Seri kuralı/.test(yes) && !/seri sürüyor, derece/.test(yes), 'istisna sağlanınca engel değil');
  assert(/seri direnç istisnası: dirençte ✅ · yeni seviye ✅ · son karttan \+1\.50% ≥ %2/.test(no) && /❌ Seri kuralı/.test(no), no);
  ok('Seri direnç istisnası /coin satırında: sağlanınca seri kuralı ✅, sağlanmazsa ❌');
}

// (iii) susturulmuş
{
  const until = pumped.now + 30 * MIN;
  const { html } = run(pumped, sOk, { muted: true, mutedUntil: until });
  assert(/kart ÇIKMAZ — neden: PUMPUSDT susturulmuş/.test(html) && /❌ Susturma: açık/.test(html), html.split('\n')[2]);
  ok('Susturulmuş coin: susturma ilk engel, bitiş saati yazılı');
}

// (iii-b) RSI tutuyor, seviye tutmuyor ama son 1 dk ⚡ hareketi eşiği geçiyor → ÇIKMAZ denmez (step: move && rsiOk)
{
  const d = pumped.S.d['1m'], i = d.c.length - 1;
  const mv = Math.abs(eng.movePct(d.c[i - 1], d.t[i - 1], { t: d.t[i], o: d.o[i], c: d.c[i] }) ?? 0);
  assert(mv > 0, 'son 1m mumunda hareket olmalı');
  const s = { ...sOk, levelRequired: true, levelMaxPct: 0.0001, dipAbovePct: 0.0001, discoveryCards: false, moveAlertPct: mv / 2 };
  const { snap, html } = run(pumped, s);
  assert(snap.rsiOk && !snap.ok && snap.fails.includes('seviye'), JSON.stringify(snap.fails));
  const head = html.split('\n')[2];
  assert(!/ÇIKMAZ/.test(head) && /⚡ hareketi kart yolunu açıyor/.test(head) && /seviye/.test(head), head);
  assert(/✅ ⚡ hareket yolu/.test(html));
  const off = run(pumped, { ...s, moveAlertPct: mv * 2 }).html.split('\n')[2];
  assert(/kart ÇIKMAZ — neden: şart: seviye/.test(off), off);
  ok('Seviye tutmuyor ama ⚡ 1 dk hareketi eşikte: özet "çıkabilir"; eşik altında "ÇIKMAZ — şart: seviye"');
}

// (iv) derece satırları gradeOf/gradeConds ile tutarlı
{
  for (const x of [pumped, flat]) {
    const { snap, html } = run(x, sOk);
    const c = eng.gradeConds(snap, sOk);
    const keys = ['sep', 'h1', 'r15', 'atr', 'macd', 'stoch', 'rsi3hi', 'rsiShort', 'emaBand', 'vwap'];
    const n = keys.filter(k => c[k]).length;
    const sect = html.split('<b>Derece v5</b>\n')[1].split('\n\n')[0].split('\n');
    const g = eng.gradeOf(snap, sOk);
    assert(snap.macd && '1m' in snap.macd, "snap.macd['1m'] hesaplanır (derece v5 macdTurn)");
    assert.deepStrictEqual(Object.keys(snap.macd).sort(), ['15m', '1m', '3m', '5m']);
    const v5 = ['zone', 'zoneHi', 'h1Zone', 'h1ZoneHi', 'macdTurn'];
    assert.deepStrictEqual(sect.slice(0, 5).map(l => l.startsWith('✅')), v5.map(k => Boolean(c[k])), 'v5 şart ✅ eşleşmesi');
    assert(sect.some(l => l.startsWith(`→ ${g} daire`)), 'v5 → X daire satırı');
    const iK = sect.findIndex(l => l.startsWith('Kayıt (dereceye girmez)'));
    assert(iK > 0, 'v4 kayıt notu');
    assert.strictEqual(sect.slice(iK + 1, iK + 11).filter(l => l.startsWith('✅')).length, n, 'v4 ✅ sayısı (kayıt)');
    assert(sect.some(l => l === `v4 sayısı ${n}/10`), 'v4 sayısı satırı');
    assert(sect.some(l => l.includes(`Hesaplanan derece: <b>${g}</b> · kart derecesi`)), 'hesaplanan derece ' + g);
    assert(!/Tavan:/.test(html), 'tavan satırları kalktı');
  }
  ok('Derece satırları: ✅ sayısı gradeConds ile, hesaplanan derece gradeOf ile (v5) tutarlı');
}

// (v) uzunluk ve HTML kaçışı
{
  const snap = eng.evaluate(pumped.S, sOk, {}, true);
  snap.level = { name: '<i>X</i> & Y', value: 1, dist: -0.5, kind: 'x' };
  const html = coinDiag({ sym: 'A<B>&USDT', sr: pumped.S, snap, s: { ...sOk, levelRequired: true }, tracker: eng.createTracker(), now: pumped.now, topics: {} });
  assertTgHtml(html);
  assert(html.length <= 3900, 'uzunluk ' + html.length);
  assert(!/A<B>/.test(html) && html.includes('A&lt;B&gt;&amp;USDT') && !html.includes('<i>X</i>') && html.includes('&lt;i&gt;X&lt;/i&gt; &amp; Y'));
  const tags = html.match(/<\/?[a-z]+>/g) || [];
  const cnt = t => tags.filter(x => x === t).length;
  assert.strictEqual(cnt('<b>'), cnt('</b>')); assert.strictEqual(cnt('<i>'), cnt('</i>'));
  ok(`Çıktı ${html.length} karakter (≤ 3900), dış metin kaçışlı, etiketler dengeli`);
}

// (vi) ⚠️ aşırı alım satırı: yalnız /coin anlık durumu (seq '–'), 15dk/1s/4s/1g RSI > 90
{
  const { overboughtLine, formatCard } = require(`${REPO}/src/infoCard`);
  const sn = { rsi: { '15m': { v: 93.7 } }, conf: { h1: 97.7, h4: 90 } };
  assert.strictEqual(overboughtLine(sn, 91.24), '⚠️ Aşırı alım (RSI > 90): 15dk 93.7 · 1s 97.7 · 1g 91.2');
  assert.strictEqual(overboughtLine({ rsi: { '15m': { v: 80 } }, conf: { h1: 85, h4: NaN } }, null), null);
  const snap = { ...eng.evaluate(pumped.S, sOk, {}, true) };
  snap.rsi = { ...snap.rsi, '15m': { v: 95, live: false } };
  const mk = seq => formatCard({ id: 'x', symbol: 'PUMPUSDT', seq, t: pumped.now, price: snap.price, snap, news: [], tags: [], trig: {}, rsi1d: 92 }, sOk, { now: pumped.now }).text;
  assert(/⚠️ Aşırı alım \(RSI > 90\): 15dk 95\.0[^\n]*1g 92\.0/.test(mk('–')), mk('–'));
  assert(!/Aşırı alım/.test(mk(3)), 'RSI kartında satır olmamalı');
  ok('Aşırı alım satırı: 15dk/1s/4s/1g RSI > 90 listelenir, yalnız /coin anlık durumunda (kartta yok)');
}

console.log(R.join('\n'));
console.log('\n--- ÖRNEK ÇIKTI (seri aktif, derece ≤ serideki en yüksek) ---\n' + okRes.html);
