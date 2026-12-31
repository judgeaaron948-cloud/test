'use strict';

/**
 * Public record pages, at dashboard.betbuddies.xyz/c/<link>.
 *
 * A capper who turns their page on in the dashboard gets a link anyone can
 * open without logging in. It shows their name and avatar, the server their
 * record is kept in, the numbers, and their graded picks. Pending picks are
 * only counted, so no pick is visible outside the server before it is graded.
 * The page is unlisted: only the capper hands the link out, and search engines
 * are asked not to index it.
 *
 * A page is gone (404) once its capper turns it off or is deactivated, the
 * server's admins turn public pages off, or BetBuddies leaves the server.
 *
 *   GET /c/:link            the page, ?period=all|year|30d|7d
 *   GET /c/:link/card.png   its link preview: the same card /mystats posts
 *
 * Rendered on the server, so link previews and visitors without JavaScript
 * see everything. Pages are cached for a minute, and dropped as soon as a
 * grade or a change to the capper or the server's settings could alter them.
 * Each visitor's address is rate limited.
 */

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const moment = require('moment');
const { Betslip, Capper } = require('../models');
const { getSettings } = require('../lib/settings');
const live = require('../lib/live');
const stats = require('../lib/stats');
const draw = require('../lib/cards/canvas');
const { renderProfile } = require('../lib/cards/profile');
const { chartRange } = require('../views/shared');
const record = require('./record');
const serialize = require('./serialize');
const { clientIp, limiter } = require('./http');
const logger = require('../lib/logger').child('dashboard');

const PAGE_TTL = 60_000;
const CARD_TTL = 10 * 60_000;
const MAX_CACHED = 300;
const SITE = 'https://betbuddies.xyz/';

// The chart is an ES module shared with the browser, so it is loaded once, lazily.
let chartModule = null;
const loadChart = () => {
  chartModule = chartModule ?? import(pathToFileURL(path.join(__dirname, 'public', 'chart.mjs')).href);
  return chartModule;
};

// ── Templates ───────────────────────────────────────────────────────────────

const RAW = Symbol('raw');
const raw = (value) => ({ [RAW]: String(value ?? '') });
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ESC[char]);

function part(value) {
  if (value === null || value === undefined || value === false) return '';
  if (Array.isArray(value)) return value.map(part).join('');
  if (typeof value === 'object' && RAW in value) return value[RAW];
  return escapeHtml(value);
}

/** Every value is escaped unless it was wrapped in raw(). */
function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, i) => { out += part(value) + strings[i + 1]; });
  return raw(out);
}

const safeUrl = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);

// ── Numbers and dates ───────────────────────────────────────────────────────

const MINUS = '\u2212';
const signed = (n, digits = 2) => `${n > 0 ? '+' : n < 0 ? MINUS : ''}${Math.abs(n).toFixed(digits)}`;
const units = (n) => `${signed(Number(n) || 0)}U`;
const finite = (n) => n !== null && n !== undefined && Number.isFinite(n);
const pct = (n, digits = 1) => (finite(n) ? `${n.toFixed(digits)}%` : '—');
const signedPct = (n) => (finite(n) ? `${signed(n, 1)}%` : '—');
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const dateOf = (value) => moment(value);
const shortDate = (value) => {
  const at = dateOf(value);
  return at.isValid() ? at.format(at.year() === moment().year() ? 'MMM D' : 'MMM D, YYYY') : '';
};

function streakText(streak) {
  if (!streak) return '—';
  return `${streak.type === 'win' ? 'W' : streak.type === 'loss' ? 'L' : 'P'}${streak.count}`;
}

const icon = (name, version, cls = '') => raw(`<svg class="i ${cls}" aria-hidden="true"><use href="/icons.svg?v=${encodeURIComponent(version)}#i-${name}"></use></svg>`);
const emoji = (src) => (safeUrl(src) ? html`<img class="emo" src="${src}" alt="" width="18" height="18" loading="lazy" decoding="async">` : '');

