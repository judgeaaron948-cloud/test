'use strict';

/**
 * top.gg votes: webhook signatures and payloads, the lock card, then the
 * vote check and the webhook endpoint against a real database.
 */

// Read when the permissions module loads, so set before anything requires it.
process.env.OWNER_IDS = '940000000000000099';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const votes = require('../src/lib/votes');
const v2 = require('../src/lib/v2');

const url = process.env.TEST_DATABASE_URL;
const SECRET = 'whs_test_secret';
const BOT = '1384053971399737414';

const sign = (raw, t = Math.floor(Date.now() / 1000), secret = SECRET) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const voteBody = (userId, extra = {}) => JSON.stringify({
  type: 'vote.create',
  data: {
    id: `vote-${userId}-${Date.now()}`,
    weight: 1,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 12 * 3_600_000).toISOString(),
    project: { id: '1', type: 'bot', platform: 'discord', platform_id: BOT },
    user: { id: 'topgg-1', platform_id: userId, name: 'voter', avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png' },
    ...extra,
  },
});

test('only requests signed with the webhook secret are trusted', () => {
  process.env.TOPGG_WEBHOOK_SECRET = SECRET;
  const raw = voteBody('940000000000000001');
  assert.deepEqual(votes.verify(raw, { 'x-topgg-signature': sign(raw) }), { ok: true, version: 1 });
  assert.equal(votes.verify(`${raw} `, { 'x-topgg-signature': sign(raw) }).ok, false, 'a changed body fails');
  assert.equal(votes.verify(raw, { 'x-topgg-signature': sign(raw, undefined, 'whs_wrong') }).ok, false, 'the wrong secret fails');
  assert.equal(votes.verify(raw, { 'x-topgg-signature': sign(raw, Math.floor(Date.now() / 1000) - 600) }).reason, 'stale', 'an old replay fails');
  assert.equal(votes.verify(raw, { 'x-topgg-signature': 'garbage' }).ok, false);
  assert.deepEqual(votes.verify(raw, { authorization: SECRET }), { ok: true, version: 0 }, 'legacy v0 sends the secret itself');
  assert.equal(votes.verify(raw, { authorization: 'nope' }).ok, false);
  assert.equal(votes.verify(raw, {}).reason, 'unsigned');
  delete process.env.TOPGG_WEBHOOK_SECRET;
  assert.equal(votes.verify(raw, { 'x-topgg-signature': sign(raw) }).reason, 'not-configured', 'nothing is trusted without a secret');
});

test('v1 and legacy v0 payloads both become a vote', () => {
  const v1 = votes.parseWebhook(JSON.parse(voteBody('940000000000000001', { weight: 2 })));
  assert.equal(v1.kind, 'vote');
  assert.equal(v1.userId, '940000000000000001');
  assert.equal(v1.weight, 2);
  assert.equal(v1.projectId, BOT);
  assert.equal(votes.parseWebhook({ type: 'webhook.test', data: { user: { platform_id: '940000000000000001' } } }).kind, 'test');
  const v0 = votes.parseWebhook({ bot: BOT, user: '940000000000000002', type: 'upvote', isWeekend: true });
  assert.equal(v0.kind, 'vote');
  assert.equal(v0.weight, 2);
  assert.equal(votes.parseWebhook({ bot: BOT, user: '940000000000000002', type: 'test' }).kind, 'test');
  for (const junk of [null, {}, { type: 'vote.create', data: {} }, { type: 'upvote', user: 'not-an-id' }]) {
    assert.equal(votes.parseWebhook(junk), null);
  }
});

test('the lock card is valid, names the member, and does not ping', () => {
  const user = { id: '940000000000000001' };
  const payload = votes.lockCard({ action: 'post picks', client: { application: { id: BOT } }, user }).toMessage();
  assert.deepEqual(v2.check(payload).problems, []);
  assert.match(JSON.stringify(payload.components), new RegExp(`https://top\\.gg/bot/${BOT}/vote`));
  assert.match(JSON.stringify(payload.components), new RegExp(`<@${user.id}>`), 'the member is named');
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'shown, but no ping');
  assert.match(votes.lockMessage('add cappers'), /add cappers/);
});

test('the lock is off until top.gg is set up', async () => {
  delete process.env.TOPGG_TOKEN;
  delete process.env.TOPGG_WEBHOOK_SECRET;
  assert.deepEqual(await votes.check('940000000000000001'), { allowed: true, reason: 'off' });
  process.env.TOPGG_TOKEN = 'x';
  process.env.VOTE_LOCK = 'off';
  assert.equal((await votes.check('940000000000000001')).reason, 'off', 'VOTE_LOCK=off switches it off');
  delete process.env.VOTE_LOCK;
  delete process.env.TOPGG_TOKEN;
});

