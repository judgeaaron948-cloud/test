'use strict';

/**
 * Live changes, for the dashboard.
 *
 * The models announce that a server's picks, cappers or settings changed, and
 * every dashboard watching that server refreshes. This lives in the bot's own
 * process, so a pick posted with /betslip and a grade pressed in Discord show
 * up on the dashboard the moment they are saved.
 */

const { EventEmitter } = require('node:events');

const bus = new EventEmitter();
bus.setMaxListeners(0);

/**
 * Announce a change. Listeners run on the next turn of the event loop, so a
 * slow or failing listener never holds up the write that caused it.
 *
 * @param {string} guildId
 * @param {'picks'|'cappers'|'settings'} kind
 */
function publish(guildId, kind, detail = {}) {
  if (!guildId) return;
  const event = { guildId: String(guildId), kind, ...detail, at: Date.now() };
  setImmediate(() => {
    try {
      bus.emit('change', event);
    } catch {
      // A broken listener must never break a write.
    }
  });
}

/** Listen for changes. Returns a function that stops listening. */
function subscribe(listener) {
  bus.on('change', listener);
  return () => bus.off('change', listener);
}

const listenerCount = () => bus.listenerCount('change');

module.exports = { publish, subscribe, listenerCount };
