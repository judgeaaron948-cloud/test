'use strict';

/**
 * The profile card: avatar and name, profit in large type, four stat tiles,
 * and the cumulative profit curve (green above zero, red below).
 *
 * Used by /mystats and /capperstats, for one capper or the whole server.
 */

const draw = require('./canvas');
const fmt = require('../format');
const odds = require('../odds');

const { C } = draw;
const W = 1200;
const H = 700;
const P = 56;

const resultColor = (value) => (value > 0 ? C.green : value < 0 ? C.loss : C.text);

function streakTile(streak) {
  if (!streak?.count) return { icon: 'minus-circle', color: C.muted, value: '—' };
  if (streak.type === 'win') return { icon: 'fire', color: C.orange, value: `W${streak.count}` };
  if (streak.type === 'loss') return { icon: 'snowflake', color: C.ice, value: `L${streak.count}` };
  return { icon: 'minus-circle', color: C.muted, value: `P${streak.count}` };
}

function tile(ctx, x, y, w, h, { icon, color, label, value }) {
  draw.panel(ctx, x, y, w, h, { r: 20 });
  draw.drawIcon(ctx, icon, x + 22, y + 20, 28, color);
  draw.label(ctx, label, x + 60, y + 42, { size: 18 });
  ctx.fillStyle = C.text;
  draw.fitFont(ctx, value, 'Outfit Bold', 44, w - 44);
  ctx.fillText(value, x + 22, y + h - 20);
}

/** The cumulative profit curve inside a panel. */
function chart(ctx, x, y, w, h, series, { from, to } = {}) {
  draw.panel(ctx, x, y, w, h, { r: 24, fill: '#121216' });
  draw.label(ctx, 'Profit over time', x + 28, y + 46, { size: 18 });

  const points = series.filter(Number.isFinite);
  const last = points[points.length - 1] ?? 0;

  if (points.length < 2) {
    ctx.font = '26px "Inter Medium"';
    ctx.fillStyle = C.dim;
    ctx.textAlign = 'center';
    ctx.fillText('The curve starts with the first graded pick', x + w / 2, y + h / 2 + 10);
    ctx.textAlign = 'left';
    return;
  }

  ctx.font = '30px "Outfit Bold"';
  ctx.fillStyle = resultColor(last);
  ctx.textAlign = 'right';
  ctx.fillText(fmt.units(last), x + w - 28, y + 48);
  ctx.textAlign = 'left';

  const left = x + 28;
  const right = x + w - 28;
  const top = y + 84;
  const bottom = y + h - 58;
  let max = Math.max(0, ...points);
  let min = Math.min(0, ...points);
  const pad = (max - min || 1) * 0.12;
  max += max > 0 ? pad : 0;
  min -= min < 0 ? pad : 0;
  if (max === min) max = min + 1;

  const px = (i) => left + (i / (points.length - 1)) * (right - left);
  const py = (value) => top + ((max - value) / (max - min)) * (bottom - top);
  const zero = py(0);

  // Zero line.
  ctx.save();
  ctx.setLineDash([8, 10]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.moveTo(left, zero);
  ctx.lineTo(right, zero);
  ctx.stroke();
  ctx.restore();

  const line = new (draw.load().Path2D)();
  points.forEach((value, i) => (i ? line.lineTo(px(i), py(value)) : line.moveTo(px(i), py(value))));
  const area = new (draw.load().Path2D)(line);
  area.lineTo(px(points.length - 1), zero);
  area.lineTo(px(0), zero);
  area.closePath();

  // Above zero in green, below in red: the same path, clipped twice.
  const passes = [];
  if (Math.max(...points) > 0) passes.push([top - 20, Math.min(points.every((value) => value >= 0) ? bottom + 20 : zero, bottom + 20), C.green]);
  if (Math.min(...points) < 0) passes.push([points.every((value) => value <= 0) ? top - 20 : zero, bottom + 20, C.loss]);
  if (!passes.length) passes.push([top - 20, bottom + 20, C.muted]);
  for (const [clipTop, clipBottom, color] of passes) {
    if (clipBottom <= clipTop) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 10, clipTop, right - left + 20, clipBottom - clipTop);
    ctx.clip();
    const fade = ctx.createLinearGradient(0, color === C.green ? top : bottom, 0, zero);
    fade.addColorStop(0, draw.withAlpha(color, 0.34));
    fade.addColorStop(1, draw.withAlpha(color, 0.02));
    ctx.fillStyle = fade;
    ctx.fill(area);
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.stroke(line);
    ctx.restore();
  }

  // The peak and the low, marked where they happened.
  const peakAt = points.indexOf(Math.max(...points));
  const lowAt = points.indexOf(Math.min(...points));
  const mark = (index, text, above) => {
    const mx = px(index);
    const my = py(points[index]);
    ctx.beginPath();
    ctx.arc(mx, my, 5, 0, Math.PI * 2);
    ctx.fillStyle = C.text2;
    ctx.fill();
    ctx.font = '19px "Inter SemiBold"';
    const width = ctx.measureText(text).width;
    const lx = Math.min(Math.max(mx - width / 2, left), right - width);
    ctx.fillStyle = C.text2;
    ctx.fillText(text, lx, above ? Math.max(my - 16, top - 4) : Math.min(my + 32, bottom + 22));
  };
  // A marker right beside the end dot only clutters it.
  const apart = (index) => Math.abs(px(index) - px(points.length - 1)) > 56;
  if (points[peakAt] > 0 && apart(peakAt)) mark(peakAt, `Peak ${fmt.units(points[peakAt])}`, true);
  if (points[lowAt] < 0 && apart(lowAt)) mark(lowAt, `Low ${fmt.units(points[lowAt])}`, false);

  // Where the curve ends now.
  const endX = px(points.length - 1);
  const endY = py(last);
  ctx.beginPath();
  ctx.arc(endX, endY, 14, 0, Math.PI * 2);
  ctx.fillStyle = draw.withAlpha(resultColor(last) === C.text ? C.red : resultColor(last), 0.25);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(endX, endY, 7, 0, Math.PI * 2);
  ctx.fillStyle = resultColor(last) === C.text ? C.red : resultColor(last);
  ctx.fill();

  ctx.font = '19px "Inter Medium"';
  ctx.fillStyle = C.dim;
  if (from) ctx.fillText(from, left, y + h - 22);
  if (to) {
    ctx.textAlign = 'right';
    ctx.fillText(to, right, y + h - 22);
    ctx.textAlign = 'left';
  }
}

