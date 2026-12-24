'use strict';

/**
 * /settle: grade several pending picks at once.
 *
 * A capper with ten open slips should not have to scroll the plays channel
 * hunting for buttons. Select the picks that share an outcome, apply it, and
 * every posted card is repainted through the same code path the buttons use.
 * The picker is a V2 card, so every update to it is V2 as well.
 */

const { SlashCommandBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { StringSelectMenuBuilder, StringSelectMenuOptionBuilder, ButtonBuilder } = require('../lib/ui');

const { Betslip } = require('../models');
const { STATUS, COLORS, LIMITS, sportEmoji, statusMeta } = require('../config/constants');
const embeds = require('../lib/embeds');
const v2 = require('../lib/v2');
const customId = require('../lib/customId');
const fmt = require('../lib/format');
const odds = require('../lib/odds');
const grading = require('../lib/grading');
const { getSettings } = require('../lib/settings');
const { isAdmin } = require('../lib/permissions');
const logger = require('../lib/logger').child('settle');

const PICKER_TIMEOUT_MS = 5 * 60 * 1000;
const safe = (value, max) => fmt.clean(fmt.truncate(String(value ?? ''), max));

/** Select menu listing the pending slips this user may settle. */
function betPicker(bets, selected = []) {
  const options = bets.slice(0, LIMITS.selectOptions).map((bet) => new StringSelectMenuOptionBuilder()
    .setLabel(fmt.truncate(`${bet.title} · ${bet.units}U @ ${bet.americanOdds}`, 100))
    .setValue(bet.id)
    .setDescription(fmt.truncate(`${bet.capperName ? `${bet.capperName} · ` : ''}${bet.sport} · ${bet.betType} · ${bet.platform}`, 100))
    .setEmoji(sportEmoji(bet.sport))
    .setDefault(selected.includes(bet.id)));

  return new StringSelectMenuBuilder()
    .setCustomId(customId.build('settle', 'pick'))
    .setPlaceholder(`Choose picks to grade (${bets.length} pending)`)
    .setMinValues(1)
    .setMaxValues(options.length)
    .addOptions(options);
}

/** Outcome buttons, disabled until something is selected. */
function outcomeButtons(disabled) {
  const button = (outcome, label, emoji, style) => new ButtonBuilder()
    .setCustomId(customId.build('settle', outcome))
    .setLabel(label)
    .setEmoji(emoji)
    .setStyle(style)
    .setDisabled(disabled);

  return [
    button(STATUS.WIN, 'Mark Win', '🟢', ButtonStyle.Success),
    button(STATUS.PUSH, 'Mark Push', '⚪', ButtonStyle.Secondary),
    button(STATUS.LOSS, 'Mark Loss', '🔴', ButtonStyle.Danger),
  ];
}

/** The picker, showing what is selected and what each result would do. */
function pickerCard(bets, selectedIds, { scopeLabel }) {
  const selected = bets.filter((bet) => selectedIds.includes(bet.id));
  const card = v2.card(COLORS.brand).text(
    '## ⚖️ Grade several picks',
    `-# ${scopeLabel} · ${bets.length} pending`,
    'Select every pick that shares a result, then press that result. Picks with different results need a second pass.',
  );

  if (selected.length) {
    const risked = selected.reduce((sum, bet) => sum + bet.units, 0);
    const ifAllWin = selected.reduce((sum, bet) => sum + odds.profitOnWin(bet.units, bet.decimalOdds || odds.americanToDecimal(bet.americanOdds)), 0);
    card.divider();
    card.text(`### Selected (${selected.length})`,
      selected.slice(0, 15).map((bet) => `${sportEmoji(bet.sport)} **${safe(bet.title, 50)}** · \`${bet.units}U @ ${bet.americanOdds}\``),
      selected.length > 15 ? `-# and ${selected.length - 15} more` : null,
      `-# All win \`${fmt.units(ifAllWin)}\` · all lose \`${fmt.units(-risked)}\` · all push \`${fmt.units(0)}\``);
  }

  card.divider();
  card.row(betPicker(bets, selectedIds));
  card.row(outcomeButtons(selectedIds.length === 0));
  return card;
}

/** What happened, once the grades are written. */
function summaryCard(action, results, netTotal) {
  const meta = statusMeta(action);
  return v2.card(meta.color).text(
    `### ${meta.emoji} Bulk Settle Complete`,
    `Graded **${results.graded.length}** ${fmt.plural(results.graded.length, 'pick')} as **${meta.label.toUpperCase()}** for \`${fmt.units(netTotal)}\`.`,
    results.graded.length ? ['### Graded', ...results.graded.slice(0, 20).map((row) => `✅ ${safe(row.title, 50)} · \`${fmt.units(row.net)}\``)] : null,
    results.skipped.length ? ['### Skipped', ...results.skipped.slice(0, 20).map((row) => `⚠️ ${safe(row.title, 50)} · ${row.why}`)] : null,
  );
}

module.exports = {
  cooldown: 5,

  data: new SlashCommandBuilder()
    .setName('settle')
    .setDescription('Grade several pending picks in one go')
    .addUserOption((option) =>
      option
        .setName('capper')
        .setDescription('Settle this capper\'s picks (admins only)')
        .setRequired(false)),

  async execute(interaction) {
    const admin = isAdmin(interaction);
    const requested = interaction.options.getUser('capper');

    if (requested && requested.id !== interaction.user.id && !admin) {
      return interaction.reply({
        embeds: [embeds.error('Only admins can settle someone else\'s picks.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetId = requested?.id ?? (admin && !requested ? null : interaction.user.id);

    const query = { guildId: interaction.guildId, status: STATUS.PENDING, posted: true };
    if (targetId) query.capperId = targetId;

    const bets = await Betslip.find(query, { order: 'asc', limit: LIMITS.selectOptions });

    if (!bets.length) {
      return interaction.reply({
        embeds: [
          embeds.success(
            targetId === interaction.user.id
              ? 'You have no pending picks. Everything is graded.'
              : 'There is nothing pending to settle.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    const scopeLabel = targetId ? `${requested?.username ?? 'Your'} picks` : 'Every capper';
    let selectedIds = [];
    const render = () => pickerCard(bets, selectedIds, { scopeLabel }).toEdit();

    await interaction.reply(pickerCard(bets, selectedIds, { scopeLabel }).toMessage({ ephemeral: true }));
    const picker = await interaction.fetchReply();

    const collector = picker.createMessageComponentCollector({
      filter: (i) => i.user.id === interaction.user.id,
      time: PICKER_TIMEOUT_MS,
    });

    let settled = false;

    collector.on('collect', async (i) => {
      const { action } = customId.parse(i.customId);

      if (action === 'pick') {
        selectedIds = i.values;
        await i.update(render());
        return;
      }

      if (!grading.OUTCOMES.has(action)) return;
      if (!selectedIds.length) {
        await i.reply({ embeds: [embeds.warning('Select at least one pick first.')], flags: MessageFlags.Ephemeral });
        return;
      }

      settled = true;
      collector.stop('settled');
      await i.update(v2.notice(`⏳ Grading ${selectedIds.length} ${fmt.plural(selectedIds.length, 'pick')}…`).toEdit());

      const settings = await getSettings(interaction.guildId);
      const results = { graded: [], skipped: [] };
      let netTotal = 0;

      // Sequential on purpose: each grade edits a message and recomputes the
      // capper cache, and Discord rate limits parallel edits hard.
      for (const id of selectedIds) {
        const bet = await Betslip.findOne({ id, guildId: interaction.guildId });
        if (!bet) {
          results.skipped.push({ title: 'unknown pick', why: 'no longer exists' });
          continue;
        }

        if (!grading.canGrade({ bet, userId: interaction.user.id, isAdministrator: admin })) {
          results.skipped.push({ title: bet.title, why: 'not yours' });
          continue;
        }

        const outcome = await grading.gradeBet({
          bet,
          outcome: action,
          graderId: interaction.user.id,
          client: interaction.client,
          settings,
        });

        if (outcome.ok) {
          results.graded.push({ title: bet.title, net: outcome.net });
          netTotal += outcome.net;
        } else {
          results.skipped.push({ title: bet.title, why: 'already graded' });
        }
      }

      logger.info(`${interaction.user.tag} bulk-graded ${results.graded.length} picks as ${action}`);
      await interaction.editReply(summaryCard(action, results, netTotal).toEdit());
    });

    collector.on('end', async (_collected, endReason) => {
      if (settled || endReason === 'settled') return;
      await interaction
        .editReply(v2.notice('Bulk settle timed out. Nothing was graded.', { kind: 'warning' }).toEdit())
        .catch(() => {});
    });

    return undefined;
  },
};
