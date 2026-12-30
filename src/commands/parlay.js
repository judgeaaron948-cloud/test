'use strict';

/**
 * /parlay — post a multi-leg pick.
 *
 * Legs are entered one at a time and the combined price is derived from them,
 * so a capper cannot post a 4-leg slip at a hand-typed price that does not
 * match its legs. The posted slip grades exactly like a straight bet.
 */

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  ChannelType,
} = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const { Betslip, Capper } = require('../models');
const { STATUS, EMOJI } = require('../config/constants');
const embeds = require('../lib/embeds');
const components = require('../lib/components');
const pickCard = require('../lib/pickCard');
const builders = require('../lib/builders');
const hq = require('../hq');
const v2 = require('../lib/v2');
const customId = require('../lib/customId');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { getSettings, playsChannelId } = require('../lib/settings');
const { resolveCapper, missingChannelPermissions } = require('../lib/permissions');
const { validateImage } = require('../lib/attachments');
const votes = require('../lib/votes');
const logger = require('../lib/logger').child('parlay');

const BUILDER_TIMEOUT_MS = 15 * 60 * 1000;
const MODAL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_LEGS = 12;
const MIN_LEGS = 2;

function builderRows(state) {
  const ready = state.legs.length >= MIN_LEGS && state.sport && state.platform && state.stake;

  return [
    new ActionRowBuilder().addComponents(components.sportSelect(state.sport)),
    new ActionRowBuilder().addComponents(components.platformSelect(state.platform)),
    new ActionRowBuilder().addComponents(components.confidenceSelect(state.confidence)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(customId.build('parlay', 'addleg'))
        .setLabel(state.legs.length >= MAX_LEGS ? 'Max Legs Reached' : 'Add Leg')
        .setEmoji('➕')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(state.legs.length >= MAX_LEGS),
      new ButtonBuilder()
        .setCustomId(customId.build('parlay', 'undoleg'))
        .setLabel('Remove Last')
        .setEmoji('↩️')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(state.legs.length === 0),
      new ButtonBuilder()
        .setCustomId(customId.build('parlay', 'details'))
        .setLabel(state.stake ? 'Edit Stake & Title' : 'Stake & Title')
        .setEmoji('📝')
        .setStyle(state.stake ? ButtonStyle.Secondary : ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(customId.build('parlay', 'post'))
        .setLabel('Post Parlay')
        .setEmoji('🚀')
        .setStyle(ButtonStyle.Success)
        .setDisabled(!ready),
      new ButtonBuilder()
        .setCustomId(customId.build('parlay', 'cancel'))
        .setLabel('Cancel')
        .setEmoji('🗑️')
        .setStyle(ButtonStyle.Danger),
    ),
  ];
}

const legModal = () =>
  new ModalBuilder()
    .setCustomId(customId.build('parlay', 'legmodal'))
    .setTitle('Add a Leg')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('Leg')
          .setPlaceholder('Celtics -4.5')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(100)
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('price')
          .setLabel('Price for this leg')
          .setPlaceholder('-110, +150, or 1.91')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(8)
          .setRequired(true),
      ),
    );

const detailsModal = (state) => {
  const input = (id, label, style, value, { placeholder, maxLength } = {}) => {
    const builder = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(true);
    if (value) builder.setValue(String(value));
    if (placeholder) builder.setPlaceholder(placeholder);
    if (maxLength) builder.setMaxLength(maxLength);
    return new ActionRowBuilder().addComponents(builder);
  };

  return new ModalBuilder()
    .setCustomId(customId.build('parlay', 'detailsmodal'))
    .setTitle('Parlay Details')
    .addComponents(
      input('title', 'Title', TextInputStyle.Short, state.title, {
        placeholder: 'Saturday 4-leg NBA slate',
        maxLength: 100,
      }),
      input('units', 'Units', TextInputStyle.Short, state.stake, { placeholder: '1, 1.5, 2 …', maxLength: 6 }),
      input('description', 'Reasoning', TextInputStyle.Paragraph, state.description, {
        placeholder: 'Why these legs together.',
        maxLength: 1000,
      }),
    );
};

