'use strict';

const { Events } = require('discord.js');
const hq = require('../hq');

/** The bot was added to a server: tell HQ. */
module.exports = {
  name: Events.GuildCreate,
  async execute(client, guild) {
    await hq.guild(client, guild, true);
  },
};
