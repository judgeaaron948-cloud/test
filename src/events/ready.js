'use strict';

const { Events, ActivityType } = require('discord.js');
const { Betslip, Capper } = require('../models');
const reminders = require('../services/reminders');
const slips = require('../services/slips');
const hq = require('../hq');
const live = require('../hq/live');
const serverConfig = require('../server/config');
const logger = require('../lib/logger').child('ready');

/** Rotate the bot's presence so it always shows live numbers. */
async function refreshPresence(client) {
  try {
    const [pending, cappers] = await Promise.all([
      Betslip.count({ status: 'pending' }),
      Capper.count({ active: true }),
    ]);

    const options = [
      { name: `${pending} pending ${pending === 1 ? 'pick' : 'picks'}`, type: ActivityType.Watching },
      { name: `${cappers} cappers grinding`, type: ActivityType.Watching },
      { name: `/help · ${client.guilds.cache.size} servers`, type: ActivityType.Listening },
    ];

    const choice = options[Math.floor(Date.now() / 60_000) % options.length];
    client.user.setPresence({ activities: [choice], status: 'online' });
  } catch (error) {
    logger.debug('Presence refresh skipped:', error.message);
  }
}

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    logger.banner([
      `BetBuddies online as ${client.user.tag}`,
      `Servers: ${client.guilds.cache.size}  ·  Commands: ${client.commands.size}`,
      `discord.js ${require('discord.js').version}  ·  Node ${process.version}`,
    ]);
    logger.info(slips.enabled()
      ? `Slip links on: reply to a pick with @${client.user.username} and a book`
      : 'Slip links off: set UNABATED_API_KEY to turn them on');

    // Command IDs make the mentions in /help clickable.
    await client.application.commands.fetch().catch((error) => logger.warn('Could not fetch command IDs:', error.message));

    // HQ: build any missing channels, say hello, start the live boards.
    if (hq.HQ()) {
      const built = await hq.setup(client).catch((error) => ({ ok: false, reason: error.message }));
      if (!built.ok) logger.warn(`HQ server not ready: ${built.reason}`);
      else if (built.created.length) logger.info(`HQ: created ${built.created.join(', ')}`);
      await hq.status(client, {
        title: '🟢 BetBuddies is online',
        lines: [`**${client.guilds.cache.size}** servers · **${client.commands.size}** commands · discord.js ${require('discord.js').version} · Node ${process.version}`],
      });
      // Once, when HQ is new: the servers the bot was already in.
      const hqConfig = await serverConfig.getConfig(hq.HQ(), { fresh: true }).catch(() => null);
      if (built.ok && hqConfig && !hqConfig.options.hq_servers_listed) {
        if (await hq.serverList(client)) await serverConfig.merge(hq.HQ(), 'options', { hq_servers_listed: true });
      }
      live.start(client);
    }

    await refreshPresence(client);
    const timer = setInterval(() => refreshPresence(client), 5 * 60 * 1000);
    timer.unref?.();

    reminders.start(client);
  },
};
