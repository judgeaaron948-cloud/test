'use strict';

const { Events } = require('discord.js');
const hq = require('../hq');

/** The bot was removed from a server (or it went unavailable): tell HQ. */
module.exports = {
  name: Events.GuildDelete,
  async execute(client, guild) {
    // An outage makes a guild unavailable without the bot leaving it.
    if (guild.available === false) return;
    await hq.guild(client, guild, false);
  },
};
