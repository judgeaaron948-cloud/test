'use strict';

/**
 * /deletebet — remove a pick posted by mistake.
 *
 * Graded slips are admin-only and warn that the capper's record will change,
 * because deleting a settled bet silently rewrites their profit and ROI.
 */

const { SlashCommandBuilder, MessageFlags, ComponentType } = require('discord.js');
const crypto = require('node:crypto');

const { Betslip, Capper } = require('../models');
const { STATUS, COLORS, statusMeta } = require('../config/constants');
const embeds = require('../lib/embeds');
const v2 = require('../lib/v2');
const components = require('../lib/components');
const customId = require('../lib/customId');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const grading = require('../lib/grading');
const { autocompleteBets, resolveBet } = require('../lib/betLookup');
const { isAdmin } = require('../lib/permissions');
const logger = require('../lib/logger').child('deletebet');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('deletebet')
    .setDescription('Delete a pick that should not have been posted')
    .addStringOption((option) =>
      option
        .setName('bet')
        .setDescription('Which pick (defaults to your most recent pending one)')
        .setAutocomplete(true)
        .setRequired(false))
    .addBooleanOption((option) =>
      option
        .setName('keep-message')
        .setDescription('Leave the Discord message in place and only remove the record')
        .setRequired(false)),

  async autocomplete(interaction) {
    const admin = isAdmin(interaction);
    const choices = await autocompleteBets(interaction, {
      // Admins may also clear out graded slips.
      statuses: admin ? [STATUS.PENDING, STATUS.WIN, STATUS.LOSS, STATUS.PUSH] : [STATUS.PENDING],
      ownOnly: !admin,
    });
    await interaction.respond(choices);
  },

  async execute(interaction) {
    const admin = isAdmin(interaction);
    const keepMessage = interaction.options.getBoolean('keep-message') ?? false;

    const { bet, reason } = await resolveBet(interaction);

    if (!bet) {
      const message = {
        'none-found': 'You have no pending picks to delete.',
        'invalid-id': 'That pick reference is invalid. Pick one from the autocomplete list.',
        'not-found': 'That pick is not in this server.',
      }[reason] ?? 'That pick could not be found.';

      return interaction.reply({ embeds: [embeds.error(message)], flags: MessageFlags.Ephemeral });
    }

    if (!grading.canGrade({ bet, userId: interaction.user.id, isAdministrator: admin })) {
      return interaction.reply({
        embeds: [embeds.error('You can only delete your own picks.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (bet.status !== STATUS.PENDING && !admin) {
      return interaction.reply({
        embeds: [embeds.error('Graded picks can only be deleted by an admin, because removing one changes your record.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    // ── Confirm ───────────────────────────────────────────────────────────
    const meta = statusMeta(bet.status);
    const token = crypto.randomBytes(4).toString('hex');
    const graded = bet.status !== STATUS.PENDING;

    // The prompt is a V2 card, so its later edits are V2 as well.
    await interaction.reply(v2.card(COLORS.warning).text(
      '### 🗑️ Delete this pick?',
      `**${fmt.clean(fmt.truncate(bet.title, 80))}** · ${meta.emoji} ${meta.label} · \`${bet.units}U @ ${bet.americanOdds}\``,
      `-# ${bet.sport} · ${bet.betType} · ${bet.platform} · posted ${fmt.relative(bet.createdAt)}`,
      graded
        ? `⚠️ It is graded **${meta.label.toUpperCase()}** for \`${fmt.units(bet.netUnits)}\`. Deleting it removes that result from the capper's profit, ROI and record.`
        : null,
    ).row(components.confirmRow(token, { confirmLabel: 'Delete it' })).toMessage({ ephemeral: true }));

    const prompt = await interaction.fetchReply();
    const click = await prompt
      .awaitMessageComponent({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === interaction.user.id && customId.parse(i.customId).args[0] === token,
        time: 30_000,
      })
      .catch(() => null);

    if (!click || customId.parse(click.customId).action === 'no') {
      return interaction.editReply(v2.notice(click ? 'Cancelled. The pick is untouched.' : 'Confirmation timed out. Nothing was deleted.').toEdit());
    }

    await click.deferUpdate();

    // ── Delete ────────────────────────────────────────────────────────────
    let messageNote = 'The Discord message was left in place.';

    if (!keepMessage) {
      const message = await grading.fetchSlipMessage(interaction.client, bet);
      if (message) {
        const deleted = await message.delete().then(() => true).catch(() => false);
        messageNote = deleted
          ? 'The posted message was removed too.'
          : 'I could not delete the posted message — check my Manage Messages permission there.';
      } else {
        messageNote = 'The posted message was already gone.';
      }
    }

    await Betslip.deleteById(bet.id);
    const refreshed = await stats.syncCapperCache({ Capper, Betslip }, bet.guildId, bet.capperId);

    logger.warn(`${interaction.user.tag} deleted betslip ${bet.id} (${bet.status})`);

    return interaction.editReply(v2.card(COLORS.success).text(
      `### ✅ Deleted ${fmt.clean(fmt.truncate(bet.title, 80))}`,
      messageNote,
      `-# ${fmt.clean(bet.capperName ?? 'The capper')} is now \`${fmt.units(refreshed.profit)}\` · ${fmt.record(refreshed)} · ${fmt.signedPercent(refreshed.roi)} ROI`,
    ).toEdit());
  },
};
