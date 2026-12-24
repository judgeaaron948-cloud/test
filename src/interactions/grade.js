'use strict';

/**
 * The Win / Push / Loss / Undo buttons under every posted pick.
 *
 * The button's custom ID carries the betslip's ID, so a click can only ever
 * settle the slip it belongs to. All writes go through lib/grading so the
 * buttons and `/settle` share one code path.
 */

const { MessageFlags } = require('discord.js');

const { Betslip } = require('../models');
const { statusMeta } = require('../config/constants');
const embeds = require('../lib/embeds');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const grading = require('../lib/grading');
const { getSettings } = require('../lib/settings');
const { isAdmin } = require('../lib/permissions');

/** The capper's totals after a change, as one line. */
const totals = (bet, s) => `-# ${fmt.clean(bet.capperName ?? 'The capper')} is now \`${fmt.units(s.profit)}\` · ${fmt.record(s)}`
  + ` · ${fmt.signedPercent(s.roi)} ROI · ${fmt.streakBadge(s.streaks.current)}`;

/** A small card in the result's colour, as the private reply to a grade or an undo. */
const replyCard = (interaction, color, lines) => interaction.editReply(v2.card(color).text(lines).toEdit());

async function execute(interaction, action, betslipId) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!Betslip.isValidId(betslipId)) {
    return interaction.editReply({
      embeds: [
        embeds.error(
          'That betslip reference is invalid. It was probably posted by an older version of the bot — '
          + 'grade it with `/settle` instead.',
        ),
      ],
    });
  }

  const bet = await Betslip.findOne({ id: betslipId, guildId: interaction.guildId });
  if (!bet) {
    return interaction.editReply({
      embeds: [embeds.error('This betslip is no longer in the database. It may have been deleted.')],
    });
  }

  const admin = isAdmin(interaction);

  if (!grading.canGrade({ bet, userId: interaction.user.id, isAdministrator: admin })) {
    return interaction.editReply({
      embeds: [embeds.error('Only the capper who posted this pick, or a server admin, can grade it.')],
    });
  }

  const settings = await getSettings(interaction.guildId);

  // ── Undo ────────────────────────────────────────────────────────────────
  if (action === 'undo') {
    if (!admin) {
      return interaction.editReply({ embeds: [embeds.error('Only a server admin can undo a grade.')] });
    }

    const result = await grading.undoGrade({
      bet,
      graderId: interaction.user.id,
      client: interaction.client,
      settings,
      message: interaction.message,
    });

    if (!result.ok) {
      return interaction.editReply({ embeds: [embeds.warning('This pick is already pending.')] });
    }

    return replyCard(interaction, statusMeta('pending').color, [
      `### ↩️ Grade removed`,
      `**${fmt.clean(fmt.truncate(bet.title, 80))}** is pending again, and its **${statusMeta(result.previous).label.toUpperCase()}** `
        + 'has been taken back out of the totals.',
      totals(bet, result.stats),
    ]);
  }

  // ── Grade ───────────────────────────────────────────────────────────────
  if (!grading.OUTCOMES.has(action)) {
    return interaction.editReply({ embeds: [embeds.error('Unknown grading action.')] });
  }

  const result = await grading.gradeBet({
    bet,
    outcome: action,
    graderId: interaction.user.id,
    client: interaction.client,
    settings,
    message: interaction.message,
  });

  if (!result.ok && result.reason === 'already-graded') {
    const meta = statusMeta(bet.status);
    return interaction.editReply({
      embeds: [
        embeds.warning(
          `This pick is already graded **${meta.label.toUpperCase()}** (\`${fmt.units(bet.netUnits)}\`). `
          + 'An admin can reverse it with the Undo Grade button below the slip.',
        ),
      ],
    });
  }

  if (!result.ok) {
    return interaction.editReply({ embeds: [embeds.error('That pick could not be graded.')] });
  }

  const meta = statusMeta(action);
  return replyCard(interaction, meta.color, [
    `### ${meta.emoji} Graded **${meta.label.toUpperCase()}** · \`${fmt.units(result.net)}\``,
    `**${fmt.clean(fmt.truncate(bet.title, 80))}** · ${bet.units}U at ${bet.americanOdds}`,
    totals(bet, result.stats),
  ]);
}

module.exports = { namespace: 'grade', execute };
