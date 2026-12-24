'use strict';

/**
 * The server layout: which categories, channels and roles BetBuddies expects,
 * who can see what, and a reconciler that brings a guild in line with it.
 *
 * Safe by construction:
 * - Existing channels and roles are matched before anything is created, first
 *   by the IDs saved on the last run, then by name. A second run changes
 *   nothing, and old channels are renamed and moved, so their history stays.
 * - Roles, members, bots and integrations are never deleted.
 * - Channels the layout does not recognise, and old bot messages in panel
 *   channels, are only listed. They are deleted only with allowDelete plus the
 *   confirmation token from the dry run, which is a hash of exactly that list.
 */

const crypto = require('node:crypto');
const { Routes, ChannelType, PermissionFlagsBits: P } = require('discord.js');

const serverConfig = require('./config');

// ── The layout ──────────────────────────────────────────────────────────────

const SPORTS = [
  { key: 'sport_nfl', name: '🏈 NFL', label: 'NFL', emoji: '🏈' },
  { key: 'sport_nba', name: '🏀 NBA', label: 'NBA', emoji: '🏀' },
  { key: 'sport_nhl', name: '🏒 NHL', label: 'NHL', emoji: '🏒' },
  { key: 'sport_mlb', name: '⚾ MLB', label: 'MLB', emoji: '⚾' },
  { key: 'sport_soccer', name: '⚽ Soccer', label: 'Soccer', emoji: '⚽' },
  { key: 'sport_tennis', name: '🎾 Tennis', label: 'Tennis', emoji: '🎾' },
];

const ALERTS = [
  { key: 'alert_picks', name: '🔔 Pick Alerts', label: 'Pick Alerts', emoji: '🔔', description: 'Pinged when a new free pick drops' },
  { key: 'alert_announcements', name: '📢 Announcement Alerts', label: 'Announcement Alerts', emoji: '📢', description: 'Pinged for server announcements' },
  { key: 'alert_live', name: '🔴 Live Bet Alerts', label: 'Live Bet Alerts', emoji: '🔴', description: 'Pinged for live, in-game plays' },
];

/** Roles members may give themselves. Nothing else is ever self-assignable. */
const SELF_ROLES = { sports: SPORTS, alerts: ALERTS };

const STAFF_PERMISSIONS = [
  P.ManageMessages, P.ManageThreads, P.ModerateMembers, P.ViewAuditLog, P.MuteMembers, P.MoveMembers,
];

const ROLES = [
  { key: 'vip', name: '💎 VIP', match: ['client', 'vip'], color: 0xffb547, hoist: true, adopt: true },
  { key: 'capper', name: '🎯 Capper', match: ['capper', 'cappers'], color: 0xe32b4c, hoist: true },
  { key: 'member', name: 'Member', match: ['member', 'members', 'verified'], color: 0x57f287 },
  { key: 'staff', multi: true, name: 'Staff', match: ['support team', 'moderator', 'moderators', 'mod', 'staff'], color: 0x3498db, hoist: true, permissions: STAFF_PERMISSIONS },
  ...SPORTS.map((role) => ({ ...role, match: [role.label] })),
  ...ALERTS.map((role) => ({ ...role, match: [role.label] })),
];

