'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const stats = require('../src/lib/stats');
const odds = require('../src/lib/odds');

/** Build a betslip-shaped plain object. */
function bet({ status = 'pending', units = 1, american = '-110', createdAt = new Date(), sport = 'NBA', title = 'Test' } = {}) {
  const decimalOdds = odds.americanToDecimal(american);
  return {
    status,
    units,
    americanOdds: american,
    decimalOdds,
    netUnits: odds.netUnits(status, units, decimalOdds),
    createdAt,
    gradedAt: status === 'pending' ? null : createdAt,
    sport,
    betType: 'Spread',
    platform: 'FanDuel',
    title,
    capperId: 'u1',
  };
}

test('empty input produces zeroed stats, not NaN', () => {
  const result = stats.computeStats([]);
  assert.equal(result.profit, 0);
  assert.equal(result.roi, 0);
  assert.equal(result.winRate, 0);
  assert.equal(result.avgUnits, 0);
  assert.equal(result.streaks.current.count, 0);
});

test('profit, ROI and win rate on a known book', () => {
  const bets = [
    bet({ status: 'win', units: 1, american: '+100' }),   // +1.00
    bet({ status: 'win', units: 1, american: '-110' }),   // +0.91
    bet({ status: 'loss', units: 1, american: '-110' }),  // -1.00
    bet({ status: 'push', units: 1, american: '-110' }),  //  0.00
  ];

  const result = stats.computeStats(bets);

  assert.equal(result.wins, 2);
  assert.equal(result.losses, 1);
  assert.equal(result.pushes, 1);
  assert.equal(result.settled, 4);
  assert.equal(result.decided, 3, 'pushes do not count toward decided bets');
  assert.equal(result.profit, 0.91);
  assert.equal(result.unitsRisked, 4, 'units risked is every settled stake, the push included');
  assert.equal(result.unitsDecided, 3, 'the push stake is no action, so it is left out of the ROI base');
  // Win rate is wins over decided bets, so the push is excluded.
  assert.equal(result.winRate, 66.67);
  // ROI is profit over decided stakes (3), not over the push as well.
  assert.equal(result.roi, 30.33);
});

test('pending bets are counted but never scored', () => {
  const result = stats.computeStats([
    bet({ status: 'pending', units: 3 }),
    bet({ status: 'win', units: 1, american: '+100' }),
  ]);

  assert.equal(result.pending, 1);
  assert.equal(result.unitsPending, 3);
  assert.equal(result.unitsRisked, 1, 'pending stakes are not risked yet');
  assert.equal(result.profit, 1);
  assert.equal(result.total, 2);
});

test('current streak reads the most recent decided bets', () => {
  const day = (offset) => moment().subtract(offset, 'days').toDate();

  // Newest first: W, W, W, L
  const result = stats.computeStats([
    bet({ status: 'win', createdAt: day(0) }),
    bet({ status: 'win', createdAt: day(1) }),
    bet({ status: 'win', createdAt: day(2) }),
    bet({ status: 'loss', createdAt: day(3) }),
  ]);

  assert.equal(result.streaks.current.type, 'win');
  assert.equal(result.streaks.current.count, 3);
  assert.equal(result.streaks.longestWin, 3);
  assert.equal(result.streaks.longestLoss, 1);
});

test('pushes do not break a streak', () => {
  const day = (offset) => moment().subtract(offset, 'days').toDate();

  const result = stats.computeStats([
    bet({ status: 'win', createdAt: day(0) }),
    bet({ status: 'push', createdAt: day(1) }),
    bet({ status: 'win', createdAt: day(2) }),
  ]);

  assert.equal(result.streaks.current.type, 'win');
  assert.equal(result.streaks.current.count, 2);
});

test('longest losing streak is found mid-history', () => {
  const day = (offset) => moment().subtract(offset, 'days').toDate();

  const result = stats.computeStats([
    bet({ status: 'win', createdAt: day(0) }),
    bet({ status: 'loss', createdAt: day(1) }),
    bet({ status: 'loss', createdAt: day(2) }),
    bet({ status: 'loss', createdAt: day(3) }),
    bet({ status: 'loss', createdAt: day(4) }),
    bet({ status: 'win', createdAt: day(5) }),
  ]);

  assert.equal(result.streaks.current.type, 'win');
  assert.equal(result.streaks.current.count, 1);
  assert.equal(result.streaks.longestLoss, 4);
});

test('biggest win and loss are identified by net units', () => {
  const result = stats.computeStats([
    bet({ status: 'win', units: 1, american: '+500', title: 'Longshot' }),
    bet({ status: 'win', units: 1, american: '-110', title: 'Chalk' }),
    bet({ status: 'loss', units: 5, american: '-110', title: 'Disaster' }),
    bet({ status: 'loss', units: 1, american: '-110', title: 'Small' }),
  ]);

  assert.equal(result.biggestWin.bet.title, 'Longshot');
  assert.equal(result.biggestWin.net, 5);
  assert.equal(result.biggestLoss.bet.title, 'Disaster');
  assert.equal(result.biggestLoss.net, -5);
});

