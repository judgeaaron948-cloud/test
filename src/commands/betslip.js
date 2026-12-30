'use strict';

/**
 * /betslip — the pick builder.
 *
 * Flow: one ephemeral message holds the whole builder. Select menus set the
 * sportsbook, sport, bet type, and confidence; a modal collects the line
 * details; the Post button publishes to the plays channel.
 *
 * The original version ran a channel-wide message collector to catch an
 * uploaded image and deleted the member's message afterwards. That fought with
 * the modal flow and could swallow unrelated uploads, so the image now comes in
 * as a command attachment and is re-uploaded onto the posted message.
 */

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  ChannelType,
} = require('discord.js');

const { Betslip, Capper } = require('../models');
const { STATUS, EMOJI } = require('../config/constants');
const embeds = require('../lib/embeds');
const components = require('../lib/components');
const pickCard = require('../lib/pickCard');
const builders = require('../lib/builders');
const hq = require('../hq');
const v2 = require('../lib/v2');
const customIdLib = require('../lib/customId');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { getSettings, playsChannelId } = require('../lib/settings');
const { resolveCapper, missingChannelPermissions } = require('../lib/permissions');
const { validateImage } = require('../lib/attachments');
const votes = require('../lib/votes');
const logger = require('../lib/logger').child('betslip');

const BUILDER_TIMEOUT_MS = 10 * 60 * 1000;
const MODAL_TIMEOUT_MS = 5 * 60 * 1000;

/** The details modal. Pre-filled when the capper reopens it to edit. */
function detailsModal(existing) {
  const input = (id, label, style, { placeholder, value, required = true, maxLength } = {}) => {
    const builder = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(style)
      .setRequired(required);
    if (placeholder) builder.setPlaceholder(placeholder);
    if (value) builder.setValue(String(value));
    if (maxLength) builder.setMaxLength(maxLength);
    return new ActionRowBuilder().addComponents(builder);
  };

  return new ModalBuilder()
    .setCustomId(customIdLib.build('betslip', 'modal'))
    .setTitle('Pick Details')
    .addComponents(
      input('title', 'Game / Event', TextInputStyle.Short, {
        placeholder: 'Lakers vs Celtics',
        value: existing?.title,
        maxLength: 100,
      }),
      input('units', 'Units', TextInputStyle.Short, {
        placeholder: '1, 1.5, 2 …',
        value: existing?.unitsValue,
        maxLength: 6,
      }),
      input('odds', 'Odds', TextInputStyle.Short, {
        placeholder: '-110, +150, or decimal like 1.91',
        value: existing?.americanOdds,
        maxLength: 8,
      }),
      input('link', 'Betslip Link (optional)', TextInputStyle.Short, {
        placeholder: 'https://…',
        value: existing?.betslipLink,
        required: false,
        maxLength: 400,
      }),
      input('description', 'The Pick & Reasoning', TextInputStyle.Paragraph, {
        placeholder: 'Celtics -4.5 — they are 8-2 ATS at home and Porzingis is back.',
        value: existing?.description,
        maxLength: 1000,
      }),
    );
}

/** Parse and validate the modal fields. Returns either details or an error. */
function parseDetails(modal) {
  const title = modal.fields.getTextInputValue('title').trim();
  const rawUnits = modal.fields.getTextInputValue('units').trim();
  const rawOdds = modal.fields.getTextInputValue('odds').trim();
  const rawLink = modal.fields.getTextInputValue('link').trim();
  const description = modal.fields.getTextInputValue('description').trim();

  const unitsValue = odds.parseUnits(rawUnits);
  if (unitsValue === null) {
    return { error: `\`${fmt.truncate(rawUnits, 20)}\` is not a valid stake. Enter a positive number of units, up to 100.` };
  }

  const americanOdds = odds.parseAmericanOdds(rawOdds);
  if (americanOdds === null) {
    return {
      error: `\`${fmt.truncate(rawOdds, 20)}\` is not a valid price. Use American odds like \`-110\` or \`+150\`, `
        + 'or decimal odds like `1.91`. Prices between -100 and +100 do not exist.',
    };
  }

  let betslipLink = null;
  if (rawLink) {
    try {
      const parsed = new URL(rawLink);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
      betslipLink = parsed.toString();
    } catch {
      return { error: 'The betslip link must be a full URL starting with `http://` or `https://`.' };
    }
  }

  return {
    details: {
      title,
      description,
      unitsValue,
      americanOdds: odds.formatAmerican(americanOdds),
      decimalOdds: odds.americanToDecimal(americanOdds),
      betslipLink,
    },
  };
}

