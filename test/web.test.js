'use strict';

/**
 * The web dashboard: the pieces that need no database, then the whole
 * server end to end against a real PostgreSQL database and a fake Discord.
 *
 * The end-to-end part is skipped unless TEST_DATABASE_URL is set.
 */

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const url = process.env.TEST_DATABASE_URL;

// A 1x1 PNG, as the browser would send a screenshot.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('login returns only to pages on this site', () => {
  const { safeNext } = require('../src/web');
  assert.equal(safeNext('/s/123456789012345678/picks'), '/s/123456789012345678/picks');
  for (const bad of ['//evil.example', 'https://evil.example', '/\\evil', 'javascript:alert(1)', '', null, '/a b']) {
    assert.equal(safeNext(bad), '/', String(bad));
  }
});

test('signed values cannot be tampered with', () => {
  const sessions = require('../src/web/sessions');
  const signed = sessions.sign('nonce|/s/1');
  assert.equal(sessions.unsign(signed), 'nonce|/s/1');
  assert.equal(sessions.unsign(`${signed}x`), null);
  assert.equal(sessions.unsign(signed.replace('nonce', 'other')), null);
  assert.equal(sessions.unsign('no-signature'), null);
  assert.equal(sessions.unsign(undefined), null);
});

test('a dashboard pick is checked like /betslip', () => {
  const { validatePick, readImage } = require('../src/web/publish');
  const good = { platform: 'FanDuel', sport: 'NBA', betType: 'Spread', confidence: 'strong', title: 'Lakers vs Celtics', description: 'Celtics -4.5', units: '2', odds: '-110' };
  const pick = validatePick(good);
  assert.equal(pick.americanOdds, '-110');
  assert.equal(pick.units, 2);
  assert.ok(pick.decimalOdds > 1.9 && pick.decimalOdds < 1.92);

  const parlay = validatePick({ ...good, betType: 'Spread', odds: '', legs: [{ description: 'A', odds: '-110' }, { description: 'B', odds: '+120' }] });
  assert.equal(parlay.betType, 'Parlay', 'legs make it a parlay');
  assert.equal(parlay.legs.length, 2);
  assert.match(parlay.americanOdds, /^\+\d+$/);

  const fails = (patch, pattern) => assert.throws(() => validatePick({ ...good, ...patch }), (error) => error.status === 400 && pattern.test(error.message));
  fails({ platform: 'Nope' }, /sportsbook/);
  fails({ odds: '-50' }, /odds/);
  fails({ odds: 'abc' }, /odds/);
  fails({ units: '0' }, /stake/);
  fails({ units: '500' }, /stake/);
  fails({ title: ' ' }, /game or event/);
  fails({ betslipLink: 'javascript:alert(1)' }, /link/);
  fails({ legs: [{ description: 'A', odds: '-110' }] }, /at least 2 legs/);

  assert.equal(readImage(PNG).ext, 'png');
  assert.equal(readImage(null), null);
  assert.throws(() => readImage('data:image/png;base64,aGVsbG8='), /PNG, JPG, GIF or WebP/, 'the bytes decide the type, not the label');
  assert.throws(() => readImage('https://example.com/x.png'), /PNG, JPG, GIF or WebP/);
});

