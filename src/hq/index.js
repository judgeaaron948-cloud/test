'use strict';

/**
 * HQ: the bot owner's logs server (HQ_GUILD_ID).
 *
 * Every pick and result from every server, every command anyone runs,
 * failures, servers joined and left, capper changes and bot status, each in
 * its own channel, plus a live dashboard and global leaderboard (hq/live.js).
 *
 * The bot builds the channels itself the first time it has Manage Channels in
 * that server, and keeps their IDs in server_config, so renaming or moving a
 * channel never breaks it. Nothing here ever throws into the caller: a log
 * that cannot be written is dropped with a console warning.
 */

const {
  AuditLogEvent, ChannelType, PermissionFlagsBits, PermissionsBitField, Routes, ButtonStyle, MessageFlags,
} = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const serverConfig = require('../server/config');
const { COLORS, statusMeta } = require('../config/constants');
const logger = require('../lib/logger').child('hq');

const HQ = () => process.env.HQ_GUILD_ID || null;

/** The HQ layout. Keys are what the code uses; names are what people see. */
const CATEGORIES = [
  { key: 'hq_cat_overview', name: '📊 BetBuddies HQ' },
  { key: 'hq_cat_feeds', name: '🎟️ Feeds' },
  { key: 'hq_cat_logs', name: '📜 Logs' },
];

const CHANNELS = [
  { key: 'hq_dashboard', category: 'hq_cat_overview', name: '📊・dashboard', topic: 'Live numbers across every server the bot is in. Updates every 10 minutes.' },
  { key: 'hq_leaderboard', category: 'hq_cat_overview', name: '🏆・leaderboard', topic: 'The top cappers across every server, by profit, and who posts the most. Updates every 10 minutes.' },
  { key: 'hq_pick_feed', category: 'hq_cat_feeds', name: '🎟️・pick-feed', topic: 'Every pick posted in any server, the moment it goes out.' },
  { key: 'hq_results_feed', category: 'hq_cat_feeds', name: '✅・results-feed', topic: 'Every graded result from every server.' },
  { key: 'hq_command_logs', category: 'hq_cat_logs', name: '🤖・command-logs', topic: 'Every slash command: who ran it, where, with what, and how long it took.' },
  { key: 'hq_error_logs', category: 'hq_cat_logs', name: '❌・error-logs', topic: 'Anything that failed, with the error.' },
  { key: 'hq_server_logs', category: 'hq_cat_logs', name: '📥・server-logs', topic: 'Servers the bot joins and leaves.' },
  { key: 'hq_capper_logs', category: 'hq_cat_logs', name: '👥・capper-logs', topic: 'Cappers added, reactivated or removed in any server.' },
  { key: 'hq_bot_status', category: 'hq_cat_logs', name: '🟢・bot-status', topic: 'Bot starts and stops, and health warnings.' },
  { key: 'hq_vote_logs', category: 'hq_cat_logs', name: '💌・vote-logs', topic: 'Every top.gg vote for BetBuddies, the moment it lands.' },
];

const NEEDED = [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];

/** The bot's permissions in the HQ server, from roles (no member cache needed). */
async function botPermissions(rest, guildId, botId) {
  const [roles, me] = await Promise.all([rest.get(Routes.guildRoles(guildId)), rest.get(Routes.guildMember(guildId, botId))]);
  const bits = roles.filter((role) => role.id === guildId || me.roles.includes(role.id))
    .reduce((sum, role) => sum | BigInt(role.permissions), 0n);
  return new PermissionsBitField(bits);
}

let setupRunning = null;

/**
 * Create whatever is missing. Safe to run any number of times: a channel is
 * only created when neither its stored ID nor its name exists.
 *
 * @returns {Promise<{ok: boolean, created: string[], reason?: string}>}
 */
function setup(client, { log = () => {} } = {}) {
  if (!setupRunning) setupRunning = runSetup(client, log).finally(() => { setupRunning = null; });
  return setupRunning;
}

