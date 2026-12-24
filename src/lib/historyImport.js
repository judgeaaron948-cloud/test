'use strict';

/**
 * Rebuild picks from a betting log that only has totals.
 *
 * Some cappers arrive with a record kept elsewhere: totals per bet type, per
 * month and per day, but not the single picks. Every number the bot shows is
 * computed from picks, so the picks are rebuilt from those totals.
 *
 * Exact to the cent: the number of picks, wins, losses and pushes; units
 * risked and profit overall and per bet type; each month's wins, losses, win
 * profit and lost stakes; each day's number of picks and profit, so the
 * profit curve and the daily bars match the log.
 *
 * Rebuilt: which picks won on a given day, each pick's stake and odds (spread
 * around the day's own numbers) and which days the parlays fell on. Where the
 * log shows profit with nothing staked, those wins get a stake moved from the
 * same month's other wins, so the month's total risk stays exact.
 *
 * The log is a text file with three tab-separated sections:
 *
 *   [types]   name, picks, risked, net           (a TOTAL row is ignored)
 *   [months]  "January 2026", win profit, lost stakes, wins, losses, net
 *   [days]    "Jan 1, 2026", picks, risked, net[, running total, ...]
 *
 * Numbers may be written "+3.000", "(4.340)" for negative, or "–" for zero.
 */

const { decimalToAmerican, americanToDecimal, formatAmerican, netUnits } = require('./odds');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Profit per unit staked. A day's wins average between about -830 and +400,
// a single pick between -1250 and +900, a parlay between +100 and +1500.
const DAY_RATIO = { min: 0.12, max: 4 };
const PICK_RATIO = { min: 0.08, max: 9 };
const LEGS_RATIO = { typical: 2.2, min: 1, max: 15 };

const pad = (value) => String(value).padStart(2, '0');
const sum = (list) => list.reduce((total, value) => total + value, 0);

// ── Parsing ─────────────────────────────────────────────────────────────────

/** A logged number in thousandths: "+3.000" → 3000, "(4.340)" → -4340, "–" → 0. */
function milli(text) {
  const raw = String(text ?? '').trim();
  if (!raw || /^[–—-]$/.test(raw)) return 0;
  const negative = /^\(.*\)$/.test(raw) || /^[-−]/.test(raw);
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(raw.replace(/[()+\-−\s,]/g, ''));
  if (!match) throw new Error(`"${text}" is not a number`);
  const value = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return negative ? -value : value;
}

/** Thousandths to cents, rounding half away from zero. */
const toCents = (value) => (Math.sign(value) * Math.floor((Math.abs(value) + 5) / 10)) || 0;

function parseLog(text) {
  const sections = {};
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const head = /^\[(\w+)\]$/.exec(line);
    if (head) {
      current = head[1].toLowerCase();
      sections[current] = [];
      continue;
    }
    if (!current) throw new Error(`This line is outside a section: ${line}`);
    sections[current].push(line.split('\t').map((cell) => cell.trim()));
  }
  for (const name of ['types', 'months', 'days']) {
    if (!sections[name]?.length) throw new Error(`The log has no [${name}] section`);
  }
  const notTotal = (cells) => !/^total/i.test(cells[0]);

  const types = sections.types.filter(notTotal)
    .map((cells) => ({ name: cells[0], bets: Number(cells[1]), risked: toCents(milli(cells[2])), net: milli(cells[3]) }))
    .filter((type) => type.bets > 0);

  const months = sections.months.filter(notTotal).map((cells) => {
    const [, name, year] = /^(\w+) (\d{4})$/.exec(cells[0]) ?? [];
    const index = MONTH_NAMES.indexOf(name);
    if (index < 0) throw new Error(`"${cells[0]}" is not a month`);
    return {
      key: `${year}-${pad(index + 1)}`, name: cells[0], winProfit: milli(cells[1]), lostStakes: milli(cells[2]),
      wins: Number(cells[3]), losses: Number(cells[4]), net: milli(cells[5]),
    };
  });

  const days = sections.days.map((cells) => {
    const [, name, day, year] = /^(\w{3}) (\d{1,2}), (\d{4})$/.exec(cells[0]) ?? [];
    const index = MONTHS.indexOf(name);
    if (index < 0) throw new Error(`"${cells[0]}" is not a date`);
    const date = `${year}-${pad(index + 1)}-${pad(day)}`;
    return {
      date, month: date.slice(0, 7), bets: Number(cells[1]), risked: toCents(milli(cells[2])), net: milli(cells[3]),
      running: cells[4] === undefined ? null : milli(cells[4]),
    };
  });

  for (const row of [...types, ...months, ...days]) {
    for (const key of ['bets', 'wins', 'losses']) {
      if (key in row && !Number.isInteger(row[key])) throw new Error(`"${row.name ?? row.date}": ${key} must be a whole number`);
    }
  }
  return { types, months, days };
}