// ── The page ────────────────────────────────────────────────────────────────

function head({ title, shareTitle = title, description, url, image, version, status = 200 }) {
  return html`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#09090b">
  ${status === 200 ? html`<link rel="canonical" href="${url}">
  <meta property="og:type" content="profile">
  <meta property="og:site_name" content="BetBuddies">
  <meta property="og:title" content="${shareTitle}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}">
  ${image ? html`<meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="700">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${image}">` : html`<meta name="twitter:card" content="summary">`}` : ''}
  <link rel="icon" type="image/png" href="/favicon-64.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500;600&family=Inter:wght@400..700&family=Outfit:wght@500..800&display=swap">
  <link rel="stylesheet" href="/record.css?v=${version}">
  <script src="/record.js?v=${version}" defer></script>
</head>`;
}

function topBar(version, url = null) {
  return html`
  <header class="rp-top">
    <a class="rp-brand" href="${SITE}"><img src="/logo-128.png" alt="" width="34" height="34"><span>BetBuddies</span></a>
    <div class="rp-top-end">
      ${url ? html`<button class="rp-btn ghost" type="button" data-share="${url}" hidden>${icon('share-network', version)}<span data-share-label>Share</span></button>` : ''}
      <a class="rp-btn" href="${SITE}">${icon('discord-logo', version)}<span>Get BetBuddies</span></a>
    </div>
  </header>`;
}

function periodLinks(data, pageUrl) {
  return html`<nav class="rp-periods" aria-label="Period">
    ${data.periods.map((period) => {
      const href = period.value === 'all' ? pageUrl : `${pageUrl}?period=${period.value}`;
      const current = period.value === data.period;
      return html`<a href="${href}" class="${current ? 'on' : ''}" ${current ? raw('aria-current="page"') : ''}>${period.label}</a>`;
    })}
  </nav>`;
}

function statCells(s) {
  const cells = [
    { label: 'Win rate', value: pct(s.winRate), note: finite(s.avgImplied) && s.decided ? `break-even ${pct(s.avgImplied)}` : 'graded picks only' },
    {
      label: 'Edge',
      value: finite(s.edge) ? `${signed(s.edge, 1)} pts` : '—',
      note: finite(s.edge) ? (s.edge >= 0 ? 'beating the prices' : 'behind the prices') : 'win rate − break-even',
      tone: finite(s.edge) ? tone(s.edge) : '',
    },
    { label: 'Average odds', value: s.avgOdds ?? '—', note: finite(s.avgUnits) ? `${s.avgUnits.toFixed(2)}U a pick` : 'no graded picks' },
    { label: 'Streak', value: streakText(s.streak), note: s.longestWin ? `best run W${s.longestWin}` : 'pushes skip, not break', tone: s.streak ? (s.streak.type === 'win' ? 'up' : s.streak.type === 'loss' ? 'down' : '') : '' },
    { label: 'Best pick', value: s.biggestWin ? units(s.biggestWin.net) : '—', note: s.biggestWin ? s.biggestWin.title : 'no wins yet', tone: s.biggestWin ? 'up' : '' },
    { label: 'Pending', value: String(s.pending), note: s.pending ? 'private until graded' : 'nothing open' },
  ];
  return html`<section class="rp-stats" aria-label="Numbers">
    ${cells.map((cell) => html`<div class="rp-stat"><span>${cell.label}</span><b class="${cell.tone ?? ''}">${cell.value}</b><em>${cell.note}</em></div>`)}
  </section>`;
}

function formStrip(form) {
  if (!form.length) return '';
  const letter = { win: 'W', loss: 'L', push: 'P' };
  return html`<section class="rp-form" aria-labelledby="rp-form-title">
    <h2 id="rp-form-title">Last ${plural(form.length, 'graded pick')}</h2>
    <div class="rp-form-body">
      <ol class="rp-form-strip">
        ${form.map((entry) => html`<li class="${entry.status}" title="${shortDate(entry.at)} · ${entry.title} · ${units(entry.net)}"><span aria-hidden="true">${letter[entry.status] ?? '·'}</span><span class="sr">${entry.status} ${units(entry.net)}, ${entry.title}</span></li>`)}
      </ol>
      <p class="rp-form-key" aria-hidden="true"><span>Oldest</span><span>Latest</span></p>
    </div>
  </section>`;
}

