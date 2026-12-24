'use strict';

/**
 * Render the bot's emoji set (src/config/emoji.js) and upload it as
 * application emoji.
 *
 *   npm run emoji                 render, then upload anything not uploaded yet
 *   npm run emoji -- render       only write assets/emoji/*.png
 *   npm run emoji -- upload       only upload the PNGs already rendered
 *   npm run emoji -- --replace    also re-upload emoji whose artwork changed
 *
 * IDs are written to src/config/emoji-ids.json as each upload finishes, so an
 * interrupted run resumes where it stopped. Emoji the app already has under
 * other names are never touched.
 *
 * Icons: Phosphor (fill weight), MIT licence, from @phosphor-icons/core.
 * Drawn with @napi-rs/canvas, so no browser is needed.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SET = require('../config/emoji');
const draw = require('../lib/cards/canvas');

const ROOT = path.join(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'assets', 'emoji');
const IDS_FILE = path.join(ROOT, 'src', 'config', 'emoji-ids.json');
const UPLOADED_FILE = path.join(OUT_DIR, 'uploaded.json');
const SIZE = 128;

// ── Artwork ─────────────────────────────────────────────────────────────────

// The package's exports hide its asset folder, so find it on disk.
const PHOSPHOR = path.join(ROOT, 'node_modules', '@phosphor-icons', 'core', 'assets');

/** Path to a Phosphor SVG; regular weight files carry no suffix. */
const iconFile = (name, weight = 'fill') =>
  path.join(PHOSPHOR, weight, weight === 'regular' ? `${name}.svg` : `${name}-${weight}.svg`);

function iconBody(name, weight) {
  if (!fs.existsSync(PHOSPHOR)) throw new Error('Run npm install first: the icons come from @phosphor-icons/core.');
  const file = iconFile(name, weight);
  if (!fs.existsSync(file)) throw new Error(`Phosphor has no ${weight ?? 'fill'} icon called "${name}"`);
  return fs.readFileSync(file, 'utf8').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
}