/** Where the log disagrees with itself. Empty when every total adds up. */
function checkLog(log) {
  const problems = [];
  let running = 0;
  for (const day of log.days) {
    running += day.net;
    if (day.running !== null && day.running !== running) problems.push(`${day.date}: the running total is ${day.running / 1000}, the days add up to ${running / 1000}`);
    if (!day.bets && (day.net || day.risked)) problems.push(`${day.date}: no picks, but ${day.risked / 100}u risked and ${day.net / 1000}u net`);
  }
  for (const month of log.months) {
    const days = log.days.filter((day) => day.month === month.key);
    const net = sum(days.map((day) => day.net));
    if (net !== month.net) problems.push(`${month.name}: the days add up to ${net / 1000}, the month says ${month.net / 1000}`);
    if (month.winProfit - month.lostStakes !== month.net) problems.push(`${month.name}: win profit minus lost stakes is not the month's net`);
    if (month.wins + month.losses > sum(days.map((day) => day.bets))) problems.push(`${month.name}: more wins and losses than picks`);
  }
  const typeBets = sum(log.types.map((type) => type.bets));
  const dayBets = sum(log.days.map((day) => day.bets));
  if (typeBets !== dayBets) problems.push(`the bet types have ${typeBets} picks, the days ${dayBets}`);
  const typeNet = sum(log.types.map((type) => type.net));
  if (typeNet !== running) problems.push(`the bet types net ${typeNet / 1000}, the days ${running / 1000}`);
  return problems;
}

// ── Number helpers ──────────────────────────────────────────────────────────

/** A seeded random number generator (mulberry32), so a rebuild is repeatable. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Split `total` cents into whole parts of at least `min`, in proportion to `weights`. */
function split(total, weights, min = 0) {
  if (!weights.length) {
    if (total) throw new Error(`Nothing to split ${total} between`);
    return [];
  }
  const free = total - min * weights.length;
  if (free < 0) throw new Error(`${total} cannot be split into ${weights.length} parts of at least ${min}`);
  const weightSum = sum(weights);
  const raw = weights.map((weight) => (weightSum > 0 ? (free * weight) / weightSum : free / weights.length));
  const parts = raw.map(Math.floor);
  const order = raw.map((value, index) => [value - Math.floor(value), index]).sort((a, b) => b[0] - a[0]);
  for (let rest = free - sum(parts), k = 0; rest > 0; rest -= 1, k += 1) parts[order[k % order.length][1]] += 1;
  return parts.map((part) => part + min);
}

/** Whole numbers within each item's [lo, hi] adding up to `total`, all at the same point between their bounds. */
function spread(total, items) {
  const low = sum(items.map((item) => item.lo));
  const high = sum(items.map((item) => item.hi));
  if (total < low || total > high) return null;
  const t = high === low ? 0 : (total - low) / (high - low);
  const raw = items.map((item) => item.lo + t * (item.hi - item.lo));
  const out = raw.map(Math.floor);
  let rest = total - sum(out);
  const order = raw.map((value, index) => [value - Math.floor(value), index]).sort((a, b) => b[0] - a[0]);
  for (const [, index] of order) {
    if (rest <= 0) break;
    if (out[index] < items[index].hi) { out[index] += 1; rest -= 1; }
  }
  for (let index = 0; rest > 0 && index < out.length; index += 1) {
    const add = Math.min(rest, items[index].hi - out[index]);
    out[index] += add;
    rest -= add;
  }
  return out;
}