function splitTable(title, rows, scale) {
  if (!rows.length) return '';
  return html`<section class="rp-split">
    <h2>${title}</h2>
    <ul>
      ${rows.map((row) => {
        const width = scale ? Math.min(100, (Math.abs(row.profit) / scale) * 100) : 0;
        return html`<li>
          <span class="rp-split-name">${emoji(row.icon)}<b>${row.key}</b></span>
          <span class="rp-split-record">${row.record}</span>
          <span class="rp-split-bar ${tone(row.profit)}" aria-hidden="true"><i style="width:${width.toFixed(1)}%"></i></span>
          <span class="rp-split-profit ${tone(row.profit)}">${units(row.profit)}</span>
          <span class="rp-split-roi">${signedPct(row.roi)}</span>
        </li>`;
      })}
    </ul>
  </section>`;
}

function ticket(pick, version) {
  const posted = dateOf(pick.postedAt);
  const stamp = { win: 'Win', loss: 'Loss', push: 'Push' }[pick.status] ?? pick.statusLabel;
  return html`<li class="ticket ${pick.status}">
    <div class="t-stub" aria-label="Posted ${posted.isValid() ? posted.format('MMMM D, YYYY') : ''}">
      <span class="t-mon">${posted.isValid() ? posted.format('MMM') : ''}</span>
      <span class="t-day">${posted.isValid() ? posted.format('D') : ''}</span>
      ${posted.isValid() && posted.year() !== moment().year() ? html`<span class="t-year">${posted.format('YYYY')}</span>` : ''}
    </div>
    <div class="t-body">
      <p class="t-meta">${emoji(pick.sport.icon)}<span>${pick.sport.value}</span><i>·</i><span>${pick.betType.value}</span><i>·</i>${emoji(pick.platform.icon)}<span>${pick.platform.value}</span>${pick.imported ? html`<span class="t-tag">Imported</span>` : ''}</p>
      <h3 class="t-title">${pick.title}</h3>
      ${pick.pick ? html`<p class="t-pick">${pick.pick}</p>` : ''}
      ${pick.legs.length ? html`<ol class="t-legs">${pick.legs.map((leg) => html`<li><span>${leg.description}</span><b>${leg.odds}</b></li>`)}</ol>` : ''}
      <p class="t-stake">${icon('coins', version)}<span><b>${pick.units}U</b> at <b>${pick.odds}</b></span></p>
    </div>
    <div class="t-result">
      <span class="t-stamp">${stamp}</span>
      <b class="${tone(pick.net)}">${units(pick.net)}</b>
    </div>
  </li>`;
}

/**
 * The whole page.
 * @param {object} input
 * @param {object} input.capper  the capper row
 * @param {{ name: string, icon: string|null }} input.server
 * @param {string} input.avatar
 * @param {object} input.data    record.buildRecord()
 * @param {string} input.url     this page, without the period
 * @param {string|null} input.image  the preview image, or null when cards cannot be drawn
 * @param {Function} input.curveSvg  the shared chart
 * @param {string} input.version     asset version
 */
