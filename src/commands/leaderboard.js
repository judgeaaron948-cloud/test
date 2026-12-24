'use strict';

/**
 * /leaderboard: every capper ranked, drawn as an image, with menus to change
 * the metric and period and to open any capper's profile. The view lives in
 * views/leaderboard.js.
 */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS, METRICS } = require('../config/constants');
const board = require('../views/leaderboard');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Rank every capper in the server')
    .addStringOption((option) =>
      option
        .setName('metric')
        .setDescription('What to rank by (default: profit)')
        .addChoices(...METRICS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: all time)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addIntegerOption((option) =>
      option
        .setName('min-bets')
        .setDescription('Minimum graded bets to qualify (default: 5)')
        .setMinValue(1)
        .setMaxValue(500)
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    return board.open(interaction, {
      metric: interaction.options.getString('metric') ?? 'profit',
      period: interaction.options.getString('period') ?? 'all',
      min: interaction.options.getInteger('min-bets') ?? 5,
      page: 1,
    }, { ephemeral: interaction.options.getBoolean('private') ?? false });
  },
};
