'use strict';

/**
 * Slip links: reading "@BetBuddies dk" requests, finding the pick, the API
 * lifecycle against a fake fetch, the shared cache, the reply cards, and the
 * listener end to end with fake Discord objects. No network or database.
 */

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const slips = require('../src/services/slips');
const slipLinks = require('../src/lib/slipLinks');
const listener = require('../src/events/messageCreateSlip');
const v2 = require('../src/lib/v2');

const BOT = '1384053971399737414';
const ROLE = '1384053971399737999';
const USER = '222222222222222222';

// ── Fakes ───────────────────────────────────────────────────────────────────

const json = (body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/** A fetch that answers each call from a script, and records what was asked. */
function scripted(...answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(url, init) : next;
  };
  return { fetch, calls };
}

/** A clock that only moves when the client sleeps. */
function clock() {
  let time = 1_000_000;
  return { now: () => time, sleep: async (ms) => { time += ms; } };
}

const SLIP = {
  requestId: 'req-1',
  status: 'Complete',
  details: 'done',
  shareUrl: 'https://gambly.com/s/abc',
  betSlips: [
    {
      book: 'FanDuel',
      deepLink: 'https://gambly.com/dl/fd-1',
      overallOdds: 580,
      legsRequested: 3,
      legsMatched: 3,
      betslipBets: [
        { player: null, event: 'Lakers @ Celtics', betType: 'Spread', odds: { type: 'Spread', points: '-4.5', value: '-110' }, periodType: 'Full Game', isLive: false, deepLink: { sportsbook: 'FanDuel', url: 'https://gambly.com/dl/fd-leg1' }, metadata: { league: 'NBA' } },
        { player: 'LeBron James', event: 'Lakers @ Celtics', betType: 'Points', odds: { type: 'Over', points: '25.5', value: '-115' }, periodType: '1st Half', isLive: false, deepLink: { url: null }, metadata: {} },
        { player: null, event: 'Knicks @ Heat', betType: 'Moneyline', odds: { type: null, points: null, value: '+120' }, isLive: true, deepLink: {}, metadata: {} },
      ],
    },
    { book: 'DraftKings', deepLink: 'https://gambly.com/dl/dk-1', overallOdds: 596, legsRequested: 3, legsMatched: 3, betslipBets: [] },
    { book: 'BetMGM', deepLink: 'https://gambly.com/dl/mgm-1', overallOdds: 640, legsRequested: 3, legsMatched: 2, betslipBets: [] },
    { book: 'Caesars', deepLink: null, overallOdds: 600, legsRequested: 3, legsMatched: 3, betslipBets: [] },
    { book: 'Some New Book', deepLink: 'javascript:alert(1)', overallOdds: 700, legsRequested: 3, legsMatched: 3, betslipBets: [] },
  ],
};

// ── Books and requests ──────────────────────────────────────────────────────

test('books are found by the names people type, longest match first', () => {
  const key = (text) => slipLinks.findBook(text)?.book.key ?? null;
  assert.equal(key('dk'), 'draftkings');
  assert.equal(key('Draft Kings please'), 'draftkings');
  assert.equal(key('FD'), 'fanduel');
  assert.equal(key('on mgm'), 'betmgm');
  assert.equal(key('dk pick6'), 'pick6', 'Pick6 is not DraftKings Sportsbook');
  assert.equal(key('underdog predictions'), 'underdogpm');
  assert.equal(key('espn bet'), 'thescore', 'ESPN Bet is now theScore Bet');
  assert.equal(key('hard rock'), 'hardrock');
  assert.equal(key('Lakers -3.5 2u stake'), null, 'a stake size is not the Stake book');
  assert.equal(key('fdx'), null, 'aliases only match whole words');
  assert.equal(key('fd or dk'), 'fanduel', 'the first book named wins');
});

test('the slip service names its books in several ways', () => {
  assert.equal(slipLinks.bookFor('DraftKings')?.key, 'draftkings');
  assert.equal(slipLinks.bookFor('DraftKings Pick6')?.key, 'pick6');
  assert.equal(slipLinks.bookFor('BetMGM Sportsbook')?.key, 'betmgm');
  assert.equal(slipLinks.bookFor('theScore Bet')?.key, 'thescore');
  assert.equal(slipLinks.bookFor('Brand New Book'), null);
  assert.equal(slipLinks.bookOf('Brand New Book').label, 'Brand New Book', 'an unknown book keeps the service\'s name');
});