function renderPage({ capper, server, avatar, data, url, image, curveSvg, version }) {
  const name = capper.displayName || capper.username;
  const s = data.stats;
  const hasRecord = s.settled > 0;
  const title = hasRecord ? `${name} · ${units(s.profit)} · ${s.record}` : `${name} · Capper record`;
  const description = hasRecord
    ? `${name}'s record in ${server.name}, ${data.periodLabel.toLowerCase()}: ${units(s.profit)} profit, ${signedPct(s.roi)} ROI and a ${pct(s.winRate)} win rate over ${plural(s.settled, 'graded pick')}. Tracked by BetBuddies.`
    : `${name}'s picks in ${server.name}, tracked by BetBuddies.`;
  const chart = hasRecord ? curveSvg(data.curve, { id: 'rp', height: 280, label: `Profit, ${data.periodLabel.toLowerCase()}` }) : '';
  const first = data.curve[0]?.at;
  const scale = Math.max(0, ...[...data.sports, ...data.betTypes].map((row) => Math.abs(row.profit)));
  const since = data.since ? dateOf(data.since) : null;
  const profitTone = tone(s.profit);

  return html`${head({ title: `${title} | BetBuddies`, shareTitle: title, description, url, image, version })}
<body>
  ${topBar(version, url)}
  <main class="rp" id="main">
    <section class="rp-id">
      <img class="rp-av" src="${safeUrl(avatar) ?? serialize.defaultAvatar(capper.userId)}" alt="" width="104" height="104">
      <div class="rp-id-text">
        <p class="rp-eyebrow">${icon('seal-check', version)}Tracked record</p>
        <h1>${name}</h1>
        <p class="rp-where">
          ${capper.tier ? html`<span class="rp-tier">${capper.tier}</span>` : ''}
          <span>Picks posted in</span>
          ${server.icon && safeUrl(server.icon) ? html`<img class="rp-server" src="${server.icon}" alt="" width="22" height="22">` : ''}
          <b>${server.name}</b>
          ${since?.isValid() ? html`<span class="rp-dot">·</span><span>since ${since.format('MMMM YYYY')}</span>` : ''}
        </p>
        ${capper.bio ? html`<p class="rp-bio">${capper.bio}</p>` : ''}
      </div>
    </section>

    <section class="rp-board ${profitTone}" aria-label="Profit">
      <div class="rp-board-head">
        <div class="rp-board-number">
          <p class="rp-label">Profit · ${data.periodLabel}</p>
          <p class="rp-profit ${profitTone}">${units(s.profit)}</p>
          <p class="rp-sub">${hasRecord
    ? html`<b>${signedPct(s.roi)}</b> ROI<i>·</i><b>${s.record}</b><i>·</i>${plural(s.settled, 'graded pick')}`
    : html`No graded picks ${data.period === 'all' ? 'yet' : `in ${data.periodLabel.toLowerCase()}`}`}</p>
        </div>
        ${periodLinks(data, url)}
      </div>
      ${chart ? html`<div class="rp-curve">${raw(chart)}</div>
      <div class="rp-curve-foot"><span>${first ? shortDate(first) : ''}</span><span>Today</span></div>`
    : html`<div class="rp-empty">${icon('chart-line-up', version)}<p>${data.period === 'all' ? 'The curve starts with the first graded pick.' : 'Nothing was graded in this period. Try a longer one.'}</p></div>`}
      ${data.windows.some((window) => window.settled) ? html`<p class="rp-windows">${data.windows.map((window) => html`<span><em>${window.label}</em><b class="${tone(window.profit)}">${units(window.profit)}</b></span>`)}</p>` : ''}
    </section>

    ${hasRecord ? statCells(s) : ''}
    ${formStrip(data.form)}

    ${data.sports.length || data.betTypes.length ? html`<div class="rp-cols">
      ${splitTable('By sport', data.sports, scale)}
      ${splitTable('By bet type', data.betTypes, scale)}
    </div>` : ''}

    ${data.picks.length ? html`<section class="rp-receipts" aria-labelledby="rp-picks-title">
      <div class="rp-section-head">
        <h2 id="rp-picks-title">Graded picks</h2>
        <span>${data.picks.length < s.settled ? `Latest ${data.picks.length} of ${s.settled.toLocaleString('en-US')}` : plural(data.picks.length, 'pick')}</span>
      </div>
      <ol class="rp-tickets">${data.picks.map((pick) => ticket(pick, version))}</ol>
    </section>` : ''}

    <section class="rp-how" aria-labelledby="rp-how-title">
      <h2 id="rp-how-title">How this record is kept</h2>
      <ul>
        <li>${icon('clock', version)}<span><b>Stamped when posted.</b> Picks are posted in Discord through BetBuddies, which records the moment each one went up.</span></li>
        <li>${icon('lock-simple', version)}<span><b>Locked once graded.</b> A graded pick can't be edited. Only the server's admins can undo a grade or remove a graded pick.</span></li>
        <li>${icon('chart-line-up', version)}<span><b>Worked out, never typed.</b> Every number here is calculated from the picks themselves. Nobody enters a total by hand.</span></li>
        ${data.imported ? html`<li>${icon('info', version)}<span><b>${plural(data.imported, 'imported pick')}.</b> ${data.imported === 1 ? 'It was' : 'They were'} brought in from an earlier betting log rather than posted in Discord, and ${data.imported === 1 ? 'is' : 'are'} marked Imported.</span></li>` : ''}
      </ul>
      <p class="rp-fine">BetBuddies tracks picks. It never places bets or handles money, and past results do not promise future ones. Please bet responsibly.</p>
    </section>
  </main>
  <footer class="rp-foot">
    <span>Updated <time datetime="${new Date().toISOString()}" data-local>${moment.utc().format('MMM D, YYYY, HH:mm [UTC]')}</time></span>
    <a href="${SITE}">Track your own picks with BetBuddies ${icon('arrow-square-out', version)}</a>
  </footer>
</body>
</html>`[RAW];
}

