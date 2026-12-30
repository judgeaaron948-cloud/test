'use strict';

/**
 * top.gg votes: a vote in the last 24 hours unlocks posting picks and adding
 * cappers, in Discord and on the dashboard.
 *
 *   recordVote()   save one vote, once (webhook retries are ignored)
 *   check()        may this member do it? Owners and exempt servers always may
 *   verify()       is this webhook request really from top.gg?
 *   parseWebhook() the vote inside a v1 or legacy v0 payload
 *
 * Off unless TOPGG_TOKEN or TOPGG_WEBHOOK_SECRET is set, and off with
 * VOTE_LOCK=off. When top.gg cannot be reached, members are let through: an
 * outage there must never stop picks being posted.
 */

const crypto = require('node:crypto');
const db = require('./db');
const { isOwner } = require('./permissions');
const logger = require('./logger').child('votes');

const WINDOW_MS = 24 * 3_600_000;
const VOTE_MS = 12 * 3_600_000;
const API = 'https://top.gg/api/v1';
const API_TIMEOUT_MS = 1500;
const MAX_SKEW_S = 300;
const KEEP_DAYS = 90;
const SNOWFLAKE = /^\d{15,25}$/;

let fetcher = (...args) => globalThis.fetch(...args);
/** Replace the HTTP client, for tests. `null` restores the real one. */
const setFetch = (fn) => { fetcher = fn ?? ((...args) => globalThis.fetch(...args)); };

const enabled = () => process.env.VOTE_LOCK !== 'off' && Boolean(process.env.TOPGG_TOKEN || process.env.TOPGG_WEBHOOK_SECRET);
const exemptGuilds = () => new Set(String(process.env.VOTE_EXEMPT_GUILDS ?? '').split(',').map((id) => id.trim()).filter(Boolean));
const botId = (client) => client?.application?.id ?? client?.user?.id ?? '1384053971399737414';
const voteUrl = (client) => `https://top.gg/bot/${botId(client)}/vote`;

const cache = new Map(); // userId → { value, expires }
const POSITIVE_MS = 5 * 60_000;
const NEGATIVE_MS = 15_000;

let lastWarn = 0;
function warn(message) {
  if (Date.now() - lastWarn < 60_000) return;
  lastWarn = Date.now();
  logger.warn(message);
}

/** Save a vote. Returns true when it is new (not a retry of one already saved). */
async function recordVote({ id, userId, username = null, createdAt = new Date(), expiresAt = null, weight = 1, source = 'webhook' }) {
  const at = new Date(createdAt);
  const { rows } = await db.query(
    `INSERT INTO topgg_votes (id, user_id, username, weight, source, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [String(id), String(userId), username, Number(weight) || 1, source, at, expiresAt ? new Date(expiresAt) : new Date(at.getTime() + VOTE_MS)],
  );
  cache.delete(String(userId));
  return rows.length > 0;
}

async function lastVote(userId) {
  const { rows } = await db.query('SELECT created_at FROM topgg_votes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [String(userId)]);
  return rows[0] ? new Date(rows[0].created_at) : null;
}

const voted = (at, reason = 'voted') => ({ allowed: true, reason, votedAt: at, until: new Date(at.getTime() + WINDOW_MS) });

/** Ask top.gg directly, for a vote the webhook missed. top.gg only reports votes from the last 12 hours. */
async function askTopgg(userId) {
  const token = process.env.TOPGG_TOKEN;
  if (!token) return { allowed: false, reason: 'not-voted' };
  let res;
  try {
    res = await fetcher(`${API}/projects/@me/votes/${encodeURIComponent(userId)}?source=discord`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (error) {
    warn(`top.gg vote check failed, letting members through: ${error.message}`);
    return { allowed: true, reason: 'unreachable', transient: true };
  }
  if (res.status === 404) return { allowed: false, reason: 'not-voted' };
  if (!res.ok) {
    warn(`top.gg answered ${res.status} to a vote check, letting members through`);
    return { allowed: true, reason: 'unreachable', transient: true };
  }
  const body = await res.json().catch(() => ({}));
  const at = body?.created_at ? new Date(body.created_at) : new Date();
  await recordVote({ id: `api-${userId}-${at.getTime()}`, userId, createdAt: at, expiresAt: body?.expires_at, weight: body?.weight, source: 'api' })
    .catch(() => {});
  return voted(at);
}

/**
 * May this member post picks or add cappers here?
 * @returns {Promise<{allowed: boolean, reason: string, votedAt?: Date, until?: Date}>}
 */
async function check(userId, { guildId = null } = {}) {
  if (!enabled()) return { allowed: true, reason: 'off' };
  if (isOwner(userId)) return { allowed: true, reason: 'owner' };
  if (guildId && exemptGuilds().has(String(guildId))) return { allowed: true, reason: 'exempt' };
  if (!SNOWFLAKE.test(String(userId))) return { allowed: false, reason: 'not-voted' };

  const hit = cache.get(String(userId));
  if (hit && hit.expires > Date.now()) return hit.value;

  let value;
  try {
    const at = await lastVote(userId);
    value = at && Date.now() - at.getTime() < WINDOW_MS ? voted(at) : await askTopgg(String(userId));
  } catch (error) {
    warn(`Vote check failed, letting members through: ${error.message}`);
    return { allowed: true, reason: 'error' };
  }
  if (!value.transient) cache.set(String(userId), { value, expires: Date.now() + (value.allowed ? POSITIVE_MS : NEGATIVE_MS) });
  return value;
}

/** Vote counts for the log card. */
async function counts(userId) {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS today,
            count(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS month,
            count(*) FILTER (WHERE created_at >= date_trunc('month', now()) AND user_id = $1)::int AS mine
       FROM topgg_votes`,
    [String(userId)],
  );
  return rows[0];
}

