'use strict';

/**
 * Ticket buttons and the ticket form.
 *
 *   ticket:open:<type>      panel button → shows the form
 *   ticket:modal:<type>     form submitted → opens the ticket
 *   ticket:claim:<id>       staff take the ticket
 *   ticket:close:<id>       asks to confirm
 *   ticket:confirm:<id>     closes, with transcript
 *   ticket:keep:<id>        keeps it open
 */

const { MessageFlags, ActionRowBuilder, ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const embeds = require('../lib/embeds');
const serverConfig = require('../server/config');
const tickets = require('../server/tickets');

const ephemeral = (embed, components = []) => ({ embeds: [embed], components, flags: MessageFlags.Ephemeral });

async function memberContext(interaction) {
  const config = await serverConfig.getConfig(interaction.guildId);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  return { config, member, staff: serverConfig.isStaff(member, config) };
}

async function execute(interaction, action, arg) {
  // ── Panel button: show the form ────────────────────────────────────────
  if (action === 'open') {
    if (!tickets.TICKET_TYPES[arg]) {
      return interaction.reply(ephemeral(embeds.error('That ticket type isn\'t available any more.')));
    }
    const existing = await tickets.findOpen(interaction.guildId, interaction.user.id);
    if (existing?.channel_id && interaction.guild.channels.cache.has(existing.channel_id)) {
      return interaction.reply(ephemeral(embeds.warning(`You already have an open ticket: <#${existing.channel_id}>. Add anything new there.`)));
    }
    return interaction.showModal(tickets.modal(arg));
  }

  // ── Form submitted: open the ticket ────────────────────────────────────
  if (action === 'modal') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const subject = interaction.fields.getTextInputValue('subject').trim();
    const details = interaction.fields.getTextInputValue('details')?.trim() ?? '';

    const result = await tickets.open(interaction, arg, { subject, details });
    const link = result.channel ? `<#${result.channel.id}>` : (result.ticket?.channel_id ? `<#${result.ticket.channel_id}>` : 'your ticket');

    if (result.existing) {
      return interaction.editReply({ embeds: [embeds.warning(`You already have an open ticket: ${link}. Add anything new there.`)] });
    }
    return interaction.editReply({
      embeds: [embeds.success(`Your ticket ${tickets.label(result.ticket)} is open: ${link}. The team has been notified.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setURL(result.channel.url).setLabel('Go to ticket').setEmoji('🎫').setStyle(ButtonStyle.Link),
      )],
    });
  }

  // Everything below acts on an existing ticket.
  const ticket = await tickets.byId(arg);
  if (!ticket || ticket.guild_id !== interaction.guildId) {
    return interaction.reply(ephemeral(embeds.error('This ticket no longer exists.')));
  }
  if (ticket.status !== 'open') {
    return interaction.reply(ephemeral(embeds.info('This ticket is already closed.')));
  }

  const { staff } = await memberContext(interaction);
  const owner = ticket.user_id === interaction.user.id;

  if (action === 'claim') {
    if (!staff) return interaction.reply(ephemeral(embeds.error('Only staff can claim tickets.')));
    const result = await tickets.claim(interaction, ticket);
    if (!result.ok) {
      return interaction.reply(ephemeral(embeds.info(`Already claimed by <@${result.ticket?.claimed_by}>.`)));
    }
    return interaction.reply({ embeds: [embeds.success(`🙋 ${interaction.user} has claimed this ticket and will help you from here.`)] });
  }

  if (action === 'close') {
    if (!staff && !owner) return interaction.reply(ephemeral(embeds.error('Only the member who opened this ticket, or staff, can close it.')));
    return interaction.reply(ephemeral(
      embeds.warning('Close this ticket? A transcript is saved, and the channel is deleted.'),
      [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ticket:confirm:${ticket.id}`).setLabel('Close ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`ticket:keep:${ticket.id}`).setLabel('Keep it open').setStyle(ButtonStyle.Secondary),
      )],
    ));
  }

  if (action === 'confirm') {
    if (!staff && !owner) return interaction.reply(ephemeral(embeds.error('You can\'t close this ticket.')));
    await interaction.update({ embeds: [embeds.info('🔒 Closing…')], components: [] });
    const result = await tickets.close(interaction, ticket);
    if (!result.ok) await interaction.followUp(ephemeral(embeds.info('This ticket was already closed.')));
    return undefined;
  }

  if (action === 'keep') {
    return interaction.update({ embeds: [embeds.info('The ticket stays open.')], components: [] });
  }

  return interaction.reply(ephemeral(embeds.error('Unknown ticket action.')));
}

module.exports = { namespace: 'ticket', execute };
