'use strict';

/**
 * Button pagination.
 *
 * A paginator registers itself in a short-lived store keyed by a random token
 * that is baked into the button custom IDs. The component router looks the
 * token up, so paginators in the same channel never collide and a restarted
 * bot degrades gracefully instead of throwing.
 */

const crypto = require('node:crypto');
const { MessageFlags } = require('discord.js');
const { paginationRow } = require('./components');
const embeds = require('./embeds');
const logger = require('./logger').child('paginator');

const TTL_MS = 10 * 60 * 1000; // matches Discord's practical interaction window
const store = new Map(); // token → session

/** Drop expired sessions; cheap enough to run on every registration. */
function sweep() {
  const now = Date.now();
  for (const [token, session] of store) {
    if (session.expiresAt <= now) store.delete(token);
  }
}

/**
 * @param {object} options
 * @param {number} options.pageCount
 * @param {(page: number) => Promise<import('discord.js').EmbedBuilder>} options.render
 * @param {string} options.ownerId   user allowed to turn pages
 * @param {boolean} [options.publicNav] let anyone page through
 * @param {Array} [options.extraRows] rows appended under the page controls and
 *   preserved across page turns, e.g. the link buttons on /help
 */
function register({ pageCount, render, ownerId, publicNav = false, page = 1, extraRows = [] }) {
  sweep();
  const token = crypto.randomBytes(6).toString('hex');
  store.set(token, {
    token,
    pageCount,
    render,
    ownerId,
    publicNav,
    page,
    extraRows,
    expiresAt: Date.now() + TTL_MS,
  });
  return token;
}

const get = (token) => {
  const session = store.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    store.delete(token);
    return null;
  }
  return session;
};

/** Build the reply payload for a given page, including any extra rows. */
async function payload(session, page) {
  const embed = await session.render(page);
  const rows = [];

  if (session.pageCount > 1) {
    rows.push(paginationRow({ token: session.token, page, pageCount: session.pageCount }));
  }
  // Extra rows survive page turns; without this, paging away from page one
  // would silently drop things like /help's invite buttons.
  rows.push(...(session.extraRows ?? []));

  return { embeds: [embed], components: rows };
}

/**
 * Convenience wrapper: register a paginator and send page one.
 * Assumes the interaction has already been deferred or replied to.
 */
async function start(interaction, options) {
  const token = register({ ...options, ownerId: options.ownerId ?? interaction.user.id });
  const session = get(token);
  const body = await payload(session, session.page);

  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(body);
  }
  return interaction.reply(body);
}

/** Handle a page button click. Called by the component router. */
async function handle(interaction, action, token) {
  const session = get(token);

  if (!session) {
    return interaction.reply({
      embeds: [embeds.warning('This view has expired. Run the command again to get fresh results.')],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!session.publicNav && interaction.user.id !== session.ownerId) {
    return interaction.reply({
      embeds: [embeds.warning('Only the person who ran this command can turn its pages. Run it yourself for your own copy.')],
      flags: MessageFlags.Ephemeral,
    });
  }

  const moves = {
    first: () => 1,
    prev: () => Math.max(1, session.page - 1),
    next: () => Math.min(session.pageCount, session.page + 1),
    last: () => session.pageCount,
  };

  const next = moves[action]?.() ?? session.page;
  if (next === session.page && action !== 'noop') {
    return interaction.deferUpdate();
  }

  session.page = next;
  session.expiresAt = Date.now() + TTL_MS;

  try {
    await interaction.update(await payload(session, next));
  } catch (error) {
    logger.warn('Failed to update page:', error.message);
  }
  return undefined;
}

/** Split an array into fixed-size pages. */
function chunk(items, size) {
  const pages = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages.length ? pages : [[]];
}

module.exports = { register, get, start, handle, chunk, payload, TTL_MS };
