'use strict';

/**
 * Agree & Continue on the rules panel. Gives the Member role, which unlocks
 * the community channels, then welcomes the member in general chat.
 */

const { MessageFlags, ActionRowBuilder, ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const embeds = require('../lib/embeds');
const brand = require('../server/brand');
const serverConfig = require('../server/config');
const logs = require('../server/logs');
const logger = require('../lib/logger').child('verify');

async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const config = await serverConfig.getConfig(interaction.guildId);
  const roleId = config.roles.member;
  if (!roleId) {
    return interaction.editReply({ embeds: [embeds.info('Verification isn\'t set up in this server yet. You already have full access.')] });
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);
  const next = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('hub:roles').setLabel('Choose Roles').setEmoji('🎭').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('hub:guide:navigate').setLabel('Tour the server').setEmoji('🧭').setStyle(ButtonStyle.Secondary),
  );

  if (member.roles.cache.has(roleId)) {
    return interaction.editReply({ embeds: [embeds.info('You\'ve already agreed to the rules. Welcome back!')], components: [next] });
  }

  await member.roles.add(roleId, 'Agreed to the rules');

  await interaction.editReply({
    embeds: [
      brand.embed({ color: brand.COLOR.green, section: 'Welcome' })
        .setTitle('✅ You\'re in!')
        .setDescription([
          'Thanks for agreeing to the rules. The community channels are now open to you.',
          '',
          `**Next:** pick your sports and alerts, then catch the next pick in ${brand.channel(config, 'free_picks')}.`,
        ].join('\n')),
    ],
    components: [next],
  });

  // Greet them where people will actually see it.
  const generalId = config.channels.general;
  if (generalId) {
    const general = await interaction.client.channels.fetch(generalId).catch(() => null);
    await general?.send({
      embeds: [
        brand.embed({ section: 'New member', iconURL: brand.guildIcon(interaction.guild) })
          .setDescription(`👋 Welcome to **BetBuddies**, ${interaction.user}! Grab your roles in ${brand.channel(config, 'role_selection')} and say hi.`)
          .setThumbnail(interaction.user.displayAvatarURL({ size: 128 })),
      ],
      allowedMentions: { users: [interaction.user.id] },
    }).catch((error) => logger.warn('Could not post welcome:', error.message));
  }

  await logs.server(interaction.client, interaction.guildId, {
    color: brand.COLOR.green,
    title: '✅ Member verified',
    user: interaction.user,
    lines: [`${interaction.user} agreed to the rules and received <@&${roleId}>.`],
  });

  return undefined;
}

module.exports = { namespace: 'verify', execute };
