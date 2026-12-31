'use strict';

/**
 * Capper records: the numbers behind the dashboard's profile page and the
 * public record page, the shared profit chart, the public page's HTML, and
 * both served end to end, against in-memory models and a fake Discord.
 *
 * Node runs each test file in its own process, so the stand-in models
 * installed here never reach another file.
 */

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
process.env.CARDS_OFFLINE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// ── In-memory models, in place before anything loads the real ones ─────────

const live = require('../src/lib/live');

const store = { cappers: [], bets: [], settings: new Map() };
const copy = (row) => (row ? { ...row } : null);
const matches = (row, filter = {}) => Object.entries(filter).every(([key, value]) => {
  if (value === undefined) return true;
  if (key === 'createdFrom') return new Date(row.createdAt) >= new Date(value);
  if (key === 'createdTo') return new Date(row.createdAt) <= new Date(value);
  return (row[key] ?? null) === value;
});

const Capper = {
  async find(filter = {}) { return store.cappers.filter((row) => matches(row, filter)).map(copy); },
  async findOne(filter) { return copy(store.cappers.find((row) => matches(row, filter))); },
  async create(data) {
    const row = { active: true, displayName: null, tier: null, bio: null, publicSlug: null, createdAt: new Date('2026-06-01T12:00:00Z'), ...data };
    store.cappers.push(row);
    live.publish(row.guildId, 'cappers');
    return copy(row);
  },
  async update({ guildId, userId }, patch) {
    const row = store.cappers.find((entry) => entry.guildId === guildId && entry.userId === userId);
    if (!row) return null;
    if (patch.publicSlug && store.cappers.some((entry) => entry !== row && entry.publicSlug === patch.publicSlug)) {
      throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    }
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) row[key] = value;
    live.publish(guildId, 'cappers');
    return copy(row);
  },
};
const Betslip = {
  async find(filter = {}, { order = 'asc', limit = null } = {}) {
    let rows = store.bets.filter((row) => matches(row, filter)).sort((a, b) => a.createdAt - b.createdAt);
    if (order === 'desc') rows.reverse();
    if (limit) rows = rows.slice(0, limit);
    return rows.map(copy);
  },
  async findOne(filter) { return (await Betslip.find(filter, { limit: 1 }))[0] ?? null; },
};
const Settings = {
  async findOne({ guildId }) { return copy(store.settings.get(guildId) ?? null); },
  async upsert(guildId, patch = {}) {
    const row = { guildId, publicProfiles: true, ...store.settings.get(guildId), ...patch };
    store.settings.set(guildId, row);
    live.publish(guildId, 'settings');
    return copy(row);
  },
};
const MODELS = require.resolve('../src/models');
require.cache[MODELS] = { id: MODELS, filename: MODELS, loaded: true, exports: { Capper, Betslip, Settings }, children: [], paths: [] };

const odds = require('../src/lib/odds');
const record = require('../src/web/record');
const { renderPage, renderMissing } = require('../src/web/recordPage');

const chart = import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'public', 'chart.mjs')).href);

// ── Picks ──────────────────────────────────────────────────────────────────

const GUILD = '910000000000000001';
const ids = { admin: '930000000000000001', alice: '930000000000000002', bob: '930000000000000003', carol: '930000000000000004', bot: '930000000000000009' };

let seq = 100;
const DAY = 86_400_000;
/** A pick `daysAgo` days old; graded an hour later unless it is pending. */
function pick({ daysAgo = 1, status = 'win', units = 1, american = '-110', capperId = ids.alice, ...rest } = {}) {
  seq += 1;
  const createdAt = new Date(Date.now() - daysAgo * DAY);
  const decimalOdds = odds.americanToDecimal(american);
  return {
    id: String(seq),
    guildId: GUILD,
    capperId,
    capperName: 'Alice',
    messageId: `9${String(seq).padStart(17, '0')}`,
    channelId: '940000000000000001',
    platform: 'FanDuel',
    sport: 'NBA',
    betType: 'Spread',
    confidence: 'standard',
    title: `Game ${seq}`,
    description: `Pick ${seq}`,
    units,
    americanOdds: american,
    decimalOdds,
    status,
    netUnits: status === 'pending' ? 0 : odds.netUnits(status, units, decimalOdds),
    legs: [],
    tailedBy: [],
    fadedBy: [],
    createdAt,
    gradedAt: status === 'pending' ? null : new Date(createdAt.getTime() + 3_600_000),
    ...rest,
  };
}

