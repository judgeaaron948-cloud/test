'use strict';

/**
 * Slip links on Discord, the way Playbook does it: reply to any pick with
 * `@BetBuddies` and a book, and the bot replies with a link that opens that
 * book with the bet already in the slip.
 *
 *   reply to a pick    @BetBuddies dk             that pick, DraftKings first
 *                      @BetBuddies                that pick, every book that has it
 *   on its own         @BetBuddies fd Lakers -3.5 (or with a slip screenshot attached)
 *
 * This module reads the request, finds the pick (a BetBuddies pick from its
 * stored slip, any other message from its text, embeds and images) and draws
 * the replies. The matching itself is services/slips.js; the listener that
 * ties them together is events/messageCreateSlip.js.
 */

const { ButtonStyle, MessageReferenceType } = require('discord.js');
const { ButtonBuilder } = require('./ui');
const v2 = require('./v2');
const emoji = require('./emoji');
const fmt = require('./format');
const odds = require('./odds');
const { postedImageUrl } = require('./pickCard');
const { MONOGRAMS } = require('../config/emoji');

// ── Sportsbooks ─────────────────────────────────────────────────────────────

/**
 * The books a member can ask for, and how the slip service names them.
 * `aliases` are what people type after the mention; the label and aliases
 * together, squashed to letters and digits, match the service's book names.
 * Short aliases that are also everyday words ("stake", "score") are left
 * out, so a typed pick is not mistaken for a book.
 */
const RAW_BOOKS = [
  { key: 'draftkings', label: 'DraftKings', aliases: ['draftkings', 'draft kings', 'draftkings sportsbook', 'dk', 'dksb'] },
  { key: 'fanduel', label: 'FanDuel', aliases: ['fanduel', 'fan duel', 'fanduel sportsbook', 'fd'] },
  { key: 'betmgm', label: 'BetMGM', aliases: ['betmgm', 'bet mgm', 'betmgm sportsbook', 'mgm'] },
  { key: 'caesars', label: 'Caesars', aliases: ['caesars', 'caesars sportsbook', 'czr'] },
  { key: 'fanatics', label: 'Fanatics', aliases: ['fanatics', 'fanatics sportsbook', 'fanatics betting'] },
  { key: 'thescore', label: 'theScore Bet', aliases: ['thescore bet', 'thescorebet', 'thescore', 'the score bet', 'espn bet', 'espnbet'] },
  { key: 'prizepicks', label: 'PrizePicks', aliases: ['prizepicks', 'prize picks', 'pp'] },
  { key: 'pick6', label: 'DraftKings Pick6', aliases: ['draftkings pick6', 'draftkings pick 6', 'dk pick6', 'dk pick 6', 'pick6', 'pick 6'] },
  { key: 'underdog', label: 'Underdog', aliases: ['underdog', 'underdog fantasy', 'ud'] },
  { key: 'underdogpm', label: 'Underdog Predictions', aliases: ['underdog prediction markets', 'underdog prediction market', 'underdog predictions'] },
  { key: 'novig', label: 'Novig', aliases: ['novig'] },
  { key: 'prophetx', label: 'ProphetX', aliases: ['prophetx', 'prophet x'] },
  { key: 'kalshi', label: 'Kalshi', aliases: ['kalshi'] },
  { key: 'polymarket', label: 'Polymarket', aliases: ['polymarket', 'polymarket us'] },
  // Asked for often, but they may not come back from the slip service; the reply says so.
  { key: 'bet365', label: 'bet365', aliases: ['bet365', 'bet 365'] },
  { key: 'hardrock', label: 'Hard Rock Bet', aliases: ['hard rock bet', 'hardrock bet', 'hard rock', 'hardrock'] },
  { key: 'betrivers', label: 'BetRivers', aliases: ['betrivers', 'bet rivers'] },
  { key: 'pinnacle', label: 'Pinnacle', aliases: ['pinnacle'] },
  { key: 'stake', label: 'Stake', aliases: ['stake.com', 'stake.us'] },
];

/**
 * Each book's monogram (config/emoji.js): the emoji on buttons, and the
 * initials and colour the ticket image and the slip page draw.
 */
