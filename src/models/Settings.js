'use strict';

/** Per-guild configuration. One row per server, created on the first write. */

const db = require('../lib/db');
const live = require('../lib/live');
const { defineTable } = require('./table');

const REMINDER_MODES = new Set(['dm', 'channel', 'off']);

const table = defineTable({
  name: 'guild_settings',
  key: ['guildId'],
  columns: {
    guildId: { readOnly: true },

    // Where new picks are posted. `logsChannelId` is the original field name
    // and is kept in step so older configurations keep working.
    playsChannelId: {},
    logsChannelId: {},

    // Optional second channel that receives graded results and recaps.
    resultsChannelId: {},

    // Role pinged when a new pick drops.
    pingRoleId: {},
    // Role that grants capper permissions without a capper row.
    capperRoleId: {},

    // Monetary value of one unit, used for optional dollar display.
    unitValue: {},
    currencySymbol: {},

    // Hex colour used for branded embeds.
    brandColor: {},

    // Minutes offset from UTC, so daily cutoffs match the server's audience.
    utcOffset: {},

    // Feature switches.
    allowTailing: {},
    requireImage: {},
    autoThread: {},

    // Hours a pick may sit pending before the capper is reminded. 0 disables.
    reminderHours: {},
    // Where reminders go: 'dm' to the capper, 'channel' in the results channel, or 'off'.
    reminderMode: {},

    // Whether cappers here may share a public record page. Off hides every one.
    publicProfiles: {},

    createdAt: { readOnly: true },
    updatedAt: { readOnly: true },
  },
});

function checkReminderMode(mode) {
  if (mode !== undefined && !REMINDER_MODES.has(mode)) {
    throw new Error(`Invalid reminder mode "${mode}"`);
  }
}

async function findOne({ guildId }) {
  const { rows } = await db.query('SELECT * FROM guild_settings WHERE guild_id = $1', [guildId]);
  return table.fromRow(rows[0]);
}

/** Apply a patch, creating the row with defaults on the first write. Returns the full row. */
async function upsert(guildId, patch = {}) {
  checkReminderMode(patch.reminderMode);

  const values = [guildId];
  const fields = Object.keys(patch)
    .filter((field) => patch[field] !== undefined)
    .map((field) => table.specFor(field));

  for (const spec of fields) {
    if (spec.readOnly) throw new Error(`guild_settings.${spec.field} cannot be changed`);
  }

  const columns = ['guild_id', ...fields.map((spec) => spec.column)];
  const placeholders = ['$1', ...fields.map((spec) => table.bind(values, patch[spec.field], spec))];
  const updates = [...fields.map((spec) => `${spec.column} = EXCLUDED.${spec.column}`), 'updated_at = now()'];

  const { rows } = await db.query(
    `INSERT INTO guild_settings (${columns.join(', ')}) VALUES (${placeholders.join(', ')})
     ON CONFLICT (guild_id) DO UPDATE SET ${updates.join(', ')}
     RETURNING *`,
    values,
  );
  live.publish(guildId, 'settings');
  return table.fromRow(rows[0]);
}

/** Every guild with grading reminders switched on. */
async function findWithReminders() {
  const { rows } = await db.query("SELECT * FROM guild_settings WHERE reminder_hours > 0 AND reminder_mode <> 'off'");
  return rows.map((row) => table.fromRow(row));
}

module.exports = { findOne, upsert, findWithReminders };