async function runSetup(client, log) {
  const guildId = HQ();
  if (!guildId) return { ok: false, created: [], reason: 'HQ_GUILD_ID is not set' };
  const rest = client.rest;
  const botId = client.user?.id ?? process.env.CLIENT_ID;

  let perms;
  try {
    perms = await botPermissions(rest, guildId, botId);
  } catch (error) {
    return { ok: false, created: [], reason: `the bot is not in the HQ server (${error.message})` };
  }
  if (!perms.has(PermissionFlagsBits.Administrator) && !NEEDED.every((flag) => perms.has(flag))) {
    return { ok: false, created: [], reason: 'the bot needs Manage Channels in the HQ server' };
  }

  const config = await serverConfig.getConfig(guildId, { fresh: true });
  const existing = await rest.get(Routes.guildChannels(guildId));
  const byId = new Map(existing.map((channel) => [channel.id, channel]));
  const byName = (name, type) => existing.find((channel) => channel.name === name && channel.type === type);
  const ids = {};
  const created = [];

  // Logs are for reading: only the bot posts, when it may set that up.
  const readOnly = perms.has(PermissionFlagsBits.Administrator) || perms.has(PermissionFlagsBits.ManageRoles)
    ? [{ id: guildId, type: 0, deny: String(PermissionFlagsBits.SendMessages) }, { id: botId, type: 1, allow: String(PermissionFlagsBits.SendMessages | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles) }]
    : undefined;

  for (const [index, spec] of CATEGORIES.entries()) {
    let channel = byId.get(config.channels[spec.key]) ?? byName(spec.name, ChannelType.GuildCategory);
    if (!channel) {
      channel = await rest.post(Routes.guildChannels(guildId), { body: { name: spec.name, type: ChannelType.GuildCategory, position: index } });
      created.push(spec.name);
      log(`created category ${spec.name}`);
    }
    ids[spec.key] = channel.id;
  }

  for (const spec of CHANNELS) {
    let channel = byId.get(config.channels[spec.key]) ?? byName(spec.name, ChannelType.GuildText);
    if (!channel) {
      channel = await rest.post(Routes.guildChannels(guildId), {
        body: { name: spec.name, type: ChannelType.GuildText, topic: spec.topic, parent_id: ids[spec.category], permission_overwrites: readOnly },
      });
      created.push(spec.name);
      log(`created #${spec.name}`);
    }
    ids[spec.key] = channel.id;
  }

  await serverConfig.merge(guildId, 'channels', ids);
  if (created.length) logger.info(`HQ: created ${created.length} channels in ${guildId}`);
  return { ok: true, created };
}

// ── Sending ─────────────────────────────────────────────────────────────────

/** Post to one HQ channel. Returns the message, or null. Never throws. */
async function send(client, key, payload) {
  const guildId = HQ();
  if (!guildId || !client?.isReady?.()) return null;
  try {
    const config = await serverConfig.getConfig(guildId);
    const id = config.channels[key];
    if (!id) return null;
    const channel = await client.channels.fetch(id);
    if (!channel?.isTextBased()) return null;
    return await channel.send({ allowedMentions: { parse: [] }, ...payload });
  } catch (error) {
    logger.warn(`Could not write to HQ ${key}: ${error.message}`);
    return null;
  }
}

const where = (client, guildId, channelId) => {
  const guild = guildId ? client.guilds.cache.get(guildId) : null;
  const channel = channelId ? client.channels.cache.get(channelId) : null;
  return [guild ? fmt.clean(guild.name) : guildId ? `server ${guildId}` : 'DMs', channel?.name ? `#${fmt.clean(channel.name)}` : null].filter(Boolean).join(' · ');
};
const at = () => `<t:${Math.floor(Date.now() / 1000)}:f>`;
const who = (user) => (user ? `${fmt.clean(user.username ?? user.tag ?? 'someone')} (\`${user.id}\`)` : 'someone');

