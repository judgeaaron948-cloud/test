'use strict';

/**
 * Odds mathematics. Every conversion and payout calculation in the bot lives
 * here so the numbers can never disagree between two screens.
 *
 * Conventions:
 *   - American odds are stored as a signed integer string, e.g. "+150", "-200".
 *   - Decimal odds are the total return per 1 unit staked, so +150 → 2.5.
 *   - Profit excludes the returned stake: 1u at 2.5 decimal wins 1.5u.
 */

/** Round to a fixed number of decimals without floating point dust. */
const round = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

/**
 * Parse loose user input into a signed American integer.
 * Accepts "+150", "150", "-200", " +150 ", and decimal odds like "2.50"
 * (anything with a dot between 1 and 100 is treated as decimal and converted).
 * Returns null when the input cannot be a real price.
 */
function parseAmericanOdds(input) {
  if (input === null || input === undefined) return null;

  const raw = String(input).trim().replace(/,/g, '');
  if (!raw) return null;

  // Decimal odds path — "2.5", "1.91"
  if (/^\d+\.\d+$/.test(raw)) {
    const decimal = Number(raw);
    if (!Number.isFinite(decimal) || decimal <= 1 || decimal > 1000) return null;
    return decimalToAmerican(decimal);
  }

  if (!/^[-+]?\d+$/.test(raw)) return null;

  const value = Number(raw);
  if (!Number.isFinite(value)) return null;

  // A price between -100 and +100 does not exist in American format.
  if (value > -100 && value < 100) return null;

  return value;
}

/** American → decimal. Returns null for invalid input. */
function americanToDecimal(american) {
  const odds = typeof american === 'number' ? american : parseAmericanOdds(american);
  if (odds === null) return null;
  if (odds > 0) return round(odds / 100 + 1, 4);
  return round(100 / Math.abs(odds) + 1, 4);
}

/** Decimal → American, rounded to the nearest whole price. */
function decimalToAmerican(decimal) {
  const value = Number(decimal);
  if (!Number.isFinite(value) || value <= 1) return null;
  if (value >= 2) return Math.round((value - 1) * 100);
  return Math.round(-100 / (value - 1));
}

/** Render a signed American price, e.g. 150 → "+150". */
function formatAmerican(american) {
  const odds = typeof american === 'number' ? american : parseAmericanOdds(american);
  if (odds === null) return '—';
  return odds > 0 ? `+${odds}` : String(odds);
}

/**
 * Break-even win probability baked into a price.
 * -110 → 0.5238 (52.38% of these must win to stay flat).
 */
function impliedProbability(american) {
  const decimal = americanToDecimal(american);
  if (!decimal) return null;
  return round(1 / decimal, 4);
}

/** Profit (stake excluded) for a winning bet. */
function profitOnWin(units, decimalOdds) {
  const stake = Number(units);
  const decimal = Number(decimalOdds);
  if (!Number.isFinite(stake) || !Number.isFinite(decimal)) return 0;
  return round(stake * (decimal - 1), 2);
}

/** Total returned to the bettor on a win, stake included. */
function totalReturn(units, decimalOdds) {
  const stake = Number(units);
  if (!Number.isFinite(stake)) return 0;
  return round(stake + profitOnWin(stake, decimalOdds), 2);
}

/**
 * Net unit result for a settled bet.
 * win → +profit, loss → -stake, push/void/pending → 0.
 */
function netUnits(status, units, decimalOdds) {
  const stake = Number(units) || 0;
  switch (status) {
    case 'win':
      return profitOnWin(stake, decimalOdds);
    case 'loss':
      return round(-stake, 2);
    default:
      return 0;
  }
}

/** Combine legs into a parlay price. Accepts American odds, returns American. */
function parlayOdds(americanLegs = []) {
  const decimals = americanLegs.map(americanToDecimal).filter((d) => d !== null);
  if (!decimals.length) return null;
  const combined = decimals.reduce((acc, d) => acc * d, 1);
  return decimalToAmerican(combined);
}

/**
 * Remove the book's margin from a two-way market to get a fair price.
 * Useful for showing "no-vig" context next to a posted line.
 */
function noVigProbability(americanA, americanB) {
  const probA = impliedProbability(americanA);
  const probB = impliedProbability(americanB);
  if (probA === null || probB === null) return null;
  const overround = probA + probB;
  if (overround <= 0) return null;
  return { a: round(probA / overround, 4), b: round(probB / overround, 4) };
}

/** Validate a unit stake: positive, finite, and not absurd. */
function parseUnits(input, { max = 100 } = {}) {
  const value = Number(String(input ?? '').trim().replace(/[u,]/gi, ''));
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value > max) return null;
  return round(value, 2);
}

module.exports = {
  round,
  parseAmericanOdds,
  parseUnits,
  americanToDecimal,
  decimalToAmerican,
  formatAmerican,
  impliedProbability,
  profitOnWin,
  totalReturn,
  netUnits,
  parlayOdds,
  noVigProbability,
};
