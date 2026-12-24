'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');
const logger = require('../lib/logger').child('commands');

/** Recursively list every .js file under a directory. */
function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() && entry.name.endsWith('.js') ? [full] : [];
  });
}

/**
 * Load every command module into a Collection keyed by command name.
 * A broken file is reported and skipped rather than crashing startup.
 */
function loadCommands(commandsDir = path.join(__dirname, '..', 'commands')) {
  const commands = new Collection();
  const failures = [];

  for (const file of walk(commandsDir)) {
    try {
      // Clear the cache so a reload picks up edits.
      delete require.cache[require.resolve(file)];
      const command = require(file);

      if (!command?.data || typeof command.execute !== 'function') {
        failures.push({ file, reason: 'missing "data" or "execute"' });
        continue;
      }

      commands.set(command.data.name, command);
      logger.debug(`Loaded /${command.data.name}`);
    } catch (error) {
      failures.push({ file, reason: error.message });
    }
  }

  for (const failure of failures) {
    logger.warn(`Skipped ${path.basename(failure.file)}: ${failure.reason}`);
  }

  logger.info(`Loaded ${commands.size} commands${failures.length ? ` (${failures.length} skipped)` : ''}`);
  return commands;
}

module.exports = { loadCommands, walk };
