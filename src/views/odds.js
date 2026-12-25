'use strict';

/**
 * The /odds calculator: convert a price, price a parlay, or strip the vig
 * from a two-way market. Stake buttons recalculate the payout in place.
 *
 * State: mode (convert | parlay | novig), a (price, or the parlay's prices
 * joined by commas), b (the second side for novig), units.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const odds = require('../lib/odds');
const { mention } = require('../lib/mentions');

const STAKES = [1, 2, 5, 10];
const MAX_LEGS = 12;

let view;

/** Prices from "-110, +120 1.91" as American odds; null entries are invalid. */
const parseList = (raw) => String(raw ?? '').split(/[,\s]+/).map((part) => part.trim()).filter(Boolean)
  .map((part) => ({ raw: part, american: odds.parseAmericanOdds(part) }));

function stakeRow(owner, state) {
  const units = Number(state.units) || 1;
  const buttons = [];
  for (const stake of STAKES) {
    try {
      buttons.push(new ButtonBuilder()
        .setCustomId(view.id(owner, { ...state, units: stake }, stake === units ? '!same' : null))
        .setLabel(`${stake}U`)
        .setStyle(stake === units ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(stake === units));
    } catch {
      return []; // A long parlay can push the custom ID past 100 characters.
    }
  }
  return buttons;
}

/** The stake buttons under a divider, when they fit. */
function withStakes(card, ctx, state) {
  const stakes = stakeRow(ctx.owner, state);
  return stakes.length ? card.divider().row(stakes) : card;
}

function convert(ctx, state) {
  const american = odds.parseAmericanOdds(state.a);
  if (american === null) return null;
  const units = Number(state.units) || 1;
  const decimal = odds.americanToDecimal(american);
  const implied = odds.impliedProbability(american);
  const price = odds.formatAmerican(american);

  const card = v2.card()
    .head(price, { icon: '📈', meta: ['Odds calculator', `${units}U stake`] })
    .text(`**${units}U** returns **${odds.totalReturn(units, decimal)}U** · profit **${fmt.units(odds.profitOnWin(units, decimal))}**`)
    .divider()
    .block('Formats', `American **${price}** · Decimal **${decimal.toFixed(4)}** · Fractional **${(decimal - 1).toFixed(2)}/1**`)
    .block('Break-even', `Win **${fmt.percent(implied * 100, 2)}** of these to stay flat.`,
      `-# ${implied > 0.5
        ? `At ${price} you lay more than you win, so anything under ${fmt.percent(implied * 100, 1)} loses money.`
        : `At ${price} you win more than you risk, so ${fmt.percent(implied * 100, 1)} of these landing is enough.`}`);
  return withStakes(card, ctx, state);
}

function parlay(ctx, state) {
  const legs = parseList(state.a);
  if (legs.length < 2 || legs.length > MAX_LEGS || legs.some((leg) => leg.american === null)) return null;
  const units = Number(state.units) || 1;
  const prices = legs.map((leg) => leg.american);
  const combined = odds.parlayOdds(prices);
  const decimal = odds.americanToDecimal(combined);
  const chances = prices.map((price) => odds.impliedProbability(price));
  const chance = chances.reduce((product, p) => product * p, 1);

  const card = v2.card()
    .head(`${odds.formatAmerican(combined)} · ${legs.length} legs`, { icon: '🧩', meta: ['Parlay calculator', `${units}U stake`] })
    .text(`**${units}U** returns **${odds.totalReturn(units, decimal)}U** · profit **${fmt.units(odds.profitOnWin(units, decimal))}** if every leg lands`)
    .divider()
    .block('Legs', prices.map((price, i) => `\`${String(i + 1).padStart(2)}\` **${odds.formatAmerican(price)}** · ${fmt.percent(chances[i] * 100, 1)} to land`))
    .block('The catch',
      `Every leg lands only **${fmt.percent(chance * 100, 2)}** of the time at these prices, which is exactly what this price pays.`,
      `-# Each leg already carries the book's margin, so stacking ${legs.length} legs multiplies that margin instead of adding it.`);
  return withStakes(card, ctx, state);
}

function novig(ctx, state) {
  const a = odds.parseAmericanOdds(state.a);
  const b = odds.parseAmericanOdds(state.b);
  if (a === null || b === null) return null;
  const fair = odds.noVigProbability(a, b);
  const impliedA = odds.impliedProbability(a);
  const impliedB = odds.impliedProbability(b);
  const margin = (impliedA + impliedB - 1) * 100;
  const side = (price, implied, share) => `Priced ${fmt.percent(implied * 100, 2)} · fair **${fmt.percent(share * 100, 2)}**`
    + ` · fair price **${odds.formatAmerican(odds.decimalToAmerican(1 / share))}**`;

  return v2.card()
    .head('Fair price', { icon: '📐', meta: 'No-vig calculator' })
    .text(`The book is holding **${fmt.percent(margin, 2)}** of margin on this market.`)
    .divider()
    .block(`Side A · ${odds.formatAmerican(a)}`, side(a, impliedA, fair.a))
    .block(`Side B · ${odds.formatAmerican(b)}`, side(b, impliedB, fair.b))
    .divider()
    .foot(`Taking a side at a better price than its fair price is where an edge comes from. ${mention(ctx.client, 'capperstats')} reports the same idea as edge.`);
}

const MODES = { convert, parlay, novig };

view = views.define('odds', {
  keys: ['mode', 'a', 'b', 'units'],
  render: async (ctx, state) => {
    const card = MODES[state.mode]?.(ctx, state);
    return (card ?? v2.notice('Those prices are not valid. Use American odds like `-110` or `+150`, or decimal like `1.91`.', { kind: 'error' })).toMessage();
  },
  actions: { same: (i) => i.deferUpdate() },
});

module.exports = { ...view, parseList, MAX_LEGS };
