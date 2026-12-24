'use strict';

/**
 * Central server-management config, one row per guild.
 *
 * Nothing in the bot hard-codes a channel or role ID. Every part of the server
 * layout has a key (`welcome`, `free_picks`, `vip`, `staff` …) and this maps
 * keys to IDs. The layout tool fills it in; admins can change any entry with
 * /server set-channel and /server set-role.
 */

const db = require('../lib/db');

const CACHE_TTL_MS = 30_000;
const cache = new Map();

const EMPTY = Object.freeze({ channels: {}, roles: {}, panels: {}, options: {} });

function fromRow(row) {
  if (!row) return { ...EMPTY };
  return { channels: row.channels, roles: row.roles, panels: row.panels, options: row.options, ticketSeq: row.ticket_seq };
}

async function getConfig(guildId, { fresh = false } = {}) {
  if (!guildId) return { ...EMPTY };
  const hit = cache.get(guildId);
  if (!fresh && hit && hit.expiresAt > Date.now()) return hit.value;

  const { rows } = await db.query('SELECT * FROM server_config WHERE guild_id = $1', [guildId]);
  const value = fromRow(rows[0]);
  cache.set(guildId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

const FIELDS = new Set(['channels', 'roles', 'panels', 'options']);

/**
 * Merge entries into one section (`channels`, `roles`, `panels`, `options`).
 * A null value removes the key.
 */
async function merge(guildId, field, entries) {
  if (!FIELDS.has(field)) throw new Error(`Unknown config section "${field}"`);
  const set = Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== null && value !== undefined));
  const remove = Object.keys(entries).filter((key) => entries[key] === null);

  const { rows } = await db.query(
    `INSERT INTO server_config (guild_id, ${field}) VALUES ($1, $2::jsonb)
     ON CONFLICT (guild_id) DO UPDATE
       SET ${field} = (server_config.${field} || $2::jsonb) - $3::text[], updated_at = now()
     RETURNING *`,
    [guildId, JSON.stringify(set), remove],
  );
  const value = fromRow(rows[0]);
  cache.set(guildId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

/** Next ticket number for a guild; atomic, so numbers never repeat. */
async function nextTicketNumber(guildId) {
  const { rows } = await db.query(
    `INSERT INTO server_config (guild_id, ticket_seq) VALUES ($1, 1)
     ON CONFLICT (guild_id) DO UPDATE SET ticket_seq = server_config.ticket_seq + 1, updated_at = now()
     RETURNING ticket_seq`,
    [guildId],
  );
  return rows[0].ticket_seq;
}

const invalidate = (guildId) => cache.delete(guildId);

/** Role IDs that count as staff: the configured staff roles. */
const staffRoleIds = (config) => [].concat(config.roles.staff ?? []).filter(Boolean);

/** Whether a guild member is staff: a staff role, Manage Server, or Administrator. */
function isStaff(member, config) {
  if (!member) return false;
  if (member.permissions?.has?.('Administrator') || member.permissions?.has?.('ManageGuild')) return true;
  const roles = member.roles?.cache ?? new Map();
  return staffRoleIds(config).some((id) => roles.has(id));
}

module.exports = { getConfig, merge, nextTicketNumber, invalidate, staffRoleIds, isStaff };
