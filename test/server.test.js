'use strict';

/**
 * The server-management layer without Discord or a database: layout matching
 * and permissions, self-role safety, flood detection, AutoMod rules, ticket
 * transcripts, and every panel against Discord's limits.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits: P, ChannelType } = require('discord.js');

const layout = require('../src/server/layout');
const panels = require('../src/server/panels');
const tickets = require('../src/server/tickets');
const automod = require('../src/server/automod');
const { planRoleChanges, refusal } = require('../src/interactions/roles');
const { tooFast } = require('../src/events/messageCreate');
const { LIMITS } = require('../src/config/constants');

const ids = { everyone: 'G', member: 'M', vip: 'V', staff: ['S1', 'S2'], bot: 'B' };
const find = (list, id) => list.find((item) => item.id === id);
const has = (bits, flag) => (BigInt(bits) & flag) === flag;

// ── Permissions ─────────────────────────────────────────────────────────────

test('start-here channels are readable by everyone but only staff and the bot post', () => {
  const list = layout.profileOverwrites('public-read', ids);
  assert.ok(has(find(list, 'G').allow, P.ViewChannel));
  assert.ok(has(find(list, 'G').deny, P.SendMessages));
  assert.ok(has(find(list, 'S1').allow, P.SendMessages));
  assert.ok(has(find(list, 'B').allow, P.SendMessages));
});

test('community channels are hidden until the Member role', () => {
  const list = layout.profileOverwrites('member-chat', ids);
  assert.ok(has(find(list, 'G').deny, P.ViewChannel));
  assert.ok(has(find(list, 'M').allow, P.ViewChannel));
  assert.equal(find(list, 'V'), undefined);
});

test('VIP channels are VIP and staff only, and members cannot post picks there', () => {
  const list = layout.profileOverwrites('vip-read', ids);
  assert.ok(has(find(list, 'G').deny, P.ViewChannel));
  assert.ok(has(find(list, 'V').allow, P.ViewChannel));
  assert.ok(has(find(list, 'V').deny, P.SendMessages));
  assert.equal(find(list, 'M'), undefined, 'plain members get nothing');
});

test('staff and admin channels never open to members', () => {
  for (const access of ['staff', 'admin']) {
    const list = layout.profileOverwrites(access, ids);
    assert.ok(has(find(list, 'G').deny, P.ViewChannel), access);
    assert.equal(find(list, 'M'), undefined, access);
    assert.equal(find(list, 'V'), undefined, access);
  }
  assert.equal(find(layout.profileOverwrites('admin', ids), 'S1'), undefined, 'admin chat excludes staff');
});

test('a ticket is visible to its member, staff and the bot only', () => {
  const list = layout.ticketOverwrites({ everyone: 'G', userId: 'U', staff: ['S1'], bot: 'B' });
  assert.ok(has(find(list, 'G').deny, P.ViewChannel));
  assert.ok(has(find(list, 'U').allow, P.SendMessages));
  assert.equal(find(list, 'U').type, 1, 'the member overwrite is a member overwrite');
  assert.ok(has(find(list, 'S1').allow, P.ManageMessages));
  assert.ok(!has(find(list, 'U').allow, P.ManageMessages));
});

test('overwrite comparison ignores order and empty entries', () => {
  const a = layout.toApi(layout.profileOverwrites('member-chat', ids));
  const b = [...a].reverse().concat({ id: 'X', type: 0, allow: '0', deny: '0' });
  assert.ok(layout.sameOverwrites(a, b));
  assert.ok(!layout.sameOverwrites(a, layout.toApi(layout.profileOverwrites('staff', ids))));
});

// ── Reconciling an existing server ──────────────────────────────────────────

function fakeServer() {
  const channel = (id, name, type, parent = null) => ({ id, name, type, parent_id: parent, position: 0, topic: null, permission_overwrites: [] });
  const role = (id, name, extra = {}) => ({ id, name, color: 0, hoist: false, managed: false, position: 1, permissions: '0', ...extra });

  const data = {
    guild: { id: 'G', system_channel_id: 'c-general', system_channel_flags: 0 },
    channels: [
      channel('cat-info', '📢・Information', ChannelType.GuildCategory),
      channel('c-welcome', '📜・welcome', ChannelType.GuildText, 'cat-info'),
      channel('c-rules', '📋・rules', ChannelType.GuildText, 'cat-info'),
      channel('cat-community', '💬・Community & Support', ChannelType.GuildCategory),
      channel('c-general', '💬・general-chat', ChannelType.GuildText, 'cat-community'),
      channel('cat-dev', 'bot devlopment', ChannelType.GuildCategory),
      channel('c-chat', 'chat', ChannelType.GuildText, 'cat-dev'),
      channel('c-voice', '➿・Voice Channel', ChannelType.GuildVoice, 'cat-dev'),
    ],
    roles: [
      role('G', '@everyone'),
      role('r-owner', 'Owner', { permissions: String(P.Administrator) }),
      role('r-whop', 'Whop Bot', { managed: true }),
      role('r-client', 'Client'),
      role('r-member', 'Member'),
      role('r-mod', 'Moderator'),
      role('r-support', 'Support Team'),
    ],
    messages: { 'c-rules': [{ id: 'old-1', author: { bot: true, username: 'Rules' } }, { id: 'human-1', author: { bot: false, username: 'owner' } }] },
  };

  const writes = [];
  const rest = {
    get: async (route) => {
      if (route === '/guilds/G') return data.guild;
      if (route === '/guilds/G/channels') return data.channels;
      if (route === '/guilds/G/roles') return data.roles;
      if (route === '/users/@me') return { id: 'B' };
      const match = route.match(/^\/channels\/(.+)\/messages$/);
      if (match) return data.messages[match[1]] ?? [];
      throw new Error(`unexpected GET ${route}`);
    },
    post: async (route) => { writes.push(['POST', route]); throw new Error('dry runs must not write'); },
    patch: async (route) => { writes.push(['PATCH', route]); throw new Error('dry runs must not write'); },
    delete: async (route) => { writes.push(['DELETE', route]); throw new Error('dry runs must not write'); },
  };
  return { rest, writes };
}

const EMPTY = { channels: {}, roles: {}, panels: {}, options: {} };

test('a dry run reuses existing channels and roles, and writes nothing', async () => {
  const { rest, writes } = fakeServer();
  const result = await layout.reconcile(rest, 'G', { saved: EMPTY, ticketChannelIds: [] });

  assert.deepEqual(writes, []);
  assert.equal(result.channels.welcome, 'c-welcome', 'welcome keeps its history');
  assert.equal(result.channels.general, 'c-general', 'general chat keeps its history');
  assert.equal(result.channels.voice_general, 'c-voice', 'the old voice channel becomes General Voice');
  assert.equal(result.channels.cat_start, 'cat-info');
  assert.equal(result.channels.cat_hq, 'cat-community');

  assert.equal(result.roles.vip, 'r-client', 'Client becomes VIP');
  assert.equal(result.roles.member, 'r-member');
  assert.deepEqual(result.roles.staff, ['r-mod', 'r-support']);
  assert.ok(result.actions.some((action) => action.kind === 'role' && action.op === 'update' && action.name === '💎 VIP'));
  assert.ok(!result.actions.some((action) => action.kind === 'role' && action.op === 'delete'), 'roles are never deleted');
  assert.ok(result.actions.some((action) => action.op === 'create' && action.name === '🎭・role-selection'));
});

test('only unrecognised channels and old bot messages are offered for deletion', async () => {
  const { rest } = fakeServer();
  const result = await layout.reconcile(rest, 'G', { saved: EMPTY, ticketChannelIds: [] });

  assert.deepEqual(result.deletions.map((item) => item.id).sort(), ['c-chat', 'cat-dev']);
  assert.deepEqual(result.cleanup.map((item) => item.id), ['old-1'], 'human messages are never touched');
  assert.match(result.token, /^[0-9a-f]{10}$/);
});

test('deleting needs apply and the exact confirmation token', async () => {
  const { rest } = fakeServer();
  await assert.rejects(layout.reconcile(rest, 'G', { saved: EMPTY, ticketChannelIds: [], allowDelete: true }), /requires apply/);
});

test('open ticket channels are never offered for deletion', async () => {
  const { rest } = fakeServer();
  const result = await layout.reconcile(rest, 'G', { saved: EMPTY, ticketChannelIds: ['c-chat'] });
  assert.ok(!result.deletions.some((item) => item.id === 'c-chat'));
});

test('names match without emoji, separators or case', () => {
  assert.equal(layout.norm('📜・welcome'), layout.norm('👋・welcome'));
  assert.equal(layout.norm('➿・Voice Channel'), layout.norm('voice channel'));
  assert.notEqual(layout.norm('chat'), layout.norm('vip-chat'));
});

// ── Self-roles ──────────────────────────────────────────────────────────────

const roleConfig = { roles: { sport_nfl: 'nfl', sport_nba: 'nba', alert_picks: 'picks', vip: 'vip', staff: ['mod'] } };

test('a menu only adds and removes roles from its own list', () => {
  const current = new Set(['nba', 'picks', 'vip']);
  const { add, remove } = planRoleChanges({ config: roleConfig, groups: ['sports'], selected: ['sport_nfl', 'vip', 'staff'], current });
  assert.deepEqual(add, ['nfl']);
  assert.deepEqual(remove, ['nba'], 'VIP and the alert role are untouched');
});

test('clearing removes every self-role and nothing else', () => {
  const current = new Set(['nba', 'picks', 'vip', 'mod']);
  const { add, remove } = planRoleChanges({ config: roleConfig, groups: ['sports', 'alerts'], selected: [], current });
  assert.deepEqual(add, []);
  assert.deepEqual(remove.sort(), ['nba', 'picks']);
});

test('roles with staff powers are refused whatever their name', () => {
  const bot = { roles: { highest: { position: 10 } } };
  const role = (permissions, extra = {}) => ({ managed: false, position: 2, permissions: { bitfield: permissions }, ...extra });
  assert.equal(refusal(role(0n), bot), null);
  assert.match(refusal(role(P.ManageMessages), bot), /staff permissions/);
  assert.match(refusal(role(P.Administrator), bot), /staff permissions/);
  assert.match(refusal(role(0n, { managed: true }), bot), /managed/);
  assert.match(refusal(role(0n, { position: 11 }), bot), /above my highest role/);
  assert.match(refusal(undefined, bot), /no longer exists/);
});

// ── Flood protection and AutoMod ────────────────────────────────────────────

test('six quick messages are fine and the seventh trips the flood check', () => {
  const start = 1_000_000;
  for (let i = 0; i < 6; i += 1) assert.equal(tooFast('g:u', start + i * 100), false);
  assert.equal(tooFast('g:u', start + 700), true);
  assert.equal(tooFast('g:u2', start), false, 'other members are counted separately');
});

test('AutoMod rules alert staff and exempt staff roles', () => {
  const rules = automod.desiredRules({ alertChannelId: 'logs', exemptRoles: ['mod'] });
  assert.equal(new Set(rules.map((rule) => rule.name)).size, rules.length);
  for (const rule of rules) {
    assert.ok(rule.actions.some((action) => action.type === 2 && action.metadata.channel_id === 'logs'), rule.name);
    assert.deepEqual(rule.exempt_roles, ['mod']);
  }
  assert.ok(new RegExp(rules.find((rule) => rule.trigger_type === 1).trigger_metadata.regex_patterns[0]).test('join discord.gg/abc123'));
});

// ── Tickets ─────────────────────────────────────────────────────────────────

test('transcripts escape whatever members typed', () => {
  const html = tickets.renderTranscript({
    ticket: { number: 7, type: 'general', subject: '<b>help</b>', user_id: 'u', created_at: new Date(), closed_at: new Date() },
    guildName: 'BetBuddies',
    channelName: 'ticket-0007',
    messages: [{ content: '<script>alert(1)</script>', embeds: [], attachments: new Map(), author: { username: 'x<y', displayAvatarURL: () => '' }, createdTimestamp: Date.now() }],
  });
  assert.ok(!html.includes('<script>alert'), 'no live script');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;b&gt;help&lt;/b&gt;'));
  assert.ok(html.includes('Ticket #0007'));
});

test('ticket numbers are padded to four digits', () => {
  assert.equal(tickets.label({ number: 7 }), '#0007');
});

// ── Panels ──────────────────────────────────────────────────────────────────

const fullConfig = {
  channels: Object.fromEntries(layout.LAYOUT.flatMap((category) => [category, ...category.channels]).map((spec, i) => [spec.key, String(100 + i)])),
  roles: Object.fromEntries(layout.ROLES.map((spec, i) => [spec.key, spec.multi ? [String(900 + i)] : String(900 + i)])),
  panels: {},
  options: {},
};
const fakeGuild = { id: '1', name: 'BetBuddies', icon: null };

function assertMessage(payload, label) {
  const jsons = payload.embeds.map((embed) => embed.toJSON());
  const total = jsons.reduce((sum, json) => sum + (json.title?.length ?? 0) + (json.description?.length ?? 0)
    + (json.footer?.text?.length ?? 0) + (json.author?.name?.length ?? 0)
    + (json.fields ?? []).reduce((acc, field) => acc + field.name.length + field.value.length, 0), 0);

  assert.ok(jsons.length <= 10, `${label}: too many embeds`);
  assert.ok(total <= LIMITS.embedTotal, `${label}: ${total} characters`);
  for (const json of jsons) {
    assert.ok((json.description?.length ?? 0) <= LIMITS.embedDescription, `${label}: description`);
    assert.ok((json.fields?.length ?? 0) <= LIMITS.embedFields, `${label}: fields`);
    for (const field of json.fields ?? []) assert.ok(field.value.length > 0 && field.value.length <= 1024, `${label}: field ${field.name}`);
  }

  const rows = payload.components.map((row) => row.toJSON());
  assert.ok(rows.length <= LIMITS.components, `${label}: rows`);
  for (const row of rows) {
    assert.ok(row.components.length <= 5, `${label}: buttons per row`);
    for (const part of row.components) {
      if (part.custom_id) assert.ok(part.custom_id.length <= 100, `${label}: custom id`);
      if (part.options) assert.ok(part.options.length <= 25, `${label}: options`);
    }
  }
}

test('every panel fits Discord\'s limits and uses routed custom IDs', () => {
  const routed = /^(hub|roles|verify|ticket):/;
  for (const [key, panel] of Object.entries(panels.PANELS)) {
    const payload = panel.build({ config: fullConfig, guild: fakeGuild });
    assertMessage(payload, key);
    for (const row of payload.components.map((item) => item.toJSON())) {
      for (const part of row.components) if (part.custom_id) assert.match(part.custom_id, routed, `${key}: ${part.custom_id}`);
    }
    for (const file of payload.files) assert.ok(file.data.length > 1000, `${key}: artwork ${file.name} is rendered`);
  }
});

test('every private reply builds, including each guide section and FAQ answer', () => {
  const member = { roles: { cache: new Map([['900', {}]]) } };
  const all = [
    panels.replies.start(fullConfig, '1'),
    panels.replies.rules(fullConfig),
    panels.replies.support(fullConfig),
    panels.replies.vip(fullConfig),
    panels.replies.roles(fullConfig, member),
    ...Object.keys(panels.GUIDE).map((key) => panels.replies.guide(fullConfig, key)),
    ...Object.keys(panels.FAQ).map((key) => panels.replies.faq(fullConfig, key)),
  ];
  all.forEach((payload, index) => assertMessage(payload, `reply ${index}`));
  assert.equal(panels.replies.guide(fullConfig, 'nope'), null);
});

test('panels fall back to readable names when a channel is not configured', () => {
  const payload = panels.PANELS.welcome.build({ config: { channels: {}, roles: {}, panels: {}, options: {} }, guild: fakeGuild });
  const text = JSON.stringify(payload.embeds.map((embed) => embed.toJSON()));
  assert.ok(!text.includes('<#undefined>'));
  assert.match(text, /free-picks/);
});
