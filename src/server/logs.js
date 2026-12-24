'use strict';

/**
 * Writing to the staff log channels: mod_logs, server_logs and bot_logs.
 *
 * A missing or unreachable log channel never breaks the action being logged;
 * the failure goes to the console instead.
 */

const brand = require('./brand');
const serverConfig = require('./config');
const logger = require('../lib/logger').child('server-logs');

async function send(client, guildId, key, payload) {
  const config = await serverConfig.getConfig(guildId);
  const id = config.channels[key];
  if (!id) return null;

  try {
    const channel = await client.channels.fetch(id);
    if (!channel?.isTextBased()) return null;
    return await channel.send({ allowedMentions: { parse: [] }, ...payload });
  } catch (error) {
    logger.warn(`Could not write to ${key} in ${guildId}: ${error.message}`);
    return null;
  }
}

/** A log line in the house style. */
function entry({ color = brand.COLOR.grey, title, lines = [], fields = [], user = null }) {
  const embed = brand.embed({ color }).setTitle(title).setTimestamp();
  const description = lines.filter(Boolean).join('\n');
  if (description) embed.setDescription(description.slice(0, 4000));
  if (fields.length) embed.addFields(fields.map((field) => ({ ...field, value: String(field.value).slice(0, 1024) || '—' })));
  if (user) embed.setAuthor({ name: user.tag ?? user.username, iconURL: user.displayAvatarURL?.() });
  return embed;
}

const mod = (client, guildId, options) => send(client, guildId, 'mod_logs', { embeds: [entry(options)] });
const server = (client, guildId, options) => send(client, guildId, 'server_logs', { embeds: [entry(options)] });
const bot = (client, guildId, options) => send(client, guildId, 'bot_logs', { embeds: [entry(options)] });

module.exports = { send, entry, mod, server, bot };