/** The page every missing, private or switched-off record gets. */
function renderMissing(version) {
  return html`${head({ title: 'This record is not public | BetBuddies', description: 'This BetBuddies record page is not available.', version, status: 404 })}
<body class="rp-missing-body">
  ${topBar(version)}
  <main class="rp rp-missing">
    <img src="/logo-128.png" alt="" width="72" height="72">
    <h1>This record is not public</h1>
    <p>The capper may have turned their page off, or the server it belongs to has public records switched off. Ask them for a new link.</p>
    <a class="rp-btn" href="${SITE}">${icon('house', version)}<span>Go to betbuddies.xyz</span></a>
  </main>
</body>
</html>`[RAW];
}

// ── Serving ─────────────────────────────────────────────────────────────────

/** A small time-limited cache that can drop everything for one server. */
function cache(ttl) {
  const entries = new Map();
  return {
    get(key) {
      const hit = entries.get(key);
      if (hit && hit.expires > Date.now()) return hit.value;
      entries.delete(key);
      return null;
    },
    set(key, guildId, value) {
      entries.delete(key);
      entries.set(key, { guildId, value, expires: Date.now() + ttl });
      if (entries.size > MAX_CACHED) entries.delete(entries.keys().next().value);
    },
    dropGuild(guildId) {
      for (const [key, entry] of entries) if (entry.guildId === guildId) entries.delete(key);
    },
    get size() { return entries.size; },
  };
}

/**
 * @param {object} options
 * @param {object} options.client  the bot
 * @param {string} options.base    the dashboard's address, e.g. https://dashboard.betbuddies.xyz
 * @param {string} options.version asset version for cache busting
 */
