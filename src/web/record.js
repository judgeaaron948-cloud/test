'use strict';

/**
 * A capper's record as the dashboard's profile page and the public record page
 * show it: the headline numbers, the profit curve, recent form, the sport and
 * bet type splits, and the graded picks behind them.
 *
 * Built from the betslips on every read, like every other number in the bot.
 * Pending picks are only counted: what they are stays inside the server until
 * they are graded.
 */

const crypto = require('node:crypto');
const { STATUS, statusMeta, sportEmoji, platformEmoji, betTypeEmoji } = require('../config/constants');
const stats = require('../lib/stats');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const { icon } = require('./serialize');

/** The windows a record can be read over, longest first. */
const PERIODS = [
  { value: 'all', label: 'All time' },
  { value: 'year', label: 'This year' },
  { value: '30d', label: '30 days' },
  { value: '7d', label: '7 days' },
];
const PERIOD_VALUES = new Set(PERIODS.map((period) => period.value));
const periodOf = (value) => (PERIOD_VALUES.has(value) ? value : 'all');
const periodLabel = (value) => PERIODS.find((period) => period.value === value)?.label ?? 'All time';

const RECENT = 25;
const FORM = 20;
const SPLITS = 6;
const CURVE_POINTS = 240;

/** Picks brought in from an older betting log by `npm run import-history`. */
const isImported = (bet) => String(bet.messageId ?? '').startsWith('import-');

const decimalOf = (bet) => bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
// Worked out the way stats.computeStats() does, so the curve ends on the headline profit.
const computedNet = (bet) => (stats.SETTLED.has(bet.status) ? odds.netUnits(bet.status, Number(bet.units) || 0, decimalOf(bet)) : 0);
// A pick shows the result stored when it was graded, as its card in Discord does.
const netOf = (bet) => (bet.status === STATUS.PENDING ? 0 : bet.netUnits ?? computedNet(bet));
const settledAt = (bet) => new Date(bet.gradedAt || bet.createdAt).getTime();

/** One graded pick, without anything that would let a visitor act on it. */
function pickJson(bet) {
  const meta = statusMeta(bet.status);
  return {
    id: String(bet.id),
    title: bet.title,
    pick: bet.description ?? '',
    sport: { value: bet.sport, icon: icon(sportEmoji(bet.sport)) },
    betType: { value: bet.betType, icon: icon(betTypeEmoji(bet.betType)) },
    platform: { value: bet.platform, icon: icon(platformEmoji(bet.platform)) },
    units: Number(bet.units) || 0,
    odds: odds.formatAmerican(bet.americanOdds),
    status: bet.status,
    statusLabel: meta.label,
    net: Math.round(netOf(bet) * 100) / 100,
    legs: (bet.legs ?? []).slice(0, 15).map((leg) => ({ description: leg.description, odds: odds.formatAmerican(leg.americanOdds) })),
    postedAt: bet.createdAt,
    gradedAt: bet.gradedAt ?? null,
    imported: isImported(bet),
  };
}

/** The headline numbers, from stats.computeStats(). */
function statsJson(s) {
  const avgOdds = s.avgDecimalOdds > 1 ? odds.formatAmerican(odds.decimalToAmerican(s.avgDecimalOdds)) : null;
  const extreme = (entry) => (entry ? { title: entry.bet.title, net: Math.round(entry.net * 100) / 100, odds: odds.formatAmerican(entry.bet.americanOdds) } : null);
  return {
    record: fmt.record(s),
    wins: s.wins,
    losses: s.losses,
    pushes: s.pushes,
    settled: s.settled,
    decided: s.decided,
    pending: s.pending,
    total: s.total,
    profit: s.profit,
    roi: s.decided ? s.roi : null,
    winRate: s.decided ? s.winRate : null,
    edge: s.decided ? s.edge : null,
    unitsRisked: s.unitsRisked,
    unitsPending: s.unitsPending,
    avgUnits: s.settled ? s.avgUnits : null,
    avgOdds,
    avgImplied: s.settled ? s.avgImplied : null,
    streak: s.streaks.current.count ? { type: s.streaks.current.type, count: s.streaks.current.count } : null,
    longestWin: s.streaks.longestWin,
    longestLoss: s.streaks.longestLoss,
    biggestWin: extreme(s.biggestWin),
    biggestLoss: extreme(s.biggestLoss),
  };
}

/**
 * Cumulative profit after each graded pick, oldest first, from zero. Long
 * histories are thinned to about CURVE_POINTS points, always keeping the
 * first, the last, the peak and the low so the shape stays honest.
 */
