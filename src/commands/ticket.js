'use strict';

/** /ticket — manage the ticket you're in: add or remove a member, or close it. */

const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const embeds = require('../lib/embeds');
const serverConfig = require('../server/config');
const tickets = require('../server/tickets');

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Manage the support ticket you\'re in')
    .addSubcommand((sub) => sub.setName('add').setDescription('Give another member access to this ticket (staff)')
      .addUserOption((option) => option.setName('user').setDescription('Member to add').setRequired(true)))
    .addSubcommand((sub) => sub.setName('remove').setDescription('Take a member out of this ticket (staff)')
      .addUserOption((option) => option.setName('user').setDescription('Member to remove').setRequired(true)))
    .addSubcommand((sub) => sub.setName('close').setDescription('Close this ticket and save a transcript')
      .addStringOption((option) => option.setName('reason').setDescription('Why it was closed').setMaxLength(200).setRequired(false))),

  async execute(interaction) {
    const ticket = await tickets.byChannel(interaction.channelId);
    if (!ticket || ticket.status !== 'open') {
      return interaction.reply({ embeds: [embeds.error('Run this inside an open ticket.')], flags: MessageFlags.Ephemeral });
    }

    const config = await serverConfig.getConfig(interaction.guildId);
    const member = await interaction.guild.members.fetch(interaction.user.id);
    const staff = serverConfig.isStaff(member, config);
    const sub = interaction.options.getSubcommand();

    if (sub === 'close') {
      if (!staff && ticket.user_id !== interaction.user.id) {
        return interaction.reply({ embeds: [embeds.error('Only the member who opened this ticket, or staff, can close it.')], flags: MessageFlags.Ephemeral });
      }
      await interaction.reply({ embeds: [embeds.info('🔒 Closing…')], flags: MessageFlags.Ephemeral });
      await tickets.close(interaction, ticket, { reason: interaction.options.getString('reason') });
      return undefined;
    }

    if (!staff) return interaction.reply({ embeds: [embeds.error('Only staff can change who is in a ticket.')], flags: MessageFlags.Ephemeral });

    const user = interaction.options.getUser('user');
    if (user.id === ticket.user_id && sub === 'remove') {
      return interaction.reply({ embeds: [embeds.error('You can\'t remove the member who opened the ticket. Close it instead.')], flags: MessageFlags.Ephemeral });
    }

    if (sub === 'add') {
      await interaction.channel.permissionOverwrites.edit(user, {
        ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
      }, { reason: `Added to ticket by ${interaction.user.tag}` });
      return interaction.reply({ embeds: [embeds.success(`${user} was added to this ticket by ${interaction.user}.`)], allowedMentions: { users: [user.id] } });
    }

    await interaction.channel.permissionOverwrites.delete(user, `Removed from ticket by ${interaction.user.tag}`);
    return interaction.reply({ embeds: [embeds.success(`${user} was removed from this ticket.`)], allowedMentions: { parse: [] } });
  },
};
