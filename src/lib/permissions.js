'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { Capper, Settings } = require('../models');

/** User IDs from OWNER_IDS bypass every check. */
const OWNER_IDS = new Set(
  (process.env.OWNER_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean),
);

const isOwner = (userId) => OWNER_IDS.has(userId);

/** Guild administrators and owners manage the bot. */
function isAdmin(interaction) {
  if (isOwner(interaction.user.id)) return true;
  if (!interaction.inGuild()) return false;
  if (interaction.guild?.ownerId === interaction.user.id) return true;
  return interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
}

/**
 * A capper is anyone registered in the database, or anyone holding the
 * configured capper role. Admins always qualify.
 */
async function resolveCapper(interaction, { settings = null } = {}) {
  const guildId = interaction.guildId;
  const userId = interaction.user.id;

  const capper = await Capper.findOne({ guildId, userId });
  if (capper?.active) return { capper, allowed: true, reason: 'registered' };

  const config = settings ?? (await Settings.findOne({ guildId }));
  if (config?.capperRoleId && interaction.member?.roles?.cache?.has(config.capperRoleId)) {
    return { capper, allowed: true, reason: 'role' };
  }

  if (isAdmin(interaction)) return { capper, allowed: true, reason: 'admin' };

  return { capper, allowed: false, reason: capper ? 'inactive' : 'unregistered' };
}

/**
 * Permissions the invite link asks for. Create Public Threads is what lets the
 * auto-thread toggle open a discussion thread under each pick.
 */
const INVITE_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.UseApplicationCommands,
].reduce((all, flag) => all | flag, 0n);

/** The OAuth2 link that adds the bot to a server. */
function inviteUrl(clientId) {
  return `https://discord.com/oauth2/authorize?client_id=${clientId}`
    + `&permissions=${INVITE_PERMISSIONS}&scope=bot%20applications.commands`;
}

/** Channel permissions the bot needs before posting a pick. */
const REQUIRED_CHANNEL_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
];

/**
 * Check the bot can actually post in a channel.
 * Returns the names of any missing permissions.
 */
function missingChannelPermissions(channel, guild) {
  if (!channel || !guild?.members?.me) return ['ViewChannel'];
  const perms = channel.permissionsFor(guild.members.me);
  if (!perms) return ['ViewChannel'];

  const names = {
    [PermissionFlagsBits.ViewChannel]: 'View Channel',
    [PermissionFlagsBits.SendMessages]: 'Send Messages',
    [PermissionFlagsBits.EmbedLinks]: 'Embed Links',
  };

  return REQUIRED_CHANNEL_PERMISSIONS.filter((flag) => !perms.has(flag)).map((flag) => names[flag]);
}

module.exports = {
  OWNER_IDS,
  isOwner,
  isAdmin,
  resolveCapper,
  missingChannelPermissions,
  REQUIRED_CHANNEL_PERMISSIONS,
  INVITE_PERMISSIONS,
  inviteUrl,
};
