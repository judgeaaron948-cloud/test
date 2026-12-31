'use strict';

/**
 * Slip pages on our own domain, at dashboard.betbuddies.xyz/s/<code> (or the
 * domain in SLIP_LINK_URL). The slip links reply sends its buttons here
 * instead of to the slip service's pages.
 *
 *   GET /s/:code            the slip as a ticket: the bet, then every book with
 *                           its line and price, best price stamped (?book= marks
 *                           the one the member asked for)
 *   GET /s/:code/:book      on to that book through the slip service's own link,
 *                           which carries the partner attribution unchanged
 *   GET /s/:code/card.png   the ticket image, for link previews
 *
 * Rendered on the server, from the slip as it was matched: the prices on the
 * page are the ones from that moment, and it says when that was. Anyone with
 * the link can open it; it is unlisted and asks search engines to stay away.
 * A slip is gone after seven days, when its games are over. Each visitor's
 * address is rate limited.
 */

const slipShares = require('../services/slipShares');
const slipLinks = require('../lib/slipLinks');
const { renderTicket } = require('../lib/cards/ticket');
const { clientIp, limiter, redirect } = require('./http');
const logger = require('../lib/logger').child('dashboard');

const SITE = 'https://betbuddies.xyz/';
const CARD_TTL = 10 * 60_000;
const MAX_CARDS = 200;
const PATH = /^\/s\/([A-Za-z0-9]{8})(?:\/([a-z0-9]{1,40}|card\.png))?\/?$/;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESC[char]);
// Prices print with a true minus sign, as on the ticket image.
const printed = (value) => esc(String(value ?? '—').replace(/^-/, '\u2212'));

function when(iso) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return null;
  const text = at.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });
  return `<time datetime="${esc(at.toISOString())}" data-local>${esc(text)}</time>`;
}