/** A copy of every posted pick, with the screenshot re-uploaded so it lasts. */
async function pick(client, bet, { url = null } = {}) {
  try {
    const { pickEmbed } = require('../lib/pickCard');
    let files = [];
    let copy = { ...bet };
    if (bet.imageUrl && /^https?:\/\//.test(bet.imageUrl)) {
      const response = await fetch(bet.imageUrl, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (response?.ok) {
        const name = `slip.${(bet.imageName ?? 'slip.png').split('.').pop().toLowerCase().replace(/[^a-z]/g, '') || 'png'}`;
        files = [{ attachment: Buffer.from(await response.arrayBuffer()), name }];
        copy = { ...bet, imageName: name };
      } else {
        copy = { ...bet, imageName: null, imageUrl: null };
      }
    }
    const capperUser = await client.users.fetch(bet.capperId).catch(() => null);
    const card = pickEmbed(copy, { capperUser, feed: { place: where(client, bet.guildId, bet.channelId), url } });
    return await send(client, 'hq_pick_feed', { ...card, ...(files.length ? { files } : {}) });
  } catch (error) {
    logger.warn('HQ pick feed failed:', error.message);
    return null;
  }
}

/** A graded result. */
async function result(client, bet, { graderId = null } = {}) {
  const meta = statusMeta(bet.status);
  const url = bet.channelId && bet.messageId && !String(bet.messageId).startsWith('pending-')
    ? `https://discord.com/channels/${bet.guildId}/${bet.channelId}/${bet.messageId}` : null;
  const card = v2.card(meta.color).text(
    `### ${meta.emoji} ${meta.label.toUpperCase()} · ${fmt.units(bet.netUnits ?? 0)} · ${fmt.clean(fmt.truncate(bet.title, 80))}`,
    `-# ${fmt.clean(bet.capperName ?? 'Capper')} · ${bet.units}U at ${bet.americanOdds} · ${where(client, bet.guildId, bet.channelId)}${graderId && graderId !== bet.capperId ? ` · graded by \`${graderId}\`` : ''} · ${at()}`,
  );
  if (url) card.row(new ButtonBuilder().setURL(url).setLabel('View the pick').setEmoji('b_link').setStyle(ButtonStyle.Link));
  return send(client, 'hq_results_feed', card.toMessage());
}

/** "convert price:-110" from a command's options, subcommands included. */
function describeOptions(data = []) {
  const parts = [];
  const walk = (options) => {
    for (const option of options ?? []) {
      if (option.type === 1 || option.type === 2) {
        parts.push(option.name);
        walk(option.options);
      } else if (option.user) parts.push(`${option.name}:@${option.user.username}`);
      else if (option.channel) parts.push(`${option.name}:#${option.channel.name ?? option.channel.id}`);
      else if (option.role) parts.push(`${option.name}:@${option.role.name ?? option.role.id}`);
      else if (option.attachment) parts.push(`${option.name}:${option.attachment.name ?? 'file'}`);
      else parts.push(`${option.name}:${String(option.value).slice(0, 60)}`);
    }
  };
  walk(data);
  return parts.join(' ');
}

/** One slash command, as it finished. */
function command(client, interaction, { ok, ms, error = null }) {
  const options = describeOptions(interaction.options?.data);
  const card = v2.card(ok ? COLORS.success : COLORS.error).text(
    `${ok ? '✅' : '❌'} **/${interaction.commandName}**${options ? ` \`${fmt.truncate(options.replace(/`/g, "'"), 300)}\`` : ''} · ${ms}ms`,
    `-# ${who(interaction.user)} · ${where(client, interaction.guildId, interaction.channelId)} · ${at()}${error ? ` · ${fmt.clean(fmt.truncate(error.message ?? String(error), 120))}` : ''}`,
  );
  return send(client, 'hq_command_logs', card.toMessage());
}

/** Something that failed. */
function failure(client, { title, error, interaction = null }) {
  const text = String(error?.stack ?? error?.message ?? error ?? 'Unknown error').slice(0, 1500).replace(/```/g, "'''");
  const card = v2.card(COLORS.error).text(
    `### ❌ ${fmt.clean(fmt.truncate(title, 200))}`,
    `\`\`\`\n${text}\n\`\`\``,
    interaction ? `-# ${who(interaction.user)} · ${where(client, interaction.guildId, interaction.channelId)} · ${at()}` : `-# ${at()}`,
  );
  return send(client, 'hq_error_logs', card.toMessage());
}

