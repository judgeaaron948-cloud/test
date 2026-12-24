'use strict';

/**
 * A read-only snapshot of a guild's structure over the REST API: channels,
 * categories, roles, permission overwrites, AutoMod rules, the bot's own
 * permissions, and which privileged intents the application has.
 *
 * Used for the audit, and saved as a backup before any layout change.
 */

const { Routes, PermissionFlagsBits, ChannelType } = require('discord.js');

const APP_FLAGS = {
  GATEWAY_PRESENCE: 1 << 12,
  GATEWAY_PRESENCE_LIMITED: 1 << 13,
  GATEWAY_GUILD_MEMBERS: 1 << 14,
  GATEWAY_GUILD_MEMBERS_LIMITED: 1 << 15,
  GATEWAY_MESSAGE_CONTENT: 1 << 18,
  GATEWAY_MESSAGE_CONTENT_LIMITED: 1 << 19,
};

const TYPE_NAMES = {
  [ChannelType.GuildText]: 'text',
  [ChannelType.GuildVoice]: 'voice',
  [ChannelType.GuildCategory]: 'category',
  [ChannelType.GuildAnnouncement]: 'announcement',
  [ChannelType.GuildStageVoice]: 'stage',
  [ChannelType.GuildForum]: 'forum',
  [ChannelType.GuildMedia]: 'media',
};

/** Names of the permission flags set in a bitfield string. */
function permissionNames(bits) {
  const value = BigInt(bits ?? 0);
  return Object.entries(PermissionFlagsBits)
    .filter(([, flag]) => (value & flag) === flag)
    .map(([name]) => name);
}

/** Effective guild-level permissions for a member from their roles. */
function memberPermissions(guild, roles, memberRoleIds) {
  if (guild.owner_id && memberRoleIds.owner) return PermissionFlagsBits.Administrator;
  let bits = BigInt(roles.find((role) => role.id === guild.id)?.permissions ?? 0);
  for (const id of memberRoleIds) {
    const role = roles.find((candidate) => candidate.id === id);
    if (role) bits |= BigInt(role.permissions);
  }
  return bits;
}

/** Snowflake → creation Date. */
const snowflakeDate = (id) => (id ? new Date(Number((BigInt(id) >> 22n) + 1420070400000n)) : null);

async function fetchAllMembers(rest, guildId) {
  const members = [];
  let after = '0';
  for (;;) {
    const page = await rest.get(Routes.guildMembers(guildId), { query: new URLSearchParams({ limit: '1000', after }) });
    members.push(...page);
    if (page.length < 1000) break;
    after = page[page.length - 1].user.id;
  }
  return members;
}

async function snapshot(rest, guildId) {
  const [app, me, guild, channels, roles] = await Promise.all([
    rest.get(Routes.currentApplication()),
    rest.get(Routes.user()),
    rest.get(Routes.guild(guildId), { query: new URLSearchParams({ with_counts: 'true' }) }),
    rest.get(Routes.guildChannels(guildId)),
    rest.get(Routes.guildRoles(guildId)),
  ]);

  const intents = Object.entries(APP_FLAGS)
    .filter(([, flag]) => (app.flags & flag) === flag)
    .map(([name]) => name);

  let members = null;
  let membersError = null;
  try {
    members = await fetchAllMembers(rest, guildId);
  } catch (error) {
    membersError = error.message;
  }

  let automod = null;
  try {
    automod = await rest.get(Routes.guildAutoModerationRules(guildId));
  } catch (error) {
    automod = { error: error.message };
  }

  const botMember = members?.find((member) => member.user.id === me.id)
    ?? await rest.get(Routes.guildMember(guildId, me.id)).catch(() => null);
  const botRoleIds = botMember?.roles ?? [];
  const botPermissions = memberPermissions(guild, roles, botRoleIds);
  const botTopRole = roles
    .filter((role) => botRoleIds.includes(role.id))
    .sort((a, b) => b.position - a.position)[0] ?? null;

  const roleCounts = new Map();
  for (const member of members ?? []) {
    for (const id of member.roles) roleCounts.set(id, (roleCounts.get(id) ?? 0) + 1);
  }

  return {
    takenAt: new Date().toISOString(),
    application: { id: app.id, name: app.name, intents },
    bot: {
      id: me.id,
      username: me.username,
      topRole: botTopRole ? { id: botTopRole.id, name: botTopRole.name, position: botTopRole.position } : null,
      permissions: permissionNames(botPermissions),
    },
    guild: {
      id: guild.id,
      name: guild.name,
      ownerId: guild.owner_id,
      features: guild.features,
      premiumTier: guild.premium_tier,
      boosts: guild.premium_subscription_count,
      memberCount: guild.approximate_member_count,
      verificationLevel: guild.verification_level,
      rulesChannelId: guild.rules_channel_id,
      systemChannelId: guild.system_channel_id,
      publicUpdatesChannelId: guild.public_updates_channel_id,
      icon: guild.icon,
      banner: guild.banner,
    },
    roles: roles
      .sort((a, b) => b.position - a.position)
      .map((role) => ({
        id: role.id,
        name: role.name,
        position: role.position,
        color: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : null,
        hoist: role.hoist,
        mentionable: role.mentionable,
        managed: role.managed,
        members: role.id === guild.id ? (members?.length ?? null) : (roleCounts.get(role.id) ?? 0),
        permissions: permissionNames(role.permissions),
      })),
    channels: channels
      .sort((a, b) => (a.position - b.position) || (a.id < b.id ? -1 : 1))
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        type: TYPE_NAMES[channel.type] ?? String(channel.type),
        parentId: channel.parent_id ?? null,
        position: channel.position,
        topic: channel.topic ?? null,
        nsfw: channel.nsfw ?? false,
        slowmode: channel.rate_limit_per_user ?? 0,
        lastActivity: snowflakeDate(channel.last_message_id)?.toISOString() ?? null,
        overwrites: (channel.permission_overwrites ?? []).map((overwrite) => ({
          id: overwrite.id,
          type: overwrite.type === 0 ? 'role' : 'member',
          allow: permissionNames(overwrite.allow),
          deny: permissionNames(overwrite.deny),
        })),
      })),
    members: members
      ? {
        total: members.length,
        humans: members.filter((member) => !member.user.bot).length,
        bots: members.filter((member) => member.user.bot).map((member) => ({ id: member.user.id, name: member.user.username })),
      }
      : { error: membersError },
    automod,
  };
}

module.exports = { snapshot, permissionNames, snowflakeDate, TYPE_NAMES };
