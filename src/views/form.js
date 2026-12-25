'use strict';

/**
 * The form guide behind /streaks: who is running hot, who is running cold,
 * each with their last five results.
 *
 * State: period.
 */

const { Betslip, Capper } = require('../models');
const { STATUS } = require('../config/constants');
const { StringSelectMenuBuilder } = require('../lib/ui');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const profile = require('./profile');
const { safe, periodMenu, count, updated } = require('./shared');

const LIST = 5;
const LETTER = { win: 'W', loss: 'L', push: 'P' };
// A form strip, as on a football table: one dot per result.
const DOT = { win: '🟢', loss: '🔴', push: '⚪' };

let view;

/**
 * The last five graded results as dots, oldest to newest, so the current run
 * ends the strip. Fewer than five are padded with dark dots on the left, so
 * every strip is the same width and the names line up.
 */
function lastFive(bets) {
  const dots = bets
    .filter((bet) => stats.SETTLED.has(bet.status))
    .sort((a, b) => new Date(b.gradedAt || b.createdAt) - new Date(a.gradedAt || a.createdAt))
    .slice(0, 5)
    .reverse()
    .map((bet) => DOT[bet.status]);
  return [...Array(5 - dots.length).fill('⚫'), ...dots].join('');
}

async function render(ctx, state) {
  const { guildId, owner } = ctx;
  const period = state.period ?? '30d';
  const { label: periodLabel } = stats.periodRange(period);

  const [cappers, bets] = await Promise.all([
    Capper.find({ guildId, active: true }),
    Betslip.find({ guildId, ...stats.periodQuery(period) }),
  ]);
  if (!cappers.length) return v2.notice('No active cappers in this server yet.', { title: 'No form guide yet' }).toMessage();

  const byCapper = new Map();
  for (const bet of bets) byCapper.set(bet.capperId, [...(byCapper.get(bet.capperId) ?? []), bet]);
  const rows = stats.buildLeaderboard(cappers, bets, { metric: 'profit', minBets: 1 })
    .filter((row) => row.stats.streaks.current.count > 0);

  const card = v2.card();
  card.head('Form guide', { icon: '🔥', meta: [periodLabel, `${count(rows.length, 'capper')} with a graded pick`] });
  if (!rows.length) {
    card.text(`No graded picks in **${periodLabel}**, so there are no runs to show. Try a longer period.`);
    card.divider();
    card.row(periodMenu(view.id, owner, { period }));
    return card.toMessage();
  }

  const run = (type) => rows
    .filter((row) => row.stats.streaks.current.type === type)
    .sort((a, b) => b.stats.streaks.current.count - a.stats.streaks.current.count || b.stats.profit - a.stats.profit)
    .slice(0, LIST);
  const line = (row) => `${lastFive(byCapper.get(row.capper.userId) ?? [])} **${safe(row.capper.displayName || row.capper.username, 24)}**`
    + ` · ${LETTER[row.stats.streaks.current.type]}${row.stats.streaks.current.count} · ${fmt.units(row.stats.profit)}`;

  const hot = run(STATUS.WIN);
  const cold = run(STATUS.LOSS);
  card.divider();
  card.block('Running hot', hot.length ? hot.map(line) : 'Nobody is on a winning run.');
  card.block('Running cold', cold.length ? cold.map(line) : 'Nobody is on a losing run.');

  const best = rows.reduce((top, row) => (row.stats.streaks.longestWin > (top?.stats.streaks.longestWin ?? 0) ? row : top), null);
  if (best?.stats.streaks.longestWin > 1) {
    card.text(`🏆 Longest run in this window: **${safe(best.capper.displayName || best.capper.username, 24)}**, ${best.stats.streaks.longestWin} wins in a row`);
  }

  card.divider();
  card.row(periodMenu(view.id, owner, { period }));
  card.row(new StringSelectMenuBuilder()
    .setCustomId(profile.id(owner, { target: null, period }, '=target'))
    .setPlaceholder('Open a capper\'s profile')
    .addOptions([...hot, ...cold].slice(0, 25).map((row) => ({
      label: fmt.truncate(row.capper.displayName || row.capper.username, 100),
      value: row.capper.userId,
      description: `${LETTER[row.stats.streaks.current.type]}${row.stats.streaks.current.count} · ${fmt.record(row.stats)} · ${fmt.units(row.stats.profit)}`,
      emoji: row.stats.streaks.current.type === STATUS.WIN ? '🔥' : '🧊',
    }))));
  card.foot('Last five results, newest on the right. A streak is the past, not a prediction', updated());
  return card.toMessage();
}

view = views.define('form', { keys: ['period'], render });
module.exports = view;
