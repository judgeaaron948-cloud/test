'use strict';

/**
 * /recap: the period as a shareable image card. Admins can post it to the
 * results channel with `post:true` or the button on the card. The view lives
 * in views/recap.js.
 */

const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const { PERIODS } = require('../config/constants');
const { isAdmin } = require('../lib/permissions');
const v2 = require('../lib/v2');
const recap = require('../views/recap');

module.exports = {
  cooldown: 10,

  data: new SlashCommandBuilder()
    .setName('recap')
    .setDescription('Summarise the server\'s performance for a period')
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('Time window (default: today)')
        .addChoices(...PERIODS.map(({ value, label }) => ({ name: label, value })))
        .setRequired(false))
    .addBooleanOption((option) =>
      option
        .setName('post')
        .setDescription('Post it to the results channel (admins only)')
        .setRequired(false)),

  async execute(interaction) {
    const period = interaction.options.getString('period') ?? 'today';
    const shouldPost = interaction.options.getBoolean('post') ?? false;

    if (shouldPost && isAdmin(interaction)) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const ctx = { client: interaction.client, interaction, guild: interaction.guild, guildId: interaction.guildId, viewer: interaction.user, owner: interaction.user.id };
      const result = await recap.post(ctx, period);
      return interaction.editReply({ ...v2.notice(result.text, { kind: result.kind }).toMessage(), flags: MessageFlags.IsComponentsV2 });
    }

    // Everyone else sees it privately; admins get the post button on the card.
    return recap.open(interaction, { period }, { ephemeral: true });
  },
};