const LAYOUT = [
  {
    key: 'cat_start', name: '📌 START HERE', match: ['information', 'start here'], access: 'public-read',
    channels: [
      { key: 'welcome', name: '👋・welcome', match: ['welcome'], access: 'public-read', topic: 'Welcome to BetBuddies. Start here.' },
      { key: 'rules', name: '📜・rules', match: ['rules'], access: 'public-read', topic: 'Community rules and betting disclaimer. Press Agree & Continue to unlock the server.' },
      { key: 'announcements', name: '📢・announcements', match: ['announcements', 'news'], access: 'public-read', topic: 'Official BetBuddies news and updates.' },
      { key: 'guide', name: '🧭・how-to-use', match: ['how-to-use', 'how to use', 'guide'], access: 'public-read', topic: 'How the server works, step by step.' },
      { key: 'faq', name: '❓・faq', match: ['faq'], access: 'public-read', topic: 'Answers to the common questions.' },
      { key: 'role_selection', name: '🎭・role-selection', match: ['role-selection', 'roles', 'self-roles', 'get-roles'], access: 'public-read', topic: 'Pick your sports and alerts.' },
    ],
  },
  {
    key: 'cat_hq', name: '🏆 BETBUDDIES HQ', match: ['community & support', 'community', 'betbuddies hq'], access: 'member-chat',
    channels: [
      { key: 'general', name: '💬・general-chat', match: ['general-chat', 'general'], access: 'member-chat', topic: 'Talk about anything. Keep it friendly.' },
      { key: 'sports_talk', name: '🏟️・sports-talk', match: ['sports-talk', 'sports-discussion'], access: 'member-chat', topic: 'Games, players, trades and hot takes.' },
      { key: 'betting_talk', name: '🎲・betting-talk', match: ['betting-talk', 'betting-discussion'], access: 'member-chat', topic: 'Lines, strategy and bankroll. No paid promos.' },
      { key: 'wins_losses', name: '🏆・wins-and-losses', match: ['wins-and-losses', 'wins'], access: 'member-chat', topic: 'Share your slips: the wins and the bad beats.' },
      { key: 'suggestions', name: '💡・suggestions', match: ['suggestions'], access: 'member-chat', topic: 'Ideas to make BetBuddies better.' },
      { key: 'bot_commands', name: '🤖・bot-commands', match: ['bot-commands', 'commands'], access: 'member-chat', topic: 'Run BetBuddies commands here: /mystats, /leaderboard, /odds and more.' },
    ],
  },
  {
    key: 'cat_picks', name: '📊 SPORTS & PICKS', match: ['sports & picks', 'picks'], access: 'member-read',
    channels: [
      { key: 'free_picks', name: '🆓・free-picks', match: ['free-picks', 'plays'], access: 'member-read', topic: 'Free picks from our cappers. Tail or fade with the buttons.' },
      { key: 'live_betting', name: '🔴・live-betting', match: ['live-betting'], access: 'member-chat', topic: 'In-game bets and live lines as they happen.' },
      { key: 'pick_discussion', name: '🗣️・pick-discussion', match: ['pick-discussion'], access: 'member-chat', topic: 'Talk through today\'s picks.' },
      { key: 'results', name: '📈・results-and-tracking', match: ['results-and-tracking', 'results'], access: 'member-read', topic: 'Every graded pick, tracked automatically.' },
    ],
  },
  {
    key: 'cat_vip', name: '💎 VIP COMMUNITY', match: ['vip community'], access: 'vip-read',
    channels: [
      { key: 'vip_announcements', name: '📣・vip-announcements', match: ['vip-announcements'], access: 'vip-read', topic: 'VIP news, first.' },
      { key: 'vip_picks', name: '💎・vip-picks', match: ['vip-picks'], access: 'vip-read', topic: 'Premium picks for VIP members.' },
      { key: 'vip_results', name: '📊・vip-results', match: ['vip-results'], access: 'vip-read', topic: 'The result of every VIP pick.' },
      { key: 'vip_discussion', name: '💬・vip-discussion', match: ['vip-discussion', 'vip-chat'], access: 'vip-chat', topic: 'The VIP lounge.' },
    ],
  },
  {
    key: 'cat_support', name: '🎫 SUPPORT CENTER', match: ['support tickets', 'support center', 'support'], access: 'public-read',
    channels: [
      { key: 'open_ticket', name: '🎫・open-a-ticket', match: ['open-ticket', 'open-a-ticket', 'tickets', 'support'], access: 'public-read', topic: 'Need help? Open a private ticket with the team.' },
    ],
  },
  {
    key: 'cat_voice', name: '🔊 VOICE LOUNGE', match: ['voice lounge', 'voice channels'], access: 'member-voice',
    channels: [
      { key: 'voice_general', name: '🔊 General Voice', type: 'voice', match: ['voice channel', 'general voice', 'general'], access: 'member-voice' },
      { key: 'voice_sports', name: '🏈 Sports Talk', type: 'voice', match: ['sports talk', 'sports voice'], access: 'member-voice' },
      { key: 'voice_vip', name: '💎 VIP Voice', type: 'voice', match: ['vip voice'], access: 'vip-voice' },
    ],
  },
  {
    key: 'cat_staff', name: '🛡️ STAFF HQ', match: ['bots logs', 'staff hq', 'staff'], access: 'staff',
    channels: [
      { key: 'staff_chat', name: '💬・staff-chat', match: ['staff-chat'], access: 'staff', topic: 'Staff conversation.' },
      { key: 'staff_announcements', name: '📣・staff-announcements', match: ['staff-announcements'], access: 'staff', topic: 'Notices for the team.' },
      { key: 'admin_chat', name: '👑・admin-chat', match: ['admin-chat'], access: 'admin', topic: 'Admins only.' },
      { key: 'ticket_transcripts', name: '🧾・ticket-transcripts', match: ['ticket-transcripts', 'transcripts'], access: 'staff', topic: 'A transcript of every closed ticket.' },
      { key: 'mod_logs', name: '🛡️・mod-logs', match: ['mod-logs', 'moderator-logs'], access: 'staff', topic: 'Bans, kicks, timeouts, AutoMod and tickets.' },
      { key: 'server_logs', name: '📋・server-logs', match: ['server-logs'], access: 'staff', topic: 'Joins, leaves, edits, deletions and server changes.' },
      { key: 'bot_logs', name: '🤖・bot-logs', match: ['bot-logs'], access: 'staff', topic: 'What the bot did, and anything that went wrong.' },
    ],
  },
];