/** Drop votes older than KEEP_DAYS. */
async function sweep() {
  const { rowCount } = await db.query(`DELETE FROM topgg_votes WHERE created_at < now() - interval '${KEEP_DAYS} days'`);
  return rowCount;
}

const clearCache = () => cache.clear();

// ── Webhooks ──────────────────────────────────────────────────────────────

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Is this request from top.gg? v1 signs `<timestamp>.<raw body>` with the
 * whs_ secret (x-topgg-signature: t=…,v1=…); legacy v0 sends the secret in
 * Authorization. Both use TOPGG_WEBHOOK_SECRET.
 */
function verify(raw, headers = {}, { now = Date.now() } = {}) {
  const secret = process.env.TOPGG_WEBHOOK_SECRET;
  if (!secret) return { ok: false, reason: 'not-configured' };
  const signature = headers['x-topgg-signature'];
  if (signature) {
    const parts = {};
    for (const piece of String(signature).split(',')) {
      const at = piece.indexOf('=');
      if (at > 0) parts[piece.slice(0, at).trim()] = piece.slice(at + 1).trim();
    }
    const timestamp = Number(parts.t);
    if (!Number.isFinite(timestamp) || !parts.v1) return { ok: false, reason: 'malformed' };
    if (Math.abs(now / 1000 - timestamp) > MAX_SKEW_S) return { ok: false, reason: 'stale' };
    const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex');
    return safeEqual(expected, parts.v1) ? { ok: true, version: 1 } : { ok: false, reason: 'bad-signature' };
  }
  if (headers.authorization) {
    return safeEqual(headers.authorization, secret) ? { ok: true, version: 0 } : { ok: false, reason: 'bad-secret' };
  }
  return { ok: false, reason: 'unsigned' };
}

/** The vote inside a webhook payload, or null for anything else. */
function parseWebhook(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.type === 'vote.create' || body.type === 'webhook.test') {
    const data = body.data ?? {};
    const userId = String(data.user?.platform_id ?? '');
    if (!SNOWFLAKE.test(userId)) return null;
    const createdAt = data.created_at ? new Date(data.created_at) : new Date();
    return {
      kind: body.type === 'webhook.test' ? 'test' : 'vote',
      id: String(data.id ?? `v1-${userId}-${createdAt.getTime()}`),
      userId,
      username: data.user?.name ?? null,
      avatarUrl: /^https:\/\//.test(data.user?.avatar_url ?? '') ? data.user.avatar_url : null,
      createdAt,
      expiresAt: data.expires_at ? new Date(data.expires_at) : null,
      weight: Number(data.weight) || 1,
      projectId: data.project?.platform_id ? String(data.project.platform_id) : null,
    };
  }
  if (body.type === 'upvote' || body.type === 'test') {
    const userId = String(body.user ?? '');
    if (!SNOWFLAKE.test(userId)) return null;
    const now = new Date();
    return {
      kind: body.type === 'test' ? 'test' : 'vote',
      // A retry within the same minute gets the same ID, so it is not counted twice.
      id: `v0-${userId}-${Math.floor(now.getTime() / 60_000)}`,
      userId,
      username: null,
      avatarUrl: null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + VOTE_MS),
      weight: body.isWeekend ? 2 : 1,
      projectId: body.bot ? String(body.bot) : null,
    };
  }
  return null;
}

// ── The lock ──────────────────────────────────────────────────────────────

const lockMessage = (action) => `Vote for BetBuddies on top.gg to ${action}. One vote unlocks it for 24 hours.`;

/** The card a member sees when they have not voted. Names them when `user` is given. */
function lockCard({ action, client, user = null }) {
  // Required lazily: v2 pulls in the emoji set, which this module does not need otherwise.
  const v2 = require('./v2');
  const { ButtonStyle } = require('discord.js');
  const { ButtonBuilder } = require('./ui');
  const { COLORS } = require('../config/constants');
  return v2.card(COLORS.warning)
    .text(`### 🔒 Vote to ${action}`,
      `${user ? `<@${user.id}> — ` : ''}BetBuddies is free, and voting for it on top.gg keeps it that way. One vote unlocks this for 24 hours, and it takes a few seconds.`,
      '-# Voted already? Give it a minute, then try again.')
    .row(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(voteUrl(client)).setLabel('Vote on top.gg').setEmoji('⭐'));
}

/**
 * Stop a slash command until the member has voted. Replies in the channel, so
 * everyone sees the nudge, and returns true when it stopped the command. The
 * member's name shows but is not pinged. Call it before deferring.
 */
async function gateInteraction(interaction, { action }) {
  const verdict = await check(interaction.user.id, { guildId: interaction.guildId });
  if (verdict.allowed) return false;
  await interaction.reply(lockCard({ action, client: interaction.client, user: interaction.user }).toMessage());
  return true;
}

module.exports = {
  WINDOW_MS, enabled, voteUrl, check, recordVote, lastVote, counts, sweep, clearCache, setFetch,
  verify, parseWebhook, lockMessage, lockCard, gateInteraction,
};
