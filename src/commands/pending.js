'use strict';

/**
 * /pending: every ungraded pick, oldest first, colour-coded by age
 * (views/pending.js). The manual companion to the reminder sweep.
 */

const { SlashCommandBuilder } = require('discord.js');

const pending = require('../views/pending');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('pending')
    .setDescription('Show picks that are still waiting on a result')
    .addUserOption((option) =>
      option.setName('capper').setDescription('Only this capper (omit for everyone)').setRequired(false))
    .addBooleanOption((option) =>
      option
        .setName('stale-only')
        .setDescription('Only picks older than 24 hours')
        .setRequired(false))
    .addBooleanOption((option) =>
      option.setName('private').setDescription('Show the result only to you').setRequired(false)),

  async execute(interaction) {
    return pending.open(interaction, {
      capper: interaction.options.getUser('capper')?.id ?? null,
      stale: interaction.options.getBoolean('stale-only') ? '1' : null,
      page: 1,
    }, { ephemeral: interaction.options.getBoolean('private') ?? false });
  },
};
