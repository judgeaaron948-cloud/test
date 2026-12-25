'use strict';

/**
 * /removecapper — deactivates a capper by default, keeping their bet history
 * so past leaderboards and recaps stay accurate. `purge: true` is the
 * destructive path and asks for confirmation first.
 */

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  ComponentType,
} = require('discord.js');
const crypto = require('node:crypto');

const { Capper, Betslip } = require('../models');
const embeds = require('../lib/embeds');
const components = require('../lib/components');
const customId = require('../lib/customId');
const fmt = require('../lib/format');
const { mention } = require('../lib/mentions');
const logger = require('../lib/logger').child('removecapper');
const hq = require('../hq');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('removecapper')
    .setDescription('Deactivate a capper (their bet history is kept)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) =>
      option.setName('user').setDescription('The capper to remove').setRequired(true))
    .addBooleanOption((option) =>
      option
        .setName('purge')
        .setDescription('Also delete all of their betslips — cannot be undone')
        .setRequired(false)),

  async execute(interaction) {
    const guildId = interaction.guildId;
    const target = interaction.options.getUser('user');
    const purge = interaction.options.getBoolean('purge') ?? false;

    const capper = await Capper.findOne({ guildId, userId: target.id });
    if (!capper) {
      return interaction.reply({
        embeds: [embeds.warning(`**${target.username}** is not a capper in this server.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const betCount = await Betslip.count({ guildId, capperId: target.id });

    // ── Soft removal ──────────────────────────────────────────────────────
    if (!purge) {
      capper.active = false;
      await Capper.save(capper);
      hq.capper(interaction.client, interaction, target, 'deactivated');

      return interaction.reply({
        embeds: [
          embeds.success(
            `Their **${betCount}** ${fmt.plural(betCount, 'pick')} and their record (**${fmt.record(capper)}**, **${fmt.units(capper.profit)}**) `
            + 'are kept, so past stats stay accurate.',
            {
              title: `${fmt.clean(capper.displayName || capper.username)} deactivated`,
              note: `Run ${mention(interaction.client, 'addcapper')} on them to bring them back.`,
            },
          ),
        ],
      });
    }

    // ── Destructive purge, behind a confirmation ──────────────────────────
    const token = crypto.randomBytes(4).toString('hex');

    await interaction.reply({
      embeds: [
        embeds.warning(
          `This permanently deletes **${betCount}** ${fmt.plural(betCount, 'pick')} by `
          + `**${fmt.clean(capper.displayName || capper.username)}**, along with their profile. Server and leaderboard totals will change.`,
          { title: 'Delete this capper for good?', note: 'This cannot be undone.' },
        ),
      ],
      components: [components.confirmRow(token, { confirmLabel: 'Delete everything' })],
      flags: MessageFlags.Ephemeral,
    });

    const prompt = await interaction.fetchReply();

    const click = await prompt
      .awaitMessageComponent({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === interaction.user.id && customId.parse(i.customId).args[0] === token,
        time: 30_000,
      })
      .catch(() => null);

    if (!click || customId.parse(click.customId).action === 'no') {
      return interaction.editReply({
        embeds: [embeds.info(click ? 'Cancelled. Nothing was deleted.' : 'Confirmation timed out. Nothing was deleted.')],
        components: [],
      });
    }

    await click.deferUpdate();

    const [deletedBets] = await Promise.all([
      Betslip.deleteMany({ guildId, capperId: target.id }),
      Capper.deleteOne({ guildId, userId: target.id }),
    ]);

    hq.capper(interaction.client, interaction, target, `removed with ${deletedBets} picks deleted`);
    logger.warn(`${interaction.user.tag} purged capper ${target.id} (${deletedBets} betslips)`);

    return interaction.editReply({
      embeds: [
        embeds.success(
          `Their profile and **${deletedBets}** ${fmt.plural(deletedBets, 'pick')} are gone. Posted messages in the plays channel were left in place.`,
          { title: `${fmt.clean(capper.displayName || capper.username)} deleted` },
        ),
      ],
      components: [],
    });
  },
};