const MONOGRAM = new Map(MONOGRAMS.map((entry) => [entry.name, entry]));
const BOOKS = RAW_BOOKS.map((book) => {
  const mark = MONOGRAM.get(`book_${book.key}`);
  return { ...book, emoji: mark ? mark.name : null, mark: mark ? { text: mark.text, color: mark.color } : null };
});

const squash = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const BY_NAME = new Map();
for (const book of BOOKS) for (const name of [book.label, ...book.aliases]) if (!BY_NAME.has(squash(name))) BY_NAME.set(squash(name), book);

const ALIASES = BOOKS.flatMap((book) => book.aliases.map((alias) => ({
  book,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])${alias.split(/\s+/).map(escapeRe).join('\\s*')}(?![\\p{L}\\p{N}])`, 'iu'),
})));

/** The book a name refers to, as the slip service or a member writes it. */
function bookFor(name) {
  const key = squash(name);
  if (!key) return null;
  return BY_NAME.get(key) ?? BY_NAME.get(key.replace(/(sportsbook|sports|betting)$/, '')) ?? null;
}

/** A book for display: a known one, or the service's own name with its initials on grey. */
function bookOf(name) {
  const known = bookFor(name);
  if (known) return known;
  const label = String(name ?? 'Sportsbook').slice(0, 40);
  const initials = label.split(/\s+/).map((word) => word[0]).join('').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || '?';
  return { key: squash(name) || 'book', label, emoji: null, mark: { text: initials, color: '#B5BAC1' } };
}

const bookIcon = (book) => (book?.emoji && emoji.E[book.emoji]) || emoji.E.store;

/** The first book named in a message: `{ book, start, end }`, or null. */
function findBook(text) {
  let best = null;
  for (const { book, pattern } of ALIASES) {
    const match = pattern.exec(text ?? '');
    if (!match) continue;
    const found = { book, start: match.index, end: match.index + match[0].length };
    if (!best || found.start < best.start || (found.start === best.start && found.end > best.end)) best = found;
  }
  return best;
}

// ── Reading the request ─────────────────────────────────────────────────────

/** Message text without mentions, custom emoji or timestamps. */
function plainText(content) {
  return String(content ?? '')
    .replace(/<a?:\w{2,32}:\d{15,25}>/g, ' ')
    .replace(/<@[!&]?\d{15,25}>/g, ' ')
    .replace(/<#\d{15,25}>/g, ' ')
    .replace(/<\/[\w -]{1,100}:\d{15,25}>/g, ' ')
    .replace(/<t:-?\d+(?::[a-zA-Z])?>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
}

/**
 * Whether the bot itself is mentioned in the text, by name or by its own
 * role. A reply to one of the bot's messages also lists the bot as
 * mentioned, but only a mention someone typed counts.
 */
function mentionsBot(content, botId, botRoleId = null) {
  const value = String(content ?? '');
  if (botId && new RegExp(`<@!?${botId}>`).test(value)) return true;
  return Boolean(botRoleId) && value.includes(`<@&${botRoleId}>`);
}

const isReply = (message) => Boolean(message?.reference?.messageId)
  && (message.reference.type ?? MessageReferenceType.Default) === MessageReferenceType.Default;

/** Words and numbers that mark text as a bet, for a mention that is not a reply. */
const BET_HINTS = [
  /(?<![\w.])[+-]\d{3,5}(?![\w.])/, // a price: -110, +150
  /(?<![\w.])[+-]\d{1,2}(?:\.5)?(?![\w.])/, // a line: -3.5, +7
  /(?<![\w.])[ou] ?\d{1,3}(?:\.5)?(?![\w.])/i, // o8.5, u 220.5
  /\b(?:ml|moneyline|money line|spread|ats|parlay|sgp|teaser|over|under|totals?|props?|pts|points|rebounds|reb|assists|ast|pra|yards|yds|tds?|touchdowns?|strikeouts|hits|goals|shots|anytime|to win)\b/i,
];

const looksLikeBet = (text) => BET_HINTS.some((pattern) => pattern.test(text ?? ''));

/**
 * What a message mentioning the bot is asking for, or null when it is not
 * a slip request (someone just talking about the bot).
 *
 *   { mode: 'reply', book }         the pick is the message being replied to
 *   { mode: 'inline', book, text }  the pick is in this message
 *   { mode: 'help', book }          a bare mention: explain how it works
 */
function readRequest(message, { botId, botRoleId = null } = {}) {
  if (!mentionsBot(message?.content, botId, botRoleId)) return null;

  const text = plainText(message.content);
  const found = findBook(text);
  const book = found?.book ?? null;
  const rest = found ? `${text.slice(0, found.start)} ${text.slice(found.end)}`.replace(/[ \t]+/g, ' ').trim() : text;

  if (isReply(message)) return { mode: 'reply', book };
  if (imagesOf(message).length) return { mode: 'inline', book, text: rest };
  // A question to the bot ("who has the most points?") is not a pick.
  if (rest && !book && /\?\s*$/.test(rest)) return null;
  if (rest && (book || looksLikeBet(rest))) return { mode: 'inline', book, text: rest };
  if (!rest) return { mode: 'help', book };
  return null;
}

// ── Finding the pick ────────────────────────────────────────────────────────

const MAX_TEXT = 1000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif)(?:$|\?)/i;

const httpsUrl = (value) => (typeof value === 'string' && /^https:\/\//i.test(value) ? value : null);
const listOf = (items) => (items?.values ? [...items.values()] : Array.isArray(items) ? items : []);

/** Every image on a message: its attachments, then the large image of each embed. */
function imagesOf(message) {
  const urls = [];
  for (const file of listOf(message?.attachments)) {
    const image = file?.contentType ? file.contentType.startsWith('image/') : IMAGE_FILE.test(file?.name ?? file?.url ?? '');
    if (image && !(file.size > MAX_IMAGE_BYTES)) urls.push(file.url);
  }
  for (const embed of listOf(message?.embeds)) {
    const type = embed?.data?.type ?? embed?.type;
    urls.push(embed?.image?.url ?? (type === 'image' ? embed?.thumbnail?.url ?? embed?.url : null));
  }
  return [...new Set(urls.map(httpsUrl).filter(Boolean))];
}

/** The readable parts of an embed: title, description and fields. */
function embedText(embed) {
  const fields = listOf(embed?.fields).flatMap((field) => [field?.name, field?.value]);
  return [embed?.title, embed?.description, ...fields].filter((part) => typeof part === 'string' && part.trim()).join('\n');
}

const clip = (value) => fmt.truncate(String(value ?? '').trim(), MAX_TEXT);

/** A pick in any message. `text` replaces the message's own text when given. */
function sourceFromMessage(message, { text = null } = {}) {
  const ownText = [plainText(message?.content), ...listOf(message?.embeds).map(embedText)].filter(Boolean).join('\n');
  return {
    authorId: message?.author?.id ?? null,
    images: imagesOf(message),
    text: clip(text ?? ownText),
  };
}

/** A BetBuddies pick, written out from its stored slip, with its screenshot. */
function describeBet(bet) {
  const lines = [[[bet.sport, bet.betType].filter(Boolean).join(' '), bet.title].filter(Boolean).join(' · ')];
  if (bet.legs?.length) {
    bet.legs.forEach((leg, index) => lines.push(`${index + 1}. ${leg.description} (${odds.formatAmerican(leg.americanOdds)})`));
  } else {
    if (bet.description) lines.push(bet.description);
    lines.push(`Odds: ${odds.formatAmerican(bet.americanOdds)}`);
  }
  return clip(lines.join('\n'));
}

function sourceFromBet(bet, message) {
  return {
    authorId: bet.capperId ?? null,
    images: [httpsUrl(postedImageUrl(message))].filter(Boolean),
    text: describeBet(bet),
  };
}

/** What to send for matching, best first: the screenshot, then the text. */
function inputsOf(source) {
  const inputs = (source?.images ?? []).slice(0, 1).map((imageUrl) => ({ kind: 'image', imageUrl }));
  if ((source?.text ?? '').length >= 3) inputs.push({ kind: 'text', text: source.text });
  return inputs;
}

// ── Reading what came back ──────────────────────────────────────────────────

const MAX_LEGS = 10;
const FINE_PRINT = ['Odds move, so check the slip in the book before you bet', '21+', 'Gambling problem? Call 1-800-GAMBLER'];

const safe = (value, max) => fmt.clean(fmt.truncate(String(value ?? ''), max));
const FULL_GAME = /^(?:full ?game|game|match|full ?time|regulation|ft)$/i;
const EVENT = /^(.+?)\s+([A-Z][A-Z0-9]{1,4})\s+@\s+(.+?)\s+([A-Z][A-Z0-9]{1,4})$/;

/** "+596", or null for a missing or impossible price. */
function price(value) {
  if (value === null || value === undefined) return null;
  const parsed = odds.parseAmericanOdds(value);
  return parsed === null ? null : odds.formatAmerican(parsed);
}

/**
 * The service names a game "Lakers Los Angeles LAL @ Pelicans New Orleans
 * NOP". When both teams end in an abbreviation, that reads as "LAL @ NOP".
 */
function eventLabel(event) {
  const match = EVENT.exec(String(event ?? '').trim());
  return match ? `${match[2]} @ ${match[4]}` : event;
}

/**
 * One side of that name, in the usual order: "Lakers Los Angeles" is the Los
 * Angeles Lakers. The city is where the last word starting with the
 * abbreviation's letter begins (L for LAL, V for VGK); without one the
 * words are kept as they came.
 */
function team(words, abbr) {
  const parts = words.split(/\s+/);
  let city = -1;
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    if (parts[i][0]?.toUpperCase() === abbr[0]) { city = i; break; }
  }
  return { abbr, name: city > 0 ? `${parts.slice(city).join(' ')} ${parts.slice(0, city).join(' ')}` : words };
}

/** Both teams of a game the service named that way, or null. */
function teamsOf(event) {
  const match = EVENT.exec(String(event ?? '').trim());
  return match ? { away: team(match[1], match[2]), home: team(match[3], match[4]) } : null;
}

/** A line as people write it: "226.50" is 226.5, "+4.50" is +4.5. */
function pointsLabel(points) {
  const value = String(points ?? '').trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) return value || null;
  const number = Number(value);
  return `${value.startsWith('+') ? '+' : ''}${Number.isInteger(number) ? number : Number(number.toFixed(2))}`;
}

/**
 * One leg, ready to show: a title (the game as "BAL @ CIN", or the player),
 * the full matchup under it, and the market with its line.
 */
function describeLeg(leg) {
  const teams = teamsOf(leg.event);
  const side = leg.side && !leg.betType?.toLowerCase().includes(leg.side.toLowerCase()) ? leg.side : null;
  const line = pointsLabel(leg.points);
  return {
    title: leg.player ?? eventLabel(leg.event) ?? 'Leg',
    player: Boolean(leg.player),
    matchup: teams ? `${teams.away.name} at ${teams.home.name}` : (leg.player ? eventLabel(leg.event) : null),
    market: [leg.betType, side].filter(Boolean).join(' ') || null,
    line,
    period: leg.period && !FULL_GAME.test(leg.period) ? leg.period : null,
    live: leg.live,
    price: price(leg.odds),
    league: leg.league ?? null,
    startsAt: leg.startsAt ?? null,
  };
}

/** One matched leg as a line of text: "`1` **LeBron James** · Points Over 25.5 · **-115**". */
function legLine(leg, index) {
  const shown = describeLeg(leg);
  const parts = [
    leg.player ? `**${safe(shown.title, 50)}**` : safe(shown.title, 70),
    [shown.market, shown.line].filter(Boolean).length ? safe([shown.market, shown.line].filter(Boolean).join(' '), 50) : null,
    shown.period ? safe(shown.period, 20) : null,
    shown.live ? 'live' : null,
    shown.price ? `**${shown.price}**` : null,
  ];
  return `\`${String(index + 1).padStart(2)}\` ${parts.filter(Boolean).join(' · ')}`;
}

const complete = (slip) => slip.requested > 0 && slip.matched >= slip.requested;
const byPrice = (a, b) => (b.odds ?? -1e9) - (a.odds ?? -1e9);

/** The numbers written in a pick ("over 230.5 at -110" → 230.5 and 110), sign ignored. */
function linesIn(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(/(?<![\w.])[+-]?\d+(?:\.\d+)?(?![\w.])/g)) found.add(Math.abs(Number(match[0])));
  return found;
}

