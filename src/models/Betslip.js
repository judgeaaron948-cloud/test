'use strict';

/**
 * Betslips: one row per posted pick. This table is the source of truth for
 * every statistic the bot reports.
 */

const db = require('../lib/db');
const live = require('../lib/live');
const { STATUS } = require('../config/constants');
const { defineTable } = require('./table');

const STATUSES = new Set(Object.values(STATUS));

/** Betslip IDs are positive bigints, passed around as strings. */
const isValidId = (value) => typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value);

// JSON storage turns history timestamps into strings; hand back Dates.
const withDates = (entries) => (entries ?? []).map((entry) => (entry?.at ? { ...entry, at: new Date(entry.at) } : entry));

const table = defineTable({
  name: 'betslips',
  key: ['id'],
  columns: {
    id: { readOnly: true },
    guildId: {},
    capperId: {},
    capperName: {},

    // Discord message the pick was posted as, so grade buttons can find it.
    // Holds a `pending-<interaction>` placeholder until the message is sent.
    messageId: {},
    channelId: {},

    platform: {},
    sport: {},
    betType: {},
    confidence: {},

    title: {},
    description: {},

    units: {},
    americanOdds: {},
    decimalOdds: {},

    betslipLink: {},

    // Discord CDN links expire, so the slip image is re-uploaded onto the
    // posted message and referenced as `attachment://<imageName>`.
    imageUrl: {},
    imageName: {},

    status: {},

    // Net unit result, written at grade time so historical bets keep their
    // figure even if odds handling ever changes.
    netUnits: {},

    gradedBy: {},
    gradedAt: {},

    // Set when a "this is still pending" reminder goes out, so the scheduler
    // nudges once per slip rather than on every sweep.
    reminderSentAt: {},

    // Audit trail of every grade and regrade: { from, to, by, at }.
    gradeHistory: { type: 'json', parse: withDates },

    // Audit trail of edits made before the slip was settled: { by, at, changes }.
    editedAt: {},
    editHistory: { type: 'json', parse: withDates },

    // Legs of a multi-leg pick: { description, americanOdds, decimalOdds }.
    legs: { type: 'json' },

    // Members who tailed or faded the pick. Changed only through takeSide()
    // and leaveSide(), which update them in a single statement.
    tailedBy: { type: 'array' },
    fadedBy: { type: 'array' },

    createdAt: { readOnly: true },
    updatedAt: { readOnly: true },
  },
});

/** Filters beyond plain equality. */
const FILTERS = {
  // An unusable ID matches nothing instead of raising a Postgres error.
  id: (value, bind) => (isValidId(value) ? `id = ${bind(value)}` : 'false'),
  status: (value, bind) => (Array.isArray(value) ? `status = ANY(${bind(value)}::text[])` : `status = ${bind(value)}`),
  createdFrom: (value, bind) => `created_at >= ${bind(value)}`,
  createdTo: (value, bind) => `created_at <= ${bind(value)}`,
  // Slips whose Discord message actually went out.
  posted: (value) => (value ? "message_id NOT LIKE 'pending-%'" : "message_id LIKE 'pending-%'"),
  reminded: (value) => (value ? 'reminder_sent_at IS NOT NULL' : 'reminder_sent_at IS NULL'),
};

const ORDER = {
  asc: 'ORDER BY created_at ASC, id ASC',
  desc: 'ORDER BY created_at DESC, id DESC',
};

function checkStatus(status) {
  if (status !== undefined && !STATUSES.has(status)) {
    throw new Error(`Invalid betslip status "${status}"`);
  }
}

/**
 * SELECT for a filter.
 *
 * Filter keys: any field for equality, plus `id`, `status` (a value or a
 * list), `createdFrom` / `createdTo` (inclusive), `posted`, and `reminded`.
 */
function buildFind(filter = {}, { order = 'asc', limit = null } = {}) {
  if (!ORDER[order]) throw new Error(`Unknown betslip order "${order}"`);

  const values = [];
  const parts = ['SELECT * FROM betslips', table.where(filter, values, FILTERS), ORDER[order]];
  if (limit !== null && limit !== undefined) parts.push(`LIMIT ${table.bind(values, limit)}`);

  return { text: parts.filter(Boolean).join(' '), values };
}