test('a record counts pending picks but lists only graded ones', () => {
  const bets = [
    pick({ daysAgo: 40, status: 'win', sport: 'NFL' }),
    pick({ daysAgo: 20, status: 'loss' }),
    pick({ daysAgo: 10, status: 'push' }),
    pick({ daysAgo: 5, status: 'win', units: 2 }),
    pick({ daysAgo: 3, status: 'win', american: '+150', betType: 'Money Line' }),
    pick({ daysAgo: 2, status: 'win', messageId: `import-${ids.alice}-2026-12-01-1`, title: 'Logged pick · Dec 1' }),
    pick({ daysAgo: 1, status: 'pending', title: 'Tonight, not graded yet' }),
  ];
  const r = record.buildRecord(bets);
  assert.equal(r.period, 'all');
  assert.equal(r.stats.record, '4-1-1');
  assert.equal(r.stats.pending, 1);
  assert.equal(r.stats.settled, 6);
  assert.equal(r.picks.length, 6);
  assert.ok(r.picks.every((entry) => entry.status !== 'pending'), 'a pending pick is never listed');
  assert.ok(!JSON.stringify(r).includes('Tonight, not graded yet'), 'nothing about it leaves the server');
  assert.deepEqual(r.picks.map((entry) => entry.id), [...r.picks].sort((a, b) => new Date(b.gradedAt) - new Date(a.gradedAt)).map((entry) => entry.id), 'newest grade first');
  assert.equal(r.imported, 1);
  assert.equal(r.picks.find((entry) => entry.title.startsWith('Logged')).imported, true);

  assert.equal(r.curve[0].value, 0, 'the curve starts from zero');
  assert.equal(r.curve.at(-1).value, r.stats.profit, 'and ends on the headline profit');
  assert.equal(r.curve.length, 7);
  assert.equal(r.form.length, 6);
  assert.ok(new Date(r.form[0].at) < new Date(r.form.at(-1).at), 'form reads oldest to latest');
  assert.equal(r.sports[0].key, 'NBA', 'the most-played sport comes first');
  assert.equal(r.betTypes.length, 2);
  assert.deepEqual(r.windows.map((window) => window.value), ['7d', '30d', 'year', 'all']);
  assert.equal(r.windows.at(-1).profit, r.stats.profit);

  const week = record.buildRecord(bets, { period: '7d' });
  assert.equal(week.periodLabel, '7 days');
  assert.equal(week.stats.settled, 3);
  assert.equal(record.buildRecord(bets, { period: 'forever' }).period, 'all', 'an unknown period reads all time');

  const empty = record.buildRecord([]);
  assert.equal(empty.stats.settled, 0);
  assert.equal(empty.stats.winRate, null);
  assert.deepEqual(empty.curve, []);
  assert.equal(empty.since, null);
});

test('a long curve is thinned without losing its peak, low or ends', () => {
  const bets = Array.from({ length: 1000 }, (_, i) => pick({ daysAgo: 1000 - i, status: i < 300 ? 'loss' : i < 800 ? 'win' : 'loss' }));
  const points = record.curve(bets);
  const values = points.map((point) => point.value);
  const full = record.curve(bets.slice(0, 200));
  assert.ok(points.length <= 244, `${points.length} points`);
  assert.equal(values[0], 0);
  assert.equal(values.at(-1), record.buildRecord(bets).stats.profit);
  assert.ok(values.includes(-300), 'the low is kept');
  assert.ok(Math.max(...values) > 150, 'the peak is kept');
  assert.equal(full.length, 201, 'short histories keep every point');
});

test('public links read well and cannot be guessed or abused', () => {
  assert.equal(record.slugBase('The Closer'), 'the-closer');
  assert.equal(record.slugBase('  Fade Me Daddy!! '), 'fade-me-daddy');
  assert.equal(record.slugBase('Zoë Ünïcode'), 'zoe-unicode', 'accents fall away');
  assert.equal(record.slugBase('🔥🔥'), 'capper');
  assert.equal(record.slugBase('a'.repeat(60)).length, 24);
  const links = new Set(Array.from({ length: 200 }, () => record.newSlug('The Closer')));
  assert.equal(links.size, 200, 'every link is new');
  for (const link of links) {
    assert.match(link, /^the-closer-[a-hj-km-np-z2-9]{5}$/);
    assert.ok(record.isSlug(link));
  }
  for (const bad of ['', 'a/b', '../etc', 'UPPER', '-lead', 'trail-', 'x'.repeat(49), null, 42]) assert.equal(record.isSlug(bad), false, String(bad));
});