const VERIFICATION = ['None', 'Low', 'Medium', 'High', 'Highest'];
const FEATURES = { COMMUNITY: 'Community', PARTNERED: 'Partnered', VERIFIED: 'Verified', DISCOVERABLE: 'Discoverable', VANITY_URL: 'Vanity link', MONETIZATION_ENABLED: 'Server subscriptions' };
const stamp = (ms, style = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${style}>` : '?');
const number = (value) => Number(value || 0).toLocaleString('en-US');

/** Who invited the bot, from the audit log, when the bot may read it. */
async function addedBy(client, server) {
  try {
    const logs = await server.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 6 });
    return logs.entries.find((entry) => entry.target?.id === client.user.id)?.executor ?? null;
  } catch {
    return null;
  }
}

/** People and bots, fetching the member list for servers small enough to do it quickly. */
async function headcount(server) {
  const total = server.memberCount || 0;
  try {
    if (total <= 5000 && server.members?.fetch) {
      await Promise.race([server.members.fetch(), new Promise((_, reject) => { setTimeout(() => reject(new Error('slow')), 5000); })]);
    }
    const bots = server.members?.cache?.filter((member) => member.user?.bot).size ?? 0;
    const counted = server.members?.cache?.size ?? 0;
    return counted >= total * 0.95 && counted ? `${number(total)} · ${number(total - bots)} people, ${number(bots)} bots` : number(total);
  } catch {
    return number(total);
  }
}

const reach = (client) => {
  const members = [...client.guilds.cache.values()].reduce((sum, item) => sum + (item.memberCount || 0), 0);
  return `-# BetBuddies is now in **${client.guilds.cache.size}** ${fmt.plural(client.guilds.cache.size, 'server')} · **${number(members)}** members in total`;
};

/** The bot joined or left a server: who, how big, and what kind of server. */
async function guild(client, server, joined) {
  const icon = server.iconURL?.({ extension: 'png', size: 256 });
  const name = fmt.clean(server.name ?? 'a server');
  const card = v2.card(joined ? COLORS.success : COLORS.loss);

  if (!joined) {
    const { Betslip } = require('../models');
    const picks = await Betslip.count({ guildId: server.id }).catch(() => null);
    const stayed = server.joinedTimestamp ? Date.now() - server.joinedTimestamp : null;
    card.section([`### 📤 Removed from ${name}`, `-# server \`${server.id}\` · ${at()}`].join('\n'), { thumbnail: icon || undefined });
    card.text(
      stayed ? `⏱️ **Was there** · ${fmt.duration(stayed)} (since ${stamp(server.joinedTimestamp)})` : null,
      `👥 **Members** · ${number(server.memberCount)}`,
      picks !== null ? `🎟️ **Picks posted there** · ${number(picks)}` : null,
    );
    card.divider();
    card.text(reach(client));
    return send(client, 'hq_server_logs', card.toMessage());
  }

  const [owner, members, inviter] = await Promise.all([
    server.fetchOwner?.().then((member) => member.user).catch(() => null),
    headcount(server),
    addedBy(client, server),
  ]);
  const channels = [...(server.channels?.cache?.values() ?? [])];
  const text = channels.filter((channel) => [0, 5, 15].includes(channel.type)).length;
  const voice = channels.filter((channel) => [2, 13].includes(channel.type)).length;
  const roles = Math.max(0, (server.roles?.cache?.size ?? 1) - 1);
  const features = (server.features ?? []).map((feature) => FEATURES[feature]).filter(Boolean);

  card.section([`### 📥 Added to ${name}`, `-# server \`${server.id}\` · ${at()}`].join('\n'), { thumbnail: icon || undefined });
  const banner = server.bannerURL?.({ extension: 'png', size: 1024 });
  if (banner) card.mediaUrl(banner, `${server.name} banner`);
  card.text(
    `👑 **Owner** · ${owner ? who(owner) : `\`${server.ownerId ?? '?'}\``}`,
    inviter && inviter.id !== owner?.id ? `🙋 **Added by** · ${who(inviter)}` : null,
    `👥 **Members** · ${members}`,
    `📅 **Created** · ${stamp(server.createdTimestamp)} (${stamp(server.createdTimestamp, 'R')})`,
    `💎 **Boosts** · level ${server.premiumTier ?? 0} · ${number(server.premiumSubscriptionCount)} boosts`,
    `💬 **Channels** · ${text} text · ${voice} voice · 🏷️ ${roles} roles`,
    `🛡️ **Verification** · ${VERIFICATION[server.verificationLevel] ?? '?'}${server.preferredLocale ? ` · 🌐 ${server.preferredLocale}` : ''}`,
    features.length ? `✨ **Features** · ${features.join(', ')}` : null,
  );
  card.divider();
  card.text(reach(client));
  return send(client, 'hq_server_logs', card.toMessage());
}

/** One card listing every server the bot is already in, posted once when HQ is set up. */
async function serverList(client) {
  const { Betslip } = require('../models');
  const servers = [...client.guilds.cache.values()].sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0));
  const lines = await Promise.all(servers.slice(0, 25).map(async (server) => {
    const [owner, picks] = await Promise.all([
      server.fetchOwner?.().then((member) => member.user).catch(() => null),
      Betslip.count({ guildId: server.id }).catch(() => 0),
    ]);
    return `**${fmt.clean(server.name)}** · ${number(server.memberCount)} members · owner ${owner ? fmt.clean(owner.username) : `\`${server.ownerId}\``}`
      + ` · added ${stamp(server.joinedTimestamp)} · ${number(picks)} picks\n-# \`${server.id}\``;
  }));
  const card = v2.card().text(
    `### 📋 Already in ${servers.length} ${fmt.plural(servers.length, 'server')}`,
    '-# From now on, every server the bot joins or leaves gets its own card here.',
  ).divider().text(lines).divider().text(reach(client));
  return send(client, 'hq_server_logs', card.toMessage());
}