const message = (content, extra = {}) => ({
  id: '900000000000000001',
  content,
  author: { id: USER, tag: 'member', bot: false },
  attachments: new Map(),
  embeds: [],
  ...extra,
});

test('only a typed mention of the bot is a request, and it says what it wants', () => {
  const read = (msg) => slipLinks.readRequest(msg, { botId: BOT, botRoleId: ROLE });
  const reply = { reference: { messageId: '900000000000000002', type: 0 } };

  assert.equal(read(message('nice pick')), null, 'no mention');
  assert.equal(read(message('thanks', reply)), null, 'replying to the bot pings it, but is not a request');

  assert.deepEqual(read(message(`<@${BOT}> dk`, reply)), { mode: 'reply', book: slipLinks.bookFor('draftkings') });
  assert.equal(read(message(`<@!${BOT}>`, reply)).book, null, 'no book: every book');
  assert.equal(read(message(`<@&${ROLE}> fanduel`, reply)).book.key, 'fanduel', 'the bot\'s own role counts as a mention');

  assert.deepEqual(read(message(`<@${BOT}> fd Lakers -3.5`)), { mode: 'inline', book: slipLinks.bookFor('fd'), text: 'Lakers -3.5' });
  assert.equal(read(message(`<@${BOT}> Celtics ML and over 220.5`)).mode, 'inline', 'a typed pick without a book');
  assert.equal(read(message(`<@${BOT}> dk`, { attachments: new Map([['1', { url: 'https://cdn.discordapp.com/a/slip.png', contentType: 'image/png', size: 1000 }]]) })).mode, 'inline');

  assert.equal(read(message(`<@${BOT}>`)).mode, 'help', 'a bare mention explains itself');
  assert.equal(read(message(`<@${BOT}> dk`)).mode, 'help', 'a book with no pick and no reply explains itself');
  assert.equal(read(message(`<@${BOT}> is the best bot`)), null, 'talking about the bot is not a request');
  assert.equal(read(message(`<@${BOT}> who has the most points tonight?`)), null, 'a question is not a pick');
});

test('a pick is read from any message: its text, embeds and images', () => {
  const source = slipLinks.sourceFromMessage({
    content: `<@${BOT}> **Celtics -4.5** (-110) <:lock:123456789012345678>`,
    author: { id: USER },
    attachments: new Map([
      ['1', { url: 'https://cdn.discordapp.com/a/slip.png?ex=1', contentType: 'image/png', size: 1000 }],
      ['2', { url: 'https://cdn.discordapp.com/a/notes.txt', contentType: 'text/plain', size: 10 }],
      ['3', { url: 'https://cdn.discordapp.com/a/huge.png', contentType: 'image/png', size: 50 * 1024 * 1024 }],
    ]),
    embeds: [
      { title: 'POTD', description: 'Lakers ML', fields: [{ name: 'Units', value: '2U' }], image: { url: 'https://pbs.twimg.com/media/slip.jpg' } },
      { data: { type: 'image' }, thumbnail: { url: 'http://insecure.example/slip.png' } },
    ],
  });

  assert.equal(source.authorId, USER);
  assert.deepEqual(source.images, ['https://cdn.discordapp.com/a/slip.png?ex=1', 'https://pbs.twimg.com/media/slip.jpg'],
    'images only: no text files, nothing too big, https only');
  assert.match(source.text, /\*\*Celtics -4\.5\*\* \(-110\)/);
  assert.match(source.text, /POTD\nLakers ML\nUnits\n2U/);
  assert.doesNotMatch(source.text, /<@|<:/, 'mentions and custom emoji are dropped');

  const inputs = slipLinks.inputsOf(source);
  assert.deepEqual(inputs.map((input) => input.kind), ['image', 'text'], 'the screenshot first, then the text');
});