test('the dashboard runs end to end', { skip: url ? false : 'set TEST_DATABASE_URL to run', timeout: 120_000 }, async (t) => {
  const { ChannelType, Collection, PermissionFlagsBits } = require('discord.js');
  const db = require('../src/lib/db');
  const { Betslip, Capper, Settings } = require('../src/models');
  const sessions = require('../src/web/sessions');
  const { createApp } = require('../src/web');

  const stamp = String(Date.now()).slice(-9);
  const guildId = `91${stamp}${String(process.pid).padStart(6, '0')}`.slice(0, 18);
  const otherGuildId = `92${stamp}${String(process.pid).padStart(6, '0')}`.slice(0, 18);
  const uid = (n) => `93${stamp}${String(n).padStart(7, '0')}`.slice(0, 18);
  const ids = { admin: uid(1), alice: uid(2), bob: uid(3), mallory: uid(4), bot: uid(9) };

  // ── Fake Discord ──────────────────────────────────────────────────────────
  const messages = new Map();
  let messageSeq = 0;
  const fakeMessage = (channel, payload) => {
    const id = uid(1000 + (messageSeq += 1));
    const message = {
      id,
      payload,
      url: `https://discord.com/channels/${guildId}/${channel.id}/${id}`,
      components: [],
      embeds: payload.embeds ?? [],
      attachments: new Collection(),
      flags: { has: () => false },
      async edit(next) { message.payload = { ...message.payload, ...next }; return message; },
      async delete() { messages.delete(id); },
      async startThread() { return {}; },
    };
    messages.set(id, message);
    return message;
  };
  const channel = (id, name, { canPost = true } = {}) => {
    const value = {
      id,
      name,
      type: ChannelType.GuildText,
      rawPosition: Number(id.slice(-2)),
      parent: null,
      sent: [],
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => canPost }),
      async send(payload) { const message = fakeMessage(value, payload); value.sent.push(message); return message; },
      messages: { fetch: async (messageId) => messages.get(messageId) ?? Promise.reject(new Error('Unknown Message')) },
    };
    return value;
  };
  const plays = channel(uid(101), 'plays');
  const results = channel(uid(102), 'results');
  const locked = channel(uid(103), 'locked', { canPost: false });
  const channels = new Map([plays, results, locked].map((c) => [c.id, c]));

  const user = (id, username) => ({
    id,
    username,
    globalName: username,
    bot: false,
    displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
    toString: () => `<@${id}>`,
  });
  const users = new Map(Object.entries(ids).map(([name, id]) => [id, user(id, name)]));
  const perms = (admin) => ({ has: (flag) => admin && (flag === PermissionFlagsBits.Administrator || flag === PermissionFlagsBits.ManageGuild) });
  const member = (id, { admin = false } = {}) => ({
    id,
    user: users.get(id),
    displayName: users.get(id).username,
    permissions: perms(admin),
    roles: { cache: new Map() },
    displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/1.png',
  });
  const members = new Map([
    [ids.admin, member(ids.admin, { admin: true })],
    [ids.alice, member(ids.alice)],
    [ids.bob, member(ids.bob)],
    [ids.mallory, member(ids.mallory)],
  ]);
  const roles = new Map([
    [guildId, { id: guildId, name: '@everyone', position: 0, managed: false, mentionable: false, hexColor: '#000000' }],
    [uid(201), { id: uid(201), name: 'Pick Alerts', position: 2, managed: false, mentionable: true, hexColor: '#ff0000' }],
  ]);
  const guild = {
    id: guildId,
    name: 'Dashboard Test',
    ownerId: uid(99),
    memberCount: 4,
    iconURL: () => null,
    channels: { cache: channels, fetch: async (id) => channels.get(id) ?? null },
    roles: { cache: roles },
    members: {
      cache: new Map(),
      me: { permissions: { has: () => true } },
      fetch: async (id) => members.get(id) ?? Promise.reject(new Error('Unknown Member')),
      search: async ({ query }) => new Collection([...members].filter(([, m]) => m.user.username.includes(query))),
    },
  };
  const client = {
    isReady: () => true,
    application: { id: ids.bot },
    user: { ...user(ids.bot, 'BetBuddies'), displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/2.png' },
    guilds: { cache: new Map([[guildId, guild]]) },
    channels: { fetch: async (id) => channels.get(id) ?? Promise.reject(new Error('Unknown Channel')) },
    users: { cache: users, fetch: async (id) => users.get(id) ?? Promise.reject(new Error('Unknown User')) },
  };

  await db.connect(url);
  const cleanup = async () => {
    await db.query('DELETE FROM betslips WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM cappers WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM guild_settings WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM dashboard_sessions WHERE user_id = ANY($1::text[])', [Object.values(ids)]);
    await db.query('DELETE FROM topgg_votes WHERE user_id = ANY($1::text[])', [Object.values(ids)]);
  };
  await cleanup();
  await Settings.upsert(guildId, { playsChannelId: plays.id, logsChannelId: plays.id });
  await Capper.create({ guildId, userId: ids.alice, username: 'alice', addedBy: ids.admin });

  const oauthGuilds = (manageOther = false) => [
    { id: guildId, name: 'Dashboard Test', icon: null, owner: false, permissions: '0' },
    { id: otherGuildId, name: 'Not Added Yet', icon: null, owner: false, permissions: manageOther ? String(PermissionFlagsBits.ManageGuild) : '0' },
  ];
  const tokens = {};
  for (const [name, id] of Object.entries(ids)) {
    if (name === 'bot') continue;
    tokens[name] = (await sessions.create({ user: { id, username: name, avatar: null }, guilds: oauthGuilds(name === 'mallory') })).token;
  }

  const server = http.createServer(createApp(client, { base: 'http://localhost', clientSecret: 'test-secret', version: 'test' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const csrf = {};

  async function call(who, path, { method = 'GET', body, headers = {}, raw = null } = {}) {
    const res = await fetch(`${origin}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(who ? { Cookie: `bb_session=${tokens[who]}` } : {}),
        ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' && who && csrf[who] ? { 'X-CSRF-Token': csrf[who] } : {}),
        ...headers,
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  }

  try {
    await t.test('pages and files, with security headers', async () => {
      const page = await call(null, '/s/123456789012345678/picks');
      assert.equal(page.status, 200);
      assert.match(page.text, /\/app\.js\?v=test/);
      assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
      assert.equal(page.headers.get('x-frame-options'), 'DENY');
      assert.equal((await call(null, '/app.js')).status, 200);
      assert.equal((await call(null, '/healthz')).text, 'ok');
      assert.equal((await call(null, '/..%2f..%2fpackage.json')).status, 404, 'no way out of the public folder');
      assert.equal((await call(null, '/missing.js')).status, 404);
    });

    await t.test('login sends people to Discord with a signed state', async () => {
      const res = await call(null, '/login?next=/s/1');
      assert.equal(res.status, 302);
      const location = new URL(res.headers.get('location'));
      assert.equal(location.origin, 'https://discord.com');
      assert.equal(location.searchParams.get('scope'), 'identify guilds');
      assert.equal(location.searchParams.get('redirect_uri'), 'http://localhost/callback');
      assert.equal(location.searchParams.get('client_id'), ids.bot);
      assert.match(res.headers.get('set-cookie'), /bb_login=.+HttpOnly/);
      const bad = await call(null, '/callback?code=x&state=forged');
      assert.equal(bad.status, 302);
      assert.equal(bad.headers.get('location'), '/?login=expired', 'a callback without its state cookie is refused');
    });

    await t.test('the API needs a session', async () => {
      assert.equal((await call(null, '/api/me')).status, 401);
      const forged = await fetch(`${origin}/api/me`, { headers: { Cookie: 'bb_session=forged' } });
      assert.equal(forged.status, 401);
    });

    await t.test('each person sees the servers they may use', async () => {
      for (const who of ['admin', 'alice', 'mallory']) {
        const res = await call(who, '/api/me');
        assert.equal(res.status, 200, who);
        csrf[who] = res.json.csrf;
      }
      const roleOf = async (who) => (await call(who, '/api/me')).json.servers.find((s) => s.id === guildId)?.role ?? null;
      assert.equal(await roleOf('admin'), 'admin');
      assert.equal(await roleOf('alice'), 'capper');
      assert.equal(await roleOf('mallory'), null, 'a plain member does not see the server');
      const mallory = (await call('mallory', '/api/me')).json.servers;
      const addable = mallory.find((s) => s.id === otherGuildId);
      assert.ok(addable && !addable.botIn && addable.invite.includes(`guild_id=${otherGuildId}`), 'a server they manage without the bot offers the invite');
      assert.equal((await call('mallory', `/api/guilds/${guildId}`)).status, 403);
    });

    await t.test('changes need the CSRF token, this site as origin, and admin rights', async () => {
      const body = { unitValue: 50 };
      assert.equal((await call('alice', `/api/guilds/${guildId}/settings`, { method: 'PATCH', body })).status, 403, 'cappers cannot change settings');
      const noToken = await fetch(`${origin}/api/guilds/${guildId}/settings`, {
        method: 'PATCH', headers: { Cookie: `bb_session=${tokens.admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(noToken.status, 403);
      assert.equal((await call('admin', `/api/guilds/${guildId}/settings`, { method: 'PATCH', body, headers: { Origin: 'https://evil.example' } })).status, 403);
      assert.equal((await call('admin', `/api/guilds/${guildId}/settings`, { method: 'PATCH', raw: `{"pad":"${'x'.repeat(70_000)}"}` })).status, 413);
    });

    await t.test('admins change settings, with every value checked', async () => {
      const patch = (body) => call('admin', `/api/guilds/${guildId}/settings`, { method: 'PATCH', body });
      const saved = await patch({ resultsChannelId: results.id, unitValue: 50, currencySymbol: '$', reminderHours: 24, reminderMode: 'channel', autoThread: true });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.json.settings.resultsChannelId, results.id);
      assert.equal(saved.json.settings.reminderMode, 'channel');
      assert.equal((await patch({ playsChannelId: locked.id })).status, 400, 'a channel the bot cannot post in is refused');
      assert.equal((await patch({ playsChannelId: null })).status, 400);
      assert.equal((await patch({ reminderHours: 5 })).status, 400);
      assert.equal((await patch({ unitValue: -1 })).status, 400);
      assert.equal((await patch({ pingRoleId: guildId })).status, 400, '@everyone is not a ping role');
      assert.equal((await patch({ autoThread: 'yes' })).status, 400);
      const off = await patch({ reminderHours: 0 });
      assert.equal(off.json.settings.reminderHours, 0);
      const view = await call('admin', `/api/guilds/${guildId}/settings`);
      assert.equal(view.json.settings.unitValue, 50);
      assert.ok(view.json.channels.find((c) => c.id === locked.id).missing.length, 'channels the bot cannot use are flagged');
      assert.ok(!view.json.roles.some((r) => r.id === guildId), '@everyone is not offered');
      await patch({ resultsChannelId: null, autoThread: false });
    });

    let alicePick;
    await t.test('cappers post picks, with the screenshot, to the plays channel', async () => {
      const form = await call('alice', `/api/guilds/${guildId}/form`);
      assert.equal(form.status, 200);
      assert.ok(form.json.plays.ok && form.json.options.sports.length > 10);
      const pick = {
        platform: 'FanDuel', sport: 'NBA', betType: 'Spread', confidence: 'strong', title: 'Celtics -4.5 vs Lakers',
        description: 'Celtics are 8-2 against the spread at home.', units: '2', odds: '-110', image: PNG,
      };
      const res = await call('alice', `/api/guilds/${guildId}/picks`, { method: 'POST', body: pick });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.channel.id, plays.id);
      const sent = plays.sent.at(-1).payload;
      assert.equal(sent.embeds[0].toJSON().author.name, 'alice', 'the same pick card, the capper on top');
      assert.equal(sent.files[0].name, 'slip.png', 'the screenshot is uploaded onto the message');
      const stored = await Betslip.findOne({ id: res.json.pick.id });
      assert.equal(stored.messageId, plays.sent.at(-1).id);
      assert.equal(stored.capperId, ids.alice);
      alicePick = res.json.pick.id;

      const bad = await call('alice', `/api/guilds/${guildId}/picks`, { method: 'POST', body: { ...pick, odds: '+50' } });
      assert.equal(bad.status, 400);
      assert.match(bad.json.error, /odds/);
      assert.equal((await call('mallory', `/api/guilds/${guildId}/picks`, { method: 'POST', body: pick })).status, 403);
    });

    let bobPick;
    await t.test('cappers see and grade only their own picks', async () => {
      const bob = await Betslip.create({
        guildId, capperId: ids.bob, capperName: 'bob', messageId: 'pending-test-bob', channelId: plays.id, platform: 'Stake',
        sport: 'NFL', betType: 'Money Line', title: 'Chiefs ML', description: 'Chiefs', units: 1, americanOdds: '-150', decimalOdds: 1.6667, status: 'pending',
      });
      bobPick = String(bob.id);
      const mine = await call('alice', `/api/guilds/${guildId}/picks`);
      assert.ok(mine.json.picks.length >= 1 && mine.json.picks.every((p) => p.capper.id === ids.alice), 'a capper lists only their picks');
      const all = await call('admin', `/api/guilds/${guildId}/picks`);
      assert.ok(all.json.picks.some((p) => p.id === bobPick), 'an admin lists everyone');
      assert.ok(all.json.cappers.length >= 1);

      const grade = (who, id, outcome) => call(who, `/api/guilds/${guildId}/picks/${id}/grade`, { method: 'POST', body: { outcome } });
      assert.equal((await grade('alice', bobPick, 'win')).status, 403, 'not someone else\'s pick');
      const won = await grade('alice', alicePick, 'win');
      assert.equal(won.status, 200, won.text);
      assert.ok(won.json.net > 0);
      assert.equal((await Betslip.findOne({ id: alicePick })).status, 'win');
      assert.equal((await grade('alice', alicePick, 'loss')).status, 409, 'already graded');
      assert.equal((await grade('alice', alicePick, 'maybe')).status, 400);
      assert.equal((await call('alice', `/api/guilds/${guildId}/picks/${alicePick}/undo`, { method: 'POST' })).status, 403, 'only admins undo');
      const undone = await call('admin', `/api/guilds/${guildId}/picks/${alicePick}/undo`, { method: 'POST' });
      assert.equal(undone.status, 200, undone.text);
      assert.equal((await Betslip.findOne({ id: alicePick })).status, 'pending');
      assert.equal((await call('alice', `/api/guilds/${guildId}/picks/${bobPick}`, { method: 'DELETE' })).status, 403);
      assert.equal((await call('admin', `/api/guilds/${guildId}/picks/${bobPick}`, { method: 'DELETE' })).status, 200);
      assert.equal(await Betslip.findOne({ id: bobPick }), null);
    });

    await t.test('overview and leaderboard', async () => {
      await call('alice', `/api/guilds/${guildId}/picks/${alicePick}/grade`, { method: 'POST', body: { outcome: 'win' } });
      const overview = await call('admin', `/api/guilds/${guildId}`);
      assert.equal(overview.status, 200, overview.text);
      assert.equal(overview.json.stats.all.wins, 1);
      assert.ok(overview.json.checklist.find((item) => item.key === 'plays').done);
      assert.equal((await call('alice', `/api/guilds/${guildId}`)).json.checklist, null, 'the setup checklist is for admins');
      const board = await call('alice', `/api/guilds/${guildId}/leaderboard?period=all`);
      assert.equal(board.json.rows[0].capper.id, ids.alice);
      assert.ok(board.json.rows[0].capper.me);
    });

    await t.test('admins add, edit and deactivate cappers', async () => {
      const search = await call('admin', `/api/guilds/${guildId}/members?q=bo`);
      assert.ok(search.json.members.some((m) => m.id === ids.bob));
      assert.equal((await call('alice', `/api/guilds/${guildId}/cappers`)).status, 403);
      const added = await call('admin', `/api/guilds/${guildId}/cappers`, { method: 'POST', body: { userId: ids.bob, tier: 'VIP' } });
      assert.equal(added.status, 200, added.text);
      assert.equal((await call('admin', `/api/guilds/${guildId}/cappers`, { method: 'POST', body: { userId: ids.bob } })).status, 409);
      assert.equal((await call('admin', `/api/guilds/${guildId}/cappers`, { method: 'POST', body: { userId: uid(77) } })).status, 404);
      const edited = await call('admin', `/api/guilds/${guildId}/cappers/${ids.bob}`, { method: 'PATCH', body: { displayName: 'Bobby', active: false } });
      assert.equal(edited.status, 200, edited.text);
      const bob = await Capper.findOne({ guildId, userId: ids.bob });
      assert.equal(bob.displayName, 'Bobby');
      assert.equal(bob.active, false);
      const list = await call('admin', `/api/guilds/${guildId}/cappers`);
      assert.ok(list.json.cappers.some((c) => c.id === ids.bob && !c.active));
    });

    await t.test('live updates stream as picks change', async () => {
      const events = [];
      const req = http.get(`${origin}/api/guilds/${guildId}/live`, { headers: { Cookie: `bb_session=${tokens.alice}` } });
      const response = await new Promise((resolve) => req.on('response', resolve));
      assert.equal(response.statusCode, 200);
      assert.match(response.headers['content-type'], /text\/event-stream/);
      response.setEncoding('utf8');
      response.on('data', (chunk) => events.push(chunk));
      await new Promise((resolve) => setTimeout(resolve, 150));
      const bet = await Betslip.findOne({ id: alicePick });
      await Betslip.save(bet);
      await new Promise((resolve) => setTimeout(resolve, 250));
      req.destroy();
      const all = events.join('');
      assert.match(all, /event: ready/);
      assert.match(all, /event: change\ndata: \{"kind":"picks"/);
    });

    await t.test('posting and adding cappers wait for a top.gg vote', async () => {
      const votes = require('../src/lib/votes');
      process.env.TOPGG_TOKEN = 'test-token';
      votes.clearCache();
      votes.setFetch(async () => ({ status: 404, ok: false, json: async () => ({}) }));
      try {
        const form = await call('alice', `/api/guilds/${guildId}/form`);
        assert.equal(form.json.vote.needed, true, 'the post form says a vote is needed');
        const pick = { platform: 'FanDuel', sport: 'NBA', betType: 'Spread', confidence: 'strong', title: 'Vote test', description: 'Testing the lock.', units: '1', odds: '-110' };
        const blocked = await call('alice', `/api/guilds/${guildId}/picks`, { method: 'POST', body: pick });
        assert.equal(blocked.status, 403);
        assert.match(blocked.json.vote, /^https:\/\/top\.gg\/bot\/\d+\/vote$/, 'with the link to vote');
        const adding = await call('admin', `/api/guilds/${guildId}/cappers`, { method: 'POST', body: { userId: ids.mallory } });
        assert.equal(adding.status, 403, 'adding a capper waits for a vote too');

        await votes.recordVote({ id: `test-${ids.alice}`, userId: ids.alice, username: 'alice' });
        assert.equal((await call('alice', `/api/guilds/${guildId}/form`)).json.vote.needed, false);
        const posted = await call('alice', `/api/guilds/${guildId}/picks`, { method: 'POST', body: pick });
        assert.equal(posted.status, 200, posted.text);
      } finally {
        delete process.env.TOPGG_TOKEN;
        votes.setFetch(null);
        votes.clearCache();
      }
    });

    await t.test('a capper shares a public record page, and admins can close every page', async () => {
      const on = await call('alice', `/api/guilds/${guildId}/profile`, { method: 'PATCH', body: { public: true, bio: 'Sides and totals.' } });
      assert.equal(on.status, 200, on.text);
      const link = new URL(on.json.public.url).pathname;
      assert.match(link, /^\/c\/alice-[a-z2-9]{5}$/);
      assert.equal((await Capper.findOne({ guildId, userId: ids.alice })).publicSlug, link.slice(3), 'the link is stored on the capper');

      const page = await call(null, link);
      assert.equal(page.status, 200, 'no login needed');
      assert.match(page.text, /Sides and totals\./);
      assert.equal(page.headers.get('x-robots-tag'), 'noindex');
      assert.equal((await call('admin', `/api/guilds/${guildId}/profile/${ids.alice}`)).json.public.live, true);

      assert.equal((await call('admin', `/api/guilds/${guildId}/settings`, { method: 'PATCH', body: { publicProfiles: false } })).status, 200);
      assert.equal((await call(null, link)).status, 404, 'the admin switch closes it at once');
      assert.equal((await call('admin', `/api/guilds/${guildId}/settings`, { method: 'PATCH', body: { publicProfiles: true } })).status, 200);
      assert.equal((await call(null, link)).status, 200);

      assert.equal((await call('alice', `/api/guilds/${guildId}/profile`, { method: 'PATCH', body: { public: false } })).status, 200);
      assert.equal((await call(null, link)).status, 404, 'turning it off breaks the link');
    });

    await t.test('logging out ends the session everywhere', async () => {
      assert.equal((await call('mallory', '/api/logout', { method: 'POST' })).status, 200);
      assert.equal((await call('mallory', '/api/me')).status, 401);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await cleanup();
    await db.disconnect();
  }
});
