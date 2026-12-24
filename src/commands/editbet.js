'use strict';

/**
 * /editbet — fix a pending pick in place.
 *
 * Without this, correcting a typo meant deleting and reposting, which breaks
 * the message link and discards any tails. Only pending picks can be edited:
 * once a slip is graded its numbers are already in someone's record, so
 * changing them retroactively would rewrite history.
 */

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  ButtonStyle,
} = require('discord.js');

const { Betslip } = require('../models');
const { STATUS, COLORS } = require('../config/constants');
const embeds = require('../lib/embeds');
const v2 = require('../lib/v2');
const { ButtonBuilder } = require('../lib/ui');
const customId = require('../lib/customId');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const grading = require('../lib/grading');
const { autocompleteBets, resolveBet } = require('../lib/betLookup');
const { getSettings } = require('../lib/settings');
const { isAdmin } = require('../lib/permissions');
const logger = require('../lib/logger').child('editbet');

const MODAL_TIMEOUT_MS = 5 * 60 * 1000;

function editModal(bet) {
  const input = (id, label, style, value, { required = true, maxLength } = {}) => {
    const builder = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(style)
      .setRequired(required);
    if (value) builder.setValue(String(value));
    if (maxLength) builder.setMaxLength(maxLength);
    return new ActionRowBuilder().addComponents(builder);
  };

  return new ModalBuilder()
    .setCustomId(customId.build('editbet', 'modal', bet.id))
    .setTitle('Edit Pick')
    .addComponents(
      input('title', 'Game / Event', TextInputStyle.Short, bet.title, { maxLength: 100 }),
      input('units', 'Units', TextInputStyle.Short, bet.units, { maxLength: 6 }),
      input('odds', 'Odds', TextInputStyle.Short, bet.americanOdds, { maxLength: 8 }),
      input('link', 'Betslip Link (optional)', TextInputStyle.Short, bet.betslipLink, {
        required: false,
        maxLength: 400,
      }),
      input('description', 'The Pick & Reasoning', TextInputStyle.Paragraph, bet.description, { maxLength: 1000 }),
    );
}

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('editbet')
    .setDescription('Correct a pending pick without reposting it')
    .addStringOption((option) =>
      option
        .setName('bet')
        .setDescription('Which pick (defaults to your most recent pending one)')
        .setAutocomplete(true)
        .setRequired(false)),

  async autocomplete(interaction) {
    // Admins can edit anyone's slip, so they get the full list.
    const choices = await autocompleteBets(interaction, {
      statuses: [STATUS.PENDING],
      ownOnly: !isAdmin(interaction),
    });
    await interaction.respond(choices);
  },

  async execute(interaction) {
    const admin = isAdmin(interaction);
    const { bet, reason } = await resolveBet(interaction);

    if (!bet) {
      const message = {
        'none-found': 'You have no pending picks to edit.',
        'invalid-id': 'That pick reference is invalid. Pick one from the autocomplete list.',
        'not-found': 'That pick is not in this server.',
      }[reason] ?? 'That pick could not be found.';

      return interaction.reply({ embeds: [embeds.error(message)], flags: MessageFlags.Ephemeral });
    }

    if (!grading.canGrade({ bet, userId: interaction.user.id, isAdministrator: admin })) {
      return interaction.reply({
        embeds: [embeds.error('You can only edit your own picks.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (bet.status !== STATUS.PENDING) {
      return interaction.reply({
        embeds: [
          embeds.error(
            'This pick has already been graded, so its numbers are part of the record and cannot be changed. '
            + 'An admin can undo the grade first if it was settled by mistake.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.showModal(editModal(bet));

    const modal = await interaction
      .awaitModalSubmit({
        time: MODAL_TIMEOUT_MS,
        filter: (m) => m.user.id === interaction.user.id
          && customId.parse(m.customId).args[0] === bet.id,
      })
      .catch(() => null);

    if (!modal) return undefined; // timed out; nothing changed

    await modal.deferReply({ flags: MessageFlags.Ephemeral });

    // ── Validate ──────────────────────────────────────────────────────────
    const title = modal.fields.getTextInputValue('title').trim();
    const description = modal.fields.getTextInputValue('description').trim();
    const rawUnits = modal.fields.getTextInputValue('units').trim();
    const rawOdds = modal.fields.getTextInputValue('odds').trim();
    const rawLink = modal.fields.getTextInputValue('link').trim();

    const units = odds.parseUnits(rawUnits);
    if (units === null) {
      return modal.editReply({
        embeds: [embeds.error(`\`${fmt.truncate(rawUnits, 20)}\` is not a valid stake. Use a positive number of units.`)],
      });
    }

    const american = odds.parseAmericanOdds(rawOdds);
    if (american === null) {
      return modal.editReply({
        embeds: [
          embeds.error(
            `\`${fmt.truncate(rawOdds, 20)}\` is not a valid price. Use American odds like \`-110\` `
            + 'or decimal odds like `1.91`.',
          ),
        ],
      });
    }

    let betslipLink = null;
    if (rawLink) {
      try {
        const parsed = new URL(rawLink);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
        betslipLink = parsed.toString();
      } catch {
        return modal.editReply({
          embeds: [embeds.error('The betslip link must be a full URL starting with `http://` or `https://`.')],
        });
      }
    }

    // ── Record what actually changed ──────────────────────────────────────
    const formattedOdds = odds.formatAmerican(american);
    const changes = [];
    if (bet.title !== title) changes.push(`title: "${fmt.truncate(bet.title, 30)}" → "${fmt.truncate(title, 30)}"`);
    if (bet.units !== units) changes.push(`units: ${bet.units} → ${units}`);
    if (bet.americanOdds !== formattedOdds) changes.push(`odds: ${bet.americanOdds} → ${formattedOdds}`);
    if (bet.description !== description) changes.push('description updated');
    if ((bet.betslipLink ?? null) !== betslipLink) changes.push('link updated');

    if (!changes.length) {
      return modal.editReply({ embeds: [embeds.info('Nothing changed — the pick is already as you entered it.')] });
    }

    bet.title = title;
    bet.description = description;
    bet.units = units;
    bet.americanOdds = formattedOdds;
    bet.decimalOdds = odds.americanToDecimal(american);
    bet.betslipLink = betslipLink;
    bet.editedAt = new Date();
    bet.editHistory.push({ by: interaction.user.id, at: new Date(), changes: changes.join('; ') });
    await Betslip.save(bet);

    // ── Repaint the posted card ───────────────────────────────────────────
    const settings = await getSettings(interaction.guildId);
    const message = await grading.fetchSlipMessage(interaction.client, bet);

    let warning = null;
    if (message) {
      await grading
        .renderSlipMessage(message, bet, { settings, client: interaction.client })
        .catch((error) => {
          logger.warn('Could not repaint slip:', error.message);
          warning = 'The saved pick was updated, but the posted message could not be refreshed.';
        });
    } else {
      warning = 'The saved pick was updated, but its message could not be found, so the card still shows the old numbers.';
    }

    logger.info(`${interaction.user.tag} edited ${bet.id}: ${changes.join('; ')}`);

    const card = v2.card(warning ? COLORS.warning : COLORS.success).text(
      '### ✅ Pick updated',
      `**${fmt.clean(fmt.truncate(title, 80))}** · ${units}U at ${formattedOdds} · returns ${odds.totalReturn(units, bet.decimalOdds)}U`,
      '### What changed',
      changes.map((change) => `• ${fmt.clean(change)}`),
      warning ? `-# ⚠️ ${warning}` : null,
    );
    if (message?.url) {
      card.row(new ButtonBuilder().setURL(message.url).setLabel('Jump to the pick').setEmoji('b_link').setStyle(ButtonStyle.Link));
    }
    return modal.editReply(card.toEdit());
  },
};
