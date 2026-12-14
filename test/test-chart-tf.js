'use strict';
// Kart grafiği dilim geçişi (src/chartTf.js): kart anında kesim (look-ahead yok), düğme satırı, bellek sınırı,
// fotoğrafsız mesajda satırın çıkarılması, 5m EMA'nın kart anından sonraki 3m mumları kullanmaması.
const REPO = require('path').resolve(__dirname, '..'); const assert = require('assert');
const { gen, agg, MIN } = require('./gen');
const { Series, TF_MS } = require(`${REPO}/src/series`);
const chart = require(`${REPO}/src/chart`);
const T = require(`${REPO}/src/chartTf`);
const R = []; const ok = x => R.push('✅ ' + x);

const D = 1440;
const m1 = gen({ seed: 4, days: 6, p0: 50 });
const seedEnd = m1[0].t + 5 * D * MIN + 37 * MIN;          // dilim ortasında (yarım mumlar oluşsun)
const S = new Series('TFUSDT');
for (const tf of ['1m', '3m', '5m', '15m', '1h', '4h', '1d']) S.seed(tf, agg(m1, TF_MS[tf], seedEnd).map(c => ({ ...c, closed: c.t + TF_MS[tf] <= seedEnd })));
const series = new Map([['TFUSDT', S]]);

// ── 1) Düğme satırı ──
{
  const row = T.tfRow('TFUSDT-123', '1h');
  assert.deepStrictEqual(row.map(b => b.text), ['5m', '15m', '✓ 1h', '4h']);
  assert.deepStrictEqual(row.map(b => b.callback_data), ['c:TFUSDT-123:5m', 'c:TFUSDT-123:15m', 'c:TFUSDT-123:1h', 'c:TFUSDT-123:4h']);
  const kb = [row, [{ text: '📈 TradingView', url: 'https://x' }], [{ text: '📋 Detay', callback_data: 'd:TFUSDT-123' }, { text: '⭐', callback_data: 'cmd:x' }]];
  assert.strictEqual(T.activeOf(kb), '1h');
  const kb2 = T.withActive(kb, 'TFUSDT-123', '4h');
  assert.deepStrictEqual(kb2[0].map(b => b.text), ['5m', '15m', '1h', '✓ 4h']);
  assert.deepStrictEqual(kb2.slice(1), kb.slice(1));
  assert.deepStrictEqual(T.stripTfRow(kb), kb.slice(1));
  assert.deepStrictEqual(T.stripTfRow(kb.slice(1)), kb.slice(1), 'dilim satırı yoksa klavye aynen');
  assert(T.tfRow('1000000BABYDOGEUSDT-1799999999999', '15m').every(b => Buffer.byteLength(b.callback_data) <= 64));
  ok('Düğme satırı 5m/15m/✓1h/4h (c:<kart>:<tf>, ≤64 bayt); aktif dilim değişince yalnız bu satır değişir; fotoğrafsız mesajda satır çıkarılır');
}

// ── 2) Kart anında kesim: sonradan gelen 1m'ler grafiğe girmez ──
{
  const drawn = [];
  const cc = T.createCardCharts({ getSeries: s => series.get(s), render: (sr, o) => { drawn.push(o); return Buffer.from('png'); }, max: 300 });
  const card = { id: 'TFUSDT-1', symbol: 'TFUSDT', seq: 3, t: seedEnd - MIN };
  const level = { name: '4h tepe', value: 99 };
  cc.remember(card, S, { level, levels: [level], fibLeg: { hi: 1, lo: 0 } });
  const before = {};
  for (const tf of T.CHART_TFS) before[tf] = chart.candlesFromSeries(S, tf).map(c => ({ ...c }));
  // kart anından sonra 6 saat daha 1m mum gelir (yarım mumlar büyür, yeni mumlar açılır)
  const after = m1.filter(c => c.t >= seedEnd && c.t < seedEnd + 360 * MIN);
  for (const c of after) S.apply1m(c);
  for (const tf of T.CHART_TFS) {
    const now = chart.candlesFromSeries(S, tf);
    assert(now.at(-1).t > before[tf].at(-1).t, `${tf}: yeni mumlar açılmış olmalı`);
    const cs = cc.candlesAt('TFUSDT-1', tf, chart.candlesFromSeries);
    assert.deepStrictEqual(cs.at(-1), before[tf].at(-1), `${tf}: son mum kart anındaki yarım mum olmalı`);
    assert(cs.every(c => c.t <= before[tf].at(-1).t), `${tf}: kart anından sonraki mum çizilmemeli`);
    assert.deepStrictEqual(cs.slice(-5), before[tf].slice(-5), `${tf}: kart anındaki son 5 mum aynen`);
    assert(Buffer.isBuffer(cc.chartFor('TFUSDT-1', tf, chart.candlesFromSeries)));
  }
  const o = drawn.at(-1);
  assert(o.tf === '4h' && o.subtitle === 'Kart 3' && o.level === level && o.levels[0] === level && o.fibLeg.hi === 1 && o.cutAt === seedEnd);
  assert.strictEqual(cc.chartFor('TFUSDT-1', '1d', chart.candlesFromSeries), null, 'listede olmayan dilim');
  assert.strictEqual(cc.chartFor('YOKUSDT-1', '5m', chart.candlesFromSeries), null, 'bilinmeyen kart → null');
  ok(`Kart anında kesim: sonradan ${after.length} 1m geldi, 4 dilimde de son mum kart anındaki yarım mum, sonraki mumlar çizilmedi; seviye/Fib/alt başlık kart anından`);
}

