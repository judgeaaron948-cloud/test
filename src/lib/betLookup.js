'use strict';

/**
 * Finding a specific betslip from a slash command.
 *
 * Users should never have to paste a database ID, so `/editbet`,
 * `/deletebet`, and `/settle` all autocomplete over the caller's recent picks
 * and pass the ID through as the option's hidden value.
 */

const { Betslip } = require('../models');
const { STATUS, LIMITS, sportEmoji, statusMeta } = require('../config/constants');
const fmt = require('./format');

/** Label shown in the autocomplete dropdown. Discord caps these at 100 chars. */
function choiceLabel(bet) {
  const meta = statusMeta(bet.status);
  const age = fmt.truncate(timeAgo(bet.createdAt), 12);
  const label = `${meta.emoji} ${sportEmoji(bet.sport)} ${bet.title} · ${bet.units}U @ ${bet.americanOdds} · ${age}`;
  return fmt.truncate(label, 100);
}

/** Short relative age, e.g. "3h ago". Autocomplete cannot render timestamps. */
function timeAgo(date) {
  const ms = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Autocomplete handler body: list the slips this user may act on.
 *
 * @param {object} interaction
 * @param {object} options
 * @param {string[]} options.statuses   which statuses to offer
 * @param {boolean} options.ownOnly     restrict to the caller's own picks
 */
async function autocompleteBets(interaction, { statuses = [STATUS.PENDING], ownOnly = true } = {}) {
  const focused = interaction.options.getFocused()?.toLowerCase() ?? '';

  const query = {
    guildId: interaction.guildId,
    status: statuses,
    // Slips whose message never went out cannot be acted on.
    posted: true,
  };
  if (ownOnly) query.capperId = interaction.user.id;

  const bets = await Betslip.find(query, { order: 'desc', limit: 60 });

  const matches = bets.filter((bet) => {
    if (!focused) return true;
    return (
      bet.title.toLowerCase().includes(focused)
      || bet.sport.toLowerCase().includes(focused)
      || bet.platform.toLowerCase().includes(focused)
      || bet.betType.toLowerCase().includes(focused)
    );
  });

  return matches.slice(0, LIMITS.autocompleteChoices).map((bet) => ({
    name: choiceLabel(bet),
    value: bet.id,
  }));
}

/**
 * Resolve the `bet` option to a betslip.
 *
 * When the option is omitted we fall back to the caller's own most recent
 * pending pick, which is what someone fixing a typo almost always wants.
 * Callers check ownership and status of an explicitly chosen pick.
 *
 * @returns {Promise<{bet: object|null, reason: string|null}>}
 */
async function resolveBet(interaction, { optionName = 'bet' } = {}) {
  const raw = interaction.options.getString(optionName);

  if (!raw) {
    // The option says "defaults to your most recent pending one", and that
    // holds for admins too: never fall back to someone else's pick.
    const latest = await Betslip.findOne(
      { guildId: interaction.guildId, capperId: interaction.user.id, status: STATUS.PENDING, posted: true },
      { order: 'desc' },
    );
    return { bet: latest, reason: latest ? null : 'none-found' };
  }

  if (!Betslip.isValidId(raw)) {
    return { bet: null, reason: 'invalid-id' };
  }

  // Scope the lookup to the guild so an ID from another server cannot be used.
  const bet = await Betslip.findOne({ id: raw, guildId: interaction.guildId });
  if (!bet) return { bet: null, reason: 'not-found' };

  return { bet, reason: null };
}

module.exports = { autocompleteBets, resolveBet, choiceLabel, timeAgo };
