'use strict';

/**
 * The posted pick and the result announcement.
 *
 * A pick is posted as a regular embed, because only an embed can show the
 * capper's avatar and name on top. Its colour is Discord's own embed
 * background, so the colour bar disappears into the chat:
 *
 *   [avatar] capper
 *   Lakers vs Celtics
 *   -# 🏀 NBA · Spread · FanDuel
 *   🔥 Strong Play ★★★
 *   > the capper's reasoning
 *   🪙 2U at -110 · returns 3.82U · 52.4% implied
 *   [slip screenshot]
 *   🕗 Pending · tap a result once the game ends • Today at 9:41 PM
 *   [Win] [Push] [Loss]
 *   [Tail (5)] [Fade (1)] [Place on FanDuel ↗]
 *
 * Picks posted while the card was a Components V2 message stay V2 (Discord
 * cannot take that flag off a message), so `pickCard` still draws them, in
 * the same spirit: no avatar on the side and no colour strip.
 *
 * Both are rebuilt from the stored betslip every time, so an edit or a
 * regrade gives the same card a fresh post would.
 */

const { ActionRowBuilder, ButtonStyle } = require('discord.js');
const { ButtonBuilder, EmbedBuilder } = require('./ui');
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
 * The image of one of the bot's emoji, for places that take an image URL
 * rather than text (an embed footer icon). Undefined until the set is uploaded.
 */
function emojiImage(unicode) {
  const match = /^<a?:\w+:(\d+)>$/.exec(emoji.text(unicode) ?? '');
  return match ? `https://cdn.discordapp.com/emojis/${match[1]}.png?size=64` : undefined;
}

const rowsOf = (...groups) => groups.filter((buttons) => buttons.length).map((buttons) => new ActionRowBuilder().addComponents(...buttons));

/** A parlay's legs under a small label, as the V2 views label their blocks: "`1` Chiefs ML · **-150**". */
function legLines(bet) {
  const legs = bet.legs.slice(0, 15);
  return [
    `-# ${bet.legs.length} ${fmt.plural(bet.legs.length, 'LEG', 'LEGS')}`,
    ...legs.map((leg, i) => `\`${String(i + 1).padStart(2)}\` ${safe(leg.description, 70)} · **${odds.formatAmerican(leg.americanOdds)}**`),
    bet.legs.length > legs.length ? `-# and ${bet.legs.length - legs.length} more` : null,
  ].filter(Boolean);
}

/**
 * The posted pick as an embed: the capper's avatar and name on top, the
 * colour bar in Discord's embed colour, the grade and tail buttons under it.
 *
 * @param {object} bet       stored betslip
 * @param {object} options   capperUser, settings, feed ({ place, url } for the HQ copy)
 * @returns {{ embeds: EmbedBuilder[], components: ActionRowBuilder[] }}
 */