const hex = (value) => value.replace('#', '').match(/../g).map((part) => parseInt(part, 16));
const toHex = (rgb) => `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, amount) => toHex(hex(a).map((part, i) => part + (hex(b)[i] - part) * amount));

/** Greys get a plain tile; colours tint it slightly, like the website's icon chips. */
function isNeutral(color) {
  const [r, g, b] = hex(color);
  return Math.max(r, g, b) - Math.min(r, g, b) < 40;
}

const iconPathData = (entry) => [...iconBody(entry.icon, entry.weight).matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((match) => match[1]);

function drawTile(ctx, color) {
  const tint = isNeutral(color) ? 0 : 1;
  const gradient = ctx.createLinearGradient(0, 0, 0, SIZE);
  gradient.addColorStop(0, mix('#2B2C31', color, 0.17 * tint));
  gradient.addColorStop(1, mix('#1C1D21', color, 0.09 * tint));
  draw.rounded(ctx, 0, 0, SIZE, SIZE, 30);
  ctx.fillStyle = gradient;
  ctx.fill();
  draw.rounded(ctx, 1.5, 1.5, SIZE - 3, SIZE - 3, 28.5);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.stroke();
}

/** One emoji as a 128px PNG. */
function paint(entry) {
  const { canvas, ctx } = draw.create(SIZE, SIZE);
  const icon = (box) => draw.drawPaths(ctx, iconPathData(entry), (SIZE - box) / 2, (SIZE - box) / 2, box, entry.color);

  if (entry.kind === 'tile') {
    drawTile(ctx, entry.color);
    icon(84);
  } else if (entry.kind === 'glyph') {
    icon(116);
  } else if (entry.kind === 'button') {
    icon(120);
  } else if (entry.kind === 'monogram') {
    drawTile(ctx, entry.color);
    const size = { 1: 76, 2: 60, 3: 46 }[entry.text.length] ?? 40;
    draw.fitFont(ctx, entry.text, 'Outfit ExtraBold', size, SIZE - 22);
    ctx.fillStyle = entry.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.letterSpacing = entry.text.length > 1 ? '-1px' : '0px';
    ctx.fillText(entry.text, SIZE / 2, SIZE / 2 + 3);
  } else {
    throw new Error(`Unknown emoji kind "${entry.kind}" for ${entry.name}`);
  }
  return draw.png(canvas);
}

function render() {
  if (!draw.available()) throw new Error('The canvas library did not load; run npm install.');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const entry of SET.ALL) fs.writeFileSync(path.join(OUT_DIR, `${entry.name}.png`), paint(entry));
  console.log(`Rendered ${SET.ALL.length} emoji into ${path.relative(ROOT, OUT_DIR)}`);
  writeIconPaths();
}

// ── Icon paths for the image cards ─────────────────────────────────────────

const ICON_PATHS = path.join(ROOT, 'assets', 'icons', 'phosphor.json');

/**
 * The image cards draw the same icons as the emoji, from their SVG paths.
 * Writing them to one small JSON file keeps the Phosphor package a build-time
 * dependency only. Keys are `name` (fill weight) or `name@weight`.
 */
function writeIconPaths() {
  const icons = new Map();
  for (const entry of SET.ALL) {
    if (!entry.icon) continue;
    const key = entry.weight ? `${entry.icon}@${entry.weight}` : entry.icon;
    if (icons.has(key)) continue;
    const body = iconBody(entry.icon, entry.weight);
    icons.set(key, [...body.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((match) => match[1]));
  }
  fs.mkdirSync(path.dirname(ICON_PATHS), { recursive: true });
  const sorted = Object.fromEntries([...icons].sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(ICON_PATHS, `${JSON.stringify(sorted)}\n`);
  console.log(`Wrote ${icons.size} icon paths to ${path.relative(ROOT, ICON_PATHS)}`);
}

// ── Upload ──────────────────────────────────────────────────────────────────

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
const writeJson = (file, value) => {
  const sorted = Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
};

async function upload({ replace }) {
  require('dotenv').config({ path: path.join(ROOT, '.env') });
  const token = process.env.DISCORD_TOKEN;
  const appId = process.env.CLIENT_ID;
  if (!token || !appId) throw new Error('DISCORD_TOKEN and CLIENT_ID must be set in .env');

  const { REST, Routes } = require('discord.js');
  const rest = new REST({ version: '10' }).setToken(token);

  const { items } = await rest.get(Routes.applicationEmojis(appId));
  const existing = new Map(items.map((item) => [item.name, item]));
  const uploaded = readJson(UPLOADED_FILE);
  const ids = {};
  for (const entry of SET.ALL) if (existing.has(entry.name)) ids[entry.name] = existing.get(entry.name).id;

  let created = 0;
  let replaced = 0;
  for (const entry of SET.ALL) {
    const file = path.join(OUT_DIR, `${entry.name}.png`);
    if (!fs.existsSync(file)) throw new Error(`${path.relative(ROOT, file)} is missing; run npm run emoji -- render`);
    const data = fs.readFileSync(file);
    const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
    let current = existing.get(entry.name);

    if (current && uploaded[entry.name] === hash) continue;
    if (current && !replace) {
      uploaded[entry.name] ??= hash;
      continue;
    }
    if (current) {
      await rest.delete(Routes.applicationEmoji(appId, current.id));
      replaced += 1;
    }

    current = await rest.post(Routes.applicationEmojis(appId), {
      body: { name: entry.name, image: `data:image/png;base64,${data.toString('base64')}` },
    });
    created += 1;
    ids[entry.name] = current.id;
    uploaded[entry.name] = hash;
    writeJson(IDS_FILE, ids);
    writeJson(UPLOADED_FILE, uploaded);
    process.stdout.write(`\r${created} uploaded (${entry.name})            `);
  }

  writeJson(IDS_FILE, ids);
  writeJson(UPLOADED_FILE, uploaded);
  const missing = SET.ALL.filter((entry) => !ids[entry.name]).map((entry) => entry.name);
  console.log(`\nApplication emoji: ${created} uploaded${replaced ? ` (${replaced} replaced)` : ''}, `
    + `${Object.keys(ids).length} of ${SET.ALL.length} ready.${missing.length ? ` Missing: ${missing.join(', ')}` : ''}`);
  console.log('Restart the bot to use them.');
}

async function main() {
  const args = process.argv.slice(2);
  const replace = args.includes('--replace');
  const only = args.find((arg) => !arg.startsWith('--'));

  if (only !== 'upload') render();
  if (only !== 'render') await upload({ replace });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { paint, render, upload, iconFile };
