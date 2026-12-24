'use strict';

/** /cappers: the roster, best first, with a menu that opens any profile (views/roster.js). */

const { SlashCommandBuilder } = require('discord.js');

const roster = require('../views/roster');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('cappers')
    .setDescription('List every capper registered in this server')
    .addBooleanOption((option) =>
      option.setName('include-inactive').setDescription('Also show deactivated cappers').setRequired(false)),

  async execute(interaction) {
    return roster.open(interaction, { inactive: interaction.options.getBoolean('include-inactive') ? '1' : null, page: 1 });
  },
};
