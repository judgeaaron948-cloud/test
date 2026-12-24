'use strict';

/**
 * Flood protection. Discord's AutoMod catches spam content, invite links and
 * mention spam; this catches the other kind: someone posting too fast. Six
 * messages in eight seconds earns a five-minute timeout. Staff are exempt.
 */

const { Events } = require('discord.js');

const brand = require('../server/brand');
const serverConfig = require('../server/config');
const logs = require('../server/logs');
const logger = require('../lib/logger').child('flood');

const WINDOW_MS = 8_000;
const LIMIT = 6;
const TIMEOUT_MS = 5 * 60_000;

const recent = new Map(); // guild:user → timestamps

function tooFast(key, now = Date.now()) {
  const stamps = (recent.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  stamps.push(now);
  recent.set(key, stamps);
  if (stamps.length > LIMIT) {
    recent.delete(key);
    return true;
  }
  return false;
}

// Forget idle users so the map cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [key, stamps] of recent) if (now - stamps.at(-1) > WINDOW_MS) recent.delete(key);
}, 60_000).unref?.();

module.exports = {
  name: Events.MessageCreate,
  tooFast,
  async execute(client, message) {
    if (!message.guild || message.author?.bot || message.system) return;
    if (!tooFast(`${message.guild.id}:${message.author.id}`)) return;

    const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
    const config = await serverConfig.getConfig(message.guild.id);
    if (!member || serverConfig.isStaff(member, config) || !member.moderatable) return;

    try {
      await member.timeout(TIMEOUT_MS, 'Flooding: too many messages too fast');
      const recentMessages = await message.channel.messages.fetch({ limit: 20 });
      const theirs = recentMessages.filter((item) => item.author.id === message.author.id && Date.now() - item.createdTimestamp < 30_000);
      await message.channel.bulkDelete(theirs, true).catch(() => {});

      const note = await message.channel.send({
        embeds: [brand.embed({ color: brand.COLOR.red }).setDescription(`⏳ ${message.author} was timed out for 5 minutes for flooding the channel.`)],
        allowedMentions: { parse: [] },
      });
      setTimeout(() => note.delete().catch(() => {}), 15_000).unref?.();

      await logs.mod(client, message.guild.id, {
        color: brand.COLOR.red,
        title: '⏳ Auto-timeout: flooding',
        user: message.author,
        lines: [`${message.author} sent more than ${LIMIT} messages in ${WINDOW_MS / 1000}s in ${message.channel}.`, `Timed out for 5 minutes; ${theirs.size} messages removed.`],
      });
    } catch (error) {
      logger.warn('Flood response failed:', error.message);
    }
  },
};
