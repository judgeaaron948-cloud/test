'use strict';

const { Events } = require('discord.js');

const brand = require('../server/brand');
const serverConfig = require('../server/config');
const logs = require('../server/logs');

const QUIET = ['mod_logs', 'server_logs', 'bot_logs', 'ticket_transcripts'];

module.exports = {
  name: Events.MessageDelete,
  async execute(client, message) {
    if (!message.guild || message.author?.bot) return;
    const config = await serverConfig.getConfig(message.guild.id);
    if (QUIET.some((key) => config.channels[key] === message.channelId)) return;

    const files = [...(message.attachments?.values() ?? [])].map((file) => file.name);
    await logs.server(client, message.guild.id, {
      color: brand.COLOR.red,
      title: '🗑️ Message deleted',
      user: message.author,
      lines: [
        `${message.author ? `${message.author}` : 'Someone'} in <#${message.channelId}>`,
        message.partial ? '*Sent before the bot started, so its text wasn\'t cached.*' : null,
      ],
      fields: [
        ...(message.content ? [{ name: 'Text', value: message.content }] : []),
        ...(files.length ? [{ name: 'Attachments', value: files.join(', ') }] : []),
      ],
    });
  },
};
