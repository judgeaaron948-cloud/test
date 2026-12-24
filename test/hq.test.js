'use strict';

/**
 * HQ, the bot owner's logs server: building the layout, describing commands,
 * and staying silent when it is not configured.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits } = require('discord.js');

const hq = require('../src/hq');

test('command options read as one line, subcommands included', () => {
  const text = hq.describeOptions([
    { name: 'convert', type: 1, options: [{ name: 'price', type: 3, value: '-110' }, { name: 'units', type: 10, value: 2 }] },
  ]);
  assert.equal(text, 'convert price:-110 units:2');
  assert.equal(hq.describeOptions([{ name: 'capper', type: 6, user: { username: 'mike' } }]), 'capper:@mike');
  assert.equal(hq.describeOptions(undefined), '');
});

test('every HQ channel belongs to a category and has a unique key and name', () => {
  const categories = new Set(hq.CATEGORIES.map((category) => category.key));
  const keys = [...hq.CATEGORIES, ...hq.CHANNELS].map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(hq.CHANNELS.map((channel) => channel.name)).size, hq.CHANNELS.length);
  for (const channel of hq.CHANNELS) {
    assert.ok(categories.has(channel.category), `${channel.key} has a category`);
    assert.ok(channel.name.length <= 100 && channel.topic.length <= 1024, channel.key);
  }
});

test('nothing is sent when HQ is not configured', async () => {
  const before = process.env.HQ_GUILD_ID;
  delete process.env.HQ_GUILD_ID;
  try {
    const client = { isReady: () => true, channels: { fetch: () => assert.fail('must not look up a channel') } };
    assert.equal(await hq.send(client, 'hq_command_logs', {}), null);
    assert.deepEqual(await hq.setup(client), { ok: false, created: [], reason: 'HQ_GUILD_ID is not set' });
  } finally {
    if (before !== undefined) process.env.HQ_GUILD_ID = before;
  }
});

test('setup refuses politely without Manage Channels', async () => {
  const before = process.env.HQ_GUILD_ID;
  process.env.HQ_GUILD_ID = 'hq-test';
  try {
    const rest = {
      get: async (route) => (route.endsWith('/roles')
        ? [{ id: 'hq-test', permissions: String(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages) }]
        : { roles: [] }),
      post: () => assert.fail('must not create anything'),
    };
    const result = await hq.setup({ rest, user: { id: 'bot' } });
    assert.equal(result.ok, false);
    assert.match(result.reason, /Manage Channels/);
  } finally {
    if (before === undefined) delete process.env.HQ_GUILD_ID;
    else process.env.HQ_GUILD_ID = before;
  }
});