test('the profit chart draws numbers only, and says what it shows', async () => {
  const { curveSvg, unitsLabel } = await chart;
  assert.equal(curveSvg([]), '');
  assert.equal(curveSvg([{ value: 0 }]), '', 'one point is not a curve');

  const up = curveSvg([{ value: 0 }, { value: 2 }, { value: -1 }, { value: 4.5 }], { id: 't<1>', label: 'Profit <b>now</b>' });
  assert.match(up, /^<div class="curve-plot" role="img" aria-label="Profit &lt;b&gt;now&lt;\/b&gt;: ends at \+4\.50U, peak \+4\.50U, low −1\.00U, over 3 graded picks">/);
  assert.match(up, /class="curve-line up"/);
  assert.match(up, /class="curve-line down"/, 'the part below zero is drawn red');
  assert.match(up, /id="t1-clip-up"/, 'ids keep only safe characters');
  assert.match(up, /Low −1\.00U/);
  assert.doesNotMatch(up, /Peak/, 'the peak right at the end is not marked twice');
  assert.match(up, /curve-mark end up/);

  const down = curveSvg([{ value: 0 }, { value: -1 }, { value: -2.5 }]);
  assert.doesNotMatch(down, /curve-line up/);
  assert.match(down, /curve-mark end down/);
  assert.match(curveSvg([{ value: 0 }, { value: 0 }]), /curve-line flat/);

  assert.equal(unitsLabel(54.42), '+54.4U');
  assert.equal(unitsLabel(-3.1), '−3.10U');
  assert.equal(unitsLabel(125.12), '+125U');
  assert.equal(unitsLabel(0), '0.00U');
});

