'use strict';

/** /ping: latency, uptime and database health, with a Refresh button (views/status.js). */

const { SlashCommandBuilder } = require('discord.js');

const status = require('../views/status');

module.exports = {
  cooldown: 5,
  guildOnly: false,

  data: new SlashCommandBuilder().setName('ping').setDescription('Check latency, uptime, and database health'),

  async execute(interaction) {
    return status.open(interaction, {});
  },
};
