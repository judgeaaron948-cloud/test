'use strict';

/**
 * /config — all per-server settings in one command.
 * Replaces the single-purpose /setupplayschannel. \/config view\ opens the
 * dashboard, where every setting can be changed with clicks.
 */

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} = require('discord.js');

const { EMOJI } = require('../config/constants');
const embeds = require('../lib/embeds');
const fmt = require('../lib/format');
const { getSettings, updateSettings, playsChannelId } = require('../lib/settings');
const { missingChannelPermissions } = require('../lib/permissions');
const dashboard = require('../views/settings');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('View and change BetBuddies settings for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show the current configuration'))
    .addSubcommand((sub) =>
      sub
        .setName('plays-channel')
        .setDescription('Where new picks are posted')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Target channel')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true)))
    .addSubcommand((sub) =>
      sub
        .setName('results-channel')
        .setDescription('Where graded results and recaps are announced')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Target channel, or omit to clear')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('ping-role')
        .setDescription('Role mentioned when a new pick drops')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role to ping, or omit to clear').setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('capper-role')
        .setDescription('Role that grants capper permissions without /addcapper')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role, or omit to clear').setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('unit-value')
        .setDescription('Cash value of one unit, for dollar figures in stats')
        .addNumberOption((option) =>
          option
            .setName('amount')
            .setDescription('Amount per unit, or 0 to show units only')
            .setMinValue(0)
            .setMaxValue(1_000_000)
            .setRequired(true))
        .addStringOption((option) =>
          option.setName('symbol').setDescription('Currency symbol (default $)').setMaxLength(3).setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('reminders')
        .setDescription('Nudge cappers about picks they have not graded')
        .addIntegerOption((option) =>
          option
            .setName('after-hours')
            .setDescription('Hours a pick may sit pending before a reminder (0 turns it off)')
            .setMinValue(0)
            .setMaxValue(168)
            .setRequired(true))
        .addStringOption((option) =>
          option
            .setName('where')
            .setDescription('Where the reminder goes (default: direct message)')
            .addChoices(
              { name: 'Direct message to the capper', value: 'dm' },
              { name: 'Results channel', value: 'channel' },
            )
            .setRequired(false)))
    .addSubcommand((sub) =>
      sub
        .setName('toggles')
        .setDescription('Turn optional features on or off')
        .addBooleanOption((option) =>
          option.setName('tailing').setDescription('Let members tail or fade picks').setRequired(false))
        .addBooleanOption((option) =>
          option.setName('require-image').setDescription('Require a slip screenshot on every pick').setRequired(false))
        .addBooleanOption((option) =>
          option.setName('auto-thread').setDescription('Open a discussion thread on each pick').setRequired(false))),

  async execute(interaction) {
    const guildId = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (sub === 'view') {
      // The dashboard: every setting, changed in place (views/settings.js).
      return dashboard.open(interaction, {});
    }

    if (sub === 'plays-channel' || sub === 'results-channel') {
      const channel = interaction.options.getChannel('channel');
      const field = sub === 'plays-channel' ? 'playsChannelId' : 'resultsChannelId';

      if (!channel) {
        await updateSettings(guildId, { [field]: null });
        return interaction.editReply({ embeds: [embeds.success('Results channel cleared.')] });
      }

      const missing = missingChannelPermissions(channel, interaction.guild);
      if (missing.length) {
        return interaction.editReply({
          embeds: [
            embeds.error(
              `I cannot post in ${channel}. Grant me **${missing.join(', ')}** there, then run this again.`,
            ),
          ],
        });
      }

      // Keep the legacy field in step so an older running instance still works.
      const patch = sub === 'plays-channel'
        ? { playsChannelId: channel.id, logsChannelId: channel.id }
        : { resultsChannelId: channel.id };

      await updateSettings(guildId, patch);
      return interaction.editReply({
        embeds: [
          embeds.success(
            sub === 'plays-channel'
              ? `New picks will be posted in ${channel}.`
              : `Graded results and recaps will be announced in ${channel}.`,
          ),
        ],
      });
    }

    if (sub === 'ping-role' || sub === 'capper-role') {
      const role = interaction.options.getRole('role');
      const field = sub === 'ping-role' ? 'pingRoleId' : 'capperRoleId';

      if (!role) {
        await updateSettings(guildId, { [field]: null });
        return interaction.editReply({
          embeds: [embeds.success(sub === 'ping-role' ? 'Ping role cleared.' : 'Capper role cleared.')],
        });
      }

      if (sub === 'ping-role') {
        // Warn rather than fail: the role is still saved, but a non-mentionable
        // role will not notify anyone unless the bot can mention everyone.
        const canMentionEveryone = interaction.guild.members.me?.permissions?.has(PermissionFlagsBits.MentionEveryone)
          ?? false;

        if (!role.mentionable && !canMentionEveryone) {
          await updateSettings(guildId, { pingRoleId: role.id });
          return interaction.editReply({
            embeds: [
              embeds.warning(
                `${role} is saved as the ping role, but it is not mentionable and I lack `
                + '**Mention Everyone**, so the ping may not notify anyone. '
                + 'Make the role mentionable, or grant me that permission.',
              ),
            ],
          });
        }
      }

      await updateSettings(guildId, { [field]: role.id });
      return interaction.editReply({
        embeds: [
          embeds.success(
            sub === 'ping-role'
              ? `${role} will be pinged on every new pick.`
              : `Members with ${role} can now post picks without being added individually.`,
          ),
        ],
      });
    }

    if (sub === 'unit-value') {
      const amount = interaction.options.getNumber('amount');
      const symbol = interaction.options.getString('symbol') ?? '$';
      await updateSettings(guildId, { unitValue: amount, currencySymbol: symbol });

      return interaction.editReply({
        embeds: [
          embeds.success(
            amount > 0
              ? `One unit is now worth **${fmt.currency(amount, symbol)}**. Stats will show cash alongside units.`
              : 'Unit cash value cleared. Stats will show units only.',
          ),
        ],
      });
    }

    if (sub === 'reminders') {
      const hours = interaction.options.getInteger('after-hours');
      const where = interaction.options.getString('where') ?? 'dm';

      await updateSettings(guildId, {
        reminderHours: hours,
        reminderMode: hours === 0 ? 'off' : where,
      });

      if (hours === 0) {
        return interaction.editReply({
          embeds: [
            embeds.warning(
              'Grading reminders are off. Picks that nobody grades stay pending forever and are '
              + 'left out of profit, ROI, and win rate, so totals will drift from reality.',
            ),
          ],
        });
      }

      const settings = await getSettings(guildId, { fresh: true });
      const fallbackChannel = settings?.resultsChannelId || playsChannelId(settings);

      return interaction.editReply({
        embeds: [
          embeds.success(
            `Cappers will be reminded about picks still pending after **${hours}** `
            + `${fmt.plural(hours, 'hour')}, via ${where === 'dm' ? 'direct message' : 'the results channel'}.\n\n`
            + (where === 'dm'
              ? fallbackChannel
                ? `If a capper has DMs closed, the reminder falls back to <#${fallbackChannel}>.`
                : `${EMOJI.warn} No results or plays channel is set, so cappers with DMs closed will not be reached.`
              : fallbackChannel
                ? `Reminders will be posted in <#${fallbackChannel}>.`
                : `${EMOJI.warn} No results or plays channel is set, so there is nowhere to post them yet.`),
          ),
        ],
      });
    }

    if (sub === 'toggles') {
      const patch = {};
      const tailing = interaction.options.getBoolean('tailing');
      const requireImage = interaction.options.getBoolean('require-image');
      const autoThread = interaction.options.getBoolean('auto-thread');

      if (tailing !== null) patch.allowTailing = tailing;
      if (requireImage !== null) patch.requireImage = requireImage;
      if (autoThread !== null) patch.autoThread = autoThread;

      if (!Object.keys(patch).length) {
        return interaction.editReply({
          embeds: [embeds.warning('Pass at least one option to change.')],
        });
      }

      await updateSettings(guildId, patch);
      return dashboard.open(interaction, {});
    }

    return interaction.editReply({ embeds: [embeds.error('Unknown subcommand.')] });
  },
};
