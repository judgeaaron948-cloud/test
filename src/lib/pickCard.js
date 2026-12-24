'use strict';

/**
 * The posted pick, as a Components V2 card, and the result announcement.
 *
 *   ┌ 🏀 NBA · Spread · FanDuel                       [capper avatar]
 *   │ ## Lakers vs Celtics
 *   │ 🔥 Strong Play ★★★
 *   │ > the capper's reasoning
 *   │ 2U at -110 · returns 3.82U · 52.4% implied
 *   │ [slip screenshot]
 *   │ -# Pending · posted 2 hours ago by @capper
 *   │ [Win] [Push] [Loss]
 *   └ [Tail (5)] [Fade (1)] [Place on FanDuel ↗]
 *
 * The card is rebuilt from the stored betslip every time, so an edit or a
 * regrade gives the same card a fresh post would.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('./ui');
const v2 = require('./v2');
const emoji = require('./emoji');
const customId = require('./customId');
const fmt = require('./format');
const odds = require('./odds');
const {
  STATUS, COLORS, CONFIDENCE_MAP, statusMeta, sportEmoji, betTypeEmoji, platformEmoji,
} = require('../config/constants');

const GRADED_STYLE = { win: ButtonStyle.Success, loss: ButtonStyle.Danger, push: ButtonStyle.Secondary, void: ButtonStyle.Secondary };
const GRADED_EMOJI = { win: 'b_check', loss: 'b_loss', push: 'b_push', void: 'b_cancel' };

const safe = (value, max) => fmt.clean(fmt.truncate(String(value ?? ''), max));
const at = (date) => `<t:${Math.floor(new Date(date ?? Date.now()).getTime() / 1000)}:R>`;
const stars = (count) => emoji.E.star.repeat(Math.max(0, count));
const netOf = (bet) => bet.netUnits ?? odds.netUnits(bet.status, bet.units, bet.decimalOdds || odds.americanToDecimal(bet.americanOdds));

function gradeButtons(bet) {
  const id = bet.id;
  if (bet.status === STATUS.PENDING) {
    return [
      new ButtonBuilder().setCustomId(customId.build('grade', 'win', id)).setLabel('Win').setEmoji('🟢').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(customId.build('grade', 'push', id)).setLabel('Push').setEmoji('⚪').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(customId.build('grade', 'loss', id)).setLabel('Loss').setEmoji('🔴').setStyle(ButtonStyle.Danger),
    ];
  }
  // A graded card shows its result as a spent button, with Undo beside it for admins.
  return [
    new ButtonBuilder().setCustomId(customId.build('grade', 'done', id)).setLabel(`Graded ${statusMeta(bet.status).label}`)
      .setEmoji(GRADED_EMOJI[bet.status] ?? 'b_check').setStyle(GRADED_STYLE[bet.status] ?? ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(customId.build('grade', 'undo', id)).setLabel('Undo Grade').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
  ];
}

function sideButtons(bet, settings) {
  const buttons = [];
  const tails = bet.tailedBy?.length ?? 0;
  const fades = bet.fadedBy?.length ?? 0;
  const open = bet.status === STATUS.PENDING;
  if (settings?.allowTailing !== false && (open || tails + fades > 0)) {
    buttons.push(
      new ButtonBuilder().setCustomId(customId.build('tail', 'tail', bet.id)).setLabel(tails ? `Tail (${tails})` : 'Tail')
        .setEmoji('🤝').setStyle(ButtonStyle.Primary).setDisabled(!open),
      new ButtonBuilder().setCustomId(customId.build('tail', 'fade', bet.id)).setLabel(fades ? `Fade (${fades})` : 'Fade')
        .setEmoji('🙅').setStyle(ButtonStyle.Secondary).setDisabled(!open),
    );
  }
  if (bet.betslipLink && /^https?:\/\//i.test(bet.betslipLink)) {
    buttons.push(new ButtonBuilder().setURL(bet.betslipLink).setLabel(fmt.truncate(`Place on ${bet.platform}`, 80)).setEmoji('b_link').setStyle(ButtonStyle.Link));
  }
  return buttons;
}

/** Where the slip screenshot lives: the message's own attachment, else a URL. */
function slipImage(bet) {
  if (bet.imageName) return `attachment://${bet.imageName}`;
  if (bet.imageUrl && /^https?:\/\//i.test(bet.imageUrl)) return bet.imageUrl;
  return null;
}

/**
 * @param {object} bet       stored betslip
 * @param {object} options   capperUser, settings, ping (mention the ping role)
 * @returns {import('./v2').Card}
 */
function pickCard(bet, { capperUser = null, settings = null, ping = false, feed = null } = {}) {
  const meta = statusMeta(bet.status);
  const confidence = CONFIDENCE_MAP[bet.confidence] ?? CONFIDENCE_MAP.standard;
  const decimal = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
  const implied = odds.impliedProbability(bet.americanOdds);
  const unitValue = settings?.unitValue || 0;
  const cash = unitValue > 0 ? ` (${fmt.currency(bet.units * unitValue, settings.currencySymbol || '$')})` : '';

  const card = v2.card(meta.color);
  if (ping && settings?.pingRoleId) card.text(`<@&${settings.pingRoleId}> new pick from **${safe(bet.capperName ?? capperUser?.username ?? 'a capper', 40)}**`);

  const header = [
    `-# ${sportEmoji(bet.sport)} ${safe(bet.sport, 30)} · ${betTypeEmoji(bet.betType)} ${safe(bet.betType, 30)} · ${platformEmoji(bet.platform)} ${safe(bet.platform, 30)}`,
    `## ${safe(bet.title, 120)}`,
    `${confidence.emoji} **${confidence.label}** ${stars(confidence.stars)}`,
  ].join('\n');
  const avatar = capperUser?.displayAvatarURL?.({ extension: 'png', size: 128 });
  card.section(header, { thumbnail: avatar, thumbnailAlt: bet.capperName ?? undefined });

  if (bet.description) card.text(fmt.quote(safe(bet.description, 1000)));

  if (bet.legs?.length) {
    card.text(`### 🧩 ${bet.legs.length} legs`, bet.legs.slice(0, 15).map((leg, i) => `\`${String(i + 1).padStart(2)}\` ${safe(leg.description, 70)} · \`${odds.formatAmerican(leg.americanOdds)}\``));
  }

  card.text(`🪙 **${bet.units}U**${cash} at **${odds.formatAmerican(bet.americanOdds)}** · returns **${odds.totalReturn(bet.units, decimal)}U**`
    + `${implied ? ` · ${fmt.percent(implied * 100, 1)} implied` : ''}`);

  const image = slipImage(bet);
  if (image) card.mediaUrl(image, `${bet.capperName ?? 'Capper'}'s betslip`);

  // In the HQ feed the capper is not a member, so a mention would not resolve.
  const by = bet.capperId && !feed ? `<@${bet.capperId}>` : `**${safe(bet.capperName ?? capperUser?.username ?? 'a capper', 40)}**`;
  if (bet.status === STATUS.PENDING) {
    card.text(`-# ${meta.emoji} Pending · posted ${at(bet.createdAt)} by ${by}${feed ? '' : ' · tap a result once the game ends'}`);
  } else {
    const net = netOf(bet);
    card.text(`### ${meta.emoji} ${meta.label.toUpperCase()} · ${fmt.units(net)}`,
      `-# Posted ${at(bet.createdAt)} by ${by} · graded ${at(bet.gradedAt)}${bet.gradedBy && bet.gradedBy !== bet.capperId ? ` by <@${bet.gradedBy}>` : ''}`);
  }

  // A copy for the HQ feed: where it was posted and a link, but no buttons
  // that would only work in the original server.
  if (feed) {
    card.text(`-# 📍 ${feed.place}`);
    if (feed.url) card.row(new ButtonBuilder().setURL(feed.url).setLabel('Jump to the pick').setEmoji('b_link').setStyle(ButtonStyle.Link));
    return card;
  }

  card.divider();
  card.row(gradeButtons(bet));
  card.row(sideButtons(bet, settings));
  return card;
}

/**
 * The payload that first posts a pick: the card, the slip screenshot uploaded
 * onto the message (CDN links from the command expire, the message's own
 * attachment does not), and a ping for the configured role.
 */
function postPayload(bet, { capperUser, settings, imageUrl = null }) {
  const payload = pickCard(bet, { capperUser, settings, ping: true }).toMessage();
  if (imageUrl && bet.imageName) payload.files = [{ attachment: imageUrl, name: bet.imageName }];
  else delete payload.files;
  payload.allowedMentions = settings?.pingRoleId ? { parse: [], roles: [settings.pingRoleId] } : { parse: [] };
  return payload;
}

/** The screenshot's lasting URL on a posted V2 card, or null. */
function postedImageUrl(message) {
  const found = [];
  const walk = (node) => {
    if (!node) return;
    const json = typeof node.toJSON === 'function' ? node.toJSON() : node;
    if (json.type === 12) json.items?.forEach((item) => item.media?.url && found.push(item.media.url));
    (json.components ?? []).forEach(walk);
  };
  (message?.components ?? []).forEach(walk);
  return found.find((url) => /^https?:\/\//.test(url)) ?? message?.attachments?.first?.()?.url ?? null;
}

/** The short card posted to the results channel after a grade. */
function resultCard(bet, { capperUser = null, jumpUrl = null } = {}) {
  const meta = statusMeta(bet.status);
  const net = netOf(bet);
  const card = v2.card(meta.color);
  const avatar = capperUser?.displayAvatarURL?.({ extension: 'png', size: 128 });
  card.section([
    `-# ${sportEmoji(bet.sport)} ${safe(bet.sport, 30)} · ${safe(bet.betType, 30)} · ${safe(bet.capperName ?? capperUser?.username ?? 'Capper', 40)}`,
    `### ${meta.emoji} ${meta.label.toUpperCase()} · ${safe(bet.title, 100)}`,
    `## ${fmt.trendArrow(net)} ${fmt.units(net)}`,
    `-# ${bet.units}U at ${odds.formatAmerican(bet.americanOdds)}${jumpUrl ? ` · [view the pick](${jumpUrl})` : ''}`,
  ].join('\n'), { thumbnail: avatar });
  return card;
}

module.exports = { pickCard, postPayload, postedImageUrl, resultCard, gradeButtons, sideButtons, COLORS };
