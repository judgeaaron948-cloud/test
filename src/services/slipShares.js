'use strict';

/**
 * Slip pages on our own domain. Every slip the bot answers with is saved
 * under a short code, so its buttons point at our address instead of the
 * slip service's:
 *
 *   /s/<code>          the slip, every book with its line and price (src/web/slipPage.js)
 *   /s/<code>/<book>   on to that book, through the slip service's own link,
 *                      which carries the partner attribution unchanged
 *
 * Kept in Postgres (slip_shares) so the links in old messages survive a
 * restart. A slip lasts seven days, by when its games are over; the page then
 * says so for another week before the row is deleted.
 *
 * The pages are served by the dashboard's web server, so links only point at
 * them while it runs (it calls serveFrom() when it starts). Without it, the
 * buttons use the slip service's links directly. SLIP_LINK_URL can name
 * another domain pointed at the same server, such as https://go.betbuddies.xyz.
 */

const crypto = require('node:crypto');
const db = require('../lib/db');
const logger = require('../lib/logger').child('slips');

const TTL_MS = 7 * 24 * 3_600_000;
const SWEEP_EVERY_MS = 3_600_000;
const CODE_LENGTH = 8;
// No 0/O, 1/l/I: a code read off the ticket image can be typed back.
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

const isCode = (value) => typeof value === 'string' && CODE.test(value);

/** A random code, drawn without modulo bias. */
function newCode() {
  let out = '';
  while (out.length < CODE_LENGTH) {
    for (const byte of crypto.randomBytes(CODE_LENGTH * 2)) {
      if (byte < 256 - (256 % ALPHABET.length)) out += ALPHABET[byte % ALPHABET.length];
      if (out.length === CODE_LENGTH) break;
    }
  }
  return out;
}

// ── Where the pages are ─────────────────────────────────────────────────────

let serving = null;

/** Called by the web server once it is listening, with its public address. */
function serveFrom(base) {
  serving = base ? String(base).replace(/\/+$/, '') : null;
}

/** The address links should use, or null while nothing serves the pages. */
function linkBase() {
  if (!serving) return null;
  const custom = process.env.SLIP_LINK_URL?.trim().replace(/\/+$/, '');
  return custom && /^https:\/\//i.test(custom) ? custom : serving;
}

/** The two kinds of link for one slip, as lib/slipLinks expects them. */
function linksFor(code, base = linkBase()) {
  if (!code || !base) return null;
  return {
    page: (book = null) => `${base}/s/${code}${book ? `?book=${encodeURIComponent(book)}` : ''}`,
    book: (entry) => `${base}/s/${code}/${encodeURIComponent(entry.key)}`,
  };
}

// ── The store ───────────────────────────────────────────────────────────────

/**
 * Slip storage over a query function, so tests can run it without Postgres.
 *
 * @param {object} [options]
 * @param {Function} [options.query]  db.query by default
 * @param {Function} [options.now]
 */
function createStore({ query = (...args) => db.query(...args), now = Date.now } = {}) {
  let lastSweep = 0;

  function sweep() {
    lastSweep = now();
    return query("DELETE FROM slip_shares WHERE expires_at < now() - interval '7 days'")
      .then(({ rowCount }) => { if (rowCount) logger.debug(`Swept ${rowCount} old slip pages`); })
      .catch((error) => logger.debug('Slip page sweep failed:', error.message));
  }

  /**
   * Save one matched slip and return its code.
   *
   * @param {object} result  services/slips normalize() output
   * @param {object} options guildId, lines (the numbers in the pick, to tell books that kept its line)
   */
  async function create(result, { guildId = null, lines = [] } = {}) {
    if (now() - lastSweep > SWEEP_EVERY_MS) sweep();
    const expiresAt = new Date(now() + TTL_MS);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = newCode();
      const { rows } = await query(
        `INSERT INTO slip_shares (code, guild_id, result, lines, expires_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
         ON CONFLICT (code) DO NOTHING
         RETURNING code`,
        [code, guildId, JSON.stringify(result), JSON.stringify([...lines]), expiresAt],
      );
      if (rows[0]) return rows[0].code;
    }
    throw new Error('Could not find a free slip code');
  }

  /** A saved slip, or null. `expired` is true once it is past its seven days. */
  async function find(code) {
    if (!isCode(code)) return null;
    const { rows } = await query(
      'SELECT code, guild_id, result, lines, clicks, created_at, expires_at FROM slip_shares WHERE code = $1',
      [code],
    );
    const row = rows[0];
    if (!row) return null;
    const expiresAt = new Date(row.expires_at);
    return {
      code: row.code,
      guildId: row.guild_id,
      result: row.result,
      lines: Array.isArray(row.lines) ? row.lines : [],
      clicks: row.clicks ?? 0,
      createdAt: new Date(row.created_at),
      expiresAt,
      expired: expiresAt.getTime() <= now(),
    };
  }

  /** Count a tap through to a book. Never fails the redirect. */
  function click(code) {
    if (!isCode(code)) return Promise.resolve();
    return query('UPDATE slip_shares SET clicks = clicks + 1 WHERE code = $1', [code])
      .then(() => {}, (error) => logger.debug('Slip click not counted:', error.message));
  }

  return { create, find, click, sweep };
}

const store = createStore();

module.exports = {
  ...store,
  createStore,
  serveFrom,
  linkBase,
  linksFor,
  isCode,
  newCode,
  TTL_MS,
};