/** Channels whose only content should be the bot's own panel. */
const PANEL_CHANNELS = ['welcome', 'rules', 'guide', 'faq', 'role_selection', 'open_ticket'];

// ── Permissions ─────────────────────────────────────────────────────────────

const bits = (flags) => flags.reduce((all, flag) => all | flag, 0n);
const READ = [P.ViewChannel, P.ReadMessageHistory];
const NO_POST = [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
const VOICE = [P.ViewChannel, P.Connect, P.Speak];
const BOT = [
  P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.ManageMessages,
  P.ManageChannels, P.CreatePublicThreads, P.SendMessagesInThreads, P.ManageThreads, P.Connect,
];

const ROLE = 0;
const MEMBER = 1;
const overwrite = (id, type, allow = [], deny = []) => ({ id, type, allow: bits(allow), deny: bits(deny) });

/**
 * Overwrites for an access profile.
 * @param {{everyone: string, member?: string, vip?: string, staff: string[], bot?: string}} ids
 */
function profileOverwrites(access, { everyone, member, vip, staff = [], bot }) {
  const role = (id, allow, deny) => (id ? [overwrite(id, ROLE, allow, deny)] : []);
  const crew = (allow) => staff.flatMap((id) => role(id, allow));
  const self = bot ? [overwrite(bot, MEMBER, BOT)] : [];
  const hidden = (extra = []) => overwrite(everyone, ROLE, [], [P.ViewChannel, ...extra]);

  switch (access) {
    case 'public-read': return [overwrite(everyone, ROLE, READ, NO_POST), ...crew([P.SendMessages]), ...self];
    case 'member-chat': return [hidden(), ...role(member, [P.ViewChannel]), ...crew([P.ViewChannel]), ...self];
    case 'member-read': return [hidden(), ...role(member, READ, NO_POST), ...crew([P.ViewChannel, P.SendMessages]), ...self];
    case 'vip-read': return [hidden(), ...role(vip, READ, NO_POST), ...crew([P.ViewChannel, P.SendMessages]), ...self];
    case 'vip-chat': return [hidden(), ...role(vip, [P.ViewChannel]), ...crew([P.ViewChannel]), ...self];
    case 'staff': return [hidden(), ...crew([P.ViewChannel]), ...self];
    case 'admin': return [hidden(), ...self];
    case 'member-voice': return [hidden([P.Connect]), ...role(member, VOICE), ...crew(VOICE), ...self];
    case 'vip-voice': return [hidden([P.Connect]), ...role(vip, VOICE), ...crew(VOICE), ...self];
    default: throw new Error(`Unknown access profile "${access}"`);
  }
}

/** A private ticket: the member who opened it, staff, and the bot. */
function ticketOverwrites({ everyone, userId, staff = [], bot }) {
  const talk = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  return [
    overwrite(everyone, ROLE, [], [P.ViewChannel]),
    overwrite(userId, MEMBER, talk),
    ...staff.map((id) => overwrite(id, ROLE, [...talk, P.ManageMessages])),
    ...(bot ? [overwrite(bot, MEMBER, [...talk, ...BOT])] : []),
  ];
}

/** API form, with bitfields as strings. */
const toApi = (list) => list.map(({ id, type, allow, deny }) => ({ id, type, allow: String(allow), deny: String(deny) }));

/** Whether two overwrite lists grant exactly the same thing. */
function sameOverwrites(current = [], desired = []) {
  const key = (list) => list
    .map(({ id, type, allow, deny }) => `${id}:${type}:${BigInt(allow)}:${BigInt(deny)}`)
    .filter((entry) => !entry.endsWith(':0:0'))
    .sort()
    .join('|');
  return key(current) === key(desired);
}

// ── Matching ────────────────────────────────────────────────────────────────

/** Compare names without emoji, separators or case: "📜・rules" is "rules". */
const norm = (value) => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

const TEXT_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
const typeMatches = (channel, kind) => (kind === 'category'
  ? channel.type === ChannelType.GuildCategory
  : kind === 'voice'
    ? channel.type === ChannelType.GuildVoice
    : TEXT_TYPES.has(channel.type));

const API_TYPE = { category: ChannelType.GuildCategory, text: ChannelType.GuildText, voice: ChannelType.GuildVoice };

// ── Reconcile ───────────────────────────────────────────────────────────────

/**
 * Compare a guild with the layout, and with `apply`, make it match.
 *
 * @returns {Promise<{actions: Array, deletions: Array, cleanup: Array, token: string, channels: object, roles: object}>}
 */
async function reconcile(rest, guildId, {
  apply = false,
  allowDelete = false,
  confirm = null,
  log = () => {},
  saved: savedConfig = null,
  ticketChannelIds = null,
} = {}) {
  const [guild, initialChannels, roles, me] = await Promise.all([
    rest.get(Routes.guild(guildId)),
    rest.get(Routes.guildChannels(guildId)),
    rest.get(Routes.guildRoles(guildId)),
    rest.get(Routes.user()),
  ]);
  const saved = savedConfig ?? await serverConfig.getConfig(guildId, { fresh: true });
  const actions = [];
  const act = (entry) => {
    actions.push(entry);
    log(`${apply ? '✔' : '·'} ${entry.op} ${entry.kind} ${entry.name}${entry.detail ? ` (${entry.detail})` : ''}`);
  };

  // ── Roles ────────────────────────────────────────────────────────────────
  const claimedRoles = new Set([guildId]);
  const roleIds = {};
  const usable = (role) => !role.managed && !claimedRoles.has(role.id);

  for (const spec of ROLES) {
    const names = [spec.name, ...spec.match].map(norm);

    if (spec.multi) {
      const savedIds = [].concat(saved.roles[spec.key] ?? []).filter((id) => roles.some((role) => role.id === id));
      const found = savedIds.length ? savedIds : roles.filter((role) => usable(role) && names.includes(norm(role.name))).map((role) => role.id);
      if (found.length) {
        found.forEach((id) => claimedRoles.add(id));
        roleIds[spec.key] = found;
        continue;
      }
    } else {
      const existing = roles.find((role) => role.id === saved.roles[spec.key])
        ?? roles.find((role) => usable(role) && names.includes(norm(role.name)));
      if (existing) {
        claimedRoles.add(existing.id);
        roleIds[spec.key] = existing.id;
        // Only roles the layout adopts are restyled; everything else is left exactly as it is.
        if (spec.adopt && (existing.name !== spec.name || existing.color !== spec.color || existing.hoist !== Boolean(spec.hoist))) {
          act({ kind: 'role', op: 'update', name: spec.name, detail: `was "${existing.name}"` });
          if (apply) {
            await rest.patch(Routes.guildRole(guildId, existing.id), {
              body: { name: spec.name, color: spec.color, hoist: Boolean(spec.hoist) },
              reason: 'BetBuddies server layout',
            });
          }
        }
        continue;
      }
    }

    act({ kind: 'role', op: 'create', name: spec.name });
    let id = `new:${spec.key}`;
    if (apply) {
      const created = await rest.post(Routes.guildRoles(guildId), {
        body: {
          name: spec.name,
          color: spec.color ?? 0,
          hoist: Boolean(spec.hoist),
          mentionable: false,
          permissions: String(bits(spec.permissions ?? [])),
        },
        reason: 'BetBuddies server layout',
      });
      id = created.id;
    }
    claimedRoles.add(id);
    roleIds[spec.key] = spec.multi ? [id] : id;
  }

  if (apply) await serverConfig.merge(guildId, 'roles', roleIds);

  // ── Categories and channels ──────────────────────────────────────────────
  const ids = { everyone: guildId, member: roleIds.member, vip: roleIds.vip, staff: roleIds.staff ?? [], bot: me.id };
  const claimed = new Set();
  const channelIds = {};
  let channels = initialChannels;

  const find = (spec, kind) => {
    const remembered = channels.find((channel) => channel.id === saved.channels[spec.key]);
    if (remembered && !claimed.has(remembered.id)) return remembered;
    const names = [spec.name, ...(spec.match ?? [])].map(norm);
    return channels.find((channel) => !claimed.has(channel.id) && typeMatches(channel, kind) && names.includes(norm(channel.name)));
  };

  async function ensure(spec, kind, parentId) {
    const desired = {
      name: spec.name,
      type: API_TYPE[kind],
      permission_overwrites: toApi(profileOverwrites(spec.access, ids)),
      ...(parentId ? { parent_id: parentId } : {}),
      ...(kind === 'text' ? { topic: spec.topic ?? null } : {}),
    };

    const existing = find(spec, kind);
    if (!existing) {
      act({ kind: kind === 'category' ? 'category' : 'channel', op: 'create', name: spec.name });
      if (!apply) return `new:${spec.key}`;
      const created = await rest.post(Routes.guildChannels(guildId), { body: desired, reason: 'BetBuddies server layout' });
      channels = [...channels, created];
      return created.id;
    }

    claimed.add(existing.id);
    const changes = {};
    const notes = [];
    if (existing.name !== desired.name) { changes.name = desired.name; notes.push(`was "${existing.name}"`); }
    if (parentId && existing.parent_id !== parentId) { changes.parent_id = parentId; notes.push('moved'); }
    if (kind === 'text' && (existing.topic ?? null) !== desired.topic) { changes.topic = desired.topic; notes.push('topic'); }
    if (!sameOverwrites(existing.permission_overwrites, desired.permission_overwrites)) {
      changes.permission_overwrites = desired.permission_overwrites;
      notes.push('permissions');
    }

    if (Object.keys(changes).length) {
      act({ kind: kind === 'category' ? 'category' : 'channel', op: 'update', name: spec.name, detail: notes.join(', ') });
      if (apply) await rest.patch(Routes.channel(existing.id), { body: changes, reason: 'BetBuddies server layout' });
    }
    return existing.id;
  }

  for (const category of LAYOUT) {
    const categoryId = await ensure(category, 'category');
    claimed.add(categoryId);
    channelIds[category.key] = categoryId;

    for (const spec of category.channels) {
      const id = await ensure(spec, spec.type ?? 'text', categoryId);
      claimed.add(id);
      channelIds[spec.key] = id;
    }
  }

  if (apply) await serverConfig.merge(guildId, 'channels', channelIds);

  // ── Order ────────────────────────────────────────────────────────────────
  if (apply) {
    channels = await rest.get(Routes.guildChannels(guildId));
    const positions = [];
    LAYOUT.forEach((category, index) => {
      positions.push({ id: channelIds[category.key], position: index });
      category.channels.forEach((spec, child) => positions.push({ id: channelIds[spec.key], position: child, parent_id: channelIds[category.key] }));
    });
    // Discord moves only one channel between categories per request, so
    // stray parents are fixed one at a time and positions go in one batch.
    for (const { id, parent_id: parent } of positions) {
      const current = channels.find((channel) => channel.id === id);
      if (current && parent && current.parent_id !== parent) {
        await rest.patch(Routes.channel(id), { body: { parent_id: parent }, reason: 'BetBuddies server layout' });
      }
    }
    const stale = positions
      .filter(({ id, position }) => channels.find((channel) => channel.id === id)?.position !== position)
      .map(({ id, position }) => ({ id, position }));
    if (stale.length) {
      act({ kind: 'layout', op: 'reorder', name: `${stale.length} channels` });
      await rest.patch(Routes.guildChannels(guildId), { body: stale, reason: 'BetBuddies server layout' });
    }
  }

  // ── Anything left over ───────────────────────────────────────────────────
  const ticketChannels = new Set(ticketChannelIds ?? (await require('../lib/db')
    .query("SELECT channel_id FROM tickets WHERE guild_id = $1 AND status = 'open' AND channel_id IS NOT NULL", [guildId]))
    .rows.map((row) => row.channel_id));

  const deletions = initialChannels
    .filter((channel) => !claimed.has(channel.id) && !ticketChannels.has(channel.id))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: channel.type === ChannelType.GuildCategory ? 'category' : channel.type === ChannelType.GuildVoice ? 'voice' : 'text',
      parent: initialChannels.find((parent) => parent.id === channel.parent_id)?.name ?? null,
    }));

  // Old bot messages in channels that should only hold a panel.
  const panelMessageIds = new Set(Object.values(saved.panels).map((panel) => panel?.messageId).filter(Boolean));
  const cleanup = [];
  for (const key of PANEL_CHANNELS) {
    const id = channelIds[key];
    if (!id || id.startsWith('new:')) continue;
    const messages = await rest.get(Routes.channelMessages(id), { query: new URLSearchParams({ limit: '50' }) });
    for (const message of messages) {
      if ((message.author?.bot || message.webhook_id) && !panelMessageIds.has(message.id)) {
        cleanup.push({ channelId: id, channel: key, id: message.id, author: message.author?.username ?? 'webhook' });
      }
    }
  }

  const token = crypto.createHash('sha256')
    .update([...deletions.map((item) => item.id), ...cleanup.map((item) => item.id)].sort().join(','))
    .digest('hex')
    .slice(0, 10);

  if (allowDelete && (deletions.length || cleanup.length)) {
    if (!apply) throw new Error('Deleting requires apply.');
    if (confirm !== token) throw new Error(`Refusing to delete: the confirmation token does not match this exact list (expected ${token}).`);

    for (const item of cleanup) {
      await rest.delete(Routes.channelMessage(item.channelId, item.id), { reason: 'BetBuddies server layout: replaced by panel' });
      act({ kind: 'message', op: 'delete', name: `old ${item.author} message in ${item.channel}` });
    }
    // Channels before the categories that held them.
    for (const item of [...deletions].sort((a, b) => (a.type === 'category') - (b.type === 'category'))) {
      await rest.delete(Routes.channel(item.id), { reason: 'BetBuddies server layout: not part of the new structure' });
      act({ kind: item.type === 'category' ? 'category' : 'channel', op: 'delete', name: item.name });
    }
  }

  // ── Server setting: BetBuddies greets members itself ─────────────────────
  const SUPPRESS_JOIN = 1 << 0;
  if (guild.system_channel_id && !(guild.system_channel_flags & SUPPRESS_JOIN)) {
    act({ kind: 'setting', op: 'update', name: 'Discord join messages', detail: 'off; BetBuddies welcomes members when they verify' });
    if (apply) {
      await rest.patch(Routes.guild(guildId), {
        body: { system_channel_flags: guild.system_channel_flags | SUPPRESS_JOIN },
        reason: 'BetBuddies server layout',
      });
    }
  }

  return { actions, deletions, cleanup, token, channels: channelIds, roles: roleIds };
}

module.exports = {
  LAYOUT,
  ROLES,
  SPORTS,
  ALERTS,
  SELF_ROLES,
  PANEL_CHANNELS,
  STAFF_PERMISSIONS,
  profileOverwrites,
  ticketOverwrites,
  sameOverwrites,
  toApi,
  norm,
  reconcile,
};
