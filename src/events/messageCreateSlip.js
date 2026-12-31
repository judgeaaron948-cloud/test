'use strict';

/**
 * Slip links, the Playbook way: reply to any pick with `@BetBuddies` and a
 * book, and the bot answers with the slip as a ticket image and a button per
 * book that opens it with the bet already in the slip (lib/slipLinks.js reads
 * and lays out, services/slips.js matches, lib/cards/ticket.js draws).
 * Off until UNABATED_API_KEY is set.
 *
 * While the match runs (usually a few seconds) the bot shows as typing, and
 * the answer arrives as one reply. When the web server runs, the slip is
 * saved under a short code and the buttons go through our own /s/ pages
 * (services/slipShares.js); otherwise they use the slip service's links.
 *
 * Reading the message being replied to needs the Message Content intent; a
 * pick the bot posted is read from its stored slip instead.
 */

const { Events, PermissionFlagsBits } = require('discord.js');

const { Betslip } = require('../models');
const slips = require('../services/slips');
const slipShares = require('../services/slipShares');
const slipLinks = require('../lib/slipLinks');
const { renderTicket } = require('../lib/cards/ticket');
const logger = require('../lib/logger').child('slips');

const COOLDOWN_MS = 10_000;
const NOTE_TTL_MS = 8_000;

const recent = new Map(); // user → when they last asked

/** Seconds left before this member may ask again, or 0 (and the ask is counted). */
function cooldownLeft(userId, now = Date.now()) {
  const last = recent.get(userId);
  if (last !== undefined && now - last < COOLDOWN_MS) return Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
  recent.set(userId, now);
  return 0;
}

// Forget quiet members so the map cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [user, at] of recent) if (now - at >= COOLDOWN_MS) recent.delete(user);
}, 60_000).unref?.();

/** Whether the bot may answer in this channel at all. */
function canAnswer(message) {
  const me = message.guild?.members?.me;
  const permissions = me ? message.channel?.permissionsFor?.(me) : null;
  if (!permissions) return true; // unknown here: let Discord decide
  const send = message.channel.isThread?.() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
  return permissions.has([PermissionFlagsBits.ViewChannel, send]);
}

/** Reply, or post plainly when a reply is refused (it needs Read Message History). */
async function send(message, card) {
  try {
    return await message.reply(card.toMessage());
  } catch {
    return message.channel?.send?.(card.toMessage()).catch(() => null) ?? null;
  }
}

/** "BetBuddies is typing…" until stopped. Discord shows it for ten seconds per call. */
function keepTyping(channel) {
  const tick = () => { channel?.sendTyping?.()?.catch?.(() => {}); };
  tick();
  const timer = setInterval(tick, 8_000);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

// One saved page per matched slip, however many people ask about it while it is cached.
const savedCodes = new WeakMap();

/** The slip's code on our own pages, or null while they are not served (or saving failed). */
function codeFor(result, summary, guildId, shares) {
  if (!shares.linkBase()) return Promise.resolve(null);
  if (!savedCodes.has(result)) {
    savedCodes.set(result, shares.create(result, { guildId, lines: summary.lines }).catch((error) => {
      logger.warn(`Slip page not saved: ${error.message}`);
      savedCodes.delete(result);
      return null;
    }));
  }
  return savedCodes.get(result);
}

/**
 * Where the pick is. A reply is about the message replied to: a BetBuddies
 * pick is read from its stored slip, anything else from its text and images.
 *
 * @returns {Promise<{ key: string, source: object } | { card: object }>}
 */
async function findSource(client, message, request, models) {
  if (request.mode === 'inline') {
    return { key: `msg:${message.id}`, source: slipLinks.sourceFromMessage(message, { text: request.text }) };
  }

  const target = await message.fetchReference().catch(() => null);
  if (!target) return { card: slipLinks.missingCard() };

  if (target.author?.id === client.user.id) {
    const bet = await models.Betslip.findOne({ guildId: message.guild.id, messageId: target.id }).catch(() => null);
    if (!bet) return { card: slipLinks.ownMessageCard() };
    return { key: `bet:${bet.id}`, source: slipLinks.sourceFromBet(bet, target) };
  }
  return { key: `msg:${target.id}`, source: slipLinks.sourceFromMessage(target) };
}

/**
 * Answer one message, if it is a slip request.
 *
 * @returns {Promise<boolean>} whether the message was a slip request
 */
async function handle(client, message, {
  service = slips.getService(),
  models = { Betslip },
  shares = slipShares,
  render = renderTicket,
  now = Date.now(),
} = {}) {
  if (!service || !client.user) return false;
  if (!message.guild || message.author?.bot || message.system || message.webhookId) return false;

  const request = slipLinks.readRequest(message, {
    botId: client.user.id,
    botRoleId: message.guild.members?.me?.roles?.botRole?.id ?? null,
  });
  if (!request || !canAnswer(message)) return false;

  if (request.mode === 'help') {
    await send(message, slipLinks.howToCard(client.user.id));
    return true;
  }

  const wait = cooldownLeft(message.author.id, now);
  if (wait) {
    const note = await send(message, slipLinks.cooldownCard(wait));
    if (note?.delete) setTimeout(() => note.delete().catch(() => {}), NOTE_TTL_MS).unref?.();
    return true;
  }

  const found = await findSource(client, message, request, models);
  if (found.card) {
    await send(message, found.card);
    return true;
  }

  const inputs = slipLinks.inputsOf(found.source);
  if (!inputs.length) {
    await send(message, slipLinks.unreadableCard(client.user.id));
    return true;
  }

  const typing = keepTyping(message.channel);
  let card;
  try {
    const result = await service.lookup(found.key, inputs);
    const summary = slipLinks.summarize(result, { book: request.book, pickText: found.source.text });
    let code = null;
    let ticket = null;
    if (summary.books.length) {
      code = await codeFor(result, summary, message.guild.id, shares);
      ticket = await Promise.resolve(render(summary, { code })).catch((error) => {
        logger.warn(`Ticket not drawn: ${error.message}`);
        return null;
      });
    }
    card = slipLinks.resultCard(summary, { links: shares.linksFor(code), ticket, authorId: found.source.authorId });
    logger.info(`${message.author.tag ?? message.author.id} asked for ${request.book?.label ?? 'any book'} in ${message.guild.name ?? message.guild.id}: `
      + `${summary.books.length} ${summary.books.length === 1 ? 'book' : 'books'}${code ? ` (/s/${code})` : ''}${result.unmatched ? ` (${result.unmatched})` : ''}`);
  } catch (error) {
    card = slipLinks.errorCard(error);
    const log = error?.code === 'auth' ? logger.error : logger.warn;
    log(`Slip lookup failed (${error?.code ?? 'error'}): ${error?.message ?? error}`);
  } finally {
    typing.stop();
  }
  await send(message, card);
  return true;
}

module.exports = {
  name: Events.MessageCreate,
  handle,
  cooldownLeft,
  async execute(client, message) {
    await handle(client, message).catch((error) => logger.warn('Slip link failed:', error.message));
  },
};
