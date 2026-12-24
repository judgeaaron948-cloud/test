'use strict';

/** /history: every posted pick, newest first, with filters and pages (views/history.js). */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS, SPORTS, STATUS } = require('../config/constants');
const history = require('../views/history');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('history')
    .setDescription('Browse posted picks with filters')
    .addUserOption((option) =>
      option.setName('capper').setDescription('Only this capper (omit for everyone)').setRequired(false))
    .addStringOption((option) =>
      option
        .setName('status')
        .setDescription('Only picks with this result')
        .addChoices(
          { name: 'Pending', value: STATUS.PENDING },
          { name: 'Win', value: STATUS.WIN },
          { name: 'Loss', value: STATUS.LOSS },
          { name: 'Push', value: STATUS.PUSH },
        )
        .setRequired(false))
    .addStringOption((option) =>
      option
        .setName('sport')
        .setDescription('Only this sport')
        .addChoices(...SPORTS.slice(0, 25).map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: last 30 days)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    return history.open(interaction, {
      capper: interaction.options.getUser('capper')?.id ?? null,
      status: interaction.options.getString('status'),
      sport: interaction.options.getString('sport'),
      period: interaction.options.getString('period') ?? '30d',
      page: 1,
    }, { ephemeral: interaction.options.getBoolean('private') ?? false });
  },
};