/**
 * Whether a book kept the pick's line. A book can match a different line
 * (226.5 when the pick says 230.5), which is a different bet: 'same' when
 * every line it matched is written in the pick, 'different' when one is
 * not, null when there is nothing to compare (a moneyline, a screenshot).
 */
function lineCheck(slip, lines) {
  if (!lines?.size) return null;
  const points = slip.legs.map((leg) => Math.abs(Number(leg.points))).filter((value) => Number.isFinite(value) && value > 0);
  if (!points.length) return null;
  return points.every((value) => lines.has(value)) ? 'same' : 'different';
}

const LINE_RANK = { same: 2, null: 1, different: 0 };

/** The asked-for book first, then whole slips, then the pick's own line, then the most legs, then the best price. */
function sortSlips(slips, book = null, lines = null) {
  const wanted = (slip) => Number(Boolean(book) && bookOf(slip.book).key === book.key);
  const line = (slip) => LINE_RANK[lineCheck(slip, lines)];
  return [...slips].sort((a, b) => wanted(b) - wanted(a)
    || Number(complete(b)) - Number(complete(a))
    || line(b) - line(a)
    || b.matched - a.matched
    || byPrice(a, b));
}

/**
 * Everything the reply, the ticket image and the slip page show, worked out
 * once so the three always agree: the legs, every book that can open the
 * pick in order, and the best price among the books that have all of it at
 * the pick's line.
 *
 * @param {object} result   services/slips normalize() output
 * @param {object} options  book (the one asked for), lines (numbers in the pick), or pickText
 */
