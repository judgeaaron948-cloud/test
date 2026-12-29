'use strict';

/**
 * The tracking engine.
 *
 * Betslips are the single source of truth: every number the bot shows is
 * derived from graded betslip documents, so regrading or deleting a bet always
 * produces consistent stats. Counters cached on the Capper document are a
 * denormalised convenience only, rebuilt from here.
 */

const moment = require('moment');
const { STATUS } = require('../config/constants');
const { round, netUnits, impliedProbability, americanToDecimal } = require('./odds');

const SETTLED = new Set([STATUS.WIN, STATUS.LOSS, STATUS.PUSH]);
const DECIDED = new Set([STATUS.WIN, STATUS.LOSS]);

/**
 * Resolve a period key into a concrete date range.
 *
 * Computed on every call — the previous implementation captured `today` at
 * module load, so a bot left running overnight filtered against a stale date.
 */
function periodRange(period = 'all', timezone = null) {
  const now = timezone ? moment().utcOffset(timezone) : moment();

  switch (period) {
    case 'today':
      return { start: now.clone().startOf('day'), end: now.clone().endOf('day'), label: 'Today' };
    case 'yesterday': {
      const yesterday = now.clone().subtract(1, 'day');
      return { start: yesterday.clone().startOf('day'), end: yesterday.clone().endOf('day'), label: 'Yesterday' };
    }
    case '7d':
      return { start: now.clone().subtract(6, 'days').startOf('day'), end: now.clone().endOf('day'), label: 'Last 7 Days' };
    case '30d':
      return { start: now.clone().subtract(29, 'days').startOf('day'), end: now.clone().endOf('day'), label: 'Last 30 Days' };
    case 'week':
      return { start: now.clone().startOf('isoWeek'), end: now.clone().endOf('isoWeek'), label: 'This Week' };
    case 'month':
      return { start: now.clone().startOf('month'), end: now.clone().endOf('month'), label: 'This Month' };
    case 'year':
      return { start: now.clone().startOf('year'), end: now.clone().endOf('year'), label: 'Year to Date' };
    case 'all':
    default:
      return { start: null, end: null, label: 'All Time' };
  }
}

/** Betslip filter for a period's posting window, or `{}` for all time. */
function periodQuery(period) {
  const { start, end } = periodRange(period);
  if (!start) return {};
  return { createdFrom: start.toDate(), createdTo: end.toDate() };
}

/** Filter an in-memory array of bets to a period. */
function filterByPeriod(bets, period) {
  const { start, end } = periodRange(period);
  if (!start) return bets;
  return bets.filter((bet) => {
    const at = moment(bet.createdAt);
    return at.isSameOrAfter(start) && at.isSameOrBefore(end);
  });
}

/**
 * Streaks over decided bets (pushes are skipped rather than breaking a run,
 * which matches how sportsbooks and capper trackers report records).
 *
 * @param {Array} betsNewestFirst bets sorted newest → oldest
 * @returns {{current: {type: string|null, count: number}, longestWin: number, longestLoss: number}}
 */
function computeStreaks(betsNewestFirst = []) {
  const decided = betsNewestFirst.filter((bet) => DECIDED.has(bet.status));

  if (decided.length === 0) {
    return { current: { type: null, count: 0 }, longestWin: 0, longestLoss: 0 };
  }

  // Current streak: leading run of identical outcomes, newest-first.
  const currentType = decided[0].status;
  let currentCount = 0;
  for (const bet of decided) {
    if (bet.status !== currentType) break;
    currentCount += 1;
  }

  // Longest streaks: one pass counting consecutive runs.
  let longestWin = 0;
  let longestLoss = 0;
  let runType = null;
  let runCount = 0;

  for (const bet of decided) {
    runCount = bet.status === runType ? runCount + 1 : 1;
    runType = bet.status;
    if (runType === STATUS.WIN) longestWin = Math.max(longestWin, runCount);
    else longestLoss = Math.max(longestLoss, runCount);
  }

  return {
    current: { type: currentType, count: currentCount },
    longestWin,
    longestLoss,
  };
}

/**
 * Core aggregate for any set of bets.
 *
 * Returns both volume figures (bets, units risked) and performance figures
 * (profit, ROI, win rate), plus the extremes used in profile embeds.
 */
function computeStats(bets = []) {
  let wins = 0;
  let losses = 0;
  let pushes = 0;
  let pending = 0;
  let unitsRisked = 0;
  let unitsDecided = 0;
  let unitsPending = 0;
  let profit = 0;
  let oddsSum = 0;
  let oddsCount = 0;
  let impliedSum = 0;

  let biggestWin = null;
  let biggestLoss = null;

  for (const bet of bets) {
    const decimalOdds = bet.decimalOdds || americanToDecimal(bet.americanOdds) || 0;
    const stake = Number(bet.units) || 0;

    if (bet.status === STATUS.PENDING) {
      pending += 1;
      unitsPending += stake;
      continue;
    }

    if (!SETTLED.has(bet.status)) continue; // void and anything unknown

    unitsRisked += stake;
    oddsSum += decimalOdds;
    oddsCount += 1;
    impliedSum += impliedProbability(bet.americanOdds) ?? 0;

    const net = netUnits(bet.status, stake, decimalOdds);
    profit += net;

    if (bet.status === STATUS.WIN) {
      wins += 1;
      unitsDecided += stake;
      if (!biggestWin || net > biggestWin.net) biggestWin = { bet, net };
    } else if (bet.status === STATUS.LOSS) {
      losses += 1;
      unitsDecided += stake;
      if (!biggestLoss || net < biggestLoss.net) biggestLoss = { bet, net };
    } else {
      pushes += 1;
    }
  }

  const settled = wins + losses + pushes;
  const decided = wins + losses;
  const winRate = decided > 0 ? (wins / decided) * 100 : 0;
  // ROI is profit over the stakes that actually resolved win or loss. A push
  // returns the stake (no action), so it is left out of the denominator.
  const roi = unitsDecided > 0 ? (profit / unitsDecided) * 100 : 0;
  const avgDecimalOdds = oddsCount > 0 ? oddsSum / oddsCount : 0;
  const avgImplied = oddsCount > 0 ? (impliedSum / oddsCount) * 100 : 0;
  const avgUnits = settled > 0 ? unitsRisked / settled : 0;

  // Newest-first copy for streak scanning.
  const ordered = [...bets].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const streaks = computeStreaks(ordered);

  return {
    total: bets.length,
    settled,
    decided,
    pending,
    wins,
    losses,
    pushes,
    unitsRisked: round(unitsRisked, 2),
    unitsDecided: round(unitsDecided, 2),
    unitsPending: round(unitsPending, 2),
    profit: round(profit, 2),
    roi: round(roi, 2),
    winRate: round(winRate, 2),
    avgUnits: round(avgUnits, 2),
    avgDecimalOdds: round(avgDecimalOdds, 2),
    avgImplied: round(avgImplied, 2),
    /** Win rate minus break-even rate: positive means beating the closing price. */
    edge: round(winRate - avgImplied, 2),
    biggestWin,
    biggestLoss,
    streaks,
  };
}

