'use strict';

/**
 * Registered cappers, one row per member per server.
 *
 * The numeric columns are a cache rebuilt by `stats.syncCapperCache()` from
 * the betslips table. Never increment them directly: a dropped increment would
 * silently desync the leaderboard from the bet history.
 */

const db = require('../lib/db');
const live = require('../lib/live');
const { defineTable } = require('./table');

const table = defineTable({
  name: 'cappers',
  key: ['guildId', 'userId'],
  columns: {
    guildId: { readOnly: true },
    userId: { readOnly: true },
    username: {},
    displayName: {},

    bio: {},
    tier: {},
    active: {},

    addedBy: {},

    // The link of their public record page (/c/<publicSlug>), or null while
    // it is off. Turning it off and on again makes a new link.
    publicSlug: {},

    // ── Cached stats (derived) ──────────────────────────────────────────
    wins: {},
    losses: {},
    pushes: {},
    totalBets: {},
    pendingBets: {},
    unitsRisked: {},
    profit: {},
    roi: {},
    winRate: {},
    currentStreakType: {},
    currentStreakCount: {},
    longestWinStreak: {},
    lastGradedAt: {},

    createdAt: { readOnly: true },
    updatedAt: { readOnly: true },
  },
});

// Leaderboard reads sort by profit; everything else keeps registration order.
const ORDER = {
  created: 'ORDER BY created_at ASC',
  profit: 'ORDER BY profit DESC, created_at ASC',
};

/** Filter keys: any field, compared for equality (e.g. guildId, userId, active). */
async function find(filter = {}, { order = 'created' } = {}) {
  if (!ORDER[order]) throw new Error(`Unknown capper order "${order}"`);

  const values = [];
  const { rows } = await db.query(`SELECT * FROM cappers ${table.where(filter, values)} ${ORDER[order]}`, values);
  return rows.map((row) => table.fromRow(row));
}

async function findOne(filter) {
  const values = [];
  const { rows } = await db.query(`SELECT * FROM cappers ${table.where(filter, values)} LIMIT 1`, values);
  return table.fromRow(rows[0]);
}

async function count(filter = {}) {
  const values = [];
  const { rows } = await db.query(`SELECT count(*)::int AS count FROM cappers ${table.where(filter, values)}`, values);
  return rows[0].count;
}

async function create(data) {
  const capper = await table.create(data);
  live.publish(data.guildId, 'cappers');
  return capper;
}

/** Write the fields changed on a loaded capper. */
async function save(capper) {
  const saved = await table.save(capper);
  live.publish(capper.guildId, 'cappers');
  return saved;
}

/** Overwrite fields on one capper. A no-op when they are not registered. */
async function update({ guildId, userId }, patch) {
  const values = [];
  const sets = table.assignments(patch, values);
  if (!sets.length) return findOne({ guildId, userId });

  const guild = table.bind(values, guildId);
  const user = table.bind(values, userId);
  const { rows } = await db.query(
    `UPDATE cappers SET ${sets.join(', ')}, updated_at = now() WHERE guild_id = ${guild} AND user_id = ${user} RETURNING *`,
    values,
  );
  if (rows[0]) live.publish(guildId, 'cappers');
  return table.fromRow(rows[0]);
}

async function deleteOne({ guildId, userId }) {
  const { rowCount } = await db.query('DELETE FROM cappers WHERE guild_id = $1 AND user_id = $2', [guildId, userId]);
  if (rowCount) live.publish(guildId, 'cappers');
  return rowCount > 0;
}

module.exports = { find, findOne, count, create, save, update, deleteOne };