test('a BetBuddies pick is written out from its stored slip', () => {
  const straight = slipLinks.describeBet({ sport: 'NBA', betType: 'Spread', title: 'Lakers vs Celtics', description: 'Celtics -4.5, they are 8-2 ATS at home', americanOdds: '-110', legs: [] });
  assert.equal(straight, 'NBA Spread · Lakers vs Celtics\nCeltics -4.5, they are 8-2 ATS at home\nOdds: -110');

  const parlay = slipLinks.describeBet({ sport: 'NFL', betType: 'Parlay', title: 'Sunday', americanOdds: '+264', legs: [{ description: 'Chiefs ML', americanOdds: '-150' }, { description: 'Bills -3', americanOdds: '-110' }] });
  assert.equal(parlay, 'NFL Parlay · Sunday\n1. Chiefs ML (-150)\n2. Bills -3 (-110)');

  const source = slipLinks.sourceFromBet(
    { capperId: '333333333333333333', sport: 'NBA', betType: 'Spread', title: 'x', description: 'y', americanOdds: '-110', legs: [] },
    { components: [], embeds: [{ image: { url: 'https://cdn.discordapp.com/attachments/1/2/slip.png' } }], attachments: new Map() },
  );
  assert.equal(source.authorId, '333333333333333333');
  assert.deepEqual(source.images, ['https://cdn.discordapp.com/attachments/1/2/slip.png']);
});

// ── The API client ──────────────────────────────────────────────────────────

test('the client submits, polls, and reads one slip per book', async () => {
  const time = clock();
  const { fetch, calls } = scripted(
    json({ status: 'pending', details: 'text', requestId: 'req-1' }),
    json({ requestId: 'req-1', status: 'Processing', details: 'working' }),
    json(SLIP),
  );
  const client = slips.createClient({ apiKey: 'secret-key', fetch, ...time });
  const result = await client.generate([{ kind: 'text', text: 'Celtics -4.5' }]);

  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://data.unabated.com/api/v1/bet/generate');
  assert.deepEqual(calls[0].body, { type: 'text', generateMobileLinks: true, content: { text: 'Celtics -4.5' } });
  assert.equal(calls[0].headers['X-Api-Key'], 'secret-key');
  assert.equal(calls[1].url, 'https://data.unabated.com/api/v1/bet/status/req-1');
  assert.equal(calls.length, 3, 'polled until complete');

  assert.equal(result.shareUrl, 'https://gambly.com/s/abc');
  const fanduel = result.slips[0];
  assert.deepEqual({ book: fanduel.book, odds: fanduel.odds, matched: fanduel.matched, requested: fanduel.requested, link: fanduel.link },
    { book: 'FanDuel', odds: 580, matched: 3, requested: 3, link: 'https://gambly.com/dl/fd-1' });
  assert.deepEqual(fanduel.legs[1], {
    player: 'LeBron James', event: 'Lakers @ Celtics', betType: 'Points', period: '1st Half', side: 'Over', points: '25.5',
    odds: -115, live: false, league: null, link: null,
  });
  assert.equal(result.slips.find((slip) => slip.book === 'Some New Book').link, null, 'a non-https link is dropped');
});

test('an image is sent by URL, and a screenshot that matches nothing falls back to the text', async () => {
  const time = clock();
  const empty = { requestId: 'r', status: 'Complete', betSlips: [] };
  const { fetch, calls } = scripted(
    json({ status: 'pending', requestId: 'img' }),
    json(empty),
    json({ status: 'pending', requestId: 'txt' }),
    json(SLIP),
  );
  const client = slips.createClient({ apiKey: 'k', fetch, ...time });
  const result = await client.generate([{ kind: 'image', imageUrl: 'https://cdn.discordapp.com/a/slip.png' }, { kind: 'text', text: 'Celtics -4.5' }]);

  assert.deepEqual(calls[0].body, { type: 'image', generateMobileLinks: true, content: { imageUrl: 'https://cdn.discordapp.com/a/slip.png' } });
  assert.equal(calls[2].body.type, 'text', 'the text is tried after an empty screenshot');
  assert.equal(result.slips.length, SLIP.betSlips.length);
});

