'use strict';

/**
 * Import a capper's record from a betting log that only has totals (see
 * lib/historyImport.js for the format and what is exact).
 *
 *   node src/scripts/import-history.js <log> --guild <id> --capper <user id>          check and preview, writes nothing
 *   node src/scripts/import-history.js <log> --guild <id> --capper <user id> --apply  write the picks
 *   ... --apply --replace                                                              swap out picks imported before
 *   node src/scripts/import-history.js --guild <id> --capper <user id> --undo          delete the imported picks
 *
 * Imported picks have no Discord message: their message ID starts with
 * "import-", which is how --undo finds them. The capper must already be
 * registered in that server (/addcapper).
 */

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });

const db = require('../lib/db');
const { Betslip, Capper } = require('../models');
const stats = require('../lib/stats');
const odds = require('../lib/odds');
const history = require('../lib/historyImport');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const file = args.find((arg, index) => !arg.startsWith('--') && !['--guild', '--capper', '--seed'].includes(args[index - 1]));
const guildId = value('--guild');
const capperId = value('--capper');
const seed = Number(value('--seed') ?? 2026);
const say = (line = '') => console.log(line);

const MARK = 'import-';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COLUMNS = ['guild_id', 'capper_id', 'capper_name', 'message_id', 'platform', 'sport', 'bet_type', 'confidence', 'title',
  'description', 'units', 'american_odds', 'decimal_odds', 'status', 'net_units', 'graded_at', 'grade_history', 'created_at'];

const label = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
const units = (cents) => `${cents >= 0 ? '+' : ''}${(cents / 100).toFixed(2)}U`;

/** One rebuilt pick as a betslips row. Picks sit between 12:00 and 15:00 UTC so their date is the same in the US, UK and India. */
function row(pick, name) {
  const created = new Date(Date.parse(`${pick.date}T12:00:00Z`) + (pick.index - 1) * 6 * 60_000);
  const graded = new Date(created.getTime() + 2 * 3600_000);
  const kind = /parlay/i.test(pick.type) ? 'parlay' : /teaser/i.test(pick.type) ? 'teaser' : 'pick';
  const american = odds.formatAmerican(odds.decimalToAmerican(pick.decimal));
  const net = odds.netUnits(pick.status, pick.stake / 100, pick.decimal);
  return [
    guildId, capperId, name, `${MARK}${capperId}-${pick.date}-${pick.index}`, 'Other', 'Other', pick.type, 'standard',
    `Logged ${kind} · ${label(pick.date)}`,
    'Imported from the capper\'s betting log, which records each day\'s totals rather than single picks, '
      + 'so this pick\'s stake and odds are rebuilt from that day\'s numbers.',
    pick.stake / 100, american, pick.decimal, pick.status, net, graded,
    JSON.stringify([{ from: 'pending', to: pick.status, by: 'import', at: graded.toISOString() }]), created,
  ];
}

async function insert(picks, name) {
  const values = [];
  const tuples = picks.map((pick) => {
    const start = values.length;
    values.push(...row(pick, name));
    return `(${COLUMNS.map((column, i) => `$${start + i + 1}${column === 'grade_history' ? '::jsonb' : ''}`).join(', ')}, now())`;
  });
  // One statement, so the import lands whole or not at all.
  const { rowCount } = await db.query(`INSERT INTO betslips (${COLUMNS.join(', ')}, updated_at) VALUES ${tuples.join(', ')}`, values);
  return rowCount;
}

const removeImported = async () => (await db.query(
  `DELETE FROM betslips WHERE guild_id = $1 AND capper_id = $2 AND message_id LIKE '${MARK}%'`, [guildId, capperId],
)).rowCount;

