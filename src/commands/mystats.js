'use strict';

/**
 * /mystats: your own profile card, private by default.
 *
 * The same view /capperstats opens (views/profile.js), aimed at the person
 * running it, so a capper can check their form without posting it.
 */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS } = require('../config/constants');
const profile = require('../views/profile');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('mystats')
    .setDescription('Your own capper profile')
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: all time)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('share').setDescription('Post it to the channel instead of privately').setRequired(false)),

  async execute(interaction) {
    const share = interaction.options.getBoolean('share') ?? false;
    const period = interaction.options.getString('period') ?? 'all';
    return profile.open(interaction, { target: interaction.user.id, period }, { ephemeral: !share });
  },
};