test('failures become codes the reply can explain', async () => {
  const run = async (...answers) => {
    const time = clock();
    const client = slips.createClient({ apiKey: 'k', ...scripted(...answers), ...time });
    return client.generate([{ kind: 'text', text: 'Celtics -4.5' }]).then(() => 'resolved', (error) => error.code);
  };

  assert.equal(await run(json({ title: 'Unauthorized' }, 401)), 'auth');
  assert.equal(await run(json('', 403)), 'auth');
  assert.equal(await run(json('slow down', 429, { 'retry-after': '5' })), 'rate');
  assert.equal(await run(json({ status: 'error', details: 'unreadable' })), 'bad');
  assert.equal(await run(json({ status: 'pending', requestId: 'r' }), json({ status: 'Processing' })), 'timeout', 'polling stops at the deadline');
  assert.equal(await run(Object.assign(new Error('socket hang up'), { name: 'TypeError' })), 'upstream');
  assert.equal(await run(json('<html>oops</html>')), 'upstream', 'a body that is not JSON');

  // A failed poll is retried until the deadline instead of giving up at once.
  assert.equal(await run(json({ status: 'pending', requestId: 'r' }), json('busy', 503), json(SLIP)), 'resolved');
});

// What the live API sends for a pick it cannot match (seen 2026-12-31 for "Celtics -4.5").
const UNMATCHED = { requestId: 'r', status: 'Error', details: 'Your request has errored', message: 'No sportsbook bet slips or share link could be generated for this request.' };

test('a pick the API cannot match is an empty answer, not an outage', async () => {
  const client = slips.createClient({ apiKey: 'k', ...scripted(json({ status: 'pending', requestId: 'r' }), json(UNMATCHED)), ...clock() });
  const result = await client.generate([{ kind: 'text', text: 'Celtics -4.5' }]);
  assert.deepEqual(result.slips, []);
  assert.match(result.unmatched, /No sportsbook bet slips/);
  assert.match(walk(slipLinks.resultCard(result)).text, /No slip for this one/);

  // An unreadable screenshot comes back the same way, and the text gets its turn.
  const { fetch, calls } = scripted(json({ status: 'pending', requestId: 'img' }), json(UNMATCHED), json({ status: 'pending', requestId: 'txt' }), json(SLIP));
  const fallback = slips.createClient({ apiKey: 'k', fetch, ...clock() });
  const found = await fallback.generate([{ kind: 'image', imageUrl: 'https://cdn.discordapp.com/a/promo.png' }, { kind: 'text', text: 'Celtics -4.5' }]);
  assert.equal(calls[2].body.type, 'text');
  assert.ok(found.slips.length > 0);
});

// Legs as the live API returns them (2026-12-31): `odds.type` is the odds
// format, books without their own price send overallOdds 0, and lines come
// with trailing zeros.
const LIVE_TOTAL = {
  requestId: 'r',
  status: 'Complete',
  shareUrl: 'https://gambly.com/share-bet/abc',
  betSlips: [
    { book: 'DraftKings', overallOdds: 0, legsRequested: 1, legsMatched: 1, deepLink: 'https://gambly.com/deeplink/dk', betslipBets: [
      { id: '31661562364', event: 'Lakers Los Angeles LAL @ Pelicans New Orleans NOP', odds: { type: 'american', value: '-113', points: '226.50' }, betType: 'Total', periodType: 'Full Game', isLive: false, deepLink: { sportsbook: 'DraftKings', url: 'https://gambly.com/deeplink/dk-leg' }, metadata: { league: 'NBA', timestamp: '2027-01-01T01:00:00+00:00' } },
    ] },
    { book: 'Kalshi', overallOdds: 0, legsRequested: 1, legsMatched: 1, deepLink: 'https://gambly.com/deeplink/kalshi', betslipBets: [
      { id: '31661239490', event: 'Lakers Los Angeles LAL @ Pelicans New Orleans NOP', odds: { type: 'american', value: '128', points: '230.500' }, betType: 'Total', periodType: 'Full Game', isLive: false, deepLink: { sportsbook: 'Kalshi', url: 'https://gambly.com/deeplink/kalshi-leg' }, metadata: { league: 'NBA' } },
    ] },
    { book: 'Polymarket US', overallOdds: 0, legsRequested: 1, legsMatched: 1, deepLink: 'https://gambly.com/deeplink/poly', betslipBets: [] },
  ],
};

