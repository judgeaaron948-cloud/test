'use strict';

/**
 * Create or update the database tables.
 *
 * The bot applies the schema itself on every start, so this is only needed to
 * prepare a database before the first run, or to check that DATABASE_URL
 * works. Safe to run any number of times.
 *
 *   node src/scripts/migrate.js
 */

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const db = require('../lib/db');
const logger = require('../lib/logger').child('migrate');

async function main() {
  await db.connect(process.env.DATABASE_URL);

  const { rows } = await db.query(`
    SELECT 'guild_settings' AS name, count(*)::int AS total FROM guild_settings
    UNION ALL SELECT 'cappers', count(*)::int FROM cappers
    UNION ALL SELECT 'betslips', count(*)::int FROM betslips`);

  logger.info(`Schema is up to date on PostgreSQL ${db.status().version ?? ''}`.trim());
  for (const row of rows) logger.info(`  ${row.name.padEnd(15)} ${row.total} rows`);

  await db.disconnect();
}

main().catch(async (error) => {
  logger.error('Migration failed:', error.stack ?? error.message);
  await db.disconnect().catch(() => {});
  process.exit(1);
});
