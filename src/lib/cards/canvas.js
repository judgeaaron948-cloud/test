'use strict';

/**
 * Drawing helpers shared by the image cards and the emoji renderer.
 *
 * @napi-rs/canvas ships prebuilt binaries, but a host without one for its
 * platform should lose the images, not the bot, so it is loaded lazily and
 * every caller checks `available()` first.
 *
 * Fonts are the website's: Outfit for display text, Inter for labels, and
 * IBM Plex Mono for printed numbers, as on the record pages (assets/fonts,
 * SIL Open Font Licence).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const FONT_DIR = path.join(ROOT, 'assets', 'fonts');
const ICON_FILE = path.join(ROOT, 'assets', 'icons', 'phosphor.json');
const LOGO_FILE = path.join(ROOT, 'assets', 'brand', 'logo-128.png');

const FONTS = [
  ['Outfit-SemiBold.ttf', 'Outfit SemiBold'],
  ['Outfit-Bold.ttf', 'Outfit Bold'],
  ['Outfit-ExtraBold.ttf', 'Outfit ExtraBold'],
  ['Inter-Medium.ttf', 'Inter Medium'],
  ['Inter-SemiBold.ttf', 'Inter SemiBold'],
  ['Inter-Bold.ttf', 'Inter Bold'],
  ['IBMPlexMono-SemiBold.ttf', 'Plex Mono SemiBold'],
  ['IBMPlexMono-Bold.ttf', 'Plex Mono Bold'],
];

/** The card palette: the website's, around the logo red. */
const C = {
  bg: '#0E0E11',
  panel: '#15151A',
  panelHi: '#1B1B21',
  line: 'rgba(255,255,255,0.07)',
  text: '#F4F4F6',
  text2: '#C9C9D1',
  muted: '#8D8D99',
  dim: '#5F5F6B',
  red: '#D42735',
  redHot: '#FF4D6D',
  green: '#3DDC84',
  loss: '#FF5A5F',
  gold: '#F5B942',
  silver: '#C7CCD4',
  bronze: '#D08A56',
  ice: '#6CC4FF',
  orange: '#FF7A3D',
};

let lib;
let fontsReady = false;

/** The canvas module, or null when it cannot load on this host. */
function load() {
  if (lib === undefined) {
    try {
      lib = require('@napi-rs/canvas');
    } catch {
      lib = null;
    }
  }
  if (lib && !fontsReady) {
    for (const [file, family] of FONTS) {
      const full = path.join(FONT_DIR, file);
      if (fs.existsSync(full)) lib.GlobalFonts.registerFromPath(full, family);
    }
    fontsReady = true;
  }
  return lib;
}

const available = () => Boolean(load());

// ── Icons ───────────────────────────────────────────────────────────────────

let iconPaths = null;
const pathCache = new Map();

/** Path2D objects for a Phosphor icon (256 grid), from assets/icons/phosphor.json. */
function iconPath(name) {
  if (!iconPaths) iconPaths = fs.existsSync(ICON_FILE) ? JSON.parse(fs.readFileSync(ICON_FILE, 'utf8')) : {};
  if (!pathCache.has(name)) {
    const data = iconPaths[name];
    pathCache.set(name, data ? data.map((d) => new (load().Path2D)(d)) : null);
  }
  return pathCache.get(name);
}

/** Draw path data (strings or Path2D) from a 256 grid into a `size` box at x, y. */
function drawPaths(ctx, paths, x, y, size, color) {
  if (!paths) return;
  const { Path2D } = load();
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 256, size / 256);
  ctx.fillStyle = color;
  for (const item of paths) ctx.fill(typeof item === 'string' ? new Path2D(item) : item);
  ctx.restore();
}

const drawIcon = (ctx, name, x, y, size, color) => drawPaths(ctx, iconPath(name), x, y, size, color);

// ── Shapes and text ─────────────────────────────────────────────────────────