test('live-shaped legs: prices from the legs, no fake sides, one line per book', () => {
  const result = slips.normalize(LIVE_TOTAL);
  const [draftkings, kalshi, polymarket] = result.slips;
  assert.equal(draftkings.odds, -113, 'a one-leg slip without its own price takes the leg\'s');
  assert.equal(kalshi.odds, 128);
  assert.equal(polymarket.odds, null, 'no price anywhere stays blank instead of showing +0');
  assert.equal(draftkings.legs[0].side, null, '"american" is the odds format, not Over or Under');

  assert.equal(slipLinks.eventLabel('Lakers Los Angeles LAL @ Pelicans New Orleans NOP'), 'LAL @ NOP');
  assert.equal(slipLinks.eventLabel('Arsenal vs Chelsea'), 'Arsenal vs Chelsea', 'other names are left alone');
  assert.equal(slipLinks.pointsLabel('226.50'), '226.5');
  assert.equal(slipLinks.pointsLabel('+4.50'), '+4.5');
  assert.equal(slipLinks.pointsLabel('230.000'), '230');
  assert.equal(slipLinks.bookFor('Polymarket US')?.key, 'polymarket');
  assert.equal(slipLinks.bookFor('Underdog Prediction Market')?.key, 'underdogpm');

  // The pick said 230.5: Kalshi kept it, DraftKings matched its main line instead.
  const { text } = walk(slipLinks.resultCard(result, { book: slipLinks.bookFor('dk'), pickText: 'Lakers Pelicans over 230.5' }));
  assert.match(text, /` 1` LAL @ NOP · Total 226\.5 · \*\*-113\*\*/, 'the asked-for book\'s legs');
  assert.match(text, /\*\*DraftKings\*\* · 226\.5 · \*\*-113\*\* · different line/, 'a changed line is called out');
  assert.match(text, /\*\*Kalshi\*\* · 230\.5 · \*\*\+128\*\*(?! · different)/, 'each book shows the line it matched');
  assert.doesNotMatch(text, /\+0\b|1\/1 leg/, 'no fake price, and no leg count on a one-leg slip');

  // Without a book named, the book that kept the line leads, and its legs are the ones shown.
  const open = walk(slipLinks.resultCard(result, { pickText: 'Lakers Pelicans over 230.5' })).text;
  assert.match(open, /LEGS AT KALSHI\n` 1` LAL @ NOP · Total 230\.5 · \*\*\+128\*\*/);

  // When no book kept it, the card says so.
  const none = walk(slipLinks.resultCard(result, { pickText: 'Lakers Pelicans over 232.5' })).text;
  assert.match(none, /No book has the exact line from the pick/);
});

test('a parlay without a book price is priced from its legs, unless they share a game', () => {
  const leg = (event, value) => ({ event, betType: 'Moneyline', odds: { type: 'american', value } });
  const priced = slips.normalize({ betSlips: [{ book: 'Novig', overallOdds: 0, legsRequested: 2, legsMatched: 2, deepLink: 'https://gambly.com/d/1', betslipBets: [leg('BOS @ UTA', '-377'), leg('NYK @ PHX', '-121')] }] });
  assert.equal(priced.slips[0].odds, require('../src/lib/odds').parlayOdds(['-377', '-121']));

  const sameGame = slips.normalize({ betSlips: [{ book: 'Novig', overallOdds: 0, legsRequested: 2, legsMatched: 2, deepLink: 'https://gambly.com/d/1', betslipBets: [leg('BOS @ UTA', '-377'), leg('BOS @ UTA', '-110')] }] });
  assert.equal(sameGame.slips[0].odds, null, 'a same-game parlay is not the product of its legs');
});

test('the key never appears in an error, and the base URL must be https', async () => {
  const client = slips.createClient({ apiKey: 'top-secret', ...scripted(json({ detail: 'bad key' }, 401)), ...clock() });
  const error = await client.generate([{ kind: 'text', text: 'x y z' }]).catch((caught) => caught);
  assert.doesNotMatch(error.message, /top-secret/);
  assert.throws(() => slips.createClient({ apiKey: 'k', baseUrl: 'http://data.unabated.com' }), /https/);
  assert.throws(() => slips.createClient({}), /API key/);
});

test('the same pick asked twice at once is matched once, and kept for a few minutes', async () => {
  let time = 0;
  let calls = 0;
  let release;
  const client = { generate: () => { calls += 1; return new Promise((resolve) => { release = resolve; }); } };
  const service = slips.createService({ client, ttlMs: 1000, now: () => time });

  const first = service.lookup('msg:1', [{ kind: 'text', text: 'a' }]);
  const second = service.lookup('msg:1', [{ kind: 'text', text: 'a' }]);
  assert.equal(calls, 1, 'one match for two asks');
  release({ slips: [] });
  assert.equal(await first, await second);

  time = 500;
  await service.lookup('msg:1', []);
  assert.equal(calls, 1, 'reused inside the TTL');

  time = 2000;
  const third = service.lookup('msg:1', []);
  release({ slips: [] });
  await third;
  assert.equal(calls, 2, 'matched again after it expires');
});

