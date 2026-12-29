'use strict';

/**
 * A second message listener, alongside flood protection, for the owner-only
 * `$` commands (src/lib/devCommands.js). Separate so it can run in DMs with
 * the bot, which the flood listener skips.
 */

const { Events } = require('discord.js');
const devCommands = require('../lib/devCommands');

module.exports = {
  name: Events.MessageCreate,
  async execute(client, message) {
    await devCommands.maybeHandle(client, message).catch(() => {});
  },
};
