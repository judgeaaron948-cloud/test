'use strict';

/**
 * /export — bet history as a CSV attachment.
 *
 * Cappers want their record outside Discord, for a spreadsheet or to prove it
 * elsewhere. The file is generated in memory; nothing is written to disk.
 */

const { SlashCommandBuilder, AttachmentBuilder, MessageFlags } = require('discord.js');

const { Betslip } = require('../models');
const { PERIODS, EMOJI } = require('../config/constants');
const embeds = require('../lib/embeds');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { COLUMNS, betsToCsv } = require('../lib/csv');
const { isAdmin } = require('../lib/permissions');

const MAX_ROWS = 10_000;

module.exports = {
  cooldown: 30,

  data: new SlashCommandBuilder()
    .setName('export')
    .setDescription('Download bet history as a CSV file')
    .addUserOption((option) =>
      option
        .setName('capper')
        .setDescription('Whose history (defaults to your own; admins may export everyone)')
        .setRequired(false))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: all time)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('share').setDescription('Post the file to the channel instead of privately').setRequired(false)),

  async execute(interaction) {
    const share = interaction.options.getBoolean('share') ?? false;
    await interaction.deferReply(share ? {} : { flags: MessageFlags.Ephemeral });

    const admin = isAdmin(interaction);
    const requested = interaction.options.getUser('capper');
    const period = interaction.options.getString('period') ?? 'all';
    const { label: periodLabel } = stats.periodRange(period);

    // Non-admins may only export their own history.
    if (requested && requested.id !== interaction.user.id && !admin) {
      return interaction.editReply({
        embeds: [embeds.error('You can only export your own history. Admins can export anyone\'s.')],
      });
    }

    const scopeUser = requested ?? (admin ? null : interaction.user);

    const query = { guildId: interaction.guildId, ...stats.periodQuery(period) };
    if (scopeUser) query.capperId = scopeUser.id;

    const bets = await Betslip.find(query, { order: 'asc', limit: MAX_ROWS });

    if (!bets.length) {
      return interaction.editReply({
        embeds: [
          embeds.info(
            `No picks to export for **${periodLabel}**`
            + `${scopeUser ? ` from **${scopeUser.username}**` : ''}.`,
          ),
        ],
      });
    }

    const csv = betsToCsv(bets);
    const summary = stats.computeStats(bets);

    const slug = (scopeUser?.username ?? interaction.guild.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'betbuddies';

    const filename = `${slug}-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    const file = new AttachmentBuilder(Buffer.from(csv, 'utf8'), { name: filename });

    const embed = embeds
      .success(
        `Exported **${bets.length}** ${fmt.plural(bets.length, 'pick')} for `
        + `${scopeUser ? `**${scopeUser.username}**` : 'the whole server'}, **${periodLabel}**.`,
      )
      .setTitle(`${EMOJI.chart} Bet History Export`)
      .addFields(
        {
          name: `${EMOJI.ticket} Contents`,
          value: [
            `\`${bets.length}\` rows`,
            `\`${summary.settled}\` graded, \`${summary.pending}\` pending`,
            `\`${COLUMNS.length}\` columns`,
          ].join('\n'),
          inline: true,
        },
        {
          name: `${EMOJI.money} Summary`,
          value: [
            `Profit \`${fmt.units(summary.profit)}\``,
            `Record \`${fmt.record(summary)}\``,
            `ROI \`${fmt.signedPercent(summary.roi)}\``,
          ].join('\n'),
          inline: true,
        },
        {
          name: `${EMOJI.info} Notes`,
          value: 'Includes a `running_profit` column so the curve plots directly. '
            + 'Odds are quoted as text so a spreadsheet does not read `-110` as a negative number.',
          inline: false,
        },
      );

    if (bets.length >= MAX_ROWS) {
      embed.addFields({
        name: `${EMOJI.warn} Truncated`,
        value: `Capped at ${MAX_ROWS.toLocaleString()} rows. Narrow the period to get the rest.`,
        inline: false,
      });
    }

    return interaction.editReply({ embeds: [embed], files: [file] });
  },
};