test('failures are not remembered, and too many lookups at once are refused', async () => {
  let fail = true;
  const client = { generate: async () => { if (fail) throw new slips.SlipError('upstream', 'down'); return { slips: [] }; } };
  const service = slips.createService({ client });
  await assert.rejects(service.lookup('k', []), { code: 'upstream' });
  fail = false;
  assert.deepEqual(await service.lookup('k', []), { slips: [] }, 'the next ask tries again');

  const stuck = slips.createService({ client: { generate: () => new Promise(() => {}) }, maxInFlight: 1 });
  stuck.lookup('a', []);
  await assert.rejects(stuck.lookup('b', []), { code: 'busy' });
});

test('slip links stay off until a key is set', () => {
  const saved = process.env.UNABATED_API_KEY;
  delete process.env.UNABATED_API_KEY;
  assert.equal(slips.enabled(), false);
  assert.equal(slips.getService(), null);
  process.env.UNABATED_API_KEY = '   ';
  assert.equal(slips.enabled(), false, 'a blank key is no key');
  if (saved === undefined) delete process.env.UNABATED_API_KEY; else process.env.UNABATED_API_KEY = saved;
});

// ── Reply cards ─────────────────────────────────────────────────────────────

const walk = (card) => {
  const payload = card.toMessage();
  const nodes = [];
  const visit = (node) => {
    nodes.push(node);
    for (const child of node.components ?? []) visit(child);
    if (node.accessory) visit(node.accessory);
  };
  payload.components.map((part) => part.toJSON()).forEach(visit);
  return { payload, nodes, text: nodes.filter((node) => node.type === 10).map((node) => node.content).join('\n') };
};

test('the slip card puts the asked-for book first and shows what matched', () => {
  const result = slips.normalize(SLIP);
  const { payload, nodes, text } = walk(slipLinks.resultCard(result, { book: slipLinks.bookFor('draftkings'), authorId: USER }));

  assert.ok(payload.flags & MessageFlags.IsComponentsV2);
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'naming the capper never pings them');
  assert.deepEqual(v2.check(payload).problems, []);

  const links = nodes.filter((node) => node.type === 2 && node.url).map((node) => [node.label, node.url]);
  assert.deepEqual(links.slice(0, 3), [
    ['Open DraftKings', 'https://gambly.com/dl/dk-1'],
    ['Open FanDuel', 'https://gambly.com/dl/fd-1'],
    ['Open BetMGM', 'https://gambly.com/dl/mgm-1'],
  ], 'asked-for book, then whole slips by price, then partial ones');
  assert.ok(!links.some(([label]) => /Caesars|Some New Book/.test(label)), 'books without a usable link are left out');
  assert.deepEqual(links.at(-1), ['Compare every book', 'https://gambly.com/s/abc']);

  assert.match(text, /3 legs · from <@222222222222222222>'s pick/);
  assert.match(text, /LEGS AT FANDUEL/, 'DraftKings listed no legs, so the next book\'s are shown');
  assert.match(text, /2\/3 legs · missing legs/, 'a partial slip says so');
  assert.match(text, /21\+ · Gambling problem\? Call 1-800-GAMBLER/);
});

test('legs read like a slip, and a missing book is named', () => {
  const result = slips.normalize(SLIP);
  const fanduelOnly = { ...result, slips: [result.slips[0]] };
  const { text } = walk(slipLinks.resultCard(fanduelOnly, { book: slipLinks.bookFor('bet365') }));

  assert.match(text, /No bet365 slip came back for this pick/);
  assert.match(text, /` 1` Lakers @ Celtics · Spread -4\.5 · \*\*-110\*\*/, 'a side already in the bet type is not repeated');
  assert.match(text, /` 2` \*\*LeBron James\*\* · Points Over 25\.5 · 1st Half · \*\*-115\*\*/);
  assert.match(text, /` 3` Knicks @ Heat · Moneyline · live · \*\*\+120\*\*/);
});