function summarize(result, { book = null, lines = null, pickText = null } = {}) {
  const lineSet = lines ? new Set(lines) : linesIn(pickText);
  const usable = sortSlips((result?.slips ?? []).filter((slip) => slip.link && slip.matched > 0), book, lineSet);

  const books = usable.map((slip) => {
    const info = bookOf(slip.book);
    return {
      key: info.key,
      label: info.label,
      emoji: info.emoji,
      mark: info.mark,
      price: price(slip.odds),
      odds: slip.odds,
      line: slip.legs.length === 1 ? pointsLabel(slip.legs[0].points) : null,
      matched: slip.matched,
      requested: slip.requested,
      complete: complete(slip),
      lineCheck: lineCheck(slip, lineSet),
      link: slip.link,
      asked: Boolean(book) && info.key === book.key,
      best: false,
    };
  });

  // Only a book with the whole pick at its line competes on price, and only
  // when there are at least two of them is one of them "best".
  const comparable = books.filter((entry) => entry.complete && entry.lineCheck !== 'different' && entry.odds !== null);
  if (comparable.length > 1) comparable.reduce((top, entry) => (entry.odds > top.odds ? entry : top)).best = true;

  // The legs as the top book matched them, or as the next book did if it listed none.
  const top = usable[0] ?? null;
  const listed = top && !top.legs.length ? usable.find((slip) => slip.legs.length) ?? top : top;
  const legs = (listed?.legs ?? []).map(describeLeg);
  const starts = legs.map((leg) => Date.parse(leg.startsAt)).filter(Number.isFinite);
  const checks = books.map((entry) => entry.lineCheck).filter(Boolean);

  return {
    books,
    best: books.find((entry) => entry.best) ?? null,
    asked: book,
    askedMissing: Boolean(book) && books.length > 0 && !books.some((entry) => entry.asked),
    top: books[0] ?? null,
    legs,
    legBook: listed ? bookOf(listed.book).label : null,
    legCount: top ? (top.requested || top.legs.length) : 0,
    league: legs.find((leg) => leg.league)?.league ?? null,
    startsAt: starts.length ? new Date(Math.min(...starts)).toISOString() : null,
    noExactLine: checks.length > 0 && checks.every((check) => check === 'different'),
    lines: [...lineSet],
    shareUrl: result?.shareUrl ?? null,
  };
}

