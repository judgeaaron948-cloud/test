'use strict';

const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');

const { Capper, Betslip } = require('../models');
const embeds = require('../lib/embeds');
const capperCard = require('../lib/capperCard');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { getSettings } = require('../lib/settings');
const { mention } = require('../lib/mentions');
const votes = require('../lib/votes');
const hq = require('../hq');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('addcapper')
    .setDescription('Register a member as a capper')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) =>
      option.setName('user').setDescription('The member to register').setRequired(true))
    .addStringOption((option) =>
      option
        .setName('display-name')
        .setDescription('Name shown on leaderboards (defaults to their username)')
        .setMaxLength(32)
        .setRequired(false))
    .addStringOption((option) =>
      option.setName('tier').setDescription('Optional label, e.g. "Pro" or "Rookie"').setMaxLength(24).setRequired(false)),

  async execute(interaction) {
    // Before deferring, so the vote card stays private (src/lib/votes.js).
    if (await votes.gateInteraction(interaction, { action: 'add cappers' })) return undefined;

    await interaction.deferReply();

    const guildId = interaction.guildId;
    const target = interaction.options.getUser('user');
    const displayName = interaction.options.getString('display-name');
    const tier = interaction.options.getString('tier');

    if (target.bot) {
      return interaction.editReply({ embeds: [embeds.error('Bots cannot be cappers.')] });
    }

    const existing = await Capper.findOne({ guildId, userId: target.id });

    // Reactivate rather than duplicate when someone was removed before.
    if (existing) {
      if (existing.active) {
        return interaction.editReply(capperCard(interaction, target, existing, {
          kind: 'warning',
          title: `${fmt.clean(existing.displayName || target.username)} is already a capper`,
          lines: [`Current form · **${fmt.units(existing.profit)}** · ${fmt.record(existing)} · ${fmt.signedPercent(existing.roi)} ROI`],
        }));
      }

      existing.active = true;
      existing.username = target.username;
      if (displayName) existing.displayName = displayName;
      if (tier) existing.tier = tier;
      await Capper.save(existing);

      const refreshed = await stats.syncCapperCache({ Capper, Betslip }, guildId, target.id);
      hq.capper(interaction.client, interaction, target, 'reactivated');

      return interaction.editReply(capperCard(interaction, target, existing, {
        title: `${fmt.clean(existing.displayName || target.username)} is back`,
        lines: [
          'Active again, with their full history intact.',
          `Restored record · **${fmt.units(refreshed.profit)}** · ${fmt.record(refreshed)} · ${fmt.signedPercent(refreshed.roi)} ROI`,
        ],
      }));
    }

    await Capper.create({
      guildId,
      userId: target.id,
      username: target.username,
      displayName: displayName ?? null,
      tier: tier ?? null,
      addedBy: interaction.user.id,
    });

    hq.capper(interaction.client, interaction, target, 'added');
    const settings = await getSettings(guildId);
    const roleHint = settings?.capperRoleId
      ? `\nThey also qualify through the <@&${settings.capperRoleId}> role.`
      : '';

    return interaction.editReply(capperCard(interaction, target, { displayName, tier }, {
      title: `${fmt.clean(displayName ?? target.username)} is now a capper`,
      lines: [
        `${target} starts at \`0-0\` · \`+0.00U\`. They can post picks with ${mention(interaction.client, 'betslip')}.`,
        roleHint.trim() || null,
      ],
    }));
  },
};