test('a big result still fits in one message', () => {
  const legs = Array.from({ length: 15 }, (_, index) => ({ player: `Player ${index} ${'x'.repeat(80)}`, event: 'e'.repeat(200), betType: 'Points', odds: { type: 'Over', points: '25.5', value: '-110' } }));
  const books = Array.from({ length: 14 }, (_, index) => ({ book: `Book ${index}`, deepLink: `https://gambly.com/dl/${index}`, overallOdds: 500 + index, legsRequested: 15, legsMatched: 15, betslipBets: legs }));
  const { payload, text } = walk(slipLinks.resultCard(slips.normalize({ betSlips: books, shareUrl: 'https://gambly.com/s/x' })));
  assert.deepEqual(v2.check(payload).problems, []);
  assert.match(text, /and 5 more/, 'legs past ten are counted, not listed');
  assert.match(text, /and 6 more books/, 'eight books are listed');
});

test('nothing usable, errors, and the how-to are short notices', () => {
  const none = walk(slipLinks.resultCard({ slips: [{ book: 'FanDuel', link: null, matched: 0, requested: 2, legs: [] }] }, { book: slipLinks.bookFor('fd') }));
  assert.match(none.text, /No slip for this one/);
  assert.match(none.text, /at FanDuel/);

  for (const code of ['auth', 'rate', 'busy', 'timeout', 'bad', 'upstream', undefined]) {
    const { payload, text } = walk(slipLinks.errorCard({ code }));
    assert.deepEqual(v2.check(payload).problems, [], `${code}`);
    assert.ok(text.length > 20, `${code} explains itself`);
  }
  assert.match(walk(slipLinks.howToCard(BOT)).text, new RegExp(`<@${BOT}> \`draftkings\``));
});

// ── The listener ────────────────────────────────────────────────────────────

let nextUser = 300000000000000000n;
const freshUser = () => String(nextUser++);

function fakeDiscord({ content, reply = null, target = null, attachments = new Map() } = {}) {
  const sent = [];
  const edits = [];
  const channel = {
    isThread: () => false,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => { sent.push(payload); return { edit: async (body) => { edits.push(body); return {}; }, delete: async () => {} }; },
  };
  const msg = {
    id: '910000000000000001',
    content,
    author: { id: freshUser(), tag: 'member', bot: false },
    system: false,
    webhookId: null,
    attachments,
    embeds: [],
    channel,
    guild: { id: 'g1', name: 'Cappers', members: { me: { roles: { botRole: { id: ROLE } } } } },
    reference: reply ? { messageId: reply, type: 0 } : null,
    fetchReference: async () => { if (!target) throw new Error('Unknown Message'); return target; },
    reply: async (payload) => { sent.push(payload); return { edit: async (body) => { edits.push(body); return {}; }, delete: async () => {} }; },
  };
  return { msg, sent, edits, client: { user: { id: BOT, username: 'BetBuddies' } } };
}

const textOf = (payload) => JSON.stringify(payload.components.map((part) => part.toJSON()));

test('a reply to a pick gets "reading", then the slip', async () => {
  const target = { id: '920000000000000001', content: 'Celtics -4.5 (-110)', author: { id: USER }, attachments: new Map(), embeds: [] };
  const { msg, sent, edits, client } = fakeDiscord({ content: `<@${BOT}> dk`, reply: target.id, target });
  const asked = [];
  const service = { lookup: async (key, inputs) => { asked.push({ key, inputs }); return slips.normalize(SLIP); } };

  assert.equal(await listener.handle(client, msg, { service }), true);
  assert.deepEqual(asked, [{ key: 'msg:920000000000000001', inputs: [{ kind: 'text', text: 'Celtics -4.5 (-110)' }] }]);
  assert.equal(sent.length, 1, 'one reply, edited in place');
  assert.match(textOf(sent[0]), /Reading the pick and finding it at DraftKings/);
  assert.equal(edits.length, 1);
  assert.match(textOf(edits[0]), /Open DraftKings/);
  assert.ok(!('files' in edits[0]), 'an edit never sends files: [], which would wipe attachments');
});