/** The warnings a member must see before tapping, about the book they will open. */
function warnings(summary, { missing = true } = {}) {
  const out = [];
  const top = summary.top;
  if (missing && summary.askedMissing) out.push(`No ${safe(summary.asked.label, 40)} slip came back for this pick.`);
  if (top && top.requested > 0 && !top.complete) out.push(`${safe(top.label, 40)} has only ${top.matched} of ${top.requested} legs.`);
  if (top?.lineCheck === 'different') out.push(`${safe(top.label, 40)} has ${top.line ? `the ${safe(top.line, 12)} line` : 'a different line'}, not the pick's.`);
  if (summary.noExactLine) out.push('No book has the exact line from the pick.');
  return out;
}

// ── Replies ─────────────────────────────────────────────────────────────────

// The text card lists every book when none was named; the named one and a few others when it was.
const MAX_BOOKS = 8;
const MAX_BOOKS_NAMED = 4;
// The ticket reply has room for four book buttons and the button to the full slip.
const MAX_BUTTONS = 4;

function linkButton(url, label, icon = 'b_link') {
  return new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(fmt.truncate(label, 80)).setEmoji(icon);
}

/** Where a book's button and the "every book" button go: our own pages when there are some. */
function targets(summary, links) {
  return {
    book: (entry) => links?.book?.(entry) ?? entry.link,
    all: links?.page ? links.page(summary.asked && !summary.askedMissing ? summary.asked.key : null) : summary.shareUrl ?? null,
  };
}