/** Whole numbers near k × each item's `pref`, within [lo, hi], adding up to `total`. */
function fit(total, items) {
  const at = (k) => sum(items.map((item) => Math.min(item.hi, Math.max(item.lo, item.pref * k))));
  if (!items.length || total < at(0) || total > at(1e15)) return null;
  let low = 0;
  let high = 1;
  while (at(high) < total) high *= 2;
  for (let step = 0; step < 200; step += 1) {
    const mid = (low + high) / 2;
    if (at(mid) < total) low = mid;
    else high = mid;
  }
  const raw = items.map((item) => Math.min(item.hi, Math.max(item.lo, item.pref * high)));
  const out = raw.map((value, index) => Math.min(items[index].hi, Math.max(items[index].lo, Math.round(value))));
  let rest = total - sum(out);
  while (rest !== 0) {
    const step = Math.sign(rest);
    const candidates = out.map((value, index) => index)
      .filter((index) => (step > 0 ? out[index] < items[index].hi : out[index] > items[index].lo))
      .sort((a, b) => step * ((raw[b] - out[b]) - (raw[a] - out[a])));
    if (!candidates.length) return null;
    for (const index of candidates) {
      if (rest === 0) break;
      out[index] += step;
      rest -= step;
    }
  }
  return out;
}

// ── Rebuilding ──────────────────────────────────────────────────────────────

