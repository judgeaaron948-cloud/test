'use strict';

/**
 * The leaderboard card: a podium-sized top three, then the rest of the page,
 * each row with avatar, record line, the ranked number and a bar showing how
 * close it is to the leader.
 */

const draw = require('./canvas');

const { C } = draw;
const W = 1200;
const P = 56;
const MEDALS = [C.gold, C.silver, C.bronze];

function streakChip(streak) {
  if (!streak?.count) return null;
  if (streak.type === 'win') return { icon: 'fire', color: C.orange, text: `W${streak.count}` };
  if (streak.type === 'loss') return { icon: 'snowflake', color: C.ice, text: `L${streak.count}` };
  return { icon: 'minus-circle', color: C.muted, text: `P${streak.count}` };
}

function rankBadge(ctx, rank, x, cy) {
  if (rank <= 3) {
    ctx.beginPath();
    ctx.arc(x + 24, cy, 24, 0, Math.PI * 2);
    ctx.fillStyle = MEDALS[rank - 1];
    ctx.fill();
    ctx.font = '28px "Outfit ExtraBold"';
    ctx.fillStyle = '#18181C';
  } else {
    ctx.font = '28px "Outfit Bold"';
    ctx.fillStyle = C.muted;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(rank), x + 24, cy + 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/**
 * @param {object} input
 * @param {string} input.title
 * @param {string} input.subtitle
 * @param {Array<{rank, name, avatarUrl, value, valueText, valueColor, detail, streak}>} input.rows
 * @returns {Promise<Buffer|null>}
 */
async function renderLeaderboard({ title = 'Leaderboard', subtitle = '', rows = [] }) {
  if (!draw.available() || !rows.length) return null;

  const heights = rows.map((row) => (row.rank <= 3 ? 116 : 98));
  const H = 190 + heights.reduce((sum, h) => sum + h + 12, 0) + 32;
  const { canvas, ctx } = draw.create(W, H);
  draw.background(ctx, W, H, C.red);

  // Header.
  draw.panel(ctx, P, P, 80, 80, { r: 22, fill: '#2A2418', stroke: draw.withAlpha(C.gold, 0.25) });
  draw.drawIcon(ctx, 'trophy', P + 18, P + 18, 44, C.gold);
  ctx.font = '52px "Outfit Bold"';
  ctx.fillStyle = C.text;
  ctx.fillText(title, P + 108, P + 44);
  ctx.font = '26px "Inter Medium"';
  ctx.fillStyle = C.muted;
  draw.textClip(ctx, subtitle, P + 108, P + 80, 640);
  await draw.brandMark(ctx, W - P, P + 10);

  const faces = await Promise.all(rows.map((row) => draw.image(row.avatarUrl)));
  const top = Math.max(...rows.map((row) => Math.abs(row.value) || 0), 0) || 1;

  let y = 190;
  rows.forEach((row, index) => {
    const h = heights[index];
    const podium = row.rank <= 3;
    const fill = podium ? draw.withAlpha(MEDALS[row.rank - 1], 0.07) : C.panel;
    draw.panel(ctx, P, y, W - P * 2, h, { r: 22, fill, stroke: podium ? draw.withAlpha(MEDALS[row.rank - 1], 0.22) : C.line });
    if (podium) {
      // A darker base under the tint keeps the row readable.
      ctx.globalCompositeOperation = 'destination-over';
      draw.panel(ctx, P, y, W - P * 2, h, { r: 22, fill: C.panel, stroke: null });
      ctx.globalCompositeOperation = 'source-over';
    }

    const cy = y + h / 2;
    rankBadge(ctx, row.rank, P + 26, cy);

    const size = podium ? 68 : 54;
    draw.avatar(ctx, faces[index], P + 96, cy - size / 2, size, { name: row.name });

    const textX = P + 96 + size + 24;
    ctx.font = `${podium ? 34 : 30}px "Outfit SemiBold"`;
    ctx.fillStyle = C.text;
    draw.textClip(ctx, row.name, textX, cy - (podium ? 8 : 6), 470);
    ctx.font = `${podium ? 22 : 20}px "Inter Medium"`;
    ctx.fillStyle = C.muted;
    draw.textClip(ctx, row.detail ?? '', textX, cy + (podium ? 26 : 22), 520);

    // The ranked number, and the streak under it.
    const right = W - P - 30;
    ctx.textAlign = 'right';
    ctx.font = `${podium ? 42 : 36}px "Outfit Bold"`;
    ctx.fillStyle = row.valueColor ?? C.text;
    ctx.fillText(row.valueText, right, cy + (podium ? 2 : 4));
    const chip = streakChip(row.streak);
    if (chip) {
      ctx.font = '21px "Inter SemiBold"';
      const width = ctx.measureText(chip.text).width;
      ctx.fillStyle = chip.color;
      ctx.fillText(chip.text, right, cy + (podium ? 36 : 32));
      draw.drawIcon(ctx, chip.icon, right - width - 26, cy + (podium ? 18 : 14), 20, chip.color);
    }
    ctx.textAlign = 'left';

    // How close to the leader.
    const ratio = Math.max(0.02, Math.min(1, Math.abs(row.value || 0) / top));
    const barX = textX;
    const barW = right - 180 - barX;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    draw.rounded(ctx, barX, y + h - 14, barW, 4, 2);
    ctx.fill();
    ctx.fillStyle = draw.withAlpha(row.valueColor && row.valueColor !== C.text ? row.valueColor : C.redHot, 0.7);
    draw.rounded(ctx, barX, y + h - 14, barW * ratio, 4, 2);
    ctx.fill();

    y += h + 12;
  });

  return draw.png(canvas);
}

module.exports = { renderLeaderboard, W };
