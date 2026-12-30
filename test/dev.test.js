'use strict';

/**
 * Owner-only `$` commands: the gate, $dmuser and $eval. No database or Discord;
 * a fake client and message capture what the handlers would send.
 */

process.env.OWNER_IDS = 'dev-owner';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';

const test = require('node:test');
const assert = require('node:assert/strict');

const dev = require('../src/lib/devCommands');

// The opt-out list, in memory instead of the database.
const optedOut = new Set();
dev.setOptOutStore({ has: async (id) => optedOut.has(id), add: async (id) => { optedOut.add(id); } });

function fakeMessage(authorId, content, { bot = false, system = false } = {}) {
  const replies = [];
  return {
    author: { id: authorId, bot, tag: `${authorId}#0001`, username: 'devowner' },
    system,
    content,
    guild: null,
    channel: { id: 'chan' },
    replies,
    async reply(payload) { replies.push(typeof payload === 'string' ? payload : payload.content); return {}; },
  };
}

function fakeClient({ sendSpy } = {}) {
  return {
    token: process.env.DISCORD_TOKEN,
    guilds: { cache: new Map([['g1', {}], ['g2', {}]]) },
    users: {
      async fetch(id) {
        if (id === '111111111111111111') return { id, tag: 'target#0001', username: 'target', bot: false, send: sendSpy ?? (async () => {}) };
        if (id === '222222222222222222') return { id, tag: 'abot#0001', username: 'abot', bot: true, send: async () => {} };
        throw new Error('Unknown User');
      },
    },
  };
}

test('only the owner, only the prefix, only known commands', async () => {
  assert.equal(await dev.maybeHandle(fakeClient(), fakeMessage('someone-else', '$eval 1+1')), false, 'a non-owner is ignored');
  assert.equal(await dev.maybeHandle(fakeClient(), fakeMessage('dev-owner', 'hello there')), false, 'no prefix, no command');
  assert.equal(await dev.maybeHandle(fakeClient(), fakeMessage('dev-owner', '$nope do things')), false, 'unknown command');
  assert.equal(await dev.maybeHandle(fakeClient(), fakeMessage('dev-owner', '$eval 1+1', { bot: true })), false, 'bots are ignored');

  const nonOwner = fakeMessage('someone-else', '$eval 1+1');
  await dev.maybeHandle(fakeClient(), nonOwner);
  assert.deepEqual(nonOwner.replies, [], 'a non-owner never gets a reply, so the command stays hidden');
});

test('$eval runs expressions and statements and shows the result', async () => {
  const expr = fakeMessage('dev-owner', '$eval 6 * 7');
  assert.equal(await dev.maybeHandle(fakeClient(), expr), true);
  assert.match(expr.replies[0], /✅/);
  assert.match(expr.replies[0], /\b42\b/);

  const awaited = fakeMessage('dev-owner', '$eval client.guilds.cache.size');
  await dev.maybeHandle(fakeClient(), awaited);
  assert.match(awaited.replies[0], /\b2\b/, 'the bot client is in scope');

  const block = fakeMessage('dev-owner', '$eval const a = 2; return a * a;');
  await dev.maybeHandle(fakeClient(), block);
  assert.match(block.replies[0], /\b4\b/, 'multi-statement code with a return works too');

  const broken = fakeMessage('dev-owner', '$eval throw new Error("boom")');
  await dev.maybeHandle(fakeClient(), broken);
  assert.match(broken.replies[0], /❌/);
  assert.match(broken.replies[0], /boom/);
});

test('$eval never prints a live secret', async () => {
  process.env.DISCORD_TOKEN = 'MTIzNENRETENDOFAKETOKEN.supersecret.value';
  const message = fakeMessage('dev-owner', '$eval process.env.DISCORD_TOKEN');
  await dev.maybeHandle(fakeClient(), message);
  assert.ok(!message.replies[0].includes('supersecret'), 'the token value is stripped out');
  assert.match(message.replies[0], /DISCORD_TOKEN redacted/);
  delete process.env.DISCORD_TOKEN;

  assert.match(dev.redact('url is postgres://u:pw@host/db'), /postgres/, 'nothing to redact when the env var is unset');
});

test('$dmuser sends to a user ID and reports back', async () => {
  const sent = [];
  const sendSpy = async (payload) => { sent.push(payload); };
  const message = fakeMessage('dev-owner', '$dmuser 111111111111111111 hey there, thanks for reaching out');
  assert.equal(await dev.maybeHandle(fakeClient({ sendSpy }), message), true);
  assert.equal(sent.length, 1, 'the DM was sent');
  assert.match(sent[0].content, /^\*\*devowner from the BetBuddies team\*\*\n/, 'top.gg rule: the DM says who sent it');
  assert.match(sent[0].content, /hey there, thanks for reaching out/);
  const button = sent[0].components[0].toJSON().components[0];
  assert.equal(button.custom_id, dev.OPT_OUT_ID, 'top.gg rule: the DM has an opt-out button');
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  assert.match(message.replies[0], /✅ Sent to \*\*target#0001\*\*/);
});

test('the opt-out button stops further DMs', async () => {
  const replies = [];
  await dev.optOut({ user: { id: '111111111111111111' }, reply: async (payload) => { replies.push(payload); } });
  assert.match(replies[0].content, /won't message you again/);

  const sent = [];
  const message = fakeMessage('dev-owner', '$dmuser 111111111111111111 one more thing');
  await dev.maybeHandle(fakeClient({ sendSpy: async (payload) => { sent.push(payload); } }), message);
  assert.equal(sent.length, 0, 'nothing is sent to someone who opted out');
  assert.match(message.replies[0], /asked the team not to DM them/);
  optedOut.clear();
});

test('$dmuser refuses bad input, unknown users and bots', async () => {
  const usage = fakeMessage('dev-owner', '$dmuser 123 hi');
  await dev.maybeHandle(fakeClient(), usage);
  assert.match(usage.replies[0], /Usage/, 'a too-short ID is rejected');

  const missing = fakeMessage('dev-owner', '$dmuser 999999999999999999 anyone home');
  await dev.maybeHandle(fakeClient(), missing);
  assert.match(missing.replies[0], /No user found/);

  const bot = fakeMessage('dev-owner', '$dmuser 222222222222222222 hi');
  await dev.maybeHandle(fakeClient(), bot);
  assert.match(bot.replies[0], /cannot DM a bot/);
});

test('a pasted code fence is stripped', () => {
  assert.equal(dev.stripFence('```js\nreturn 1\n```'), 'return 1');
  assert.equal(dev.stripFence('plain code'), 'plain code');
});