/** A month's picks: counts, lost stakes and win profit per day, then each pick. */
function rebuildMonth(month, list, { riskAdjust, vary }) {
  const key = month.name;
  const total = sum(list.map((day) => day.bets));
  const pushes = total - month.wins - month.losses;
  if (pushes < 0) throw new Error(`${key}: ${month.wins} wins and ${month.losses} losses, but only ${total} picks`);
  const lostStakes = toCents(month.lostStakes);
  const winProfit = sum(list.map((day) => day.profit)) + lostStakes;
  const risk = sum(list.map((day) => day.risked)) + riskAdjust;
  const days = list.map((day) => ({ ...day, p: 0, pushStake: 0 }));

  // Pushes go on the days that broke even, so they cannot hide a result.
  let left = pushes;
  for (const day of days.filter((item) => item.profit === 0).sort((a, b) => a.bets - b.bets)) {
    if (!left) break;
    if (day.bets <= left) { day.p = day.bets; left -= day.bets; } else if (day.bets - left >= 2) { day.p = left; left = 0; }
  }
  for (const day of [...days].sort((a, b) => b.bets - a.bets)) {
    if (!left) break;
    const take = Math.min(left, day.bets - day.p - (day.profit === 0 ? 2 : 1));
    if (take > 0) { day.p += take; left -= take; }
  }
  if (left) throw new Error(`${key}: there is nowhere to put ${pushes} pushes`);
  for (const day of days) day.pushStake = day.p === day.bets ? day.risked : Math.round((day.risked * day.p) / day.bets);

  const pool = risk - lostStakes - sum(days.map((day) => day.pushStake));
  if (month.wins && pool < month.wins) throw new Error(`${key}: ${pool / 100}u is left to stake on ${month.wins} wins`);
  const ratio = pool > 0 ? winProfit / pool : 0.9;
  const perWin = month.wins ? winProfit / month.wins : 100;

  // How many picks lost each day, within what the day's result allows.
  for (const day of days) {
    const n = day.bets - day.p;
    const net = day.profit;
    const staked = day.risked - day.pushStake;
    let min = 0;
    let max = n;
    if (!n) max = 0;
    else if (net > 0) max = n - 1;
    else if (net < 0) {
      min = 1;
      if (staked > 0 && -net < staked - 1 && n > 1) max = n - 1; // lost less than it staked: something won
      else if (staked > 0 && Math.abs(-net - staked) <= 1) min = n; // lost all it staked
    } else if (!staked || n === 1) min = n; // nothing staked and nothing won: losses at no stake
    else { min = 1; max = n - 1; }
    const guess = staked > 0
      ? (n * ratio - net / (staked / n)) / (1 + ratio)
      : n - (net > 0 ? Math.max(1, Math.round(net / perWin)) : 0);
    Object.assign(day, { n, staked, minLosses: min, maxLosses: max, guess: Math.min(max, Math.max(min, guess)) });
    day.l = Math.round(day.guess);
  }
  for (let diff = month.losses - sum(days.map((day) => day.l)); diff !== 0;) {
    const step = Math.sign(diff);
    let best = null;
    for (const day of days) {
      if (step > 0 ? day.l >= day.maxLosses : day.l <= day.minLosses) continue;
      const score = step > 0 ? day.guess - day.l : day.l - day.guess;
      if (!best || score > best.score) best = { day, score };
    }
    if (!best) throw new Error(`${key}: the days' results cannot hold ${month.losses} losses`);
    best.day.l += step;
    diff -= step;
  }
  for (const day of days) day.w = day.n - day.l;

  // Lost stakes per day: forced on one-sided days, spread on mixed ones.
  const open = [];
  let fixed = 0;
  for (const day of days) {
    if (!day.l) { day.lost = 0; continue; }
    if (!day.w) { day.lost = -day.profit; fixed += day.lost; continue; }
    const lo = Math.max(0, day.w - day.profit); // every win keeps at least a cent of profit
    const hi = day.staked > 0 ? Math.max(lo, day.staked - day.w) : lo;
    let plo = lo;
    let phi = hi;
    if (day.staked > 0) {
      plo = Math.max(lo, Math.ceil((DAY_RATIO.min * day.staked - day.profit) / (1 + DAY_RATIO.min)));
      phi = Math.min(hi, Math.floor((DAY_RATIO.max * day.staked - day.profit) / (1 + DAY_RATIO.max)));
    }
    open.push({ day, lo, hi, plo, phi });
  }
  const target = lostStakes - fixed;
  let shares = spread(target, open.map((item) => (item.plo <= item.phi ? { lo: item.plo, hi: item.phi } : item)))
    ?? spread(target, open);
  if (!shares && target > sum(open.map((item) => item.hi))) {
    // More was lost than the mixed days staked in the log: the stakes come off the month's wins.
    const extra = target - sum(open.map((item) => item.hi));
    shares = spread(target, open.map((item) => ({ lo: item.lo, hi: item.hi + extra })));
  }
  if (!shares) throw new Error(`${key}: the days cannot hold ${lostStakes / 100}u of lost stakes`);
  open.forEach((item, index) => { item.day.lost = shares[index]; });

  // Stakes on the wins: the month's risk left after losses and pushes, kept
  // near what each day staked in the log, at believable odds.
  const winners = days.filter((day) => day.w);
  for (const day of winners) day.won = day.profit + day.lost;
  const items = winners.map((day) => {
    const lo = Math.max(day.w, Math.ceil(day.won / DAY_RATIO.max));
    const hi = Math.max(lo, Math.floor(day.won / DAY_RATIO.min));
    const logged = day.staked - day.lost;
    const pref = logged >= lo && logged <= hi ? logged : Math.min(hi, Math.max(lo, Math.round(day.won / ratio)));
    return { lo, hi, pref };
  });
  const stakes = winners.length
    ? fit(pool, items) ?? fit(pool, items.map((item, index) => ({ lo: winners[index].w, hi: Infinity, pref: item.pref })))
    : (pool === 0 ? [] : null);
  if (!stakes) throw new Error(`${key}: ${pool / 100}u cannot be staked on its ${month.wins} wins`);
  winners.forEach((day, index) => { day.winStake = stakes[index]; });

  // The picks. Losing and pushed picks get odds like the day's winners; they
  // do not change any total.
  const cosmetic = (base) => americanToDecimal(decimalToAmerican(1 + Math.min(3, Math.max(0.25, base * vary(0.75, 1.35)))));
  const picks = [];
  for (const day of days) {
    const typical = day.w ? day.won / day.winStake : ratio;
    if (day.w) {
      const weights = Array.from({ length: day.w }, () => vary(0.6, 1.4));
      const profits = split(day.won, weights, 1);
      let winStakes = split(day.winStake, weights.map((weight) => weight * vary(0.8, 1.25)), 1);
      const odd = (stake, index) => profits[index] / stake < PICK_RATIO.min || profits[index] / stake > PICK_RATIO.max;
      if (winStakes.some(odd)) winStakes = split(day.winStake, profits, 1);
      profits.forEach((profit, index) => picks.push({ date: day.date, status: 'win', stake: winStakes[index], profit, decimal: 1 + profit / winStakes[index] }));
    }
    if (day.l) {
      for (const stake of split(day.lost, Array.from({ length: day.l }, () => vary(0.6, 1.4)), 0)) {
        picks.push({ date: day.date, status: 'loss', stake, profit: 0, decimal: cosmetic(typical) });
      }
    }
    if (day.p) {
      for (const stake of split(day.pushStake, Array(day.p).fill(1), 0)) {
        picks.push({ date: day.date, status: 'push', stake, profit: 0, decimal: cosmetic(typical) });
      }
    }
  }
  return picks;
}