/**
 * @param {object} input
 * @param {string} input.name        capper or server name
 * @param {string} input.subtitle    e.g. "Capper · Last 30 Days"
 * @param {string} [input.avatarUrl]
 * @param {object} input.stats       lib/stats computeStats() result
 * @param {number[]} input.series    cumulative profit, from lib/stats profitSeries()
 * @param {{from?: string, to?: string}} [input.range] labels under the chart
 * @param {Array} [input.tiles]      override the four stat tiles
 * @returns {Promise<Buffer|null>} PNG, or null when canvas is unavailable
 */
async function renderProfile({ name, subtitle, avatarUrl, stats, series, range = {}, tiles = null }) {
  if (!draw.available()) return null;
  const { canvas, ctx } = draw.create(W, H);
  // The card stays in the brand red; only the numbers take the result colour.
  draw.background(ctx, W, H, C.red);

  // Header.
  const face = await draw.image(avatarUrl);
  draw.avatar(ctx, face, P, P, 104, { ring: C.red, ringWidth: 5, name });
  ctx.fillStyle = C.text;
  draw.fitFont(ctx, name, 'Outfit Bold', 50, 560, 32);
  draw.textClip(ctx, name, P + 136, P + 52, 600);
  ctx.font = '26px "Inter Medium"';
  ctx.fillStyle = C.muted;
  draw.textClip(ctx, subtitle, P + 136, P + 92, 600);
  await draw.brandMark(ctx, W - P, P + 6);

  // Profit, large.
  const columnWidth = 470;
  draw.label(ctx, 'Profit', P, 238, { size: 20 });
  const profit = fmt.units(stats.profit);
  ctx.fillStyle = resultColor(stats.profit);
  draw.fitFont(ctx, profit, 'Outfit ExtraBold', 116, columnWidth, 64);
  ctx.fillText(profit, P - 4, 344);
  ctx.font = '28px "Inter Medium"';
  ctx.fillStyle = C.text2;
  draw.textClip(ctx, `${fmt.signedPercent(stats.roi)} ROI  ·  ${stats.settled} graded`, P, 392, columnWidth);

  // Four stat tiles.
  const streak = streakTile(stats.streaks?.current);
  const avgOdds = stats.avgDecimalOdds > 1 ? odds.formatAmerican(odds.decimalToAmerican(stats.avgDecimalOdds)) : '—';
  const items = tiles ?? [
    { icon: 'ticket', color: C.redHot, label: 'Record', value: fmt.record(stats) },
    { icon: 'target', color: C.redHot, label: 'Win rate', value: stats.decided ? fmt.percent(stats.winRate) : '—' },
    { icon: streak.icon, color: streak.color, label: 'Streak', value: streak.value },
    { icon: 'chart-line-up@bold', color: C.redHot, label: 'Avg odds', value: avgOdds },
  ];
  const tileW = (columnWidth - 16) / 2;
  items.slice(0, 4).forEach((item, i) => {
    tile(ctx, P + (i % 2) * (tileW + 16), 424 + Math.floor(i / 2) * 124, tileW, 108, item);
  });

  chart(ctx, P + columnWidth + 40, 212, W - P * 2 - columnWidth - 40, 444, series, range);
  return draw.png(canvas);
}

module.exports = { renderProfile, W, H };