function preview(log, picks, result) {
  const bets = picks.map(history.asBet);
  const all = stats.computeStats(bets);
  say(`${bets.length} picks: ${all.wins}-${all.losses}-${all.pushes}, ${all.winRate}% win rate`);
  say(`${all.unitsRisked}U risked, profit ${units(Math.round(all.profit * 100))}, ROI ${all.roi}%`);
  say(`average odds ${odds.formatAmerican(odds.decimalToAmerican(all.avgDecimalOdds))}, longest win run ${all.streaks.longestWin}, current streak ${all.streaks.current.type ?? '-'} ${all.streaks.current.count}`);
  for (const group of stats.groupStats(bets, 'betType')) {
    say(`  ${group.key.padEnd(8)} ${String(group.stats.settled).padStart(5)} picks  ${group.stats.wins}-${group.stats.losses}-${group.stats.pushes}  ${group.stats.unitsRisked}U risked  ${units(Math.round(group.stats.profit * 100))}  ROI ${group.stats.roi}%`);
  }
  for (const month of log.months) {
    const list = bets.filter((bet) => bet.createdAt.toISOString().startsWith(month.key));
    const s = stats.computeStats(list);
    say(`  ${month.name.padEnd(15)} ${s.wins}-${s.losses}-${s.pushes}  ${units(Math.round(s.profit * 100))}`);
  }
  const decimals = bets.filter((bet) => bet.status === 'win').map((bet) => bet.decimalOdds);
  say(`winning odds from ${odds.formatAmerican(odds.decimalToAmerican(Math.min(...decimals)))} to ${odds.formatAmerican(odds.decimalToAmerican(Math.max(...decimals)))}`);
  say(`days whose stakes differ from the log: ${result.driftDays} (${(result.drift / 100).toFixed(2)}U moved in total)`);
  say(result.problems.length ? `MISMATCHES (${result.problems.length}):\n  ${result.problems.slice(0, 40).join('\n  ')}` : 'every total matches the log');
}

async function main() {
  if (!guildId || !capperId || (!file && !flag('--undo'))) {
    say('Usage: node src/scripts/import-history.js <log> --guild <id> --capper <user id> [--apply [--replace]] | --undo');
    process.exit(1);
  }

  let log = null;
  let picks = null;
  if (file) {
    log = history.parseLog(fs.readFileSync(file, 'utf8'));
    const problems = history.checkLog(log);
    if (problems.length) {
      say(`The log does not add up (${problems.length}):\n  ${problems.slice(0, 20).join('\n  ')}`);
      process.exit(1);
    }
    picks = history.rebuild(log, { seed });
    const result = history.compare(log, picks);
    preview(log, picks, result);
    if (result.problems.length) process.exit(1);
  }

  if (!flag('--apply') && !flag('--undo')) {
    say('\nNothing written. Add --apply to import.');
    return;
  }

  await db.connect(process.env.DATABASE_URL);
  const capper = await Capper.findOne({ guildId, userId: capperId });
  if (!capper) throw new Error(`${capperId} is not a capper in ${guildId}: add them with /addcapper first`);
  const existing = (await db.query(
    `SELECT count(*)::int AS n FROM betslips WHERE guild_id = $1 AND capper_id = $2 AND message_id LIKE '${MARK}%'`, [guildId, capperId],
  )).rows[0].n;

  if (flag('--undo')) {
    say(`Removed ${await removeImported()} imported picks.`);
  } else {
    if (existing && !flag('--replace')) throw new Error(`${existing} picks were imported for this capper before: add --replace to swap them`);
    if (existing) say(`Removed ${await removeImported()} picks imported before.`);
    say(`Inserted ${await insert(picks, capper.displayName || capper.username)} picks for ${capper.displayName || capper.username}.`);
  }

  const synced = await stats.syncCapperCache({ Capper, Betslip }, guildId, capperId);
  say(`Capper totals now: ${synced.wins}-${synced.losses}-${synced.pushes}, profit ${synced.profit}U, ROI ${synced.roi}%`);

  if (!flag('--undo')) {
    // Read the rows back and check them against the log once more.
    const stored = (await Betslip.find({ guildId, capperId })).filter((bet) => String(bet.messageId).startsWith(MARK));
    const result = history.compare(log, stored);
    say(result.problems.length ? `STORED ROWS DO NOT MATCH:\n  ${result.problems.slice(0, 20).join('\n  ')}` : `The ${stored.length} stored picks match the log.`);
    if (result.problems.length) process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(`Failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.disconnect().catch(() => {}));