/** The page around a ticket. */
function shell({ title, description = null, image = null, url = null, version, body, status = 'ok' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#09090b">
<meta property="og:site_name" content="BetBuddies">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
${url ? `<meta property="og:url" content="${esc(url)}">` : ''}
${image ? `<meta property="og:image" content="${esc(image)}">\n<meta name="twitter:card" content="summary_large_image">` : ''}
<link rel="icon" href="/favicon-64.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500;600;700&family=Inter:wght@400..700&family=Outfit:wght@500..800&display=swap">
<link rel="stylesheet" href="/slip.css?v=${esc(version)}">
<script src="/slip.js?v=${esc(version)}" defer></script>
</head>
<body class="is-${esc(status)}">
<main class="slot">
${body}
<p class="made">Matched in a <a href="${SITE}">BetBuddies</a> server. Slips last seven days.</p>
</main>
</body>
</html>
`;
}

const brand = (code) => `<header class="ticket-head">
  <a class="brand" href="${SITE}"><img src="/logo-128.png" alt="" width="28" height="28"><span>BetBuddies</span><span class="dim">· Bet slip</span></a>
  ${code ? `<span class="no">No. ${esc(code)}</span>` : ''}
</header>`;

const fine = `<footer class="ticket-foot">
  <p>Odds move. Check every leg in the book before you place it.</p>
  <p><strong>21+</strong> · Gambling problem? Call <a href="tel:+18004262537">1-800-GAMBLER</a></p>
</footer>`;

function caption(parts) {
  return parts.filter(Boolean).map((part) => `<span>${esc(part)}</span>`).join('<span class="sep" aria-hidden="true">·</span>');
}

function game(title) {
  const parts = /^(\S+) @ (\S+)$/.exec(title);
  return parts ? `${esc(parts[1])} <span class="at">@</span> ${esc(parts[2])}` : esc(title);
}

function betSection(summary) {
  const single = summary.legs.length <= 1;
  const top = summary.top;
  const leg = summary.legs[0] ?? { title: 'Bet' };
  const starts = summary.startsAt ? when(summary.startsAt) : null;
  if (single) {
    return `<section class="bet">
  <p class="caption">${caption([summary.league, leg.market, leg.line, leg.period, leg.live ? 'Live' : null])}${top.lineCheck === 'different' ? ' <span class="tag gold">Not the pick\'s line</span>' : ''}</p>
  <div class="headline">
    <h1 class="game">${game(leg.title)}</h1>
    <p class="headprice"><span class="price">${printed(top.price)}</span><span class="at-book">at ${esc(top.label)}</span></p>
  </div>
  ${leg.matchup ? `<p class="matchup">${esc(leg.matchup)}</p>` : ''}
  ${starts ? `<p class="kick">Starts ${starts}</p>` : ''}
</section>`;
  }
  const legs = summary.legs.map((item) => `<li>
      <span class="leg-title">${game(item.title)}</span>
      <span class="leg-detail">${esc([[item.market, item.line].filter(Boolean).join(' '), item.period, item.live ? 'Live' : null, item.matchup].filter(Boolean).join(' · '))}</span>
      <span class="leg-price">${item.price ? printed(item.price) : ''}</span>
    </li>`).join('\n    ');
  return `<section class="bet">
  <p class="caption">${caption([summary.league, 'Parlay', `${summary.legs.length} legs`])}<span class="legs-at">Legs at ${esc(summary.legBook ?? top.label)}</span></p>
  <h1 class="sr">${esc(`${summary.legs.length}-leg parlay`)}</h1>
  <ol class="legs">
    ${legs}
  </ol>
  ${starts ? `<p class="kick">First game starts ${starts}</p>` : ''}
</section>`;
}

function booksSection(summary, code) {
  const single = summary.legs.length <= 1;
  const showLine = summary.books.some((entry) => entry.line);
  const rows = summary.books.map((entry) => {
    const tags = [
      entry.asked ? '<span class="tag red">You asked</span>' : '',
      entry.lineCheck === 'different' ? '<span class="tag gold">Different line</span>' : '',
      !entry.complete && entry.requested > 1 ? `<span class="tag">${esc(`${entry.matched}/${entry.requested} legs`)}</span>` : '',
    ].join('');
    const classes = ['row', entry.asked ? 'is-asked' : '', entry.best ? 'is-best' : '', entry.lineCheck === 'different' ? 'is-off' : ''].filter(Boolean).join(' ');
    return `<li><a class="${classes}" href="/s/${esc(code)}/${esc(entry.key)}" rel="nofollow noopener">
      <span class="mark" style="--c:${esc(entry.mark?.color ?? '#B5BAC1')}">${esc(entry.mark?.text ?? '?')}</span>
      <span class="name"><span class="label">${esc(entry.label)}</span>${tags}${entry.best ? '<span class="stamp">Best price</span>' : ''}</span>
      ${showLine ? `<span class="line">${entry.line ? esc(entry.line) : ''}</span>` : ''}
      <span class="price">${printed(entry.price)}</span>
      <span class="go" aria-hidden="true">Bet</span>
    </a></li>`;
  }).join('\n    ');
  return `<section class="books${showLine ? ' with-line' : ''}" aria-label="Books">
  <div class="cols" aria-hidden="true"><span>Book</span>${showLine ? '<span>Line</span>' : ''}<span>${single ? 'Price' : 'Parlay price'}</span></div>
  <ol class="rows">
    ${rows}
  </ol>
</section>`;
}

function slipBody(slip, summary) {
  return `<article class="ticket" aria-label="Bet slip ${esc(slip.code)}">
${brand(slip.code)}
${betSection(summary)}
<div class="tear" aria-hidden="true"></div>
${booksSection(summary, slip.code)}
<p class="asof">Prices from when the slip was made, ${when(slip.createdAt)}. Tap a book to open it with the bet in your slip.</p>
${fine}
</article>`;
}

/** A void ticket: expired, missing, or unavailable. */
function voidBody({ code = null, title, text, mark }) {
  return `<article class="ticket is-void">
${brand(code)}
<section class="bet">
  <h1 class="game small">${esc(title)}</h1>
  <p class="matchup">${esc(text)}</p>
  <span class="stamp grey">${esc(mark)}</span>
</section>
<div class="tear" aria-hidden="true"></div>
<section class="books"><p class="asof"><a href="${SITE}">What is BetBuddies?</a></p></section>
</article>`;
}

/**
 * @param {object} options
 * @param {string} options.base      the dashboard's public address
 * @param {string} options.version   cache-busting version for the stylesheet
 * @param {object} [options.store]   services/slipShares (injected in tests)
 * @param {Function} [options.render] the ticket renderer (injected in tests)
 */
function createSlipPages({ base, version = '1', store = slipShares, render = renderTicket } = {}) {
  const limit = limiter({ windowMs: 60_000, max: 120 });
  const cards = new Map(); // code → { png, at }

  function page(res, status, html, { cache = 'public, max-age=300', head = false } = {}) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cache, 'X-Robots-Tag': 'noindex, nofollow' });
    res.end(head ? undefined : html);
  }

  const missing = (res, head, text = 'The link may be mistyped, or the slip was deleted.') => page(res, 404, shell({
    title: 'No slip here · BetBuddies', version, status: 'void',
    body: voidBody({ title: 'No slip here', text, mark: 'Not found' }),
  }), { cache: 'no-store', head });

  const expired = (res, head, code) => page(res, 410, shell({
    title: 'Expired slip · BetBuddies', version, status: 'void',
    body: voidBody({ code, title: 'This slip has expired', text: 'Its games are over and its prices are gone. Ask for a fresh slip in the server.', mark: 'Expired' }),
  }), { cache: 'public, max-age=3600', head });

  async function card(res, slip, head) {
    let hit = cards.get(slip.code);
    if (!hit || Date.now() - hit.at > CARD_TTL) {
      const summary = slipLinks.summarize(slip.result, { lines: slip.lines });
      const png = await render(summary, { code: slip.code });
      if (!png) return missing(res, head, 'This slip has no picture.');
      hit = { png, at: Date.now() };
      cards.set(slip.code, hit);
      while (cards.size > MAX_CARDS) cards.delete(cards.keys().next().value);
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': hit.png.length, 'Cache-Control': 'public, max-age=600' });
    return res.end(head ? undefined : hit.png);
  }

  async function handle(req, res, url) {
    if (url.pathname !== '/s' && !url.pathname.startsWith('/s/')) return false;
    const head = req.method === 'HEAD';
    if (req.method !== 'GET' && !head) {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('That is not allowed here.');
      return true;
    }
    if (!limit.allow(clientIp(req))) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' });
      res.end('Too many requests. Try again in a minute.');
      return true;
    }

    const match = PATH.exec(url.pathname);
    if (!match) {
      missing(res, head);
      return true;
    }
    const [, code, sub] = match;

    let slip;
    try {
      slip = await store.find(code);
    } catch (error) {
      logger.warn(`Slip page ${code} could not be read: ${error.message}`);
      page(res, 503, shell({
        title: 'Slip unavailable · BetBuddies', version, status: 'void',
        body: voidBody({ code, title: 'Try again in a moment', text: 'This slip could not be loaded just now.', mark: 'Busy' }),
      }), { cache: 'no-store', head });
      return true;
    }
    if (!slip) {
      missing(res, head);
      return true;
    }
    if (slip.expired) {
      expired(res, head, code);
      return true;
    }

    if (sub === 'card.png') {
      await card(res, slip, head);
      return true;
    }

    const asked = slipLinks.bookFor(url.searchParams.get('book'));
    const summary = slipLinks.summarize(slip.result, { book: asked, lines: slip.lines });

    if (sub) {
      const entry = summary.books.find((item) => item.key === sub);
      if (!entry) {
        missing(res, head, 'That book is not on this slip.');
        return true;
      }
      if (!head) store.click(code);
      redirect(res, entry.link, { 'X-Robots-Tag': 'noindex, nofollow' });
      return true;
    }

    if (!summary.books.length) {
      missing(res, head, 'No book could open this slip.');
      return true;
    }
    const pageBase = slipShares.linkBase() ?? base;
    const legText = summary.legs.length > 1 ? `${summary.legs.length}-leg parlay` : [summary.legs[0]?.title, summary.legs[0]?.market, summary.legs[0]?.line].filter(Boolean).join(' · ');
    const description = [
      summary.best ? `Best price ${summary.best.label} ${summary.best.price}` : `${summary.top.label} ${summary.top.price ?? ''}`.trim(),
      `${summary.books.length} ${summary.books.length === 1 ? 'book' : 'books'}`,
    ].join(' · ');
    page(res, 200, shell({
      title: `${legText} · BetBuddies`,
      description,
      image: `${pageBase}/s/${code}/card.png`,
      url: `${pageBase}/s/${code}`,
      version,
      body: slipBody(slip, summary),
    }), { head });
    return true;
  }

  return { handle };
}

module.exports = { createSlipPages, PATH };
