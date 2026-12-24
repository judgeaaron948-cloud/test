'use strict';

/**
 * Importing a record from a totals-only betting log: the rebuilt picks must
 * reproduce every total in the log, through the bot's own payout maths.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const history = require('../src/lib/historyImport');

const MONTHS = ['Jan', 'Feb', 'Mar'];
const NAMES = ['January', 'February', 'March'];
const signed = (milli) => (milli >= 0 ? `+${(milli / 1000).toFixed(3)}` : `(${(-milli / 1000).toFixed(3)})`);
const sum = (list) => list.reduce((total, value) => total + value, 0);

/** Known picks (stake and profit in cents) written out as a log, the way another tracker would. */
function sampleLog() {
  const picks = [];
  for (let month = 0; month < 3; month += 1) {
    for (let day = 1; day <= 6; day += 1) {
      for (let i = 0; i < 6; i += 1) {
        const status = ['win', 'loss', 'win', 'win', 'loss', 'win'][(i + day + month) % 6];
        const stake = month === 1 && day === 2 ? 0 : 90 + ((i * 37 + day * 11) % 80); // one day logged with no stakes
        const profit = status === 'win' ? (stake ? Math.round(stake * 0.91) : 100) : 0;
        picks.push({ month, day, status, stake, profit, type: 'Single' });
      }
    }
  }
  picks.push({ month: 0, day: 3, status: 'push', stake: 100, profit: 0, type: 'Single' });
  picks.push({ month: 0, day: 3, status: 'push', stake: 100, profit: 0, type: 'Single' });
  // A few parlays: one hit and three misses.
  picks.push({ month: 1, day: 4, status: 'win', stake: 100, profit: 260, type: 'Parlay' });
  for (const day of [1, 3, 5]) picks.push({ month: 2, day, status: 'loss', stake: 110, profit: 0, type: 'Parlay' });

  const net = (list) => sum(list.map((pick) => (pick.status === 'win' ? pick.profit : pick.status === 'loss' ? -pick.stake : 0) * 10));
  const lines = ['[types]'];
  for (const type of ['Single', 'Parlay']) {
    const list = picks.filter((pick) => pick.type === type);
    lines.push([type, list.length, (sum(list.map((pick) => pick.stake)) / 100).toFixed(2), signed(net(list))].join('\t'));
  }
  lines.push('TOTAL\tx\tx\tx', '[months]');
  for (let month = 0; month < 3; month += 1) {
    const list = picks.filter((pick) => pick.month === month);
    const won = sum(list.filter((pick) => pick.status === 'win').map((pick) => pick.profit * 10));
    const lost = sum(list.filter((pick) => pick.status === 'loss').map((pick) => pick.stake * 10));
    lines.push([`${NAMES[month]} 2026`, (won / 1000).toFixed(3), (lost / 1000).toFixed(3),
      list.filter((pick) => pick.status === 'win').length, list.filter((pick) => pick.status === 'loss').length, signed(won - lost)].join('\t'));
  }
  lines.push('[days]');
  let running = 0;
  for (let month = 0; month < 3; month += 1) {
    for (let day = 1; day <= 6; day += 1) {
      const list = picks.filter((pick) => pick.month === month && pick.day === day);
      running += net(list);
      lines.push([`${MONTHS[month]} ${day}, 2026`, list.length, (sum(list.map((pick) => pick.stake)) / 100).toFixed(2), signed(net(list)), signed(running)].join('\t'));
    }
  }
  return lines.join('\n');
}

test('logged numbers are read exactly', () => {
  assert.equal(history.milli('+3.000'), 3000);
  assert.equal(history.milli('(4.340)'), -4340);
  assert.equal(history.milli('–'), 0);
  assert.equal(history.milli('1433.18'), 1433180);
  assert.equal(history.toCents(250063), 25006);
  assert.equal(history.toCents(-1405), -141);
  assert.throws(() => history.milli('abc'));
});

test('the log is checked against itself', () => {
  const log = history.parseLog(sampleLog());
  assert.deepEqual(history.checkLog(log), []);
  log.days[3].running += 1000;
  assert.match(history.checkLog(log).join('\n'), /running total/);
});

test('rebuilt picks reproduce every total in the log', () => {
  const log = history.parseLog(sampleLog());
  const picks = history.rebuild(log, { seed: 7 });
  assert.deepEqual(history.compare(log, picks).problems, []);
  assert.equal(picks.filter((pick) => pick.type === 'Parlay').length, 4);
  for (const pick of picks) {
    assert.ok(pick.stake >= 0 && pick.decimal > 1, 'a stake and real odds on every pick');
    if (pick.status === 'win') assert.ok(pick.stake > 0 && pick.profit > 0, 'every win staked something and paid');
  }
  // The same seed gives the same picks, so a rebuild can be repeated.
  assert.deepEqual(history.rebuild(log, { seed: 7 }), picks);
});

test('a log that does not hold together is refused', () => {
  const log = history.parseLog(sampleLog());
  log.months[0].losses += 40;
  assert.throws(() => history.rebuild(log), /losses/);
});