module.exports = {
  cooldown: 5,

  data: new SlashCommandBuilder()
    .setName('betslip')
    .setDescription('Post a new pick to the plays channel')
    .addAttachmentOption((option) =>
      option
        .setName('image')
        .setDescription('Screenshot of the slip (PNG, JPG, GIF, or WebP, up to 8 MB)')
        .setRequired(false))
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

    // ── Resolve the destination channel up front ─────────────────────────
    const override = interaction.options.getChannel('channel');
    const targetId = override?.id ?? playsChannelId(settings);

    if (!targetId) {
      return interaction.reply({
        embeds: [
          embeds.error(
            'No plays channel is configured. An admin needs to run `/config plays-channel` first, '
            + 'or you can pass a `channel` to this command.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    const channel = interaction.guild.channels.cache.get(targetId)
      ?? (await interaction.guild.channels.fetch(targetId).catch(() => null));

    if (!channel?.isTextBased()) {
      return interaction.reply({
        embeds: [embeds.error('The configured plays channel no longer exists. Ask an admin to set it again.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    const missing = missingChannelPermissions(channel, interaction.guild);
    if (missing.length) {
      return interaction.reply({
        embeds: [
          embeds.error(
            `I cannot post in ${channel}. Missing permission${missing.length > 1 ? 's' : ''}: `
            + `**${missing.join(', ')}**.`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
    }

    // ── Image ─────────────────────────────────────────────────────────────
    const imageCheck = validateImage(interaction.options.getAttachment('image'));
    if (!imageCheck.ok) {
      return interaction.reply({ embeds: [embeds.error(imageCheck.reason)], flags: MessageFlags.Ephemeral });
    }

    if (settings?.requireImage && !imageCheck.image) {
      return interaction.reply({
        embeds: [embeds.error('This server requires a slip screenshot. Attach one with the `image` option.')],
        flags: MessageFlags.Ephemeral,
      });
    }

    // ── Builder state ─────────────────────────────────────────────────────
    const state = {
      platform: null,
      sport: null,
      betType: null,
      confidence: 'standard',
      details: null,
      imageUrl: imageCheck.image?.url ?? null,
      imageName: imageCheck.image?.name ?? null,
    };

    // The builder is a V2 card, so every later update to its message is V2 too.
    const render = () => builders.betslip(state, { user: interaction.user }).toEdit();

    await interaction.reply(builders.betslip(state, { user: interaction.user }).toMessage({ ephemeral: true }));
    const builderMessage = await interaction.fetchReply();

    const collector = builderMessage.createMessageComponentCollector({
      filter: (i) => i.user.id === interaction.user.id,
      time: BUILDER_TIMEOUT_MS,
    });

    let finished = false;

    collector.on('collect', async (i) => {
      const { action } = customIdLib.parse(i.customId);

      try {
        // ── Select menus ────────────────────────────────────────────────
        if (i.isStringSelectMenu()) {
          const field = { platform: 'platform', sport: 'sport', bettype: 'betType', confidence: 'confidence' }[action];
          if (field) state[field] = i.values[0];
          await i.update(render());
          return;
        }

        // ── Pick Details modal ──────────────────────────────────────────
        if (action === 'details') {
          await i.showModal(detailsModal(state.details));

          const modal = await i
            .awaitModalSubmit({
              time: MODAL_TIMEOUT_MS,
              filter: (m) => m.user.id === interaction.user.id
                && customIdLib.parse(m.customId).action === 'modal',
            })
            .catch(() => null);

          if (!modal) return; // timed out; the builder stays open

          const parsed = parseDetails(modal);
          if (parsed.error) {
            await modal.reply({ embeds: [embeds.error(parsed.error)], flags: MessageFlags.Ephemeral });
            return;
          }

          state.details = parsed.details;
          await modal.update(render());
          return;
        }

        // ── Cancel ──────────────────────────────────────────────────────
        if (action === 'cancel') {
          finished = true;
          collector.stop('cancelled');
          await i.update(v2.notice('Pick discarded. Nothing was posted.').toEdit());
          return;
        }

        // ── Post ────────────────────────────────────────────────────────
        if (action === 'post') {
          if (!state.platform || !state.sport || !state.betType || !state.details) {
            await i.reply({
              embeds: [embeds.warning('Choose a sportsbook, sport, and bet type, and fill in the pick details first.')],
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          finished = true;
          collector.stop('posted');
          await i.update(v2.notice(`${EMOJI.rocket} Posting your pick…`).toEdit());

          await postPick({ interaction, i, state, channel, settings, capper });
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
        .editReply(v2.notice('The builder timed out after 10 minutes. Run `/betslip` again when you are ready.', { kind: 'warning' }).toEdit())
        .catch(() => {});
    });

    return undefined;
  },
};

/** Publish the finished pick and persist it. */
async function postPick({ interaction, state, channel, settings, capper }) {
  const { details } = state;

  // Save first so the grade buttons can carry the betslip ID.
  let bet;
  try {
    bet = await Betslip.create({
      guildId: interaction.guildId,
      capperId: interaction.user.id,
      capperName: capper?.displayName || capper?.username || interaction.user.username,
      messageId: `pending-${interaction.id}`, // replaced immediately below
      channelId: channel.id,
      platform: state.platform,
      sport: state.sport,
      betType: state.betType,
      confidence: state.confidence,
      title: details.title,
      description: details.description,
      units: details.unitsValue,
      americanOdds: details.americanOdds,
      decimalOdds: details.decimalOdds,
      betslipLink: details.betslipLink,
      imageUrl: state.imageUrl,
      imageName: state.imageName,
      status: STATUS.PENDING,
    });
  } catch (error) {
    // Without this the builder would sit on "Posting your pick…" forever.
    logger.error('Could not save pick:', error);
    await interaction.editReply(v2.notice('The pick could not be saved, so nothing was posted. Try again in a moment.', { kind: 'error' }).toEdit());
    return;
  }

  try {
    // The card, with the screenshot uploaded onto the message so it keeps
    // rendering after the command's attachment URL expires.
    const posted = await channel.send(pickCard.postPayload(bet, { capperUser: interaction.user, settings, imageUrl: state.imageUrl }));

    bet.messageId = posted.id;
    const lasting = pickCard.postedImageUrl(posted);
    if (lasting) bet.imageUrl = lasting;
    await Betslip.save(bet);
    hq.pick(interaction.client, bet, { url: posted.url });

    if (settings?.autoThread && channel.type === ChannelType.GuildText) {
      await posted
        .startThread({ name: fmt.truncate(details.title, 90), autoArchiveDuration: 1440 })
        .catch((error) => logger.debug('Thread creation skipped:', error.message));
    }

    await stats.syncCapperCache({ Capper, Betslip }, interaction.guildId, interaction.user.id);

    logger.info(`${interaction.user.tag} posted ${bet.id} (${details.unitsValue}U @ ${details.americanOdds})`);

    await interaction.editReply(builders.posted(bet, posted.url, { channel }).toEdit());
  } catch (error) {
    // Do not leave an orphan record behind if the message never went out.
    await Betslip.deleteById(bet.id).catch(() => {});
    logger.error('Failed to post pick:', error);
    await interaction.editReply(v2.notice(`The pick could not be posted: ${error.message}. Nothing was saved.`, { kind: 'error' }).toEdit());
  }
}