/** A capper was added, reactivated or removed somewhere. */
function capper(client, interaction, target, action) {
  const card = v2.card(action === 'removed' ? COLORS.loss : COLORS.success).section([
    `### 👥 ${fmt.clean(target.username)} ${action}`,
    `-# by ${who(interaction.user)} · ${where(client, interaction.guildId, interaction.channelId)} · ${at()}`,
  ].join('\n'), { thumbnail: target.displayAvatarURL?.({ extension: 'png', size: 128 }) });
  return send(client, 'hq_capper_logs', card.toMessage());
}

/** A top.gg vote, with the voter's count this month. */
function vote(client, entry, tally = null) {
  const name = fmt.clean(entry.username ?? 'Someone');
  const until = Math.floor((entry.createdAt.getTime() + 24 * 3_600_000) / 1000);
  const again = entry.expiresAt ? Math.floor(entry.expiresAt.getTime() / 1000) : null;
  const lines = [
    `### 💌 ${name} voted${entry.weight > 1 ? ` · counts ×${entry.weight} (weekend)` : ''}`,
    tally ? `Their vote **#${tally.mine}** this month · **${tally.today}** ${fmt.plural(tally.today, 'vote')} today · **${tally.month}** this month` : null,
    `-# \`${entry.userId}\` · posting unlocked until <t:${until}:f>${again ? ` · can vote again <t:${again}:R>` : ''}`,
  ].filter(Boolean).join('\n');
  // No colour bar, to match the webhook-test card above it in the channel.
  const card = v2.card().section(lines, { thumbnail: entry.avatarUrl ?? undefined });
  return send(client, 'hq_vote_logs', card.toMessage());
}

/** A test delivery from top.gg's dashboard: the webhook works. */
function voteTest(client, entry) {
  const card = v2.card().text(
    `### ✅ Webhook test from ${fmt.clean(entry.username ?? 'top.gg')}`,
    'top.gg reached BetBuddies and the signature checked out. Real votes will show up here.',
    `-# ${at()}`,
  );
  return send(client, 'hq_vote_logs', card.toMessage());
}

/** Bot started, stopping, or unhealthy. */
function status(client, { title, lines = [], kind = 'success' }) {
  const color = { success: COLORS.success, warning: COLORS.warning, error: COLORS.error }[kind] ?? null;
  return send(client, 'hq_bot_status', v2.card(color).text(`### ${title}`, ...lines, `-# ${at()}`).toMessage());
}

/**
 * Every log call is fire-and-forget: a no-op without HQ_GUILD_ID, and any
 * failure is caught here, so logging can never break what is being logged.
 */
const safely = (name, fn) => async (client, ...args) => {
  if (!HQ() || !client?.isReady?.()) return null;
  try {
    return await fn(client, ...args);
  } catch (error) {
    logger.warn(`HQ ${name} log failed: ${error.message}`);
    return null;
  }
};

module.exports = {
  HQ,
  CATEGORIES,
  CHANNELS,
  setup,
  send,
  describeOptions,
  pick: safely('pick', pick),
  result: safely('result', result),
  command: safely('command', command),
  failure: safely('failure', failure),
  guild: safely('guild', guild),
  serverList: safely('serverList', serverList),
  capper: safely('capper', capper),
  status: safely('status', status),
  vote: safely('vote', vote),
  voteTest: safely('voteTest', voteTest),
  MessageFlags,
};