test('edge compares win rate against the break-even price', () => {
  // Five -110 bets at 60% should beat the 52.38% break-even rate.
  const bets = [
    bet({ status: 'win' }),
    bet({ status: 'win' }),
    bet({ status: 'win' }),
    bet({ status: 'loss' }),
    bet({ status: 'loss' }),
  ];

  const result = stats.computeStats(bets);
  assert.equal(result.winRate, 60);
  assert.equal(result.avgImplied, 52.38);
  assert.equal(result.edge, 7.62);
});

test('period ranges are computed per call, not captured at import', () => {
  // The original bug: `today` was a module-level constant, so a long-running
  // process compared against the day it booted.
  const first = stats.periodRange('today');
  const second = stats.periodRange('today');

  assert.equal(first.start.format('YYYY-MM-DD'), moment().format('YYYY-MM-DD'));
  assert.equal(second.start.format('YYYY-MM-DD'), moment().format('YYYY-MM-DD'));
  assert.equal(stats.periodRange('all').start, null);
});

test('period filtering keeps only bets inside the window', () => {
  const bets = [
    bet({ status: 'win', createdAt: moment().toDate(), title: 'today' }),
    bet({ status: 'win', createdAt: moment().subtract(1, 'day').toDate(), title: 'yesterday' }),
    bet({ status: 'win', createdAt: moment().subtract(40, 'days').toDate(), title: 'old' }),
  ];

  assert.equal(stats.filterByPeriod(bets, 'today').length, 1);
  assert.equal(stats.filterByPeriod(bets, 'yesterday').length, 1);
  assert.equal(stats.filterByPeriod(bets, '7d').length, 2);
  assert.equal(stats.filterByPeriod(bets, '30d').length, 2);
  assert.equal(stats.filterByPeriod(bets, 'all').length, 3);
});

test('profit series accumulates settled results in order', () => {
  const day = (offset) => moment().subtract(offset, 'days').toDate();

  const series = stats.profitSeries([
    bet({ status: 'win', units: 1, american: '+100', createdAt: day(2) }),
    bet({ status: 'loss', units: 1, american: '-110', createdAt: day(1) }),
    bet({ status: 'pending', units: 1, createdAt: day(0) }),
  ]);

  assert.deepEqual(series, [0, 1, 0], 'pending bets are excluded from the curve');
});

test('leaderboard sorts by the requested metric and honours min bets', () => {
  const cappers = [
    { userId: 'a', username: 'Alpha', guildId: 'g' },
    { userId: 'b', username: 'Bravo', guildId: 'g' },
    { userId: 'c', username: 'Charlie', guildId: 'g' },
  ];

  const bets = [
    // Alpha: +2.00 over 3 bets
    { ...bet({ status: 'win', units: 2, american: '+100' }), capperId: 'a' },
    { ...bet({ status: 'win', units: 1, american: '+100' }), capperId: 'a' },
    { ...bet({ status: 'loss', units: 1, american: '-110' }), capperId: 'a' },
    // Bravo: +5.00 over 1 bet — big profit, tiny sample
    { ...bet({ status: 'win', units: 1, american: '+500' }), capperId: 'b' },
    // Charlie: pending only
    { ...bet({ status: 'pending', units: 1 }), capperId: 'c' },
  ];

  const byProfit = stats.buildLeaderboard(cappers, bets, { metric: 'profit', minBets: 1 });
  assert.equal(byProfit[0].capper.username, 'Bravo');
  assert.equal(byProfit.length, 2, 'Charlie has no settled bets and is excluded');

  const qualified = stats.buildLeaderboard(cappers, bets, { metric: 'profit', minBets: 3 });
  assert.equal(qualified.length, 1);
  assert.equal(qualified[0].capper.username, 'Alpha', 'min-bets filters out the one-hit wonder');

  const byVolume = stats.buildLeaderboard(cappers, bets, { metric: 'volume', minBets: 1 });
  assert.equal(byVolume[0].capper.username, 'Alpha');
});

test('group stats split by a field and sort by profit', () => {
  const groups = stats.groupStats(
    [
      bet({ status: 'win', units: 1, american: '+100', sport: 'NBA' }),
      bet({ status: 'loss', units: 1, american: '-110', sport: 'NFL' }),
      bet({ status: 'loss', units: 1, american: '-110', sport: 'NFL' }),
    ],
    'sport',
  );

  assert.equal(groups[0].key, 'NBA');
  assert.equal(groups[0].stats.profit, 1);
  assert.equal(groups[1].key, 'NFL');
  assert.equal(groups[1].stats.profit, -2);
});

test('daily profit buckets every day in the window', () => {
  const daily = stats.dailyProfit(
    [bet({ status: 'win', units: 1, american: '+100', createdAt: moment().toDate() })],
    7,
  );

  assert.equal(daily.length, 7);
  assert.equal(daily[6].profit, 1, 'today is the last bucket');
  assert.equal(daily[0].profit, 0);
});
