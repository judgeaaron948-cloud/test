'use strict';

/**
 * The slip as a printed ticket: the bet on top, a perforated tear line with
 * a notch cut out of each edge, and the books under it with their lines and
 * prices, set in a mono face the way a sportsbook counter prints a ticket.
 * The best price gets the counter's red stamp, and the ticket number is the
 * slip's own code, the one in its page's address.
 *
 * Outside the ticket the image is transparent, so the corners and notches
 * show Discord's own background.
 *
 *   BETBUDDIES · BET SLIP                       NO. X7K2P9QA
 *   NFL · MONEYLINE
 *   BAL @ CIN                                         -581
 *   Baltimore Ravens at Cincinnati Bengals    AT DRAFTKINGS
 *  ◖ - - - - - - - - - - - - - - - - - - - - - - - - - - - ◗
 *   BOOK                               LINE          PRICE
 *   [DK] DraftKings   YOU ASKED                      -581
 *   [CZR] Caesars         [BEST PRICE]               -530
 *   Odds move. Check the slip in the book.            21+
 */

const draw = require('./canvas');

const { C } = draw;
const W = 1000;
const P = 52;
const NOTCH = 22;
const MAX_ROWS = 5;
const MAX_LEGS = 6;
const ROW = 78;
const LEG_ROW = 86;

const MONO = 'Plex Mono Bold';
const MONO_SEMI = 'Plex Mono SemiBold';
const GOLD = C.gold;

const upper = (value) => String(value ?? '').toUpperCase();
const caption = (parts) => parts.filter(Boolean).map(upper).join('  ·  ');
// A mono face gives "-" a full cell, so "-581" prints as "- 581"; the true minus sign sits right.
const printed = (value) => String(value ?? '—').replace(/^-/, '\u2212');

/** Letter-spaced caps, returning the width drawn. */
function caps(ctx, text, x, y, { font = 'Inter Bold', size = 20, color = C.muted, spacing = 3, align = 'left' } = {}) {
  ctx.font = `${size}px "${font}"`;
  ctx.letterSpacing = `${spacing}px`;
  ctx.fillStyle = color;
  const value = upper(text);
  const width = ctx.measureText(value).width;
  ctx.fillText(value, align === 'right' ? x - width : x, y);
  ctx.letterSpacing = '0px';
  return width;
}

/** A small rounded tag after a book's name: YOU ASKED, DIFFERENT LINE, 1/2 LEGS. */
function tag(ctx, text, x, y, color) {
  ctx.font = '15px "Inter Bold"';
  ctx.letterSpacing = '2px';
  const width = ctx.measureText(upper(text)).width + 24;
  draw.panel(ctx, x, y - 21, width, 30, { r: 15, fill: draw.withAlpha(color, 0.13), stroke: draw.withAlpha(color, 0.42) });
  ctx.fillStyle = color;
  ctx.fillText(upper(text), x + 12, y);
  ctx.letterSpacing = '0px';
  return width;
}

/** The counter's rubber stamp, struck at a slight angle over the best price's row. */
function stamp(ctx, cx, cy) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.12);
  ctx.font = '19px "Inter Bold"';
  ctx.letterSpacing = '4px';
  const text = 'BEST PRICE';
  const width = ctx.measureText(text).width + 36;
  const height = 42;
  ctx.globalAlpha = 0.92;
  draw.rounded(ctx, -width / 2, -height / 2, width, height, 9);
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.redHot;
  ctx.stroke();
  draw.rounded(ctx, -width / 2 + 5, -height / 2 + 5, width - 10, height - 10, 6);
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = C.redHot;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, -width / 2 + 18 + 2, 1);
  ctx.restore();
  ctx.letterSpacing = '0px';
  ctx.textBaseline = 'alphabetic';
  return width;
}

