'use strict';

/** A ticket channel deleted by hand closes its ticket, so the member can open another. */

const { Events } = require('discord.js');

const tickets = require('../server/tickets');

module.exports = {
  name: Events.ChannelDelete,
  async execute(client, channel) {
    const ticket = await tickets.byChannel(channel.id).catch(() => null);
    if (ticket?.status === 'open') await tickets.markClosed(ticket.id, { reason: 'channel deleted' });
  },
};
