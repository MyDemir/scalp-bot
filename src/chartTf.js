'use strict';

/**
 * Kart grafiğinde zaman dilimi geçişi (5m / 15m / 1h / 4h düğmeleri).
 *
 *   • Kart gönderilirken yalnız küçük bir "kart anı" kaydı tutulur: seviyeler, Fib bacağı ve her dilimin
 *     o anki son (yarım) mumu. Diğer dilimlerin grafiği YALNIZ düğmeye basılınca, bellekteki mumlardan çizilir.
 *   • Veritabanına hiçbir şey yazılmaz, Binance'e ek istek atılmaz.
 *   • Grafik kart anında kesilir (look-ahead yok): kart anından sonra açılan mumlar çizilmez, kart anındaki
 *     yarım mum kart anındaki haliyle (saklanan kopya) çizilir.
 *   • Bellek: en fazla MAX kart (varsayılan 300); kart başına ~4 mum + seviye listesi (≈1–3 KB). Bot yeniden
 *     başlarsa kayıtlar gider, eski kartın düğmesi "Kart eski" yanıtı verir.
 *
 * Bu modülün yan etkisi yok (çizim ve seri dışarıdan verilir).
 */

const CHART_TFS = ['5m', '15m', '1h', '4h'];
const PREFIX = 'c:';

/** Dilim düğme satırı; aktif dilim ✓ önekli. callback: c:<kartId>:<tf> */
function tfRow(cardId, active) {
  return CHART_TFS.map(tf => ({ text: tf === active ? `✓ ${tf}` : tf, callback_data: `${PREFIX}${cardId}:${tf}`.slice(0, 64) }));
}

const isTfRow = row => Array.isArray(row) && row.length > 0 && row.every(b => typeof b?.callback_data === 'string' && b.callback_data.startsWith(PREFIX));

/** Klavyeden dilim satırını çıkar (fotoğrafsız giden mesajda düğme işe yaramaz). */
function stripTfRow(keyboard) {
  return Array.isArray(keyboard) ? keyboard.filter(r => !isTfRow(r)) : keyboard;
}

/** Klavyedeki dilim satırını yeni aktif dilimle değiştir; diğer satırlar aynen kalır. */
function withActive(keyboard, cardId, active) {
  const kb = Array.isArray(keyboard) ? keyboard : [];
  let found = false;
  const out = kb.map(r => (isTfRow(r) ? (found = true, tfRow(cardId, active)) : r));
  return found ? out : [tfRow(cardId, active), ...out];
}

/** Klavyedeki aktif (✓) dilim */
function activeOf(keyboard) {
  for (const r of Array.isArray(keyboard) ? keyboard : []) {
    if (!isTfRow(r)) continue;
    const b = r.find(x => /^✓ /.test(x.text || ''));
    if (b) return b.text.slice(2);
  }
  return null;
}

function lastCandle(sr, tf) {
  const t = sr.col(tf, 't');
  const i = t.length - 1;
  if (i < 0) return null;
  const o = sr.col(tf, 'o'), h = sr.col(tf, 'h'), l = sr.col(tf, 'l'), c = sr.col(tf, 'c'), v = sr.col(tf, 'v');
  return { t: t[i], o: o[i], h: h[i], l: l[i], c: c[i], v: v[i] };
}

/**
 * @param {object} p
 * @param {(sym:string)=>object|null} p.getSeries
 * @param {(sr, opts:{tf, candles, level, levels, subtitle, fibLeg, cutAt})=>Buffer|null} p.render
 * @param {number} [p.max=300]
 */
function createCardCharts({ getSeries, render, max = 300 }) {
  const map = new Map();

  /** Kart gönderilirken çağrılır: kart anı kaydı (küçük) */
  function remember(card, sr, { level = null, levels = [], fibLeg = null } = {}) {
    if (!card?.id || !sr) return;
    const partials = {};
    for (const tf of CHART_TFS) { const k = lastCandle(sr, tf); if (k) partials[tf] = k; }
    const lt = sr.lastT('1m');
    map.delete(card.id);
    map.set(card.id, {
      symbol: card.symbol || sr.symbol, seq: card.seq, level, levels: levels || [], fibLeg,
      partials, cutAt: (Number.isFinite(lt) ? lt : card.t) + 60_000,
    });
    while (map.size > max) map.delete(map.keys().next().value);
  }

  /** Kart anında kesilmiş mum listesi (test ve çizim için) */
  function candlesAt(id, tf, candlesFromSeries) {
    const rec = map.get(id);
    if (!rec) return null;
    const sr = getSeries(rec.symbol);
    const p = rec.partials[tf];
    if (!sr || !p) return null;
    const cs = candlesFromSeries(sr, tf).filter(c => c.t < p.t);
    cs.push({ ...p });
    return cs;
  }

  /** Düğmeye basılınca: o dilimin kart anı grafiği (PNG) ya da null (kayıt yok / seri yok) */
  function chartFor(id, tf, candlesFromSeries) {
    if (!CHART_TFS.includes(tf)) return null;
    const rec = map.get(id);
    const cs = candlesAt(id, tf, candlesFromSeries);
    if (!rec || !cs || !cs.length) return null;
    const sr = getSeries(rec.symbol);
    return render(sr, { tf, candles: cs, level: rec.level, levels: rec.levels, subtitle: `Kart ${rec.seq}`, fibLeg: rec.fibLeg, cutAt: rec.cutAt });
  }

  return { remember, chartFor, candlesAt, has: id => map.has(id), size: () => map.size };
}

module.exports = { CHART_TFS, tfRow, isTfRow, stripTfRow, withActive, activeOf, createCardCharts };
