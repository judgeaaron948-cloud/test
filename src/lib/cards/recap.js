'use strict';

/**
 * The recap card: the period's result in large type, a green/red day verdict,
 * daily bars, the top three cappers and the bet of the day.
 */

const draw = require('./canvas');
const fmt = require('../format');
const { tileFor } = require('../emoji');

const { C } = draw;
const W = 1200;
const P = 56;
const MEDALS = [C.gold, C.silver, C.bronze];

/** The Phosphor icon behind one of the Unicode emoji in config/constants. */
const iconFor = (unicode, fallback = 'dice-five') => tileFor.get(String(unicode ?? '').replace(/\uFE0F/g, ''))?.icon ?? fallback;
const resultColor = (value) => (value > 0 ? C.green : value < 0 ? C.loss : C.text);

/** "Green day", "Red week", "In the red" for all time: the verdict fits the period. */
function verdict(profit, unit) {
  const color = profit > 0 ? C.green : profit < 0 ? C.loss : C.muted;
  if (!unit) return { text: profit > 0 ? 'In profit' : profit < 0 ? 'In the red' : 'Break even', color };
  return { text: `${profit > 0 ? 'Green' : profit < 0 ? 'Red' : 'Flat'} ${unit}`, color };
}

function bars(ctx, x, y, w, h, daily, { from, to }) {
  draw.panel(ctx, x, y, w, h, { r: 24, fill: '#121216' });
  draw.label(ctx, `Last ${daily.length} days`, x + 28, y + 46, { size: 18 });
  const values = daily.map((day) => day.profit);
  const max = Math.max(0.5, ...values.map(Math.abs));
  const left = x + 28;
  const right = x + w - 28;
  const top = y + 76;
  const bottom = y + h - 52;
  const zero = (top + bottom) / 2;
  const slot = (right - left) / values.length;
  const barW = Math.max(6, slot * 0.62);

  ctx.save();
  ctx.setLineDash([8, 10]);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, zero);
  ctx.lineTo(right, zero);
  ctx.stroke();
  ctx.restore();

  values.forEach((value, i) => {
    const bx = left + i * slot + (slot - barW) / 2;
    const height = Math.max(value ? 6 : 3, (Math.abs(value) / max) * (zero - top));
    const last = i === values.length - 1;
    const color = value > 0 ? C.green : value < 0 ? C.loss : C.dim;
    ctx.fillStyle = last ? color : draw.withAlpha(color === C.dim ? '#5F5F6B' : color, 0.55);
    draw.rounded(ctx, bx, value >= 0 ? zero - height : zero, barW, height, Math.min(6, barW / 2));
    ctx.fill();
  });

  ctx.font = '19px "Inter Medium"';
  ctx.fillStyle = C.dim;
  if (from) ctx.fillText(from, left, y + h - 20);
  if (to) {
    ctx.textAlign = 'right';
    ctx.fillText(to, right, y + h - 20);
    ctx.textAlign = 'left';
  }
}

/**
 * @param {object} input
 * @param {string} input.title     e.g. "Today recap"
 * @param {string} input.subtitle
 * @param {object} input.stats     computeStats() for the period
 * @param {Array<{date, profit}>} input.daily
 * @param {Array<{name, avatarUrl, profit, record}>} [input.top]
 * @param {{sport, title, by, line, net}} [input.best]
 * @returns {Promise<Buffer|null>}
 */
