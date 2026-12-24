'use strict';

/**
 * Register slash commands with Discord.
 *
 * The previous script wiped every global command and then re-registered them,
 * which left a window where the bot had no commands at all. A single PUT
 * replaces the set atomically, so there is no gap.
 *
 * Usage:
 *   node src/deploy-commands.js            deploy globally (up to 1h to appear)
 *   node src/deploy-commands.js --guild    deploy to GUILD_ID instantly
 *   node src/deploy-commands.js --clear    remove all commands
 */

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { REST, Routes } = require('discord.js');
const logger = require('./lib/logger').child('deploy');
const { loadCommands } = require('./handlers/loadCommands');

const args = process.argv.slice(2);
const guildScoped = args.includes('--guild') || args.includes('-g');
const clear = args.includes('--clear');

async function main() {
  const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;

  if (!DISCORD_TOKEN || !CLIENT_ID) {
    logger.error('DISCORD_TOKEN and CLIENT_ID must be set in .env');
    process.exit(1);
  }

  if (guildScoped && !GUILD_ID) {
    logger.error('--guild was passed but GUILD_ID is not set in .env');
    process.exit(1);
  }

  const route = guildScoped
    ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
    : Routes.applicationCommands(CLIENT_ID);

  const scope = guildScoped ? `guild ${GUILD_ID}` : 'globally';
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);

  if (clear) {
    await rest.put(route, { body: [] });
    logger.info(`Cleared all commands ${scope}.`);
    return;
  }

  const commands = loadCommands();
  const body = commands.map((command) => command.data.toJSON());

  if (!body.length) {
    logger.error('No commands were loaded — nothing to deploy.');
    process.exit(1);
  }

  logger.info(`Deploying ${body.length} commands ${scope}…`);
  const result = await rest.put(route, { body });

  logger.info(`Registered ${result.length} commands ${scope}:`);
  for (const command of result.map((c) => c.name).sort()) {
    logger.info(`  /${command}`);
  }

  if (!guildScoped) {
    logger.info('Global commands can take up to an hour to appear. Use --guild while testing.');
  }
}

main().catch((error) => {
  // Discord's REST errors carry the useful detail in `rawError`.
  logger.error('Deployment failed:', error.message);
  if (error.rawError) logger.error(JSON.stringify(error.rawError, null, 2));
  process.exit(1);
});