/** A book's monogram chip, in its own colour. */
function chip(ctx, mark, x, y, size = 50) {
  const color = mark?.color ?? '#B5BAC1';
  draw.panel(ctx, x, y, size, size, { r: 13, fill: draw.withAlpha(color, 0.14), stroke: draw.withAlpha(color, 0.4) });
  const text = mark?.text ?? '?';
  ctx.font = `${{ 1: 26, 2: 22, 3: 17 }[text.length] ?? 15}px "Outfit ExtraBold"`;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + size / 2, y + size / 2 + 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/** A game as "BAL @ CIN" with a quieter @, fitted into `maxWidth`. */
function headline(ctx, title, x, y, maxWidth, size) {
  const parts = /^(\S+) @ (\S+)$/.exec(title);
  if (!parts) {
    ctx.fillStyle = C.text;
    draw.fitFont(ctx, title, 'Outfit ExtraBold', size, maxWidth, 40);
    return draw.textClip(ctx, title, x, y, maxWidth);
  }
  let big = size;
  const measure = () => {
    ctx.font = `${big}px "Outfit ExtraBold"`;
    const a = ctx.measureText(parts[1]).width;
    const b = ctx.measureText(parts[2]).width;
    ctx.font = `${Math.round(big * 0.62)}px "Outfit SemiBold"`;
    const at = ctx.measureText(' @ ').width;
    return { a, b, at, total: a + at + b };
  };
  let m = measure();
  while (m.total > maxWidth && big > 40) {
    big -= 4;
    m = measure();
  }
  ctx.font = `${big}px "Outfit ExtraBold"`;
  ctx.fillStyle = C.text;
  ctx.fillText(parts[1], x, y);
  // The smaller @ is lifted to sit between the caps rather than on their baseline.
  ctx.font = `${Math.round(big * 0.62)}px "Outfit SemiBold"`;
  ctx.fillStyle = C.dim;
  ctx.fillText(' @ ', x + m.a, y - Math.round(big * 0.1));
  ctx.font = `${big}px "Outfit ExtraBold"`;
  ctx.fillStyle = C.text;
  ctx.fillText(parts[2], x + m.a + m.at, y);
  return m.total;
}

/** Height of the bet block above the tear line. */
function betHeight(summary) {
  if (summary.legs.length <= 1) return 224;
  const shown = Math.min(summary.legs.length, MAX_LEGS);
  return 70 + shown * LEG_ROW + (summary.legs.length > MAX_LEGS ? 40 : 0);
}

function booksHeight(summary) {
  const rows = Math.min(summary.books.length, MAX_ROWS);
  return 40 + rows * ROW + (summary.books.length > MAX_ROWS ? 44 : 0);
}

/** One leg in a parlay: the game or player, the market under it, and its price. */
function legRow(ctx, leg, y) {
  const priceWidth = 170;
  ctx.font = '42px "Outfit Bold"';
  ctx.fillStyle = C.text;
  if (/^(\S+) @ (\S+)$/.test(leg.title)) headline(ctx, leg.title, P, y + 44, W - P * 2 - priceWidth - 24, 42);
  else draw.textClip(ctx, leg.title, P, y + 44, W - P * 2 - priceWidth - 24);
  ctx.font = '22px "Inter Medium"';
  ctx.fillStyle = C.muted;
  const detail = [[leg.market, leg.line].filter(Boolean).join(' '), leg.period, leg.live ? 'Live' : null, leg.matchup].filter(Boolean).join('  ·  ');
  draw.textClip(ctx, detail, P, y + 76, W - P * 2 - priceWidth - 24);
  if (leg.price) {
    ctx.font = `40px "${MONO_SEMI}"`;
    ctx.fillStyle = C.text2;
    ctx.textAlign = 'right';
    ctx.fillText(printed(leg.price), W - P, y + 46);
    ctx.textAlign = 'left';
  }
}

/** The ticket's outline: rounded corners, the notches cut out, a faint red glow at the top. */
function outline(ctx, H, perfY) {
  draw.rounded(ctx, 0, 0, W, H, 30);
  ctx.fillStyle = C.bg;
  ctx.fill();

  ctx.save();
  draw.rounded(ctx, 0, 0, W, H, 30);
  ctx.clip();
  const glow = ctx.createRadialGradient(W * 0.9, -80, 0, W * 0.9, -80, W * 0.7);
  glow.addColorStop(0, draw.withAlpha(C.red, 0.24));
  glow.addColorStop(1, draw.withAlpha(C.red, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, perfY);
  // The stub is printed on slightly lighter stock.
  ctx.fillStyle = 'rgba(255,255,255,0.018)';
  ctx.fillRect(0, perfY, W, H - perfY);
  ctx.restore();

  draw.rounded(ctx, 1, 1, W - 2, H - 2, 29);
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.line;
  ctx.stroke();

  // Cut the notches out, then edge them like the rest of the outline.
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  for (const x of [0, W]) {
    ctx.beginPath();
    ctx.arc(x, perfY, NOTCH, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.line;
  ctx.beginPath();
  ctx.arc(0, perfY, NOTCH, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(W, perfY, NOTCH, Math.PI / 2, Math.PI * 1.5);
  ctx.stroke();

  ctx.save();
  ctx.setLineDash([12, 11]);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.beginPath();
  ctx.moveTo(NOTCH + 16, perfY);
  ctx.lineTo(W - NOTCH - 16, perfY);
  ctx.stroke();
  ctx.restore();
}

/**
 * @param {object} summary   lib/slipLinks summarize() output, with at least one book
 * @param {object} [options] code: the slip's code, printed as the ticket number
 * @returns {Promise<Buffer|null>} a PNG, or null where canvas cannot load
 */
async function renderTicket(summary, { code = null } = {}) {
  if (!draw.available() || !summary?.books?.length) return null;

  const top = summary.top;
  const single = summary.legs.length <= 1;
  const leg = summary.legs[0] ?? { title: 'Bet', market: null, line: null };
  const perfY = P + 44 + betHeight(summary) + 30;
  const H = perfY + 46 + booksHeight(summary) + 86;

  const { canvas, ctx } = draw.create(W, H);
  outline(ctx, H, perfY);

  // ── Header: the brand, and the ticket number ─────────────────────────────
  const logo = await draw.logo();
  if (logo) {
    ctx.save();
    draw.rounded(ctx, P, P - 6, 38, 38, 10);
    ctx.clip();
    ctx.drawImage(logo, P, P - 6, 38, 38);
    ctx.restore();
  }
  const brandX = P + (logo ? 52 : 0);
  const brandW = caps(ctx, 'BetBuddies', brandX, P + 21, { size: 19, color: C.text2, spacing: 3.5 });
  caps(ctx, '·  Bet slip', brandX + brandW + 14, P + 21, { font: 'Inter SemiBold', size: 19, color: C.muted, spacing: 3.5 });
  if (code) {
    ctx.font = `20px "${MONO_SEMI}"`;
    ctx.fillStyle = C.dim;
    ctx.textAlign = 'right';
    ctx.fillText(`NO. ${code}`, W - P, P + 21);
    ctx.textAlign = 'left';
  }

  // ── The bet ──────────────────────────────────────────────────────────────
  let y = P + 44;
  if (single) {
    const captionWidth = caps(ctx, caption([summary.league, leg.market, leg.line, leg.period, leg.live ? 'Live' : null]), P, y + 50, { size: 21, color: C.redHot });
    // The headline is this book's bet; when its line is not the pick's, say so up here too.
    if (top.lineCheck === 'different') tag(ctx, 'Not the pick\'s line', P + captionWidth + 18, y + 48, GOLD);
    ctx.font = `86px "${MONO}"`;
    const priceText = printed(top.price);
    const priceWidth = ctx.measureText(priceText).width;
    headline(ctx, leg.title, P, y + 140, W - P * 2 - priceWidth - 40, 88);
    ctx.font = `86px "${MONO}"`;
    ctx.fillStyle = C.text;
    ctx.textAlign = 'right';
    ctx.fillText(priceText, W - P, y + 140);
    ctx.textAlign = 'left';
    const atWidth = caps(ctx, `at ${top.label}`, W - P, y + 186, { size: 17, color: C.muted, spacing: 2.5, align: 'right' });
    if (leg.matchup) {
      ctx.font = '26px "Inter Medium"';
      ctx.fillStyle = C.text2;
      draw.textClip(ctx, leg.matchup, P, y + 186, W - P * 2 - atWidth - 32);
    }
  } else {
    caps(ctx, caption([summary.league, 'Parlay', `${summary.legs.length} legs`]), P, y + 50, { size: 21, color: C.redHot });
    caps(ctx, `Legs at ${summary.legBook ?? top.label}`, W - P, y + 50, { size: 16, color: C.dim, spacing: 2.5, align: 'right' });
    let rowY = y + 70;
    summary.legs.slice(0, MAX_LEGS).forEach((item, index) => {
      if (index) {
        ctx.fillStyle = C.line;
        ctx.fillRect(P, rowY, W - P * 2, 2);
      }
      legRow(ctx, item, rowY + 2);
      rowY += LEG_ROW;
    });
    if (summary.legs.length > MAX_LEGS) caps(ctx, `+ ${summary.legs.length - MAX_LEGS} more legs`, P, rowY + 28, { size: 17, color: C.muted, spacing: 2.5 });
  }

  // ── The books ────────────────────────────────────────────────────────────
  y = perfY + 46;
  const showLine = summary.books.some((entry) => entry.line);
  const priceRight = W - P;
  const lineRight = W - P - 220;
  caps(ctx, 'Book', P, y + 16, { size: 15, color: C.dim });
  if (showLine) caps(ctx, 'Line', lineRight, y + 16, { size: 15, color: C.dim, align: 'right' });
  caps(ctx, single ? 'Price' : 'Parlay price', priceRight, y + 16, { size: 15, color: C.dim, align: 'right' });

  let rowY = y + 40;
  summary.books.slice(0, MAX_ROWS).forEach((entry, index) => {
    if (index) {
      ctx.fillStyle = C.line;
      ctx.fillRect(P, rowY, W - P * 2, 2);
    }
    chip(ctx, entry.mark, P, rowY + 14);
    ctx.font = '33px "Outfit SemiBold"';
    ctx.fillStyle = C.text;
    const nameRoom = (showLine ? lineRight - 150 : priceRight - 200) - (P + 70);
    const nameWidth = draw.textClip(ctx, entry.label, P + 70, rowY + 51, nameRoom);
    let x = P + 70 + nameWidth + 16;

    const tags = [];
    if (entry.asked) tags.push(['You asked', C.redHot]);
    if (entry.lineCheck === 'different') tags.push(['Different line', GOLD]);
    if (!entry.complete && entry.requested > 1) tags.push([`${entry.matched}/${entry.requested} legs`, C.muted]);
    for (const [text, color] of tags) x += tag(ctx, text, x, rowY + 47, color) + 10;

    if (entry.line) {
      ctx.font = `30px "${MONO_SEMI}"`;
      ctx.fillStyle = entry.lineCheck === 'different' ? GOLD : C.text2;
      ctx.textAlign = 'right';
      ctx.fillText(entry.line, lineRight, rowY + 50);
      ctx.textAlign = 'left';
    }
    ctx.font = `36px "${MONO}"`;
    ctx.fillStyle = entry.best ? C.green : C.text;
    ctx.textAlign = 'right';
    ctx.fillText(printed(entry.price), priceRight, rowY + 51);
    ctx.textAlign = 'left';

    // The stamp goes in the open space between the name and the numbers; with no room, the price is green on its own.
    if (entry.best) {
      const right = (showLine ? lineRight - 110 : priceRight - 170);
      const centre = right - 95;
      if (centre - 95 > x + 8) stamp(ctx, centre, rowY + 40);
    }
    rowY += ROW;
  });
  if (summary.books.length > MAX_ROWS) {
    const more = summary.books.length - MAX_ROWS;
    caps(ctx, `+ ${more} more ${more === 1 ? 'book' : 'books'}`, P, rowY + 32, { size: 17, color: C.muted, spacing: 2.5 });
  }

  // ── Fine print ───────────────────────────────────────────────────────────
  ctx.fillStyle = C.line;
  ctx.fillRect(P, H - 76, W - P * 2, 2);
  ctx.font = '20px "Inter Medium"';
  ctx.fillStyle = C.dim;
  ctx.fillText('Odds move. Check the slip in the book before you bet.', P, H - 34);
  caps(ctx, '21+', W - P, H - 34, { size: 19, color: C.muted, spacing: 2, align: 'right' });

  return draw.png(canvas);
}

module.exports = { renderTicket, W };
