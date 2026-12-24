'use strict';

/**
 * The card /addcapper answers with: the member's avatar, what changed, their
 * form, and a button that opens their profile.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('./ui');
const v2 = require('./v2');
const { COLORS } = require('../config/constants');

const ACCENT = { success: COLORS.success, warning: COLORS.warning };
const ICON = { success: '✅', warning: '⚠️' };

/**
 * @param {import('discord.js').Interaction} interaction
 * @param {import('discord.js').User} target
 * @param {{tier?: string}} capper
 * @param {{kind?: 'success'|'warning', title: string, lines: Array<string|null>}} content
 * @returns {object} a payload for editReply
 */
function capperCard(interaction, target, capper, { kind = 'success', title, lines }) {
  // Required lazily: the profile view pulls in the models.
  const profile = require('../views/profile');
  const card = v2.card(ACCENT[kind]);
  card.section([
    `### ${ICON[kind]} ${title}`,
    capper?.tier ? `-# ${capper.tier} tier` : null,
    ...lines,
  ].filter(Boolean).join('\n'), { thumbnail: target.displayAvatarURL?.({ extension: 'png', size: 128 }) });
  card.row(new ButtonBuilder()
    .setCustomId(profile.id(interaction.user.id, { target: target.id, period: 'all' }))
    .setLabel('Open profile')
    .setEmoji('b_user')
    .setStyle(ButtonStyle.Secondary));
  return card.toEdit();
}

module.exports = capperCard;