/** The line under the ticket: when it starts, whose pick it is, and the fine print. */
function footLine(summary, authorId) {
  const at = Date.parse(summary.startsAt);
  const when = Number.isFinite(at) ? `${at > Date.now() ? 'Starts' : 'Started'} <t:${Math.floor(at / 1000)}:R>` : null;
  return [when, authorId ? `from <@${authorId}>'s pick` : null, ...FINE_PRINT];
}

/**
 * The answer, around the ticket image: the image, the warnings that matter
 * for the first book, a button per book with its price, one to every book,
 * and the fine print.
 */
function ticketCard(summary, { ticket, links = null, authorId = null }) {
  const go = targets(summary, links);
  const top = summary.top;
  const alt = [
    `Bet slip: ${summary.legs.map((leg) => [leg.title, leg.market, leg.line].filter(Boolean).join(' ')).join(', ')}.`,
    top?.price ? `${top.label} ${top.price}.` : null,
    summary.best && summary.best !== top ? `Best price ${summary.best.label} ${summary.best.price}.` : null,
    `${summary.books.length} ${fmt.plural(summary.books.length, 'book')}.`,
  ].filter(Boolean).join(' ');

  const card = v2.card();
  card.image(ticket, 'slip.png', alt);
  const notes = warnings(summary);
  if (notes.length) card.text(notes.map((note) => `⚠️ ${note}`));

  const buttons = summary.books.slice(0, MAX_BUTTONS).map((entry) => linkButton(
    go.book(entry),
    [entry.label, entry.line, entry.price, entry.complete || entry.requested < 2 ? null : `${entry.matched}/${entry.requested}`].filter(Boolean).join(' '),
    entry.emoji ?? 'store',
  ));
  if (go.all) buttons.push(linkButton(go.all, summary.books.length > MAX_BUTTONS ? `All ${summary.books.length} books` : 'Compare books', 'b_ticket'));
  card.row(buttons);
  card.foot(footLine(summary, authorId));
  return card;
}

/**
 * The same answer in text, for a host where the image cannot be drawn: the
 * legs, then one row per book with its price, line and an Open button.
 */
function textCard(summary, { links = null, authorId = null }) {
  const go = targets(summary, links);
  const card = v2.card();
  card.head('Bet slip ready', {
    icon: '🎟️',
    meta: [summary.legCount ? `${summary.legCount} ${fmt.plural(summary.legCount, 'leg')}` : null, authorId ? `from <@${authorId}>'s pick` : null],
  });
  if (summary.askedMissing) card.text(`-# No ${safe(summary.asked.label, 40)} slip came back for this pick. These books have it:`);

  const legs = summary.legs.slice(0, MAX_LEGS).map((leg, index) => {
    const parts = [
      leg.player ? `**${safe(leg.title, 50)}**` : safe(leg.title, 70),
      [leg.market, leg.line].filter(Boolean).length ? safe([leg.market, leg.line].filter(Boolean).join(' '), 50) : null,
      leg.period ? safe(leg.period, 20) : null,
      leg.live ? 'live' : null,
      leg.price ? `**${leg.price}**` : null,
    ];
    return `\`${String(index + 1).padStart(2)}\` ${parts.filter(Boolean).join(' · ')}`;
  });
  if (summary.legs.length > MAX_LEGS) legs.push(`-# and ${summary.legs.length - MAX_LEGS} more`);
  card.block(`Legs at ${summary.legBook ?? 'the book'}`, legs);
  // The missing book is already said above the legs.
  const notes = warnings(summary, { missing: false });
  if (notes.length) card.text(notes.map((note) => `⚠️ ${note}`));

  card.divider();
  const shown = summary.books.slice(0, summary.asked && !summary.askedMissing ? MAX_BOOKS_NAMED : MAX_BOOKS);
  for (const entry of shown) {
    const parts = [
      `${bookIcon(entry)} **${safe(entry.label, 40)}**`,
      entry.line ? safe(entry.line, 12) : null,
      entry.price ? `**${entry.price}**` : null,
      entry.requested > 1 ? `${entry.matched}/${entry.requested} legs${entry.complete ? '' : ' · missing legs'}` : null,
      entry.lineCheck === 'different' ? 'different line' : null,
      entry.best ? 'best price' : null,
    ];
    card.section(parts.filter(Boolean).join(' · '), { button: linkButton(go.book(entry), `Open ${entry.label}`) });
  }
  const more = summary.books.length - shown.length;
  if (more > 0) card.text(`-# and ${more} more ${fmt.plural(more, 'book')}`);

  if (go.all) card.row(linkButton(go.all, 'Compare every book', 'b_chart'));
  card.foot(footLine(summary, authorId));
  return card;
}