// ── 3) Bellek sınırı: en fazla 300 kart, eski silinir ──
{
  const cc = T.createCardCharts({ getSeries: s => series.get(s), render: () => Buffer.from('x') });
  for (let i = 0; i < 305; i++) cc.remember({ id: `TFUSDT-${i}`, symbol: 'TFUSDT', seq: 1, t: 0 }, S, {});
  assert.strictEqual(cc.size(), 300);
  assert(!cc.has('TFUSDT-0') && !cc.has('TFUSDT-4') && cc.has('TFUSDT-5') && cc.has('TFUSDT-304'));
  ok('Bellek: 305 kart kaydında en eski 5 silindi, 300 kaldı');
}

// ── 4) 5m EMA: kart anından sonra açılan 3m mumlar kullanılmaz ──
{
  const cs = chart.candlesFromSeries(S, '5m').slice(-100);
  const cutAt = cs.at(-30).t;
  const full = chart.emaOverlays(S, cs);
  const cutOv = chart.emaOverlays(S, cs, cutAt);
  const e3f = full.find(x => x.label === '3m EMA21').values, e3c = cutOv.find(x => x.label === '3m EMA21').values;
  const lastIdx = e3c.length - 1;
  assert.notStrictEqual(e3c[lastIdx], e3f[lastIdx], 'son nokta kesimde farklı olmalı');
  assert.strictEqual(e3c[0], e3f[0], 'eski noktalar aynı');
  ok('5m EMA21: untilT verilince sonraki 3m mumlar kullanılmadı, eski noktalar aynı');
}

// ── 5) Fotoğrafsız giden kartta dilim satırı yok (grafik yok ya da metin açıklamaya sığmadı) ──
(async () => {
  const PT = 18431;
  Object.assign(process.env, { TELEGRAM_API_BASE: `http://127.0.0.1:${PT}`, TELEGRAM_BOT_TOKEN: 'TEST:TOKEN', TELEGRAM_CHAT_ID: '-1001234567890' });
  const cfg = require(`${REPO}/src/config`); cfg.telegramMinIntervalMs = 0;
  const tg = require('./mockinfo').startTelegram(PT);
  const telegram = require(`${REPO}/src/telegram`);
  const kb = [T.tfRow('TFUSDT-9', '1h'), [{ text: '📋 Detay', callback_data: 'd:TFUSDT-9' }]];
  telegram.sendCard({ text: 'kısa kart', keyboard: kb, photo: null });
  telegram.sendCard({ text: 'kısa kart grafikli', keyboard: kb, photo: Buffer.from('png') });
  telegram.sendCard({ text: 'uzun kart\n' + 'x'.repeat(1100), keyboard: kb, photo: Buffer.from('png') });
  await telegram.flush(10_000);
  const [a, b, c1, c2] = tg.sent;
  assert(a.method === 'sendMessage' && a.reply_markup.inline_keyboard.length === 1 && a.reply_markup.inline_keyboard[0][0].text === '📋 Detay', 'grafiksiz: ' + JSON.stringify(a.reply_markup));
  assert(b.method === 'sendPhoto' && b.reply_markup.inline_keyboard[0].length === 4, 'grafikli kısa kart: dilim satırı var');
  assert(c1.method === 'sendPhoto' && !c1.reply_markup && c2.method === 'sendMessage' && c2.reply_markup.inline_keyboard.length === 1, 'uzun kart: fotoğraf ayrı, metin mesajında dilim satırı yok');
  ok('Fotoğrafsız mesajda dilim satırı çıkarıldı (grafiksiz kart ve açıklamaya sığmayan uzun kartın metin mesajı); grafikli kartta duruyor');
  tg.srv.close();
  console.log(R.join('\n'));
  console.log(`\n${R.length}/5 geçti`);
  process.exit(R.length === 5 ? 0 : 1);
})().catch(err => { console.error('❌ BAŞARISIZ:', err.message); process.exit(1); });