/** Move a losing pick to `stake`, taking the difference from the day's other losses of the base type. */
function moveLoss(dayPicks, pick, stake, base) {
  const partners = dayPicks.filter((other) => other !== pick && other.status === 'loss' && other.type === base);
  if (!partners.length) return stake === pick.stake;
  const rest = sum(partners.map((other) => other.stake)) - (stake - pick.stake);
  if (rest < 0) return false;
  split(rest, partners.map((other) => other.stake + 1), 0).forEach((value, index) => { partners[index].stake = value; });
  pick.stake = stake;
  return true;
}

/** Move a winning pick to `stake` and `profit`, balancing with the day's other wins of the base type. */
function moveWin(dayPicks, pick, stake, profit, base) {
  const partners = dayPicks.filter((other) => other !== pick && other.status === 'win' && other.type === base);
  if (!partners.length) return false;
  const stakeRest = sum(partners.map((other) => other.stake)) - (stake - pick.stake);
  const profitRest = sum(partners.map((other) => other.profit)) - (profit - pick.profit);
  if (stakeRest < partners.length || profitRest < partners.length) return false;
  const stakes = split(stakeRest, partners.map((other) => other.stake), 1);
  const profits = split(profitRest, partners.map((other) => other.profit), 1);
  if (partners.some((other, index) => profits[index] / stakes[index] < PICK_RATIO.min || profits[index] / stakes[index] > PICK_RATIO.max)) return false;
  partners.forEach((other, index) => Object.assign(other, { stake: stakes[index], profit: profits[index], decimal: 1 + profits[index] / stakes[index] }));
  Object.assign(pick, { stake, profit, decimal: 1 + profit / stake });
  return true;
}

/**
 * Give the picks their bet types. The most common type takes every pick at
 * first; each other type then takes picks whose stakes and profits are
 * moved, within their own day, until the type's totals match the log.
 */
