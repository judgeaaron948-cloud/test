'use strict';

/**
 * Grading, in one place.
 *
 * The result buttons, `/settle`, and `/editbet` all mutate the same betslips,
 * so the write path lives here rather than inside any one handler. Anything
 * that changes a betslip's outcome must go through `gradeBet` or `undoGrade`,
 * which keeps the stored net result, the audit trail, the posted message, and
 * the capper's cached totals in step.
 */

const { ButtonStyle, MessageFlags } = require('discord.js');

const { Betslip, Capper } = require('../models');
const { STATUS, LIMITS } = require('../config/constants');
const embeds = require('./embeds');
const components = require('./components');
const { pickEmbed, pickCard, resultCard } = require('./pickCard');
const odds = require('./odds');
const stats = require('./stats');
const { playsChannelId } = require('./settings');
const serverConfig = require('../server/config');
const logger = require('./logger').child('grading');

const OUTCOMES = new Set([STATUS.WIN, STATUS.LOSS, STATUS.PUSH]);

/** Fetch the Discord message a slip was posted as, or null if it is gone. */
async function fetchSlipMessage(client, bet) {
  if (!bet.channelId || !bet.messageId || bet.messageId.startsWith('pending-')) return null;

  try {
    const channel = await client.channels.fetch(bet.channelId);
    if (!channel?.isTextBased()) return null;
    return await channel.messages.fetch(bet.messageId);
  } catch (error) {
    logger.debug(`Slip message ${bet.messageId} unavailable: ${error.message}`);
    return null;
  }
}

/**
 * Re-render a slip message from its stored betslip.
 *
 * Rebuilding beats patching the previous embed JSON: an edit or a regrade
 * always produces the same card the pick would have had if it were posted
 * fresh, so nothing can be silently lost.
 */
async function renderSlipMessage(message, bet, { settings, client }) {
  if (!message) return;

  let capperUser = null;
  try {
    capperUser = await client.users.fetch(bet.capperId);
  } catch {
    // Capper may have left or deleted their account; the stored name suffices.
  }

  // A pick posted as a V2 card stays one: Discord cannot take the flag off a
  // message, so it is redrawn in V2.
  if (message.flags?.has?.(MessageFlags.IsComponentsV2)) {
    // No `files` key at all: discord.js turns even `files: []` into an empty
    // attachment list, which would delete the screenshot.
    const { files, ...card } = pickCard(bet, { capperUser, settings }).toMessage();
    void files;
    await message.edit({ ...card, content: null, embeds: [] });
    return;
  }

  // Every other pick gets the pick embed, older embed picks included. The
  // message text (the ping line) and the attachments are left as they are,
  // so the screenshot stays.
  try {
    await message.edit(pickEmbed(bet, { capperUser, settings }));
    return;
  } catch (error) {
    logger.warn(`Could not show ${bet.id} as the pick embed, using the old one: ${error.message}`);
  }

  const rows = [];
  const betId = bet.id;

  // Preserve the sportsbook link button if one was attached.
  const existingLink = message.components
    ?.flatMap((row) => row.components ?? [])
    .find((component) => component.style === ButtonStyle.Link);

  if (existingLink?.url) {
    const emoji = existingLink.emoji?.id
      ? `<:${existingLink.emoji.name}:${existingLink.emoji.id}>`
      : existingLink.emoji?.name;
    rows.push(components.linkRow(existingLink.url, bet.platform, emoji));
  }

  if (bet.status === STATUS.PENDING) {
    rows.push(components.gradeRow(betId));
    if (settings?.allowTailing !== false) {
      rows.push(components.tailRow(betId, {
        tails: bet.tailedBy?.length ?? 0,
        fades: bet.fadedBy?.length ?? 0,
      }));
    }
  } else {
    rows.push(components.gradeRow(betId, { disabled: true, graded: bet.status }));
    rows.push(components.regradeRow(betId));

    // Keep tail counts visible on a settled slip, but no longer clickable.
    if ((bet.tailedBy?.length ?? 0) + (bet.fadedBy?.length ?? 0) > 0) {
      const tails = components
        .tailRow(betId, { tails: bet.tailedBy.length, fades: bet.fadedBy.length })
        .toJSON();
      tails.components = tails.components.map((button) => ({ ...button, disabled: true }));
      rows.push(tails);
    }
  }

  await message.edit({
    embeds: [embeds.betslipCard(bet, { capperUser, settings })],
    components: rows.slice(0, LIMITS.components),
  });
}

