'use strict';

const fs = require('node:fs');
const path = require('node:path');
const logger = require('../lib/logger').child('events');

/**
 * Wire every module in src/events to its Discord event.
 * Each module exports { name, once?, execute(client, ...args) }.
 */
function loadEvents(client, eventsDir = path.join(__dirname, '..', 'events')) {
  if (!fs.existsSync(eventsDir)) return 0;

  const files = fs.readdirSync(eventsDir).filter((file) => file.endsWith('.js'));
  let count = 0;

  for (const file of files) {
    const event = require(path.join(eventsDir, file));
    if (!event?.name || typeof event.execute !== 'function') {
      logger.warn(`Skipped ${file}: missing "name" or "execute"`);
      continue;
    }

    const bound = (...args) => event.execute(client, ...args);
    if (event.once) client.once(event.name, bound);
    else client.on(event.name, bound);

    count += 1;
    logger.debug(`Bound ${event.name}${event.once ? ' (once)' : ''}`);
  }

  logger.info(`Bound ${count} event listeners`);
  return count;
}

module.exports = { loadEvents };