function assignTypes(picks, types, vary) {
  const ordered = [...types].sort((a, b) => b.bets - a.bets);
  const base = ordered[0].name;
  for (const pick of picks) pick.type = base;
  const byDay = new Map();
  for (const pick of picks) byDay.set(pick.date, [...(byDay.get(pick.date) ?? []), pick]);
  const shuffled = (list) => list.map((item) => [vary(0, 1), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

  for (const type of ordered.slice(1).sort((a, b) => a.bets - b.bets)) {
    const net = toCents(type.net);
    const allLost = net === -type.risked;
    if (net < -type.risked) throw new Error(`${type.name}: lost more than it risked`);
    const teaser = /teaser/i.test(type.name);
    const ratio = teaser ? 0.8 : LEGS_RATIO.typical;
    const wins = allLost ? 0 : Math.min(type.bets - 1, Math.max(1, Math.round((net / (type.risked / type.bets) + type.bets) / (1 + ratio))));
    const losses = type.bets - wins;
    const lossRisk = wins
      ? Math.min(type.risked - wins, Math.max(losses, Math.round((ratio * type.risked - net) / (1 + ratio))))
      : type.risked;
    const winRisk = type.risked - lossRisk;
    const winProfit = net + lossRisk;
    if (wins && winProfit < wins) throw new Error(`${type.name}: its numbers do not fit ${wins} wins`);

    const lossStakes = split(lossRisk, Array.from({ length: losses }, () => vary(0.7, 1.3)), losses ? 1 : 0);
    const weights = Array.from({ length: wins }, () => vary(0.7, 1.3));
    const winStakes = split(winRisk, weights, 1);
    let winProfits = split(winProfit, weights.map((weight) => weight * vary(0.6, 1.6)), 1);
    if (winProfits.some((profit, index) => profit / winStakes[index] < LEGS_RATIO.min || profit / winStakes[index] > LEGS_RATIO.max)) {
      winProfits = split(winProfit, winStakes, 1);
    }

    const lossPool = shuffled(picks.filter((pick) => pick.status === 'loss' && pick.type === base
      && byDay.get(pick.date).filter((other) => other.status === 'loss' && other.type === base).length >= 2));
    for (const stake of lossStakes) {
      const index = lossPool.findIndex((pick) => moveLoss(byDay.get(pick.date), pick, stake, base));
      if (index < 0) throw new Error(`${type.name}: no day can take a ${stake / 100}u loss`);
      const [pick] = lossPool.splice(index, 1);
      pick.type = type.name;
      const american = teaser ? -Math.round(vary(110, 135)) : Math.round(vary(160, 520));
      pick.decimal = americanToDecimal(american);
    }

    // Winning parlays land on the richest days: that is where a hit shows up.
    const dayWon = (date) => sum(byDay.get(date).filter((pick) => pick.status === 'win').map((pick) => pick.profit));
    const winPool = picks.filter((pick) => pick.status === 'win' && pick.type === base
      && byDay.get(pick.date).filter((other) => other.status === 'win' && other.type === base).length >= 2)
      .sort((a, b) => dayWon(b.date) - dayWon(a.date) || b.profit - a.profit);
    const targets = winStakes.map((stake, index) => ({ stake, profit: winProfits[index] })).sort((a, b) => b.profit - a.profit);
    const used = new Map();
    for (const target of targets) {
      const index = winPool.findIndex((pick) => (used.get(pick.date) ?? 0) < 2 && moveWin(byDay.get(pick.date), pick, target.stake, target.profit, base));
      if (index < 0) throw new Error(`${type.name}: no day can take a ${target.profit / 100}u win`);
      const [pick] = winPool.splice(index, 1);
      pick.type = type.name;
      used.set(pick.date, (used.get(pick.date) ?? 0) + 1);
    }
  }
}

/**
 * Rebuild every pick in a log.
 *
 * @returns {Array<{date: string, index: number, status: string, type: string, stake: number, profit: number, decimal: number}>}
 *   stake and profit in cents; profit is 0 for losses and pushes
 */
function rebuild(log, { seed = 2026 } = {}) {
  const random = seeded(seed);
  const vary = (low, high) => low + (high - low) * random();

  // Each day's profit in cents, rounded on the running total so every
  // running total, and the year, lands on the log's.
  let running = 0;
  let previous = 0;
  const days = log.days.map((day) => {
    running += day.net;
    const total = toCents(running);
    const entry = { ...day, profit: total - previous };
    previous = total;
    return entry;
  });

  // The bet types are the reference for total risk; the days can be a cent
  // or two out from the log's own rounding, taken off the busiest month.
  const typeRisk = sum(log.types.map((type) => type.risked));
  const dayRisk = sum(days.map((day) => day.risked));
  if (Math.abs(typeRisk - dayRisk) > 5) throw new Error(`The days risk ${dayRisk / 100}u but the bet types ${typeRisk / 100}u`);
  const keys = [...new Set(days.filter((day) => day.bets > 0).map((day) => day.month))];
  const riskOf = (key) => sum(days.filter((day) => day.month === key).map((day) => day.risked));
  const busiest = [...keys].sort((a, b) => riskOf(b) - riskOf(a))[0];

  const picks = [];
  for (const key of keys) {
    const month = log.months.find((row) => row.key === key);
    if (!month) throw new Error(`The log has days in ${key} but no row for that month`);
    picks.push(...rebuildMonth(month, days.filter((day) => day.month === key && day.bets > 0), {
      riskAdjust: key === busiest ? typeRisk - dayRisk : 0, vary,
    }));
  }
  assignTypes(picks, log.types, vary);

  // Each day's picks in a random order, numbered.
  const byDay = new Map();
  for (const pick of picks) byDay.set(pick.date, [...(byDay.get(pick.date) ?? []), pick]);
  const out = [];
  for (const [, list] of [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    list.forEach((pick, index) => out.push({ ...pick, index: index + 1 }));
  }
  return out;
}

// ── Checking ────────────────────────────────────────────────────────────────

/** A rebuilt pick (or a stored betslip) as the stats engine sees it. */
function asBet(pick) {
  if ('units' in pick) return pick;
  return {
    status: pick.status, units: pick.stake / 100, decimalOdds: pick.decimal,
    americanOdds: formatAmerican(decimalToAmerican(pick.decimal)), betType: pick.type,
    createdAt: new Date(`${pick.date}T12:00:00Z`),
  };
}

const netCents = (bet) => Math.round(netUnits(bet.status, bet.units, bet.decimalOdds) * 100);
const stakeCents = (bet) => Math.round(Number(bet.units) * 100);
const dateOf = (bet) => bet.createdAt.toISOString().slice(0, 10);

/**
 * Compare picks (rebuilt, or read back from the database) with the log,
 * using the bot's own payout maths. Returns what does not match.
 */
function compare(log, picks) {
  const bets = picks.map(asBet);
  const problems = [];
  const expect = (label, actual, wanted, tolerance = 0) => {
    if (Math.abs(actual - wanted) > tolerance) problems.push(`${label}: ${actual}, the log has ${wanted}`);
  };
  const status = (list, value) => list.filter((bet) => bet.status === value).length;

  const totalNet = toCents(sum(log.types.map((type) => type.net)));
  expect('picks', bets.length, sum(log.types.map((type) => type.bets)));
  expect('wins', status(bets, 'win'), sum(log.months.map((month) => month.wins)));
  expect('losses', status(bets, 'loss'), sum(log.months.map((month) => month.losses)));
  expect('risked (cents)', sum(bets.map(stakeCents)), sum(log.types.map((type) => type.risked)));
  expect('profit (cents)', sum(bets.map(netCents)), totalNet);

  const base = [...log.types].sort((a, b) => b.bets - a.bets)[0];
  for (const type of log.types) {
    const list = bets.filter((bet) => bet.betType === type.name);
    expect(`${type.name} picks`, list.length, type.bets);
    expect(`${type.name} risked (cents)`, sum(list.map(stakeCents)), type.risked);
    expect(`${type.name} profit (cents)`, sum(list.map(netCents)), toCents(type.net), type === base ? 1 : 0);
  }

  for (const month of log.months) {
    const list = bets.filter((bet) => dateOf(bet).startsWith(month.key));
    expect(`${month.name} wins`, status(list, 'win'), month.wins);
    expect(`${month.name} losses`, status(list, 'loss'), month.losses);
    expect(`${month.name} lost stakes (cents)`, sum(list.filter((bet) => bet.status === 'loss').map(stakeCents)), toCents(month.lostStakes));
    expect(`${month.name} win profit (cents)`, sum(list.filter((bet) => bet.status === 'win').map(netCents)), toCents(month.winProfit), 1);
    expect(`${month.name} profit (cents)`, sum(list.map(netCents)), toCents(month.net), 1);
  }

  let running = 0;
  let previous = 0;
  let drift = 0;
  let driftDays = 0;
  const byDate = new Map();
  for (const bet of bets) byDate.set(dateOf(bet), [...(byDate.get(dateOf(bet)) ?? []), bet]);
  for (const day of log.days) {
    running += day.net;
    const total = toCents(running);
    const list = byDate.get(day.date) ?? [];
    expect(`${day.date} picks`, list.length, day.bets);
    expect(`${day.date} profit (cents)`, sum(list.map(netCents)), total - previous);
    previous = total;
    const staked = sum(list.map(stakeCents));
    if (Math.abs(staked - day.risked) > 1) { drift += Math.abs(staked - day.risked); driftDays += 1; }
  }

  for (const bet of bets) {
    if (!(bet.units >= 0) || !(bet.decimalOdds > 1)) problems.push(`a pick on ${dateOf(bet)} has stake ${bet.units} at ${bet.decimalOdds}`);
    if (bet.status === 'win' && !(bet.units > 0)) problems.push(`a win on ${dateOf(bet)} has no stake`);
  }
  return { problems, driftDays, drift };
}

module.exports = { parseLog, checkLog, rebuild, compare, milli, toCents, split, spread, fit, asBet };
