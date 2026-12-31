'use strict';

/**
 * Slip links, the Playbook way: reply to any pick with `@BetBuddies` and a
 * book, and the bot answers with a link that opens the book with the bet
 * already in the slip (lib/slipLinks.js reads and draws, services/slips.js
 * matches). Off until UNABATED_API_KEY is set.
 *
 * The answer is a reply that says "reading the pick" at once and turns into
 * the slip when the match comes back, usually a few seconds later. Reading
 * the message being replied to needs the Message Content intent; a pick the
 * bot posted is read from its stored slip instead.
 */

const { Events, PermissionFlagsBits } = require('discord.js');

const { Betslip } = require('../models');
const slips = require('../services/slips');
const slipLinks = require('../lib/slipLinks');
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

/** Turn the "reading the pick" reply into the answer, or post the answer if it is gone. */
async function finish(sent, message, card) {
  const edited = sent ? await sent.edit(card.toEdit()).catch(() => null) : null;
  return edited ?? send(message, card);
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
async function handle(client, message, { service = slips.getService(), models = { Betslip }, now = Date.now() } = {}) {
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

  const working = await send(message, slipLinks.workingCard(request.book));
  let card;
  try {
    const result = await service.lookup(found.key, inputs);
    card = slipLinks.resultCard(result, { book: request.book, authorId: found.source.authorId, pickText: found.source.text });
    const books = result.slips.filter((slip) => slip.link && slip.matched > 0).length;
    logger.info(`${message.author.tag ?? message.author.id} asked for ${request.book?.label ?? 'any book'} in ${message.guild.name ?? message.guild.id}: `
      + `${books} ${books === 1 ? 'book' : 'books'} matched${result.unmatched ? ` (${result.unmatched})` : ''}`);
  } catch (error) {
    card = slipLinks.errorCard(error);
    const log = error?.code === 'auth' ? logger.error : logger.warn;
    log(`Slip lookup failed (${error?.code ?? 'error'}): ${error?.message ?? error}`);
  }
  await finish(working, message, card);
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