/** Announce a graded result in the results channel, when one is configured. */
async function announceResult(client, bet, settings) {
  let channelId = settings?.resultsChannelId;

  // A VIP pick's result goes to the VIP results channel, so it stays VIP.
  const server = bet.guildId ? await serverConfig.getConfig(bet.guildId).catch(() => null) : null;
  if (server?.channels?.vip_picks && bet.channelId === server.channels.vip_picks) {
    channelId = server.channels.vip_results ?? null;
  }

  if (!channelId || channelId === playsChannelId(settings)) return;

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased()) return;

    let capperUser = null;
    try {
      capperUser = await client.users.fetch(bet.capperId);
    } catch { /* stored name is enough */ }

    const jumpUrl = bet.channelId && bet.messageId && !bet.messageId.startsWith('pending-')
      ? `https://discord.com/channels/${bet.guildId}/${bet.channelId}/${bet.messageId}`
      : null;
    await channel.send(resultCard(bet, { capperUser, jumpUrl }).toMessage());
  } catch (error) {
    logger.warn('Could not post to results channel:', error.message);
  }
}

/**
 * Settle a pending betslip.
 *
 * @returns {Promise<{ok: boolean, reason?: string, bet?: object, stats?: object, net?: number}>}
 */
async function gradeBet({ bet, outcome, graderId, client, settings, message = undefined }) {
  if (!OUTCOMES.has(outcome)) return { ok: false, reason: 'invalid-outcome' };
  if (bet.status !== STATUS.PENDING) return { ok: false, reason: 'already-graded', bet };

  const decimalOdds = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
  const net = odds.netUnits(outcome, bet.units, decimalOdds);

  bet.gradeHistory.push({ from: STATUS.PENDING, to: outcome, by: graderId, at: new Date() });
  bet.status = outcome;
  bet.netUnits = net;
  bet.gradedBy = graderId;
  bet.gradedAt = new Date();
  // A settled slip should never trigger a "please grade this" reminder.
  bet.reminderSentAt = null;
  await Betslip.save(bet);

  const capperStats = await stats.syncCapperCache({ Capper, Betslip }, bet.guildId, bet.capperId);

  const slipMessage = message === undefined ? await fetchSlipMessage(client, bet) : message;
  await renderSlipMessage(slipMessage, bet, { settings, client }).catch((error) =>
    logger.warn('Could not re-render slip:', error.message));

  await announceResult(client, bet, settings);
  // Required lazily: hq reaches back into the pick card, which needs this module's callers loaded.
  require('../hq').result(client, bet, { graderId });

  logger.info(`${bet.id} graded ${outcome} (${net}U) by ${graderId}`);
  return { ok: true, bet, stats: capperStats, net };
}

/** Reverse a grade, returning the slip to pending. */
async function undoGrade({ bet, graderId, client, settings, message = undefined }) {
  if (bet.status === STATUS.PENDING) return { ok: false, reason: 'already-pending', bet };

  const previous = bet.status;

  bet.gradeHistory.push({ from: previous, to: STATUS.PENDING, by: graderId, at: new Date() });
  bet.status = STATUS.PENDING;
  bet.netUnits = 0;
  bet.gradedBy = null;
  bet.gradedAt = null;
  await Betslip.save(bet);

  const capperStats = await stats.syncCapperCache({ Capper, Betslip }, bet.guildId, bet.capperId);

  const slipMessage = message === undefined ? await fetchSlipMessage(client, bet) : message;
  await renderSlipMessage(slipMessage, bet, { settings, client }).catch((error) =>
    logger.warn('Could not re-render slip:', error.message));

  logger.info(`${bet.id} grade (${previous}) undone by ${graderId}`);
  return { ok: true, bet, stats: capperStats, previous };
}

/**
 * Who may settle or change a slip: the capper who posted it, or an admin.
 */
function canGrade({ bet, userId, isAdministrator }) {
  return isAdministrator || bet.capperId === userId;
}

module.exports = {
  OUTCOMES,
  fetchSlipMessage,
  renderSlipMessage,
  announceResult,
  gradeBet,
  undoGrade,
  canGrade,
};