/**
 * Cumulative profit after each settled bet, oldest first.
 * Feeds the sparkline and the ASCII profit chart.
 */
function profitSeries(bets = []) {
  const settled = bets
    .filter((bet) => SETTLED.has(bet.status))
    .sort((a, b) => new Date(a.gradedAt || a.createdAt) - new Date(b.gradedAt || b.createdAt));

  let running = 0;
  const series = [0];
  for (const bet of settled) {
    running += netUnits(bet.status, bet.units, bet.decimalOdds || americanToDecimal(bet.americanOdds));
    series.push(round(running, 2));
  }
  return series;
}

/** Profit bucketed by calendar day, oldest first. Used by the recap. */
function dailyProfit(bets = [], days = 14) {
  const buckets = new Map();
  const start = moment().subtract(days - 1, 'days').startOf('day');

  for (let i = 0; i < days; i += 1) {
    buckets.set(start.clone().add(i, 'days').format('YYYY-MM-DD'), 0);
  }

  for (const bet of bets) {
    if (!SETTLED.has(bet.status)) continue;
    const key = moment(bet.gradedAt || bet.createdAt).format('YYYY-MM-DD');
    if (!buckets.has(key)) continue;
    const net = netUnits(bet.status, bet.units, bet.decimalOdds || americanToDecimal(bet.americanOdds));
    buckets.set(key, round(buckets.get(key) + net, 2));
  }

  return [...buckets.entries()].map(([date, profit]) => ({ date, profit }));
}

/**
 * Group bets by a field and compute stats for each group.
 * Returns entries sorted by profit, descending.
 */
function groupStats(bets = [], field) {
  const groups = new Map();
  for (const bet of bets) {
    const key = bet[field] || 'Unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bet);
  }

  return [...groups.entries()]
    .map(([key, groupBets]) => ({ key, stats: computeStats(groupBets) }))
    .sort((a, b) => b.stats.profit - a.stats.profit);
}

/**
 * Build a leaderboard from cappers plus their bets.
 *
 * @param {Array} cappers  Capper documents
 * @param {Array} bets     All guild bets for the period
 * @param {object} options metric, minBets
 */
function buildLeaderboard(cappers = [], bets = [], { metric = 'profit', minBets = 1 } = {}) {
  const byCapper = new Map();
  for (const bet of bets) {
    if (!byCapper.has(bet.capperId)) byCapper.set(bet.capperId, []);
    byCapper.get(bet.capperId).push(bet);
  }

  const rows = cappers
    .map((capper) => ({
      capper,
      stats: computeStats(byCapper.get(capper.userId) || []),
    }))
    .filter((row) => row.stats.settled >= minBets);

  const sorters = {
    profit: (a, b) => b.stats.profit - a.stats.profit || b.stats.roi - a.stats.roi,
    roi: (a, b) => b.stats.roi - a.stats.roi || b.stats.profit - a.stats.profit,
    winRate: (a, b) => b.stats.winRate - a.stats.winRate || b.stats.profit - a.stats.profit,
    volume: (a, b) => b.stats.settled - a.stats.settled || b.stats.profit - a.stats.profit,
  };

  rows.sort(sorters[metric] ?? sorters.profit);
  return rows;
}

/**
 * Recalculate the cached counters on a capper's row from their betslips.
 * Call after any grade, ungrade, or delete so the cache cannot drift.
 */
async function syncCapperCache({ Capper, Betslip }, guildId, userId) {
  const bets = await Betslip.find({ guildId, capperId: userId });
  const stats = computeStats(bets);

  await Capper.update(
    { guildId, userId },
    {
      wins: stats.wins,
      losses: stats.losses,
      pushes: stats.pushes,
      totalBets: stats.total,
      pendingBets: stats.pending,
      unitsRisked: stats.unitsRisked,
      profit: stats.profit,
      roi: stats.roi,
      winRate: stats.winRate,
      currentStreakType: stats.streaks.current.type,
      currentStreakCount: stats.streaks.current.count,
      longestWinStreak: stats.streaks.longestWin,
      lastGradedAt: new Date(),
    },
  );

  return stats;
}

module.exports = {
  SETTLED,
  DECIDED,
  periodRange,
  periodQuery,
  filterByPeriod,
  computeStats,
  computeStreaks,
  profitSeries,
  dailyProfit,
  groupStats,
  buildLeaderboard,
  syncCapperCache,
};
