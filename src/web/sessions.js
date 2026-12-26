'use strict';

/**
 * Dashboard logins.
 *
 * The browser keeps a random 256-bit token in an HttpOnly cookie. The
 * database stores only an HMAC of it, keyed with SESSION_SECRET, so a copy of
 * the sessions table cannot be used to log in. Each session also carries a
 * CSRF token that every change must echo back in a header.
 */

const crypto = require('node:crypto');
const db = require('../lib/db');
const logger = require('../lib/logger').child('dashboard');

const SESSION_DAYS = 14;
const CACHE_MS = 30_000;

let secret = process.env.SESSION_SECRET;
if (!secret || secret.length < 16) {
  secret = crypto.randomBytes(32).toString('hex');
  if (process.env.DISCORD_CLIENT_SECRET) {
    logger.warn('SESSION_SECRET is missing or shorter than 16 characters: dashboard logins will end at every restart.');
  }
}

const keyed = (token) => crypto.createHmac('sha256', secret).update(String(token)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** `value.signature`, for small values the browser holds, such as the login state. */
const sign = (value) => `${value}.${crypto.createHmac('sha256', secret).update(String(value)).digest('base64url')}`;

/** The value inside a signed string, or null when it was tampered with. */
function unsign(signed) {
  const text = String(signed ?? '');
  const index = text.lastIndexOf('.');
  if (index < 1) return null;
  const value = text.slice(0, index);
  return safeEqual(sign(value), text) ? value : null;
}

const cache = new Map(); // keyed token → { session, expires }

function fromRow(row) {
  return {
    key: row.id,
    userId: row.user_id,
    username: row.username,
    avatar: row.avatar,
    guilds: Array.isArray(row.guilds) ? row.guilds : [],
    csrf: row.csrf,
    createdAt: row.created_at,
    expiresAt: new Date(row.expires_at),
  };
}

/** Start a session. Returns the token for the cookie and when it expires. */
async function create({ user, guilds }) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.query(
    `INSERT INTO dashboard_sessions (id, user_id, username, avatar, guilds, csrf, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [keyed(token), user.id, user.username, user.avatar ?? null, JSON.stringify(guilds ?? []), randomToken(), expiresAt],
  );
  return { token, expiresAt };
}

/** The session behind a cookie token, or null. */
async function find(token) {
  if (!token || typeof token !== 'string' || token.length > 128) return null;
  const key = keyed(token);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.session.expiresAt > new Date() ? hit.session : null;

  const { rows } = await db.query('SELECT * FROM dashboard_sessions WHERE id = $1 AND expires_at > now()', [key]);
  const session = rows[0] ? fromRow(rows[0]) : null;
  if (session) cache.set(key, { session, expires: Date.now() + CACHE_MS });
  else cache.delete(key);
  return session;
}

/** Log out: the session stops working everywhere straight away. */
async function destroy(token) {
  if (!token) return;
  const key = keyed(token);
  cache.delete(key);
  await db.query('DELETE FROM dashboard_sessions WHERE id = $1', [key]);
}

/** Drop expired sessions. */
async function sweep() {
  const { rowCount } = await db.query('DELETE FROM dashboard_sessions WHERE expires_at <= now()');
  for (const [key, entry] of cache) if (entry.session.expiresAt <= new Date()) cache.delete(key);
  return rowCount;
}

const checkCsrf = (session, header) => Boolean(session?.csrf && header && safeEqual(session.csrf, header));

module.exports = { SESSION_DAYS, create, find, destroy, sweep, sign, unsign, checkCsrf, randomToken, safeEqual };
