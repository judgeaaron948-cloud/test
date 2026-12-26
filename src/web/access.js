'use strict';

/**
 * Who may do what on the dashboard, decided by the bot from Discord itself
 * rather than from anything the browser says.
 *
 *   admin   the server owner, or Administrator or Manage Server there:
 *           everything for that server
 *   capper  a registered, active capper, or anyone with the capper role:
 *           post picks, and grade their own
 *   null    anyone else: the server is not shown
 *
 * Answers are cached for 30 seconds per member, so a role change in Discord
 * reaches the dashboard within half a minute.
 */

const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { Capper } = require('../models');
const { getSettings } = require('../lib/settings');
const { isOwner } = require('../lib/permissions');

const CACHE_MS = 30_000;
const cache = new Map(); // guildId:userId → { value, expires }

const SNOWFLAKE = /^\d{15,25}$/;

/** Admin rights from a member's permissions in a server. */
const managesWith = (permissions, { owner = false } = {}) => owner
  || permissions.has(PermissionFlagsBits.Administrator)
  || permissions.has(PermissionFlagsBits.ManageGuild);

/** Admin rights from the bitfield Discord's OAuth server list reports. */
function managesFromOAuth(guild) {
  try {
    return managesWith(new PermissionsBitField(BigInt(guild.permissions || '0')), { owner: guild.owner });
  } catch {
    return Boolean(guild.owner);
  }
}

async function compute(client, guildId, userId) {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { role: null, reason: 'no-bot' };
  const member = guild.members.cache.get(userId) ?? await guild.members.fetch(userId).catch(() => null);
  if (!member) return { role: null, reason: 'not-member' };

  if (isOwner(userId) || managesWith(member.permissions, { owner: guild.ownerId === userId })) {
    return { role: 'admin', guild, member };
  }
  const [capper, settings] = await Promise.all([Capper.findOne({ guildId, userId }), getSettings(guildId)]);
  const viaRole = Boolean(settings?.capperRoleId && member.roles?.cache?.has(settings.capperRoleId));
  if (capper?.active || viaRole) return { role: 'capper', guild, member, capper };
  return { role: null, reason: capper ? 'inactive' : 'not-capper' };
}

/**
 * The member's role in a server.
 * @returns {Promise<{role: 'admin'|'capper'|null, guild?, member?, capper?, reason?}>}
 */
async function roleIn(client, guildId, userId, { fresh = false } = {}) {
  if (!SNOWFLAKE.test(String(guildId)) || !SNOWFLAKE.test(String(userId))) return { role: null, reason: 'invalid' };
  const key = `${guildId}:${userId}`;
  const hit = cache.get(key);
  if (!fresh && hit && hit.expires > Date.now()) return hit.value;
  const value = await compute(client, String(guildId), String(userId));
  cache.set(key, { value, expires: Date.now() + CACHE_MS });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return value;
}

/** Forget a cached answer, after a change that affects it. */
const forget = (guildId, userId) => cache.delete(`${guildId}:${userId}`);

/** A capper grades their own picks; an admin grades any. Only admins undo or delete. */
const can = {
  grade: (access, bet, userId) => access.role === 'admin' || (access.role === 'capper' && bet.capperId === userId),
  undo: (access) => access.role === 'admin',
  remove: (access) => access.role === 'admin',
};

module.exports = { roleIn, forget, can, managesFromOAuth, SNOWFLAKE };
