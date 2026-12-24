'use strict';

/**
 * /compare: two cappers head to head, as an image with each metric's leader
 * marked (views/compare.js).
 */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS } = require('../config/constants');
const compare = require('../views/compare');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('compare')
    .setDescription('Compare two cappers head to head')
    .addUserOption((option) =>
      option.setName('capper-a').setDescription('First capper').setRequired(true))
    .addUserOption((option) =>
      option.setName('capper-b').setDescription('Second capper').setRequired(true))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: all time)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    return compare.open(interaction, {
      a: interaction.options.getUser('capper-a').id,
      b: interaction.options.getUser('capper-b').id,
      period: interaction.options.getString('period') ?? 'all',
    }, { ephemeral: interaction.options.getBoolean('private') ?? false });
  },
};