/**
 * The answer to a slip request.
 *
 * @param {object} summary  summarize() output
 * @param {object} options  ticket (the image, when it could be drawn), links (our own pages), authorId
 */
function resultCard(summary, options = {}) {
  if (!summary?.books?.length) return noMatchCard(summary?.asked ?? null);
  return options.ticket ? ticketCard(summary, options) : textCard(summary, options);
}

function noMatchCard(book = null) {
  return v2.notice(
    `I could not match that pick to a market${book ? ` at ${safe(book.label, 40)}` : ''}. The game may have started or finished, or the books I link to do not offer it.`,
    { kind: 'warning', title: 'No slip for this one' },
  );
}

/** What went wrong, in words a member can act on. */
function errorCard(error) {
  switch (error?.code) {
    case 'auth':
      return v2.notice('Slip links are not working right now. The bot owner can see why in the logs.', { kind: 'error' });
    case 'rate':
    case 'busy':
      return v2.notice('A lot of slips are being built right now. Try again in a minute.', { kind: 'warning' });
    case 'timeout':
      return v2.notice('Matching that pick took too long. Try again in a minute.', { kind: 'warning' });
    case 'bad':
      return v2.notice('I could not read a bet in that. Try the slip screenshot, or type it out like `Lakers -3.5`.', { kind: 'warning' });
    default:
      return v2.notice('The slip service had a problem. Try again in a minute.', { kind: 'error' });
  }
}

const mentionOf = (botId) => (botId ? `<@${botId}>` : '`@BetBuddies`');

function howToCard(botId) {
  return v2.card().text(
    `### 🎟️ Get a bet slip`,
    `Reply to any pick with ${mentionOf(botId)} and a book, like ${mentionOf(botId)} \`draftkings\`, and I reply with a link that opens the book with the bet already in your slip.`,
    `-# Works with typed picks and slip screenshots. Leave the book out to see every book that has it, or type the pick after my name: ${mentionOf(botId)} \`fd Lakers -3.5\`.`,
  );
}

function unreadableCard(botId) {
  return v2.notice(
    `I cannot see a pick in that message. Type it after my name, like ${mentionOf(botId)} \`dk Lakers -3.5\`, or attach the slip screenshot.`,
    { kind: 'warning' },
  );
}

const missingCard = () => v2.notice('I could not open the message you replied to. It may be deleted, or I cannot read this channel\'s history.', { kind: 'warning' });
const ownMessageCard = () => v2.notice('Reply to the pick itself, not to my message.');
const cooldownCard = (seconds) => v2.notice(`Give it ${seconds}s before asking for another slip.`, { kind: 'warning' });

module.exports = {
  BOOKS,
  bookFor,
  bookOf,
  findBook,
  plainText,
  mentionsBot,
  looksLikeBet,
  readRequest,
  imagesOf,
  sourceFromMessage,
  sourceFromBet,
  describeBet,
  inputsOf,
  sortSlips,
  linesIn,
  summarize,
  warnings,
  describeLeg,
  teamsOf,
  legLine,
  eventLabel,
  pointsLabel,
  bookIcon,
  resultCard,
  noMatchCard,
  errorCard,
  howToCard,
  unreadableCard,
  missingCard,
  ownMessageCard,
  cooldownCard,
  MAX_BOOKS,
};