function rounded(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function panel(ctx, x, y, w, h, { r = 24, fill = C.panel, stroke = C.line } = {}) {
  rounded(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

/** Set a font, shrinking it until `text` fits `maxWidth`. Returns the size used. */
function fitFont(ctx, text, family, size, maxWidth, min = Math.round(size * 0.55)) {
  let current = size;
  ctx.font = `${current}px "${family}"`;
  while (current > min && ctx.measureText(text).width > maxWidth) {
    current -= 2;
    ctx.font = `${current}px "${family}"`;
  }
  return current;
}

/** Draw text with an ellipsis if it is wider than `maxWidth`. */
function textClip(ctx, text, x, y, maxWidth) {
  let value = String(text ?? '');
  if (ctx.measureText(value).width > maxWidth) {
    while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) value = value.slice(0, -1);
    value = `${value.trimEnd()}…`;
  }
  ctx.fillText(value, x, y);
  return ctx.measureText(value).width;
}

function label(ctx, text, x, y, { color = C.muted, size = 20, spacing = 2.5 } = {}) {
  ctx.font = `${size}px "Inter SemiBold"`;
  ctx.fillStyle = color;
  ctx.letterSpacing = `${spacing}px`;
  ctx.fillText(String(text).toUpperCase(), x, y);
  ctx.letterSpacing = '0px';
}

// ── Images ──────────────────────────────────────────────────────────────────

const imageCache = new Map(); // url → { image, expiresAt }
const IMAGE_TTL = 30 * 60 * 1000;

/** Fetch and decode an image, cached, with a short timeout. Null on any failure. */
async function image(url, { timeout = 2500 } = {}) {
  // Tests and previews run offline: avatars fall back to initials.
  if (!url || !load() || process.env.CARDS_OFFLINE === '1') return null;
  const hit = imageCache.get(url);
  if (hit && hit.expiresAt > Date.now()) return hit.image;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return null;
    const decoded = await load().loadImage(Buffer.from(await response.arrayBuffer()));
    if (imageCache.size > 500) imageCache.delete(imageCache.keys().next().value);
    imageCache.set(url, { image: decoded, expiresAt: Date.now() + IMAGE_TTL });
    return decoded;
  } catch {
    return null;
  }
}

let logoImage;
async function logo() {
  if (logoImage === undefined) {
    logoImage = fs.existsSync(LOGO_FILE) && load() ? await load().loadImage(fs.readFileSync(LOGO_FILE)).catch(() => null) : null;
  }
  return logoImage;
}

/** A round avatar with an optional ring; initials when the image is missing. */
function avatar(ctx, img, x, y, size, { ring = null, ringWidth = 4, name = '?' } = {}) {
  const cx = x + size / 2;
  const cy = y + size / 2;
  if (ring) {
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2 + ringWidth + 2, 0, Math.PI * 2);
    ctx.fillStyle = ring;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2 + 2, 0, Math.PI * 2);
    ctx.fillStyle = C.bg;
    ctx.fill();
  }
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    ctx.drawImage(img, x, y, size, size);
  } else {
    ctx.fillStyle = '#2A2A33';
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = C.text2;
    ctx.font = `${Math.round(size * 0.42)}px "Outfit Bold"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(name).trim().slice(0, 1).toUpperCase() || '?', cx, cy + 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();
}

/** Card background: near black with a soft glow of the accent colour. */
function background(ctx, w, h, accent = C.red) {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(w * 0.86, -h * 0.1, 0, w * 0.86, -h * 0.1, w * 0.75);
  glow.addColorStop(0, withAlpha(accent, 0.26));
  glow.addColorStop(1, withAlpha(accent, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.line;
  rounded(ctx, 1, 1, w - 2, h - 2, 28);
  ctx.stroke();
}

/** The logo and wordmark, right-aligned at (right, y). */
async function brandMark(ctx, right, y) {
  const img = await logo();
  ctx.font = '26px "Outfit Bold"';
  const word = 'BetBuddies';
  const width = ctx.measureText(word).width;
  ctx.fillStyle = C.text2;
  ctx.fillText(word, right - width, y + 34);
  if (img) {
    ctx.save();
    rounded(ctx, right - width - 62, y + 4, 48, 48, 12);
    ctx.clip();
    ctx.drawImage(img, right - width - 62, y + 4, 48, 48);
    ctx.restore();
  }
}

function withAlpha(hexColor, alpha) {
  const value = hexColor.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

function create(width, height) {
  const canvas = load().createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';
  return { canvas, ctx };
}

const png = (canvas) => canvas.toBuffer('image/png');

module.exports = {
  C,
  load,
  available,
  create,
  png,
  iconPath,
  drawPaths,
  drawIcon,
  rounded,
  panel,
  fitFont,
  textClip,
  label,
  image,
  logo,
  avatar,
  background,
  brandMark,
  withAlpha,
};
