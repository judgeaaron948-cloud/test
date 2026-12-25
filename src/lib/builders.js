'use strict';

/**
 * The /betslip and /parlay builders as V2 cards: a checklist that says what
 * to do next, a live preview of the pick, then the menus and buttons.
 *
 * Once the builder message is V2 every update to it must be too, so the
 * commands use these for the posting, posted, cancelled and timed-out states.
 */

const { ActionRowBuilder, ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('./ui');
const v2 = require('./v2');
const fmt = require('./format');
const odds = require('./odds');
const components = require('./components');
const customId = require('./customId');
const { COLORS, CONFIDENCE_MAP, sportEmoji, platformEmoji, betTypeEmoji } = require('../config/constants');

const safe = (value, max) => fmt.clean(fmt.truncate(String(value ?? ''), max));
const step = (done, label, value) => `${done ? '✅' : '▫️'} **${label}** · ${done ? value : '*not set*'}`;
/** "`1` Chiefs ML · **-150**": a numbered leg with its price. */
const legLine = (leg, i) => `\`${String(i + 1).padStart(2)}\` ${safe(leg.description, 70)} · **${odds.formatAmerican(leg.americanOdds)}**`;
const avatarOf = (user) => user?.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null;

function screenshotLine(state) {
  return state.imageUrl
    ? '✅ **Screenshot** · attached, it shows under the pick'
    : '📎 **Screenshot** · optional, add one with the `image` option';
}

/** The single-pick builder. */
function betslip(state, { user }) {
  const ready = Boolean(state.platform && state.sport && state.betType && state.details);
  const next = !state.platform ? 'choose the sportsbook'
    : !state.sport ? 'choose the sport'
      : !state.betType ? 'choose the bet type'
        : !state.details ? 'press **Pick Details** to enter the line' : null;

  const card = v2.card();
  card.head('New pick', { icon: '🎟️', meta: ready ? 'Ready. Check the preview, then press **Post Pick**.' : `Next: ${next}`, thumbnail: avatarOf(user) });
  card.text(
    step(state.platform, 'Sportsbook', `${platformEmoji(state.platform)} ${state.platform}`),
    step(state.sport, 'Sport', `${sportEmoji(state.sport)} ${state.sport}`),
    step(state.betType, 'Bet type', `${betTypeEmoji(state.betType)} ${state.betType}`),
    step(state.details, 'Pick details', state.details ? `${state.details.unitsValue}U at ${state.details.americanOdds}` : ''),
    screenshotLine(state),
  );

  if (state.details) {
    const { title, description, unitsValue, americanOdds, decimalOdds, betslipLink } = state.details;
    const confidence = CONFIDENCE_MAP[state.confidence] ?? CONFIDENCE_MAP.standard;
    card.divider();
    card.block(
      'Preview',
      `**${safe(title, 100)}**`,
      description ? fmt.quote(safe(description, 240)) : null,
      `🪙 **${unitsValue}U** at **${americanOdds}** · returns **${odds.totalReturn(unitsValue, decimalOdds)}U** · ${confidence.emoji} ${confidence.label}`,
      betslipLink ? `-# Adds a **Place on ${safe(state.platform || 'the book', 30)}** button` : null,
    );
  }

  card.divider();
  for (const row of components.betslipBuilderRows(state)) card.row(row);
  return card;
}

/** The parlay builder. */
function parlay(state, { user, minLegs, maxLegs }) {
  const ready = state.legs.length >= minLegs && state.sport && state.platform && state.stake;
  const combined = state.legs.length >= minLegs ? odds.parlayOdds(state.legs.map((leg) => leg.americanOdds)) : null;
  const decimal = combined === null ? null : odds.americanToDecimal(combined);
  const next = state.legs.length < minLegs ? `add ${minLegs - state.legs.length} more ${fmt.plural(minLegs - state.legs.length, 'leg')}`
    : !state.sport ? 'choose the sport'
      : !state.platform ? 'choose the sportsbook'
        : !state.stake ? 'press **Stake & Title**' : null;

  const card = v2.card();
  card.head('New parlay', { icon: '🧩', meta: ready ? 'Ready. Check the legs, then press **Post Parlay**.' : `Next: ${next}`, thumbnail: avatarOf(user) });
  card.text(
    step(state.legs.length >= minLegs, 'Legs', `${state.legs.length} of up to ${maxLegs}`).replace('*not set*', `${state.legs.length} added, at least ${minLegs} needed`),
    step(state.sport, 'Sport', `${sportEmoji(state.sport)} ${state.sport}`),
    step(state.platform, 'Sportsbook', `${platformEmoji(state.platform)} ${state.platform}`),
    step(state.stake, 'Stake & title', state.stake ? `${state.stake}U · ${safe(state.title, 60)}` : ''),
    screenshotLine(state),
  );

  if (state.legs.length) {
    card.divider();
    card.block(`${state.legs.length} ${fmt.plural(state.legs.length, 'leg')}`, state.legs.map(legLine));
  }
  if (combined !== null) {
    const stake = state.stake ?? 1;
    const chance = state.legs.map((leg) => odds.impliedProbability(leg.americanOdds)).reduce((product, p) => product * p, 1);
    card.text(
      `🪙 **${odds.formatAmerican(combined)}** combined · **${stake}U** returns **${odds.totalReturn(stake, decimal)}U** (profit ${fmt.units(odds.profitOnWin(stake, decimal))})`,
      `-# Every leg must land: ${fmt.percent(chance * 100, 2)} at these prices`,
    );
  }

  card.divider();
  return card;
}

/** The private confirmation once a pick is live, with a jump link. */
function posted(bet, url, { kind = 'Pick', channel = null } = {}) {
  const card = v2.card(COLORS.success).text(
    `### ✅ ${kind} posted`,
    `**${safe(bet.title, 100)}** is live${channel ? ` in ${channel}` : ''}.`,
    `-# ${bet.units}U at ${bet.americanOdds} · returns ${odds.totalReturn(bet.units, bet.decimalOdds)}U${bet.legs?.length ? ` · ${bet.legs.length} legs` : ''}`,
  );
  if (url) card.row(new ButtonBuilder().setURL(url).setLabel('Jump to the pick').setEmoji('b_link').setStyle(ButtonStyle.Link));
  return card;
}

/** Re-export so the parlay command can add its own rows under the card. */
const addRows = (card, rows) => {
  for (const row of rows) card.row(row instanceof ActionRowBuilder ? row : new ActionRowBuilder(row));
  return card;
};

module.exports = { betslip, parlay, posted, addRows, customId };
