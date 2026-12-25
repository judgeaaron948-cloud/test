'use strict';

/** New members: a join log, and a welcome DM that points them at the rules. */

const { Events, ActionRowBuilder, ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const brand = require('../server/brand');
const serverConfig = require('../server/config');
const logs = require('../server/logs');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(client, member) {
    const { guild, user } = member;
    const created = Math.floor(user.createdTimestamp / 1000);
    const newAccount = Date.now() - user.createdTimestamp < 7 * 86_400_000;

    await logs.server(client, guild.id, {
      color: brand.COLOR.green,
      title: user.bot ? '🤖 Bot added' : '📥 Member joined',
      user,
      lines: [
        `${user} · \`${user.id}\``,
        `Account created <t:${created}:R>${newAccount ? ' ⚠️ **new account**' : ''}`,
      ],
      fields: [{ name: 'Members now', value: String(guild.memberCount), inline: true }],
    });

    if (user.bot) return;

    const config = await serverConfig.getConfig(guild.id);
    // The welcome DM points at the toolkit's rules and its Agree & Continue
    // button, so only servers that set up that rules channel send it. Anywhere
    // else it would be an unasked-for DM about a button that does not exist.
    if (!config.channels.rules) return;
    const link = (key) => (config.channels[key] ? `https://discord.com/channels/${guild.id}/${config.channels[key]}` : null);
    const buttons = [
      link('rules') && new ButtonBuilder().setURL(link('rules')).setLabel('Read the rules').setEmoji('📜').setStyle(ButtonStyle.Link),
      link('guide') && new ButtonBuilder().setURL(link('guide')).setLabel('How it works').setEmoji('🧭').setStyle(ButtonStyle.Link),
    ].filter(Boolean);

    await user.send({
      embeds: [
        brand.embed({ section: guild.name, iconURL: brand.guildIcon(guild) })
          .setTitle(`Welcome to ${guild.name}, ${user.username}!`)
          .setDescription([
            'You\'re one step away. Read the rules and press **Agree & Continue** to unlock the community, '
              + 'the free picks and the tracked records.',
            '',
            'See you in there. 🎟️',
          ].join('\n'))
          .setThumbnail(brand.guildIcon(guild)),
      ],
      components: buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [],
    }).catch(() => {}); // Closed DMs are normal.
  },
};
