'use strict';

/**
 * Pre-flight check. Loads every command and library without touching Discord
 * or the database, so a syntax error or a bad SlashCommandBuilder definition is
 * caught before deployment rather than at startup.
 *
 *   node src/scripts/check.js
 */

const path = require('node:path');
const { loadCommands } = require('../handlers/loadCommands');
const logger = require('../lib/logger').child('check');

const problems = [];

function section(title) {
  logger.info('');
  logger.info(`── ${title} ${'─'.repeat(Math.max(0, 50 - title.length))}`);
}

// ── Libraries ───────────────────────────────────────────────────────────────
section('Libraries');
const libs = [
  '../config/constants',
  '../lib/odds',
  '../lib/format',
  '../lib/stats',
  '../lib/embeds',
  '../lib/components',
  '../lib/customId',
  '../lib/paginator',
  '../lib/permissions',
  '../lib/settings',
  '../lib/grading',
  '../lib/betLookup',
  '../lib/csv',
  '../lib/db',
  '../models',
  '../interactions',
  '../services/reminders',
  '../services/slips',
  '../services/slipShares',
  '../lib/slipLinks',
  '../lib/cards/ticket',
  '../web',
  '../web/recordPage',
  '../web/slipPage',
];

for (const lib of libs) {
  try {
    require(lib);
    logger.info(`  ok  ${path.basename(lib)}`);
  } catch (error) {
    problems.push(`${lib}: ${error.message}`);
    logger.error(`  FAIL ${path.basename(lib)} — ${error.message}`);
  }
}

// ── Commands ────────────────────────────────────────────────────────────────
section('Commands');
const commands = loadCommands();
const names = new Set();

for (const [name, command] of commands) {
  try {
    const json = command.data.toJSON();

    if (names.has(json.name)) problems.push(`Duplicate command name: ${json.name}`);
    names.add(json.name);

    if (!/^[\w-]{1,32}$/.test(json.name)) problems.push(`Invalid command name: ${json.name}`);
    if (!json.description || json.description.length > 100) {
      problems.push(`${json.name}: description must be 1–100 characters`);
    }

    const optionCount = json.options?.length ?? 0;
    logger.info(`  ok  /${name} — ${optionCount} option${optionCount === 1 ? '' : 's'}`);
  } catch (error) {
    problems.push(`/${name}: ${error.message}`);
    logger.error(`  FAIL /${name} — ${error.message}`);
  }
}

// ── Odds sanity ─────────────────────────────────────────────────────────────
section('Odds maths');
const odds = require('../lib/odds');
const cases = [
  ['+150 → 2.50 decimal', odds.americanToDecimal('+150'), 2.5],
  ['-200 → 1.50 decimal', odds.americanToDecimal('-200'), 1.5],
  ['-110 → 1.9091 decimal', odds.americanToDecimal('-110'), 1.9091],
  ['1u at +150 wins 1.50u', odds.profitOnWin(1, 2.5), 1.5],
  ['2u at -110 wins 1.82u', odds.profitOnWin(2, odds.americanToDecimal('-110')), 1.82],
  ['loss of 1.5u', odds.netUnits('loss', 1.5, 2.5), -1.5],
  ['push is flat', odds.netUnits('push', 3, 2.5), 0],
  ['+50 is not a real price', odds.parseAmericanOdds('+50'), null],
  ['decimal 1.91 → -110', odds.parseAmericanOdds('1.91'), -110],
  ['3-leg -110 parlay → +596', odds.parlayOdds(['-110', '-110', '-110']), 596],
];

for (const [label, actual, expected] of cases) {
  const pass = actual === expected;
  if (!pass) problems.push(`Odds check failed: ${label} (got ${actual}, expected ${expected})`);
  logger[pass ? 'info' : 'error'](`  ${pass ? 'ok ' : 'FAIL'} ${label}`);
}

// ── Result ──────────────────────────────────────────────────────────────────
section('Result');
if (problems.length) {
  logger.error(`${problems.length} problem${problems.length === 1 ? '' : 's'} found:`);
  for (const problem of problems) logger.error(`  • ${problem}`);
  process.exit(1);
}

logger.info(`All clear — ${commands.size} commands ready to deploy.`);