module.exports = {
  cooldown: 5,

  data: new SlashCommandBuilder()
    .setName('parlay')
    .setDescription('Build and post a multi-leg pick')
    .addAttachmentOption((option) =>
      option.setName('image').setDescription('Screenshot of the slip').setRequired(false))
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Override the plays channel for this pick only')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(false)),

  async execute(interaction) {
    const settings = await getSettings(interaction.guildId);
    const { capper, allowed, reason } = await resolveCapper(interaction, { settings });

    if (!allowed) {
      const message = reason === 'inactive'
        ? 'Your capper profile is deactivated. Ask an admin to re-add you with `/addcapper`.'
        : 'Only registered cappers can post picks. An admin can add you with `/addcapper`.';
      return interaction.reply({ embeds: [embeds.error(message)], flags: MessageFlags.Ephemeral });
    }

    // A top.gg vote in the last 24 hours unlocks posting (src/lib/votes.js).
    if (await votes.gateInteraction(interaction, { action: 'post picks' })) return undefined;

    const override = interaction.options.getChannel('channel');
    const targetId = override?.id ?? playsChannelId(settings);

    if (!targetId) {
      return interaction.reply({
        embeds: [embeds.error('No plays channel is configured. An admin needs to run `/config plays-channel` first.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const channel = interaction.guild.channels.cache.get(targetId)
      ?? (await interaction.guild.channels.fetch(targetId).catch(() => null));

    if (!channel?.isTextBased()) {
      return interaction.reply({
        embeds: [embeds.error('The configured plays channel no longer exists.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const missing = missingChannelPermissions(channel, interaction.guild);
    if (missing.length) {
      return interaction.reply({
        embeds: [embeds.error(`I cannot post in ${channel}. Missing: **${missing.join(', ')}**.`)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const imageCheck = validateImage(interaction.options.getAttachment('image'));
    if (!imageCheck.ok) {
      return interaction.reply({ embeds: [embeds.error(imageCheck.reason)], flags: MessageFlags.Ephemeral });
    }

    // "Require image" covers every pick, parlays included.
    if (settings?.requireImage && !imageCheck.image) {
      return interaction.reply({
        embeds: [embeds.error('This server requires a slip screenshot. Attach one with the `image` option.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const state = {
      legs: [],
      sport: null,
      platform: null,
      confidence: 'standard',
      title: null,
      description: null,
      stake: null,
      imageUrl: imageCheck.image?.url ?? null,
      imageName: imageCheck.image?.name ?? null,
    };

    // The builder is a V2 card, so every later update to its message is V2 too.
    const card = () => builders.addRows(
      builders.parlay(state, { user: interaction.user, minLegs: MIN_LEGS, maxLegs: MAX_LEGS }),
      builderRows(state),
    );
    const render = () => card().toEdit();

    await interaction.reply(card().toMessage({ ephemeral: true }));
    const builderMessage = await interaction.fetchReply();

    const collector = builderMessage.createMessageComponentCollector({
      filter: (i) => i.user.id === interaction.user.id,
      time: BUILDER_TIMEOUT_MS,
    });

    let finished = false;

    collector.on('collect', async (i) => {
      const { action } = customId.parse(i.customId);

      try {
        if (i.isStringSelectMenu()) {
          const field = { sport: 'sport', platform: 'platform', confidence: 'confidence' }[action];
          if (field) state[field] = i.values[0];
          await i.update(render());
          return;
        }

        if (action === 'addleg') {
          await i.showModal(legModal());
          const modal = await i
            .awaitModalSubmit({
              time: MODAL_TIMEOUT_MS,
              filter: (m) => m.user.id === interaction.user.id
                && customId.parse(m.customId).action === 'legmodal',
            })
            .catch(() => null);

          if (!modal) return;

          const description = modal.fields.getTextInputValue('description').trim();
          const price = odds.parseAmericanOdds(modal.fields.getTextInputValue('price').trim());

          if (price === null) {
            await modal.reply({
              embeds: [
                embeds.error(
                  'That leg price is not valid. Use American odds like `-110` or `+150`, '
                  + 'or decimal odds like `1.91`.',
                ),
              ],
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          state.legs.push({
            description,
            americanOdds: odds.formatAmerican(price),
            decimalOdds: odds.americanToDecimal(price),
          });

          await modal.update(render());
          return;
        }

        if (action === 'undoleg') {
          state.legs.pop();
          await i.update(render());
          return;
        }

        if (action === 'details') {
          await i.showModal(detailsModal(state));
          const modal = await i
            .awaitModalSubmit({
              time: MODAL_TIMEOUT_MS,
              filter: (m) => m.user.id === interaction.user.id
                && customId.parse(m.customId).action === 'detailsmodal',
            })
            .catch(() => null);

          if (!modal) return;

          const units = odds.parseUnits(modal.fields.getTextInputValue('units').trim());
          if (units === null) {
            await modal.reply({
              embeds: [embeds.error('Units must be a positive number, up to 100.')],
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          state.title = modal.fields.getTextInputValue('title').trim();
          state.description = modal.fields.getTextInputValue('description').trim();
          state.stake = units;

          await modal.update(render());
          return;
        }

        if (action === 'cancel') {
          finished = true;
          collector.stop('cancelled');
          await i.update(v2.notice('Parlay discarded. Nothing was posted.').toEdit());
          return;
        }

        if (action === 'post') {
          if (state.legs.length < MIN_LEGS || !state.sport || !state.platform || !state.stake) {
            await i.reply({
              embeds: [embeds.warning(`Add at least ${MIN_LEGS} legs, a sport, a sportsbook, and a stake first.`)],
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          finished = true;
          collector.stop('posted');
          await i.update(v2.notice(`${EMOJI.rocket} Posting your parlay…`).toEdit());

          await postParlay({ interaction, state, channel, settings, capper });
        }
      } catch (error) {
        logger.error('Builder step failed:', error);
        if (!i.replied && !i.deferred) {
          await i
            .reply({ embeds: [embeds.error('That step failed. Try again.')], flags: MessageFlags.Ephemeral })
            .catch(() => {});
        }
      }
    });

    collector.on('end', async (_collected, endReason) => {
      if (finished || endReason === 'cancelled' || endReason === 'posted') return;
      await interaction
        .editReply(v2.notice('The parlay builder timed out. Run `/parlay` again when you are ready.', { kind: 'warning' }).toEdit())
        .catch(() => {});
    });

    return undefined;
  },
};

async function postParlay({ interaction, state, channel, settings, capper }) {
  const combined = odds.parlayOdds(state.legs.map((leg) => leg.americanOdds));
  const decimalOdds = odds.americanToDecimal(combined);

  let bet;
  try {
    bet = await Betslip.create({
      guildId: interaction.guildId,
      capperId: interaction.user.id,
      capperName: capper?.displayName || capper?.username || interaction.user.username,
      messageId: `pending-${interaction.id}`,
      channelId: channel.id,
      platform: state.platform,
      sport: state.sport,
      betType: state.legs.length > 1 ? 'Parlay' : 'Money Line',
      confidence: state.confidence,
      title: state.title,
      description: state.description,
      units: state.stake,
      americanOdds: odds.formatAmerican(combined),
      decimalOdds,
      legs: state.legs,
      imageUrl: state.imageUrl,
      imageName: state.imageName,
      status: STATUS.PENDING,
    });
  } catch (error) {
    // Without this the builder would sit on "Posting your parlay…" forever.
    logger.error('Could not save parlay:', error);
    await interaction.editReply(v2.notice('The parlay could not be saved, so nothing was posted. Try again in a moment.', { kind: 'error' }).toEdit());
    return;
  }

  try {
    const posted = await channel.send(pickCard.postPayload(bet, { capperUser: interaction.user, settings, imageUrl: state.imageUrl }));

    bet.messageId = posted.id;
    const lasting = pickCard.postedImageUrl(posted);
    if (lasting) bet.imageUrl = lasting;
    await Betslip.save(bet);
    hq.pick(interaction.client, bet, { url: posted.url });

    // Same as /betslip: "auto-thread" applies to every pick.
    if (settings?.autoThread && channel.type === ChannelType.GuildText) {
      await posted
        .startThread({ name: fmt.truncate(state.title, 90), autoArchiveDuration: 1440 })
        .catch((error) => logger.debug('Thread creation skipped:', error.message));
    }

    await stats.syncCapperCache({ Capper, Betslip }, interaction.guildId, interaction.user.id);

    logger.info(`${interaction.user.tag} posted ${state.legs.length}-leg parlay ${bet.id} at ${bet.americanOdds}`);

    await interaction.editReply(builders.posted(bet, posted.url, { kind: 'Parlay', channel }).toEdit());
  } catch (error) {
    await Betslip.deleteById(bet.id).catch(() => {});
    logger.error('Failed to post parlay:', error);
    await interaction.editReply(v2.notice(`The parlay could not be posted: ${error.message}. Nothing was saved.`, { kind: 'error' }).toEdit());
  }
}