function pickEmbed(bet, { capperUser = null, settings = null, feed = null } = {}) {
  const meta = statusMeta(bet.status);
  const pending = bet.status === STATUS.PENDING;
  const confidence = CONFIDENCE_MAP[bet.confidence] ?? CONFIDENCE_MAP.standard;
  const decimal = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
  const implied = odds.impliedProbability(bet.americanOdds);
  const unitValue = settings?.unitValue || 0;
  const cash = unitValue > 0 ? ` (${fmt.currency(bet.units * unitValue, settings.currencySymbol || '$')})` : '';

  const lines = [
    `-# ${sportEmoji(bet.sport)} ${safe(bet.sport, 30)} · ${betTypeEmoji(bet.betType)} ${safe(bet.betType, 30)} · ${platformEmoji(bet.platform)} ${safe(bet.platform, 30)}`,
    `${confidence.emoji} **${confidence.label}** ${stars(confidence.stars)}`,
  ];
  if (bet.description) lines.push(fmt.quote(safe(bet.description, 1000)));
  if (bet.legs?.length) lines.push(...legLines(bet));
  lines.push(`🪙 **${bet.units}U**${cash} at **${odds.formatAmerican(bet.americanOdds)}** · returns **${odds.totalReturn(bet.units, decimal)}U**`
    + `${implied ? ` · ${fmt.percent(implied * 100, 1)} implied` : ''}`);
  if (!pending) {
    lines.push(`### ${meta.emoji} ${meta.label.toUpperCase()} · ${fmt.units(netOf(bet))}`);
    // In the HQ feed the grader is not a member, so a mention would not resolve.
    if (bet.gradedBy && bet.gradedBy !== bet.capperId && !feed) lines.push(`-# Graded by <@${bet.gradedBy}>`);
  }
  if (feed) lines.push(`-# 📍 ${feed.place}`);

  // Author and footer are plain text on Discord, so the name is not escaped.
  const embed = new EmbedBuilder()
    .setColor(COLORS.blend)
    .setAuthor({
      name: fmt.truncate(bet.capperName ?? capperUser?.username ?? 'Capper', 80),
      iconURL: capperUser?.displayAvatarURL?.({ extension: 'png', size: 128 }) || undefined,
    })
    .setTitle(fmt.truncate(bet.title, 256))
    .setDescription(lines.join('\n'))
    .setFooter({
      text: pending ? (feed ? 'Pending' : 'Pending · tap a result once the game ends') : `Graded ${meta.label.toLowerCase()}`,
      iconURL: emojiImage(meta.emoji),
    })
    .setTimestamp(new Date((pending ? bet.createdAt : bet.gradedAt ?? bet.createdAt) ?? Date.now()));
  const image = slipImage(bet);
  if (image) embed.setImage(image);

  // The HQ copy links back to the pick instead of buttons that only work in its server.
  if (feed) {
    const link = feed.url ? [new ButtonBuilder().setURL(feed.url).setLabel('Jump to the pick').setEmoji('b_link').setStyle(ButtonStyle.Link)] : [];
    return { embeds: [embed], components: rowsOf(link) };
  }
  return { embeds: [embed], components: rowsOf(gradeButtons(bet), sideButtons(bet, settings)) };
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

  // Same look as the embed where V2 allows it: no colour strip, no avatar on the side.
  const card = v2.card(meta.color);
  card.container.clearAccentColor();
  if (ping && settings?.pingRoleId) card.text(`<@&${settings.pingRoleId}> new pick from **${safe(bet.capperName ?? capperUser?.username ?? 'a capper', 40)}**`);

  card.text(
    `-# ${sportEmoji(bet.sport)} ${safe(bet.sport, 30)} · ${betTypeEmoji(bet.betType)} ${safe(bet.betType, 30)} · ${platformEmoji(bet.platform)} ${safe(bet.platform, 30)}`,
    `## ${safe(bet.title, 120)}`,
    `${confidence.emoji} **${confidence.label}** ${stars(confidence.stars)}`,
  );

  if (bet.description) card.text(fmt.quote(safe(bet.description, 1000)));

  if (bet.legs?.length) card.text(legLines(bet));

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
 * The payload that first posts a pick: the embed, the slip screenshot
 * uploaded onto the message (CDN links from the command expire, the message's
 * own attachment does not), and a ping for the configured role. A mention
 * inside an embed never pings, so the ping is the message text above it.
 */
function postPayload(bet, { capperUser, settings, imageUrl = null }) {
  const payload = pickEmbed(bet, { capperUser, settings });
  if (settings?.pingRoleId) {
    payload.content = `<@&${settings.pingRoleId}> new pick from **${safe(bet.capperName ?? capperUser?.username ?? 'a capper', 40)}**`;
  }
  if (imageUrl && bet.imageName) payload.files = [{ attachment: imageUrl, name: bet.imageName }];
  payload.allowedMentions = settings?.pingRoleId ? { parse: [], roles: [settings.pingRoleId] } : { parse: [] };
  return payload;
}

/**
 * The screenshot's lasting URL on a posted pick, or null: the V2 card's
 * gallery, the embed's image (Discord lists an image shown in an embed there,
 * not under attachments), or the first attachment.
 */
function postedImageUrl(message) {
  const found = [];
  const walk = (node) => {
    if (!node) return;
    const json = typeof node.toJSON === 'function' ? node.toJSON() : node;
    if (json.type === 12) json.items?.forEach((item) => item.media?.url && found.push(item.media.url));
    (json.components ?? []).forEach(walk);
  };
  (message?.components ?? []).forEach(walk);
  const embedImage = (message?.embeds ?? []).map((embed) => embed?.image?.url).find((url) => /^https?:\/\//.test(url ?? ''));
  return found.find((url) => /^https?:\/\//.test(url)) ?? embedImage ?? message?.attachments?.first?.()?.url ?? null;
}

/**
 * The result posted to the results channel after a grade: the pick's own
 * header (the capper's avatar and name on top), its title linking back to the
 * pick, and the result. Here the colour bar is the result, so a channel of
 * these reads green and red at a glance.
 *
 *   [avatar] capper
 *   Celtics -4.5 vs Lakers            (links to the pick)
 *   ## ✅ WIN · +1.82U
 *   -# 🏀 NBA · Spread · 2U at -110 · FanDuel
 *
 * @returns {{ embeds: EmbedBuilder[], allowedMentions: object }} a message payload
 */
function resultCard(bet, { capperUser = null, jumpUrl = null } = {}) {
  const meta = statusMeta(bet.status);
  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setAuthor({
      name: fmt.truncate(bet.capperName ?? capperUser?.username ?? 'Capper', 80),
      iconURL: capperUser?.displayAvatarURL?.({ extension: 'png', size: 128 }) || undefined,
    })
    .setTitle(fmt.truncate(bet.title, 256))
    .setDescription([
      `## ${meta.emoji} ${meta.label.toUpperCase()} · ${fmt.units(netOf(bet))}`,
      `-# ${[`${sportEmoji(bet.sport)} ${safe(bet.sport, 30)}`, safe(bet.betType, 30), `${bet.units}U at ${odds.formatAmerican(bet.americanOdds)}`, safe(bet.platform, 30)]
        .filter((part) => part.trim()).join(' · ')}`,
    ].join('\n'));
  if (jumpUrl) embed.setURL(jumpUrl);
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

module.exports = { pickEmbed, pickCard, postPayload, postedImageUrl, resultCard, gradeButtons, sideButtons, emojiImage, COLORS };
