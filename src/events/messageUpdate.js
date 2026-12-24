'use strict';

const { Events } = require('discord.js');

const brand = require('../server/brand');
const logs = require('../server/logs');

module.exports = {
  name: Events.MessageUpdate,
  async execute(client, before, after) {
    if (!after.guild || after.author?.bot) return;
    // Link previews loading also count as edits; only log real text changes.
    if (!before.partial && before.content === after.content) return;

    await logs.server(client, after.guild.id, {
      color: brand.COLOR.amber,
      title: '✏️ Message edited',
      user: after.author,
      lines: [`${after.author} in <#${after.channelId}> · [jump](${after.url})`],
      fields: [
        { name: 'Before', value: before.partial ? '*not cached*' : (before.content || '*empty*') },
        { name: 'After', value: after.content || '*empty*' },
      ],
    });
  },
};