test('the public page escapes everything a member can type', async () => {
  const { curveSvg } = await chart;
  const nasty = '"><script>alert(1)</script>';
  const bets = [
    pick({ daysAgo: 3, status: 'win', title: `Lakers ${nasty}`, description: `Celtics <img src=x onerror=alert(2)>` }),
    pick({ daysAgo: 2, status: 'loss', legs: [{ description: `Leg ${nasty}`, americanOdds: '-110' }, { description: 'B', americanOdds: '+120' }], betType: 'Parlay' }),
    pick({ daysAgo: 1, status: 'pending', title: 'Unposted secret' }),
  ];
  const page = renderPage({
    capper: { userId: ids.alice, displayName: `Alice ${nasty}`, username: 'alice', tier: `<i>VIP</i>`, bio: `Bio ${nasty}` },
    server: { name: `Server ${nasty}`, icon: 'javascript:alert(3)' },
    avatar: 'javascript:alert(4)',
    data: record.buildRecord(bets),
    url: 'https://dashboard.example/c/alice-abcde',
    image: 'https://dashboard.example/c/alice-abcde/card.png?v=1',
    curveSvg,
    version: 'test',
  });
  assert.doesNotMatch(page, /<script>alert/, 'no member text runs as markup');
  assert.doesNotMatch(page, /<img src=x/);
  assert.doesNotMatch(page, /<i>VIP<\/i>/);
  assert.doesNotMatch(page, /javascript:/, 'only http(s) images are used');
  assert.match(page, /Alice &quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(page, /Unposted secret/, 'pending picks stay private');
  assert.match(page, /<meta name="robots" content="noindex">/);
  assert.match(page, /<meta property="og:image" content="https:\/\/dashboard\.example\/c\/alice-abcde\/card\.png\?v=1">/);
  assert.match(page, /<link rel="canonical" href="https:\/\/dashboard\.example\/c\/alice-abcde">/);
  assert.match(page, /href="https:\/\/dashboard\.example\/c\/alice-abcde\?period=30d"/, 'periods are plain links');
  assert.match(page, /1-1/);

  const missing = renderMissing('test');
  assert.match(missing, /This record is not public/);
  assert.doesNotMatch(missing, /og:title/, 'a missing page offers no preview');
});

// ── Served end to end ──────────────────────────────────────────────────────

test('profiles and public pages, end to end', async (t) => {
  const { PermissionFlagsBits } = require('discord.js');
  const sessions = require('../src/web/sessions');
  const { createApp } = require('../src/web');

  const names = { [ids.admin]: 'admin', [ids.alice]: 'alice', [ids.bob]: 'bob', [ids.carol]: 'carol' };
  const user = (id) => ({ id, username: names[id], globalName: names[id], bot: false, displayAvatarURL: () => null });
  const users = new Map(Object.keys(names).map((id) => [id, user(id)]));
  const member = (id) => ({
    id,
    user: users.get(id),
    displayName: names[id],
    permissions: { has: (flag) => id === ids.admin && (flag === PermissionFlagsBits.Administrator || flag === PermissionFlagsBits.ManageGuild) },
    roles: { cache: new Map() },
  });
  const members = new Map([...users.keys()].map((id) => [id, member(id)]));
  const guild = {
    id: GUILD,
    name: 'Record Test',
    ownerId: '930000000000000099',
    memberCount: 4,
    iconURL: () => null,
    channels: { cache: new Map() },
    roles: { cache: new Map() },
    members: { cache: new Map(), fetch: async (id) => members.get(id) ?? Promise.reject(new Error('Unknown Member')) },
  };
  const client = {
    isReady: () => true,
    application: { id: ids.bot },
    user: { id: ids.bot, username: 'BetBuddies', displayAvatarURL: () => null },
    guilds: { cache: new Map([[GUILD, guild]]) },
    users: { cache: new Map(), fetch: async (id) => users.get(id) ?? Promise.reject(new Error('Unknown User')) },
  };

  // Sessions without a database: the token names the member.
  sessions.find = async (token) => {
    const id = Object.keys(names).find((key) => names[key] === token);
    return id ? {
      key: token, userId: id, username: names[id], avatar: null, csrf: `csrf-${token}`, expiresAt: new Date(Date.now() + DAY),
      guilds: [{ id: GUILD, name: 'Record Test', icon: null, owner: false, permissions: '0' }],
    } : null;
  };

  store.settings.set(GUILD, { guildId: GUILD, publicProfiles: true });
  await Capper.create({ guildId: GUILD, userId: ids.alice, username: 'alice', displayName: 'Alice', tier: 'VIP' });
  await Capper.create({ guildId: GUILD, userId: ids.bob, username: 'bob' });
  await Capper.create({ guildId: GUILD, userId: ids.carol, username: 'carol', active: false });
  store.bets.push(
    pick({ daysAgo: 12, status: 'win', title: 'Old win' }),
    pick({ daysAgo: 6, status: 'loss', title: 'Recent loss' }),
    pick({ daysAgo: 2, status: 'win', units: 2, title: 'Latest win' }),
    pick({ daysAgo: 0.1, status: 'pending', title: 'Pending secret' }),
  );

  const server = http.createServer(createApp(client, { base: 'http://localhost', clientSecret: 'test-secret', version: 'test' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (who, route, { method = 'GET', body } = {}) => {
    const res = await fetch(`${origin}${route}`, {
      method,
      headers: {
        ...(who ? { Cookie: `bb_session=${who}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method !== 'GET' && who ? { 'X-CSRF-Token': `csrf-${who}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a page */ }
    return { status: res.status, headers: res.headers, text, json };
  };
  const base = `/api/guilds/${GUILD}`;

  try {
    let link;
    await t.test('a capper sees their record and turns their public page on', async () => {
      const me = await call('alice', '/api/me');
      assert.deepEqual(me.json.servers.find((entry) => entry.id === GUILD).capper, { active: true, public: false });

      const mine = await call('alice', `${base}/profile/me`);
      assert.equal(mine.status, 200, mine.text);
      assert.equal(mine.json.own, true);
      assert.equal(mine.json.record.stats.record, '2-1');
      assert.equal(mine.json.record.stats.pending, 1);
      assert.ok(!mine.text.includes('Pending secret'), 'pending picks are counted, not shown');
      assert.deepEqual(mine.json.public, { allowed: true, on: false, live: false, url: null });

      assert.equal((await call('alice', `${base}/profile`, { method: 'PATCH', body: { bio: 'x'.repeat(281) } })).status, 400);
      assert.equal((await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: 'yes' } })).status, 400);
      const on = await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: true, bio: '  NBA sides.\r\n\r\n\r\nPosted early.  ' } });
      assert.equal(on.status, 200, on.text);
      assert.equal(on.json.bio, 'NBA sides.\n\nPosted early.');
      assert.equal(on.json.public.live, true);
      assert.match(on.json.public.url, /^http:\/\/localhost\/c\/alice-[a-z2-9]{5}$/);
      link = new URL(on.json.public.url).pathname;

      const again = await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: true } });
      assert.equal(again.json.public.url, on.json.public.url, 'turning it on twice keeps the link');
    });

    await t.test('anyone can open the page, without logging in', async () => {
      const page = await call(null, link);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      assert.equal(page.headers.get('x-robots-tag'), 'noindex');
      assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
      assert.match(page.text, /<h1>Alice<\/h1>/);
      assert.match(page.text, /NBA sides\./);
      assert.match(page.text, /Latest win/);
      assert.doesNotMatch(page.text, /Pending secret/, 'the pending pick stays in the server');
      assert.match((await call(null, `${link}?period=7d`)).text, /Profit · 7 days/);
      assert.equal((await call(null, link.toUpperCase())).status, 200, 'links are not case sensitive');
      assert.equal((await call(null, `${link}/nope`)).status, 404);
      assert.equal((await call(null, '/c/nobody-abcde')).status, 404);
      assert.equal((await call(null, link, { method: 'POST', body: {} })).status, 405);
      const card = await call(null, `${link}/card.png`);
      if (card.status === 200) assert.equal(card.headers.get('content-type'), 'image/png');
      else assert.equal(card.status, 404, 'without canvas there is no preview card, and no error');
    });

    await t.test('other members see the record; only admins see the page switch', async () => {
      const asBob = await call('bob', `${base}/profile/${ids.alice}`);
      assert.equal(asBob.status, 200, asBob.text);
      assert.equal(asBob.json.own, false);
      assert.equal(asBob.json.public, null);
      const asAdmin = await call('admin', `${base}/profile/${ids.alice}`);
      assert.equal(asAdmin.json.public.live, true);
      assert.equal((await call('admin', `${base}/profile/me`)).json.registered, false, 'an admin who never posted has no record');
      assert.equal((await call('admin', `${base}/profile/${ids.admin}`)).json.registered, false);
      assert.equal((await call('bob', `${base}/profile/930000000000000077`)).status, 404);
      assert.equal((await call('bob', `${base}/profile/not-an-id`)).status, 404);
      assert.equal((await call('admin', `${base}/profile`, { method: 'PATCH', body: { public: true } })).status, 409, 'only registered cappers have a page');
      assert.equal((await call('carol', `${base}/profile/me`)).status, 403, 'a deactivated capper cannot open the server');
    });

    await t.test('an admin switch takes every page down at once', async () => {
      assert.equal((await call(null, link)).status, 200, 'cached and live');
      const off = await call('admin', `${base}/settings`, { method: 'PATCH', body: { publicProfiles: false } });
      assert.equal(off.status, 200, off.text);
      assert.equal(off.json.settings.publicProfiles, false);
      assert.equal((await call(null, link)).status, 404, 'not served from the cache');
      const mine = await call('alice', `${base}/profile/me`);
      assert.deepEqual({ allowed: mine.json.public.allowed, on: mine.json.public.on, live: mine.json.public.live }, { allowed: false, on: true, live: false });
      assert.equal((await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: false } })).status, 200);
      assert.equal((await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: true } })).status, 409, 'cannot be turned on while admins say no');
      assert.equal((await call('admin', `${base}/settings`, { method: 'PATCH', body: { publicProfiles: true } })).status, 200);
    });

    await t.test('turning a page off breaks its link, and on again makes a new one', async () => {
      const on = await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: true } });
      const fresh = new URL(on.json.public.url).pathname;
      assert.notEqual(fresh, link);
      assert.equal((await call(null, link)).status, 404, 'the old link is dead');
      assert.equal((await call(null, fresh)).status, 200);
      await Capper.update({ guildId: GUILD, userId: ids.alice }, { active: false });
      assert.equal((await call(null, fresh)).status, 404, 'a deactivated capper has no public page');
      await Capper.update({ guildId: GUILD, userId: ids.alice }, { active: true });
      assert.equal((await call(null, fresh)).status, 200);
      assert.equal((await call('alice', `${base}/profile`, { method: 'PATCH', body: { public: false } })).json.public.url, null);
      assert.equal((await call(null, fresh)).status, 404);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
  }
});