async function renderRecap({ title, subtitle, stats, daily = [], range = {}, top = [], best = null, unit = 'day', bestLabel = 'Bet of the day' }) {
  if (!draw.available()) return null;
  const H = 488 + (top.length ? 196 : 0) + (best ? 158 : 0);
  const { canvas, ctx } = draw.create(W, H);
  draw.background(ctx, W, H, C.red);

  draw.panel(ctx, P, P, 80, 80, { r: 22, fill: '#2A171B', stroke: draw.withAlpha(C.redHot, 0.25) });
  draw.drawIcon(ctx, 'calendar-dots', P + 18, P + 18, 44, C.redHot);
  ctx.font = '52px "Outfit Bold"';
  ctx.fillStyle = C.text;
  draw.textClip(ctx, title, P + 108, P + 44, 620);
  ctx.font = '26px "Inter Medium"';
  ctx.fillStyle = C.muted;
  draw.textClip(ctx, subtitle, P + 108, P + 80, 620);
  await draw.brandMark(ctx, W - P, P + 10);

  // The result.
  draw.label(ctx, 'Result', P, 236, { size: 20 });
  const result = fmt.units(stats.profit);
  ctx.fillStyle = resultColor(stats.profit);
  draw.fitFont(ctx, result, 'Outfit ExtraBold', 112, 470, 60);
  ctx.fillText(result, P - 4, 340);

  const day = verdict(stats.profit, unit);
  ctx.font = '22px "Inter Bold"';
  ctx.letterSpacing = '2px';
  const pill = day.text.toUpperCase();
  const pillW = ctx.measureText(pill).width + 40;
  ctx.letterSpacing = '0px';
  draw.panel(ctx, P, 366, pillW, 44, { r: 22, fill: draw.withAlpha(day.color === C.muted ? '#8D8D99' : day.color, 0.14), stroke: draw.withAlpha(day.color === C.muted ? '#8D8D99' : day.color, 0.35) });
  ctx.fillStyle = day.color;
  ctx.font = '22px "Inter Bold"';
  ctx.letterSpacing = '2px';
  ctx.fillText(pill, P + 20, 396);
  ctx.letterSpacing = '0px';

  ctx.font = '27px "Inter Medium"';
  ctx.fillStyle = C.text2;
  draw.textClip(ctx, `${fmt.record(stats)}  ·  ${stats.decided ? fmt.percent(stats.winRate) : '—'} WR  ·  ${fmt.signedPercent(stats.roi)} ROI`, P, 452, 480);

  bars(ctx, P + 510, 204, W - P * 2 - 510, 252, daily, range);

  let y = 488;
  if (top.length) {
    draw.label(ctx, 'Top performers', P, y + 26, { size: 18 });
    const faces = await Promise.all(top.map((item) => draw.image(item.avatarUrl)));
    const cardW = (W - P * 2 - 32) / 3;
    top.slice(0, 3).forEach((item, i) => {
      const x = P + i * (cardW + 16);
      draw.panel(ctx, x, y + 46, cardW, 124, { r: 22 });
      draw.avatar(ctx, faces[i], x + 22, y + 76, 64, { ring: MEDALS[i], ringWidth: 4, name: item.name });
      ctx.font = '29px "Outfit SemiBold"';
      ctx.fillStyle = C.text;
      draw.textClip(ctx, item.name, x + 110, y + 100, cardW - 130);
      ctx.font = '27px "Outfit Bold"';
      ctx.fillStyle = resultColor(item.profit);
      const net = fmt.units(item.profit);
      ctx.fillText(net, x + 110, y + 140);
      const netW = ctx.measureText(net).width;
      ctx.font = '20px "Inter Medium"';
      ctx.fillStyle = C.muted;
      draw.textClip(ctx, item.record, x + 122 + netW, y + 139, cardW - 150 - netW);
    });
    y += 196;
  }

  if (best) {
    draw.label(ctx, bestLabel, P, y + 26, { size: 18 });
    draw.panel(ctx, P, y + 46, W - P * 2, 96, { r: 22, fill: draw.withAlpha(C.gold, 0.06), stroke: draw.withAlpha(C.gold, 0.25) });
    draw.panel(ctx, P + 20, y + 62, 64, 64, { r: 18, fill: '#2A171B', stroke: null });
    draw.drawIcon(ctx, iconFor(best.sport), P + 32, y + 74, 40, C.redHot);
    ctx.font = '30px "Outfit SemiBold"';
    ctx.fillStyle = C.text;
    draw.textClip(ctx, best.title, P + 104, y + 92, 720);
    ctx.font = '21px "Inter Medium"';
    ctx.fillStyle = C.muted;
    draw.textClip(ctx, best.line, P + 104, y + 124, 720);
    ctx.font = '40px "Outfit Bold"';
    ctx.fillStyle = C.green;
    ctx.textAlign = 'right';
    ctx.fillText(fmt.units(best.net), W - P - 26, y + 108);
    ctx.textAlign = 'left';
  }

  return draw.png(canvas);
}

module.exports = { renderRecap, iconFor, W };
