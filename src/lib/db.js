'use strict';

const { Pool } = require('pg');
const logger = require('./logger').child('db');
const { applySchema } = require('../models/schema');

let pool = null;
let health = { label: 'Uninitialised', healthy: false };
let serverVersion = null;

/**
 * Pool options for a connection string.
 *
 * node-postgres already treats `sslmode=require` (what Neon hands out) as
 * `verify-full`, which is the safe behaviour, but it prints a deprecation
 * warning about it on every start. Asking for `verify-full` directly keeps the
 * same certificate checks without the warning. `channel_binding` is a libpq
 * parameter; node-postgres reads it from its own `enableChannelBinding` flag.
 */
function poolOptions(connectionString) {
  const options = {
    connectionString,
    max: 10,
    connectionTimeoutMillis: 15_000,
    // Keep connections warm across the five-minute presence refresh, so a slash
    // command rarely waits on a fresh TLS handshake. Discord allows three
    // seconds to acknowledge an interaction.
    idleTimeoutMillis: 10 * 60_000,
    keepAlive: true,
  };

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    return options; // Leave unusual formats to node-postgres' own parser.
  }

  if (!/^postgres(ql)?:$/.test(url.protocol)) {
    throw new Error('DATABASE_URL must be a postgresql:// connection string.');
  }

  const sslmode = url.searchParams.get('sslmode');
  const libpqCompat = url.searchParams.get('uselibpqcompat') === 'true';
  if (!libpqCompat && ['prefer', 'require', 'verify-ca'].includes(sslmode)) {
    url.searchParams.set('sslmode', 'verify-full');
  }

  const channelBinding = url.searchParams.get('channel_binding');
  url.searchParams.delete('channel_binding');

  return {
    ...options,
    connectionString: url.toString(),
    enableChannelBinding: channelBinding === 'require' || channelBinding === 'prefer',
  };
}

/**
 * Connect to PostgreSQL and create any missing tables.
 * Throws on the initial failure so the process can exit instead of running
 * half-alive and failing every command.
 */
async function connect(connectionString) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  }
  if (pool) return pool;

  const instance = new Pool(poolOptions(connectionString));

  // The server may close an idle connection (Neon suspends idle computes).
  // Without a listener that error would crash the process; the pool simply
  // opens a new connection on the next query.
  instance.on('error', (error) => logger.warn('Idle database connection closed:', error.message));

  try {
    const client = await instance.connect();
    try {
      const { rows } = await client.query('SHOW server_version');
      serverVersion = String(rows[0]?.server_version ?? '').split(' ')[0] || null;
      await applySchema(client);
    } finally {
      client.release();
    }
  } catch (error) {
    await instance.end().catch(() => {});
    throw error;
  }

  pool = instance;
  health = { label: 'Connected', healthy: true };
  logger.info(`Connected to PostgreSQL ${serverVersion ?? ''}`.trim());
  return pool;
}

/** Run one parameterised query: `query(text, values)` or `query({ text, values })`. */
function query(textOrConfig, values) {
  if (!pool) return Promise.reject(new Error('The database is not connected yet.'));
  return pool.query(textOrConfig, values);
}

async function disconnect() {
  if (!pool) return;
  const closing = pool;
  pool = null;
  health = { label: 'Disconnected', healthy: false };
  await closing.end();
  logger.info('Connection closed');
}

/** Connection state for /ping, as of the last connect or health check. */
function status() {
  return { ...health, version: serverVersion };
}

/** Round-trip ping in milliseconds, or null when unreachable. Refreshes status(). */
async function latency() {
  if (!pool) return null;
  const started = process.hrtime.bigint();
  try {
    await pool.query('SELECT 1');
    health = { label: 'Connected', healthy: true };
    return Number(process.hrtime.bigint() - started) / 1_000_000;
  } catch (error) {
    health = { label: 'Unreachable', healthy: false };
    logger.warn('Health check failed:', error.message);
    return null;
  }
}

module.exports = { connect, disconnect, query, status, latency, poolOptions };
