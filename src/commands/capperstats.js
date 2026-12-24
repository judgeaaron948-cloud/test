'use strict';

/**
 * /capperstats: the profile card for one capper, or for the whole server.
 *
 * Every figure is rebuilt from the betslips on each view, including the period
 * boundaries, so a bot left running past midnight never filters "Today"
 * against the wrong day. The view lives in views/profile.js.
 */

const { SlashCommandBuilder } = require('discord.js');

const { PERIODS } = require('../config/constants');
const profile = require('../views/profile');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('capperstats')
    .setDescription('Detailed performance for a capper, or for the whole server')
    .addUserOption((option) =>
      option.setName('capper').setDescription('Whose stats to show (omit for server-wide)').setRequired(false))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: all time)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    const ephemeral = interaction.options.getBoolean('private') ?? false;
    const period = interaction.options.getString('period') ?? 'all';
    const target = interaction.options.getUser('capper');
    return profile.open(interaction, { target: target?.id ?? null, period }, { ephemeral });
  },
};