function createRecordPages({ client, base, version }) {
  const pages = cache(PAGE_TTL);
  const cards = cache(CARD_TTL);
  const visits = limiter({ windowMs: 60_000, max: 90 });
  // A capper switching their page off, being deactivated, or an admin closing
  // public pages takes effect at once. So does a grade, undo or delete: each
  // one rebuilds the capper's cached totals, which announces 'cappers'. A tail
  // click only announces 'picks', and changes nothing these pages show.
  const unsubscribe = live.subscribe((event) => {
    if (event.kind !== 'cappers' && event.kind !== 'settings') return;
    pages.dropGuild(event.guildId);
    cards.dropGuild(event.guildId);
  });

  /** The capper behind a link, when their page may be shown. */
  async function find(slug) {
    if (!record.isSlug(slug)) return null;
    const capper = await Capper.findOne({ publicSlug: slug });
    if (!capper || capper.active === false) return null;
    const guild = client.guilds.cache.get(capper.guildId);
    if (!guild) return null;
    const settings = await getSettings(capper.guildId);
    if (settings?.publicProfiles === false) return null;
    return { capper, guild };
  }

  const send = (req, res, status, body, headers) => {
    res.writeHead(status, { 'X-Robots-Tag': 'noindex', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const missing = (req, res) => send(req, res, 404, renderMissing(version), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });

  async function page(req, res, slug, url) {
    const period = record.periodOf(url.searchParams.get('period'));
    const key = `${slug}|${period}`;
    const cached = pages.get(key);
    if (cached) return send(req, res, 200, cached, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' });

    const found = await find(slug);
    if (!found) return missing(req, res);
    const { capper, guild } = found;
    const [bets, user, chart] = await Promise.all([
      Betslip.find({ guildId: capper.guildId, capperId: capper.userId }, { order: 'desc' }),
      client.users.fetch(capper.userId).catch(() => null),
      loadChart(),
    ]);
    const data = record.buildRecord(bets, { period });
    const pageUrl = `${base}/c/${slug}`;
    const image = draw.available()
      ? `${pageUrl}/card.png?${new URLSearchParams({ ...(period === 'all' ? {} : { period }), v: record.version(bets) })}`
      : null;
    const body = renderPage({
      capper,
      server: { name: guild.name, icon: serialize.guildIcon(guild, 64) },
      avatar: user?.displayAvatarURL?.({ extension: 'webp', size: 256 }) ?? serialize.defaultAvatar(capper.userId),
      data,
      url: pageUrl,
      image,
      curveSvg: chart.curveSvg,
      version,
    });
    pages.set(key, capper.guildId, body);
    return send(req, res, 200, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' });
  }

  async function card(req, res, slug, url) {
    const period = record.periodOf(url.searchParams.get('period'));
    const key = `${slug}|${period}`;
    const cached = cards.get(key);
    const headers = { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=600' };
    if (cached) return send(req, res, 200, cached, headers);

    const found = await find(slug);
    if (!found) return send(req, res, 404, 'Not found.', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    const { capper, guild } = found;
    const [allBets, user] = await Promise.all([
      Betslip.find({ guildId: capper.guildId, capperId: capper.userId }, { order: 'desc' }),
      client.users.fetch(capper.userId).catch(() => null),
    ]);
    const bets = stats.filterByPeriod(allBets, period);
    const png = await renderProfile({
      name: capper.displayName || capper.username,
      subtitle: `${guild.name}  ·  ${record.periodLabel(period)}`,
      avatarUrl: user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? null,
      stats: stats.computeStats(bets),
      series: stats.profitSeries(bets),
      range: chartRange(bets, period),
    }).catch((error) => {
      logger.warn(`Record card for ${slug} failed: ${error.message}`);
      return null;
    });
    if (!png) return send(req, res, 404, 'Not found.', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    cards.set(key, capper.guildId, png);
    return send(req, res, 200, png, headers);
  }

  /** Answer anything under /c/. Returns false for every other path. */
  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/c/')) return false;
    const match = /^\/c\/([^/]{1,64})(\/card\.png)?\/?$/.exec(url.pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(req, res, 405, 'That is not allowed here.', { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      return true;
    }
    if (!visits.allow(clientIp(req))) {
      send(req, res, 429, 'Too many requests. Try again in a minute.', { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' });
      return true;
    }
    if (!match) {
      missing(req, res);
      return true;
    }
    const slug = match[1].toLowerCase();
    if (match[2]) await card(req, res, slug, url);
    else await page(req, res, slug, url);
    return true;
  }

  return { handle, close: unsubscribe, cacheSizes: () => ({ pages: pages.size, cards: cards.size }) };
}

module.exports = { createRecordPages, renderPage, renderMissing, html, raw };
