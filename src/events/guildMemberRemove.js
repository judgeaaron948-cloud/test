'use strict';

const { Events } = require('discord.js');

const brand = require('../server/brand');
const logs = require('../server/logs');

module.exports = {
  name: Events.GuildMemberRemove,
  async execute(client, member) {
    const roles = member.roles?.cache?.filter((role) => role.id !== member.guild.id).map((role) => `${role}`) ?? [];
    const joined = member.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'unknown';

    await logs.server(client, member.guild.id, {
      color: brand.COLOR.grey,
      title: member.user?.bot ? '🤖 Bot removed' : '🚪 Member left',
      user: member.user,
      lines: [`${member.user ?? member.id} · \`${member.id}\``, `Joined ${joined}`],
      fields: [
        { name: 'Roles', value: roles.join(' ') || 'none' },
        { name: 'Members now', value: String(member.guild.memberCount), inline: true },
      ],
    });
  },
};