test('votes unlock for 24 hours, end to end', { skip: url ? false : 'set TEST_DATABASE_URL to run', timeout: 60_000 }, async (t) => {
  const db = require('../src/lib/db');
  const { createApp } = require('../src/web');
  const ids = ['940000000000000001', '940000000000000002', '940000000000000003', '940000000000000004'];
  const reply = (status, body = {}) => ({ status, ok: status < 300, json: async () => body });
  let topgg = () => reply(404);
  const asked = [];
  votes.setFetch(async (target) => { asked.push(target); return topgg(); });

  await db.connect(url);
  const cleanup = () => db.query('DELETE FROM topgg_votes WHERE user_id = ANY($1::text[])', [ids]);
  await cleanup();
  process.env.TOPGG_TOKEN = 'test-token';
  process.env.TOPGG_WEBHOOK_SECRET = SECRET;
  votes.clearCache();

  const client = { isReady: () => true, application: { id: BOT }, user: { id: BOT } };
  const server = http.createServer(createApp(client, { base: 'http://localhost', clientSecret: 'x', version: 'test' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const post = (raw, headers) => fetch(`http://127.0.0.1:${server.address().port}/webhooks/topgg`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: raw });

  try {
    await t.test('no vote: locked, and top.gg is asked', async () => {
      const verdict = await votes.check(ids[0]);
      assert.equal(verdict.allowed, false);
      assert.match(asked.at(-1), new RegExp(`/projects/@me/votes/${ids[0]}\\?source=discord$`));
    });

    await t.test('owners and exempt servers skip the vote', async () => {
      assert.equal((await votes.check('940000000000000099')).reason, 'owner');
      process.env.VOTE_EXEMPT_GUILDS = '950000000000000001, 950000000000000002';
      assert.equal((await votes.check(ids[0], { guildId: '950000000000000002' })).reason, 'exempt');
      assert.equal((await votes.check(ids[0], { guildId: '950000000000000003' })).allowed, false);
      delete process.env.VOTE_EXEMPT_GUILDS;
    });

    await t.test('a signed webhook vote unlocks at once, and a retry is not counted twice', async () => {
      const raw = voteBody(ids[1]);
      const res = await post(raw, { 'x-topgg-signature': sign(raw) });
      assert.equal(res.status, 200);
      assert.equal((await post(raw, { 'x-topgg-signature': sign(raw) })).status, 200, 'top.gg retries are acknowledged');
      const { rows } = await db.query('SELECT count(*)::int AS n FROM topgg_votes WHERE user_id = $1', [ids[1]]);
      assert.equal(rows[0].n, 1);
      const verdict = await votes.check(ids[1]);
      assert.equal(verdict.allowed, true);
      assert.ok(verdict.until.getTime() - Date.now() > 23 * 3_600_000, 'unlocked for 24 hours from the vote');
    });

    await t.test('forged, test and other-project webhooks change nothing', async () => {
      const raw = voteBody(ids[2]);
      assert.equal((await post(raw, { 'x-topgg-signature': sign(raw, undefined, 'whs_forged') })).status, 401);
      assert.equal((await post(raw, {})).status, 401);
      const test = JSON.stringify({ type: 'webhook.test', data: { user: { platform_id: ids[2], name: 'tester' }, project: { platform_id: BOT } } });
      assert.equal((await post(test, { 'x-topgg-signature': sign(test) })).status, 200);
      const other = voteBody(ids[2], { project: { platform_id: '960000000000000001' } });
      assert.equal((await post(other, { 'x-topgg-signature': sign(other) })).status, 200);
      const { rows } = await db.query('SELECT count(*)::int AS n FROM topgg_votes WHERE user_id = $1', [ids[2]]);
      assert.equal(rows[0].n, 0, 'none of them counted as a vote');
    });

    await t.test('a vote over 24 hours old no longer counts', async () => {
      await votes.recordVote({ id: `old-${ids[3]}`, userId: ids[3], createdAt: new Date(Date.now() - 25 * 3_600_000) });
      votes.clearCache();
      assert.equal((await votes.check(ids[3])).allowed, false);
    });

    await t.test('a vote the webhook missed is found through the API', async () => {
      topgg = () => reply(200, { created_at: new Date(Date.now() - 3_600_000).toISOString(), expires_at: new Date(Date.now() + 11 * 3_600_000).toISOString(), weight: 1 });
      votes.clearCache();
      assert.equal((await votes.check(ids[3])).allowed, true);
      topgg = () => reply(404);
      votes.clearCache();
      assert.equal((await votes.check(ids[3])).allowed, true, 'and saved, so the next check needs no API call');
    });

    await t.test('if top.gg is down, members are let through', async () => {
      topgg = () => reply(503);
      votes.clearCache();
      assert.deepEqual(await votes.check(ids[0]), { allowed: true, reason: 'unreachable', transient: true });
      topgg = () => { throw new Error('timeout'); };
      votes.clearCache();
      assert.equal((await votes.check(ids[0])).allowed, true);
    });
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    delete process.env.TOPGG_TOKEN;
    delete process.env.TOPGG_WEBHOOK_SECRET;
    votes.setFetch(null);
    await cleanup();
    await db.disconnect();
  }
});
