'use strict';

/**
 * Tail / fade buttons. Members signal whether they are following a pick,
 * which gives cappers engagement feedback without extra commands.
 */

const { MessageFlags } = require('discord.js');

const { Betslip } = require('../models');
const { STATUS, EMOJI } = require('../config/constants');
const embeds = require('../lib/embeds');
const grading = require('../lib/grading');
const { getSettings } = require('../lib/settings');
const logger = require('../lib/logger').child('tail');

async function execute(interaction, action, betslipId) {
  // Acknowledge first: Discord allows three seconds, and the lookups below go
  // to a remote database.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (!Betslip.isValidId(betslipId)) {
    return interaction.editReply({ embeds: [embeds.error('That pick reference is invalid.')] });
  }

  const settings = await getSettings(interaction.guildId);
  if (settings && settings.allowTailing === false) {
    return interaction.editReply({ embeds: [embeds.warning('Tailing is turned off in this server.')] });
  }

  const bet = await Betslip.findOne({ id: betslipId, guildId: interaction.guildId });
  if (!bet) {
    return interaction.editReply({ embeds: [embeds.error('This pick is no longer in the database.')] });
  }

  if (bet.status !== STATUS.PENDING) {
    return interaction.editReply({
      embeds: [embeds.warning('This pick has already been graded, so it can no longer be tailed.')],
    });
  }

  const userId = interaction.user.id;
  const wantsTail = action === 'tail';
  const side = wantsTail ? 'tail' : 'fade';
  const target = wantsTail ? 'tailedBy' : 'fadedBy';

  // A user holds at most one position, and clicking the same side removes it.
  const alreadyOnThisSide = bet[target].includes(userId);

  const updated = alreadyOnThisSide
    ? await Betslip.leaveSide(bet.id, userId, side)
    : await Betslip.takeSide(bet.id, userId, side);

  if (!updated) {
    return interaction.editReply({ embeds: [embeds.error('This pick is no longer in the database.')] });
  }

  // Rebuild the whole card from the stored slip, so the counts and the
  // layout can never disagree, and an older embed pick moves to the new card.
  await grading.renderSlipMessage(interaction.message, updated, { settings, client: interaction.client })
    .catch((error) => logger.warn('Could not refresh tail counts:', error.message));

  const verb = alreadyOnThisSide
    ? 'removed your position on'
    : wantsTail
      ? 'tailed'
      : 'faded';

  return interaction.editReply({
    embeds: [
      embeds.info(
        `${EMOJI.check} You ${verb} this pick. `
        + `Currently **${updated.tailedBy.length}** tailing and **${updated.fadedBy.length}** fading.`,
      ),
    ],
  });
}

module.exports = { namespace: 'tail', execute };
