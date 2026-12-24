'use strict';

/** /streaks: the form guide, who is running hot and who is cold (views/form.js). */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS } = require('../config/constants');
const form = require('../views/form');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('streaks')
    .setDescription('See which cappers are hot and which are cold')
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: last 30 days)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    return form.open(interaction, { period: interaction.options.getString('period') ?? '30d' },
      { ephemeral: interaction.options.getBoolean('private') ?? false });
  },
};