async function find(filter, options) {
  const { rows } = await db.query(buildFind(filter, options));
  return rows.map((row) => table.fromRow(row));
}

async function findOne(filter, { order = 'asc' } = {}) {
  const [bet] = await find(filter, { order, limit: 1 });
  return bet ?? null;
}

async function count(filter = {}) {
  const values = [];
  const { rows } = await db.query(
    `SELECT count(*)::int AS count FROM betslips ${table.where(filter, values, FILTERS)}`,
    values,
  );
  return rows[0].count;
}

async function create(data) {
  checkStatus(data.status);
  const bet = await table.create(data);
  live.publish(data.guildId, 'picks', { betId: bet?.id });
  return bet;
}

/** Write the fields changed on a loaded slip. */
async function save(bet) {
  checkStatus(bet.status);
  const saved = await table.save(bet);
  live.publish(bet.guildId, 'picks', { betId: bet.id });
  return saved;
}

async function deleteById(id) {
  if (!isValidId(id)) return false;
  const { rows } = await db.query('DELETE FROM betslips WHERE id = $1 RETURNING guild_id', [id]);
  if (rows[0]) live.publish(rows[0].guild_id, 'picks', { betId: String(id) });
  return rows.length > 0;
}

/** Delete every slip matching a filter and return how many went. */
async function deleteMany(filter) {
  const values = [];
  const clause = table.where(filter, values, FILTERS);
  if (!clause) throw new Error('Refusing to delete every betslip: pass a filter');

  const { rowCount } = await db.query(`DELETE FROM betslips ${clause}`, values);
  if (rowCount) live.publish(filter.guildId, 'picks');
  return rowCount;
}

/** Record that a pending-pick reminder went out for these slips. */
async function markReminded(ids) {
  const valid = ids.map(String).filter(isValidId);
  if (!valid.length) return 0;

  const { rowCount } = await db.query(
    'UPDATE betslips SET reminder_sent_at = now(), updated_at = now() WHERE id = ANY($1::bigint[])',
    [valid],
  );
  return rowCount;
}

const SIDES = { tail: 'tailed_by', fade: 'faded_by' };

/**
 * Put a member on one side of a pick and take them off the other, in one
 * statement so simultaneous clicks cannot overwrite each other.
 *
 * @returns {Promise<object|null>} the updated slip, or null if it is gone
 */
async function takeSide(id, userId, side) {
  const target = SIDES[side];
  if (!target) throw new Error(`Unknown side "${side}"`);
  const opposite = SIDES[side === 'tail' ? 'fade' : 'tail'];
  if (!isValidId(id)) return null;

  const { rows } = await db.query(
    `UPDATE betslips
        SET ${target} = CASE WHEN $2::text = ANY(${target}) THEN ${target} ELSE array_append(${target}, $2::text) END,
            ${opposite} = array_remove(${opposite}, $2::text),
            updated_at = now()
      WHERE id = $1
  RETURNING *`,
    [id, userId],
  );
  if (rows[0]) live.publish(rows[0].guild_id, 'picks', { betId: String(id) });
  return table.fromRow(rows[0]);
}

/** Take a member off one side of a pick. */
async function leaveSide(id, userId, side) {
  const target = SIDES[side];
  if (!target) throw new Error(`Unknown side "${side}"`);
  if (!isValidId(id)) return null;

  const { rows } = await db.query(
    `UPDATE betslips SET ${target} = array_remove(${target}, $2::text), updated_at = now() WHERE id = $1 RETURNING *`,
    [id, userId],
  );
  if (rows[0]) live.publish(rows[0].guild_id, 'picks', { betId: String(id) });
  return table.fromRow(rows[0]);
}

module.exports = {
  isValidId,
  buildFind,
  find,
  findOne,
  count,
  create,
  save,
  deleteById,
  deleteMany,
  markReminded,
  takeSide,
  leaveSide,
};
