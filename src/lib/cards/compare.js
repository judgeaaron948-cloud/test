'use strict';

/**
 * The head-to-head card: both cappers facing each other, then one row per
 * metric with the leader's side lit and a bar splitting the two.
 */

const draw = require('./canvas');

const { C } = draw;
const W = 1200;
const P = 56;
const A = C.redHot;
const B = '#5B8DEF';

/**
 * @param {object} input
 * @param {{name, avatarUrl, record}} input.a
 * @param {{name, avatarUrl, record}} input.b
 * @param {string} input.subtitle
 * @param {Array<{label, a, b, aText, bText, lead: 'a'|'b'|null}>} input.rows
 * @returns {Promise<Buffer|null>}
 */
async function renderCompare({ a, b, subtitle, rows }) {
  if (!draw.available()) return null;
  const H = 300 + rows.length * 92 + 40;
  const { canvas, ctx } = draw.create(W, H);
  draw.background(ctx, W, H, C.red);

  const [faceA, faceB] = await Promise.all([draw.image(a.avatarUrl), draw.image(b.avatarUrl)]);
  draw.avatar(ctx, faceA, P, P + 20, 112, { ring: A, ringWidth: 5, name: a.name });
  draw.avatar(ctx, faceB, W - P - 112, P + 20, 112, { ring: B, ringWidth: 5, name: b.name });

  ctx.font = '40px "Outfit Bold"';
  ctx.fillStyle = C.text;
  draw.textClip(ctx, a.name, P + 140, P + 70, 330);
  ctx.textAlign = 'right';
  draw.textClip(ctx, b.name, W - P - 140, P + 70, 330);
  ctx.textAlign = 'left';
  ctx.font = '24px "Inter Medium"';
  ctx.fillStyle = C.muted;
  ctx.fillText(a.record, P + 140, P + 108);
  ctx.textAlign = 'right';
  ctx.fillText(b.record, W - P - 140, P + 108);
  ctx.textAlign = 'left';

  // VS badge.
  ctx.beginPath();
  ctx.arc(W / 2, P + 76, 44, 0, Math.PI * 2);
  ctx.fillStyle = '#1B1B21';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.line;
  ctx.stroke();
  ctx.font = '34px "Outfit ExtraBold"';
  ctx.fillStyle = C.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('VS', W / 2, P + 78);
  ctx.textBaseline = 'alphabetic';
  ctx.font = '22px "Inter Medium"';
  ctx.fillStyle = C.muted;
  ctx.fillText(subtitle, W / 2, P + 168);
  ctx.textAlign = 'left';

  let y = 268;
  for (const row of rows) {
    draw.panel(ctx, P, y, W - P * 2, 78, { r: 20 });
    ctx.font = '19px "Inter SemiBold"';
    ctx.letterSpacing = '2.5px';
    ctx.fillStyle = C.muted;
    ctx.textAlign = 'center';
    ctx.fillText(row.label.toUpperCase(), W / 2, y + 32);
    ctx.letterSpacing = '0px';

    ctx.font = '36px "Outfit Bold"';
    ctx.fillStyle = row.lead === 'a' ? A : row.lead === 'b' ? C.text2 : C.text;
    ctx.textAlign = 'left';
    ctx.fillText(row.aText, P + 28, y + 52);
    ctx.fillStyle = row.lead === 'b' ? B : row.lead === 'a' ? C.text2 : C.text;
    ctx.textAlign = 'right';
    ctx.fillText(row.bText, W - P - 28, y + 52);
    ctx.textAlign = 'left';

    // A split bar under the label: each side's share of the total.
    const total = Math.abs(row.a) + Math.abs(row.b);
    const barW = 300;
    const barX = W / 2 - barW / 2;
    const share = total ? Math.abs(row.a) / total : 0.5;
    ctx.fillStyle = draw.withAlpha(A, row.lead === 'a' ? 0.9 : 0.4);
    draw.rounded(ctx, barX, y + 48, barW * share - 2, 8, 4);
    ctx.fill();
    ctx.fillStyle = draw.withAlpha(B, row.lead === 'b' ? 0.9 : 0.4);
    draw.rounded(ctx, barX + barW * share + 2, y + 48, barW * (1 - share) - 2, 8, 4);
    ctx.fill();

    if (row.lead) {
      draw.drawIcon(ctx, 'trophy', row.lead === 'a' ? P + 28 + measure(ctx, row.aText) + 14 : W - P - 28 - measure(ctx, row.bText) - 42, y + 24, 28, C.gold);
    }
    y += 92;
  }
  return draw.png(canvas);
}

function measure(ctx, text) {
  ctx.font = '36px "Outfit Bold"';
  return ctx.measureText(text).width;
}

module.exports = { renderCompare, W };