test('a reply to a BetBuddies pick is read from the stored slip', async () => {
  const target = { id: '920000000000000002', content: '', author: { id: BOT }, attachments: new Map(), components: [], embeds: [{ image: { url: 'https://cdn.discordapp.com/attachments/1/2/slip.png' } }] };
  const { msg, client } = fakeDiscord({ content: `<@${BOT}>`, reply: target.id, target });
  const asked = [];
  const service = { lookup: async (key, inputs) => { asked.push({ key, inputs }); return slips.normalize(SLIP); } };
  const models = { Betslip: { findOne: async (filter) => (filter.messageId === target.id ? { id: '77', capperId: USER, sport: 'NBA', betType: 'Spread', title: 'Lakers vs Celtics', description: 'Celtics -4.5', americanOdds: '-110', legs: [] } : null) } };

  await listener.handle(client, msg, { service, models });
  assert.equal(asked[0].key, 'bet:77', 'everyone asking about this pick shares one match');
  assert.deepEqual(asked[0].inputs.map((input) => input.kind), ['image', 'text']);
});

test('the listener explains instead of guessing', async () => {
  const service = { lookup: async () => { throw new Error('should not be called'); } };

  const bare = fakeDiscord({ content: `<@${BOT}>` });
  await listener.handle(bare.client, bare.msg, { service });
  assert.match(textOf(bare.sent[0]), /Get a bet slip/);

  const gone = fakeDiscord({ content: `<@${BOT}> dk`, reply: '930000000000000001' });
  await listener.handle(gone.client, gone.msg, { service });
  assert.match(textOf(gone.sent[0]), /could not open the message you replied to/);

  const ownTarget = { id: '930000000000000002', author: { id: BOT }, content: '', attachments: new Map(), embeds: [] };
  const own = fakeDiscord({ content: `<@${BOT}> dk`, reply: ownTarget.id, target: ownTarget });
  await listener.handle(own.client, own.msg, { service, models: { Betslip: { findOne: async () => null } } });
  assert.match(textOf(own.sent[0]), /Reply to the pick itself/);

  const emptyTarget = { id: '930000000000000003', author: { id: USER }, content: '', attachments: new Map(), embeds: [] };
  const empty = fakeDiscord({ content: `<@${BOT}> dk`, reply: emptyTarget.id, target: emptyTarget });
  await listener.handle(empty.client, empty.msg, { service });
  assert.match(textOf(empty.sent[0]), /cannot see a pick in that message/, 'without Message Content the replied-to text is empty');
});

test('errors are explained, and members are rate limited', async () => {
  const target = { id: '940000000000000001', content: 'Celtics -4.5', author: { id: USER }, attachments: new Map(), embeds: [] };
  const failing = { lookup: async () => { throw new slips.SlipError('timeout', 'slow'); } };
  const first = fakeDiscord({ content: `<@${BOT}> fd`, reply: target.id, target });
  await listener.handle(first.client, first.msg, { service: failing });
  assert.match(textOf(first.edits[0]), /took too long/);

  const now = Date.now();
  const user = freshUser();
  assert.equal(listener.cooldownLeft(user, now), 0);
  assert.equal(listener.cooldownLeft(user, now + 3000), 7);
  assert.equal(listener.cooldownLeft(user, now + 10_000), 0, 'free again after ten seconds');
});

test('the listener stays quiet when it should', async () => {
  const service = { lookup: async () => { throw new Error('should not be called'); } };
  const cases = [
    fakeDiscord({ content: 'just chatting' }),
    fakeDiscord({ content: `<@${BOT}> is the best bot` }),
  ];
  const fromBot = fakeDiscord({ content: `<@${BOT}> dk Lakers -3.5` });
  fromBot.msg.author.bot = true;
  const inDm = fakeDiscord({ content: `<@${BOT}> dk Lakers -3.5` });
  inDm.msg.guild = null;
  const muted = fakeDiscord({ content: `<@${BOT}> dk Lakers -3.5` });
  muted.msg.channel.permissionsFor = () => ({ has: () => false });

  for (const { msg, sent, client } of [...cases, fromBot, inDm, muted]) {
    assert.equal(await listener.handle(client, msg, { service }), false);
    assert.equal(sent.length, 0);
  }

  const off = fakeDiscord({ content: `<@${BOT}> dk Lakers -3.5` });
  assert.equal(await listener.handle(off.client, off.msg, { service: null }), false, 'off without an API key');
});
