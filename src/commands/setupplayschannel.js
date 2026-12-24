'use strict';

/**
 * /setupplayschannel — kept so servers that already know this command keep
 * working. It performs the same write as `/config plays-channel` and points
 * the user at the newer command.
 */

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} = require('discord.js');

const embeds = require('../lib/embeds');
const { updateSettings } = require('../lib/settings');
const { missingChannelPermissions } = require('../lib/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setupplayschannel')
    .setDescription('Set the channel where picks are posted (see also: /config)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Target channel')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const channel = interaction.options.getChannel('channel');
    const missing = missingChannelPermissions(channel, interaction.guild);

    if (missing.length) {
      return interaction.editReply({
        embeds: [embeds.error(`I cannot post in ${channel}. Grant me **${missing.join(', ')}** there first.`)],
      });
    }

    await updateSettings(interaction.guildId, {
      playsChannelId: channel.id,
      logsChannelId: channel.id,
    });

    return interaction.editReply({
      embeds: [
        embeds.success(
          `New picks will be posted in ${channel}.\n\n`
          + 'Tip: `/config` now covers every setting, including a results channel, a ping role, and unit values.',
        ),
      ],
    });
  },
};
