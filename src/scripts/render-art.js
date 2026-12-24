'use strict';

/**
 * Render the Discord artwork in assets/discord/art.html to PNGs with a
 * headless Chromium (Edge or Chrome). Set CHROME_PATH to use a specific one.
 *
 *   node src/scripts/render-art.js            every variant
 *   node src/scripts/render-art.js welcome    just one
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const DIR = path.join(__dirname, '..', '..', 'assets', 'discord');
const TEMPLATE = path.join(DIR, 'art.html');

// Discord shows embed images up to about 520px wide; 3:1 headers read well.
const SIZES = {
  banner: [960, 540],
  welcome: [1200, 400],
  rules: [1200, 400],
  guide: [1200, 400],
  faq: [1200, 400],
  roles: [1200, 400],
  tickets: [1200, 400],
  vip: [1200, 400],
  'announce-general': [1200, 300],
  'announce-coverage': [1200, 300],
  'announce-feature': [1200, 300],
  'announce-vip': [1200, 300],
  'announce-event': [1200, 300],
  'announce-important': [1200, 300],
};

function browser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Chromium browser found. Set CHROME_PATH.');
  return found;
}

function render(name, exe, profile) {
  const [width, height] = SIZES[name];
  const out = path.join(DIR, `${name}.png`);
  const url = `${pathToFileURL(TEMPLATE).href}#${name}`;
  const result = spawnSync(exe, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--allow-file-access-from-files', `--user-data-dir=${profile}`, '--virtual-time-budget=7000',
    `--window-size=${width},${height}`, `--screenshot=${out}`, url,
  ], { encoding: 'utf8' });

  if (!fs.existsSync(out)) throw new Error(`Rendering ${name} failed: ${result.stderr?.slice(-400)}`);
  console.log(`✔ ${name}.png ${width}×${height} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
}

function main() {
  const exe = browser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-art-'));
  const wanted = process.argv.slice(2);
  const names = wanted.length ? wanted : Object.keys(SIZES);

  try {
    for (const name of names) {
      if (!SIZES[name]) throw new Error(`Unknown variant "${name}". Known: ${Object.keys(SIZES).join(', ')}`);
      render(name, exe, profile);
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main();