function curve(bets) {
  const settled = bets.filter((bet) => stats.SETTLED.has(bet.status)).sort((a, b) => settledAt(a) - settledAt(b));
  if (!settled.length) return [];
  let running = 0;
  const points = [{ at: new Date(settledAt(settled[0])).toISOString(), value: 0 }];
  for (const bet of settled) {
    running += computedNet(bet);
    points.push({ at: new Date(settledAt(bet)).toISOString(), value: Math.round(running * 100) / 100 });
  }
  if (points.length <= CURVE_POINTS) return points;

  const values = points.map((point) => point.value);
  const keep = new Set([0, points.length - 1, values.indexOf(Math.max(...values)), values.indexOf(Math.min(...values))]);
  const step = (points.length - 1) / (CURVE_POINTS - 1);
  for (let i = 0; i < CURVE_POINTS; i += 1) keep.add(Math.round(i * step));
  return [...keep].sort((a, b) => a - b).map((i) => points[i]);
}

/** The last few graded picks, oldest first, the way a form guide reads. */
function form(bets, count = FORM) {
  return bets
    .filter((bet) => stats.SETTLED.has(bet.status))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, count)
    .reverse()
    .map((bet) => ({ status: bet.status, net: Math.round(netOf(bet) * 100) / 100, title: bet.title, at: bet.createdAt }));
}

/** Results split by sport or bet type, most-played first. */
function splits(bets, field, limit = SPLITS) {
  const iconFor = field === 'sport' ? sportEmoji : betTypeEmoji;
  return stats.groupStats(bets, field)
    .filter((group) => group.stats.settled > 0)
    .sort((a, b) => b.stats.settled - a.stats.settled || b.stats.profit - a.stats.profit)
    .slice(0, limit)
    .map(({ key, stats: s }) => ({
      key,
      icon: icon(iconFor(key)),
      record: fmt.record(s),
      settled: s.settled,
      profit: s.profit,
      roi: s.decided ? s.roi : null,
      winRate: s.decided ? s.winRate : null,
    }));
}

/**
 * Everything a record view shows, for one capper over one period.
 * @param {object[]} allBets every betslip the capper has in the server
 * @param {{ period?: string }} options
 */
function buildRecord(allBets, { period = 'all' } = {}) {
  const chosen = periodOf(period);
  const bets = stats.filterByPeriod(allBets, chosen);
  const graded = bets.filter((bet) => stats.SETTLED.has(bet.status)).sort((a, b) => settledAt(b) - settledAt(a));
  const posted = allBets.map((bet) => new Date(bet.createdAt).getTime()).filter(Number.isFinite);

  return {
    period: chosen,
    periodLabel: periodLabel(chosen),
    periods: PERIODS,
    stats: statsJson(stats.computeStats(bets)),
    windows: PERIODS.slice().reverse().map(({ value, label }) => {
      const s = stats.computeStats(stats.filterByPeriod(allBets, value));
      return { value, label, profit: s.profit, record: fmt.record(s), settled: s.settled };
    }),
    curve: curve(bets),
    form: form(bets),
    sports: splits(bets, 'sport'),
    betTypes: splits(bets, 'betType'),
    picks: graded.slice(0, RECENT).map(pickJson),
    imported: graded.filter(isImported).length,
    since: posted.length ? new Date(Math.min(...posted)).toISOString() : null,
    lastGradedAt: graded[0] ? new Date(settledAt(graded[0])).toISOString() : null,
  };
}

/**
 * A short fingerprint of what the record shows, for cache keys and for the
 * link preview image's URL, so a preview refreshes once the record changes.
 */
function version(allBets) {
  const hash = crypto.createHash('sha1');
  for (const bet of allBets) hash.update(`${bet.id}:${bet.status}:${bet.netUnits ?? ''};`);
  return hash.digest('base64url').slice(0, 10);
}

// ── Public links ────────────────────────────────────────────────────────────

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
// No 0/o, 1/i/l: the suffix should survive being read aloud or retyped.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

const isSlug = (value) => typeof value === 'string' && SLUG.test(value);

/** "The Closer" → "the-closer": the readable half of a public link. */
function slugBase(name) {
  const base = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 24)
    .replace(/-+$/, '');
  return base || 'capper';
}

/** A new public link: the name, then five random characters so links cannot be guessed. */
function newSlug(name) {
  const suffix = [...crypto.randomBytes(5)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
  return `${slugBase(name)}-${suffix}`;
}

module.exports = {
  PERIODS, periodOf, periodLabel, buildRecord, statsJson, pickJson, curve, form, splits, version, isImported,
  isSlug, slugBase, newSlug,
};
