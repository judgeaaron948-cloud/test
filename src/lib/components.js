'use strict';

/**
 * Reusable message components: select menus, grade buttons, pagination rows.
 */

const {
  ActionRowBuilder,
  ButtonStyle,
} = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('./ui');

const { PLATFORMS, SPORTS, BET_TYPES, CONFIDENCE, EMOJI, LIMITS } = require('../config/constants');
const customId = require('./customId');

const MAX_STARS = Math.max(...CONFIDENCE.map((item) => item.stars));

// ── Select menus ────────────────────────────────────────────────────────────

/**
 * Build a select menu from a constants list. Emoji are either Unicode, which
 * the ui builders swap for the bot's own tiles, or the bot's app emoji, which
 * it can always use.
 */
function optionSelect({ id, placeholder, items, selected = null, emojiKey = 'emoji' }) {
  const options = items.slice(0, LIMITS.selectOptions).map((item) => {
    const option = new StringSelectMenuOptionBuilder()
      .setLabel(item.label)
      .setValue(item.value)
      .setDefault(item.value === selected);

    if (item[emojiKey]) option.setEmoji(item[emojiKey]);
    if (item.description) option.setDescription(item.description);
    return option;
  });

  return new StringSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(selected ? `${placeholder}: ${selected}` : placeholder)
    .addOptions(options);
}

const platformSelect = (selected) =>
  optionSelect({
    id: customId.build('betslip', 'platform'),
    placeholder: 'Choose sportsbook',
    items: PLATFORMS,
    selected,
  });

const sportSelect = (selected) =>
  optionSelect({
    id: customId.build('betslip', 'sport'),
    placeholder: 'Choose sport',
    items: SPORTS,
    selected,
  });

const betTypeSelect = (selected) =>
  optionSelect({
    id: customId.build('betslip', 'bettype'),
    placeholder: 'Choose bet type',
    items: BET_TYPES,
    selected,
  });

const confidenceSelect = (selected) =>
  optionSelect({
    id: customId.build('betslip', 'confidence'),
    placeholder: 'Confidence (optional)',
    // Option descriptions are plain text, so the rating is drawn with text stars.
    items: CONFIDENCE.map((item) => ({
      ...item,
      description: `${'★'.repeat(item.stars)}${'☆'.repeat(MAX_STARS - item.stars)} · ${item.stars} of ${MAX_STARS} stars`,
    })),
    selected,
  });

// ── Betslip builder rows ────────────────────────────────────────────────────

function betslipBuilderRows(state) {
  const ready = Boolean(state.platform && state.sport && state.betType && state.details);

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(customId.build('betslip', 'details'))
      .setLabel(state.details ? 'Edit Pick Details' : 'Pick Details')
      .setEmoji('📝')
      .setStyle(state.details ? ButtonStyle.Secondary : ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(customId.build('betslip', 'post'))
      .setLabel('Post Pick')
      .setEmoji('🚀')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!ready),
    new ButtonBuilder()
      .setCustomId(customId.build('betslip', 'cancel'))
      .setLabel('Cancel')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger),
  );

  return [
    new ActionRowBuilder().addComponents(platformSelect(state.platform)),
    new ActionRowBuilder().addComponents(sportSelect(state.sport)),
    new ActionRowBuilder().addComponents(betTypeSelect(state.betType)),
    new ActionRowBuilder().addComponents(confidenceSelect(state.confidence)),
    actionRow,
  ];
}

// ── Grade buttons ───────────────────────────────────────────────────────────

/**
 * Result buttons carry the betslip document ID, so a click can only ever grade
 * the slip it belongs to.
 */
function gradeRow(betslipId, { disabled = false, graded = null } = {}) {
  const button = (outcome, label, emoji, style) =>
    new ButtonBuilder()
      .setCustomId(customId.build('grade', outcome, betslipId))
      .setLabel(graded === outcome ? `${label} ✓` : label)
      .setEmoji(emoji)
      .setStyle(style)
      .setDisabled(disabled);

  return new ActionRowBuilder().addComponents(
    button('win', 'Win', '🟢', ButtonStyle.Success),
    button('push', 'Push', '⚪', ButtonStyle.Secondary),
    button('loss', 'Loss', '🔴', ButtonStyle.Danger),
  );
}

/** Admin-only row shown under a graded slip so mistakes can be undone. */
function regradeRow(betslipId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(customId.build('grade', 'undo', betslipId))
      .setLabel('Undo Grade')
      .setEmoji('↩️')
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Tail / fade engagement buttons. */
function tailRow(betslipId, { tails = 0, fades = 0 } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(customId.build('tail', 'tail', betslipId))
      .setLabel(tails ? `Tail (${tails})` : 'Tail')
      .setEmoji('🤝')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(customId.build('tail', 'fade', betslipId))
      .setLabel(fades ? `Fade (${fades})` : 'Fade')
      .setEmoji('🙅')
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Link button to the slip on the sportsbook. */
function linkRow(url, platform, emoji) {
  const button = new ButtonBuilder()
    .setLabel(`Place on ${platform}`)
    .setStyle(ButtonStyle.Link)
    .setURL(url);

  // Custom emoji on link buttons fail silently if unavailable; guard the call.
  if (emoji) {
    try {
      button.setEmoji(emoji);
    } catch {
      button.setEmoji(EMOJI.link);
    }
  }

  return new ActionRowBuilder().addComponents(button);
}

// ── Pagination ──────────────────────────────────────────────────────────────

/**
 * Page controls. `token` identifies the paginated view so several open
 * paginators in one channel never steal each other's clicks.
 */
function paginationRow({ token, page, pageCount, disabled = false }) {
  const nav = (action, emoji, isDisabled) =>
    new ButtonBuilder()
      .setCustomId(customId.build('page', action, token, page))
      .setEmoji(emoji)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || isDisabled);

  return new ActionRowBuilder().addComponents(
    nav('first', '⏮️', page <= 1),
    nav('prev', '◀️', page <= 1),
    new ButtonBuilder()
      .setCustomId(customId.build('page', 'noop', token, page))
      .setLabel(`${page} / ${pageCount}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(true),
    nav('next', '▶️', page >= pageCount),
    nav('last', '⏭️', page >= pageCount),
  );
}

/** Confirm / cancel pair for destructive actions. */
function confirmRow(token, { confirmLabel = 'Confirm', cancelLabel = 'Cancel' } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(customId.build('confirm', 'yes', token))
      .setLabel(confirmLabel)
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(customId.build('confirm', 'no', token))
      .setLabel(cancelLabel)
      .setEmoji('✖️')
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Disable every component on an existing message, preserving layout. */
function disableAll(components = []) {
  return components.map((row) => {
    const json = row.toJSON ? row.toJSON() : row;
    return {
      ...json,
      components: json.components.map((component) =>
        component.style === ButtonStyle.Link ? component : { ...component, disabled: true }),
    };
  });
}

module.exports = {
  optionSelect,
  platformSelect,
  sportSelect,
  betTypeSelect,
  confidenceSelect,
  betslipBuilderRows,
  gradeRow,
  regradeRow,
  tailRow,
  linkRow,
  paginationRow,
  confirmRow,
  disableAll,
};
