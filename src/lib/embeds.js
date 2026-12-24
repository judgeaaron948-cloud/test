'use strict';

/**
 * The small status embeds (success, error, warning, info) and the original
 * pick card, which lib/grading.js keeps as a fallback for old messages. Every
 * other view is a Components V2 card (lib/v2.js, src/views).
 */

const { EmbedBuilder } = require('./ui');
const {
  COLORS,
  EMOJI,
  STATUS,
  statusMeta,
  sportEmoji,
  platformEmoji,
  betTypeEmoji,
  CONFIDENCE_MAP,
  LIMITS,
} = require('../config/constants');
const fmt = require('./format');
const odds = require('./odds');

const BRAND_NAME = 'BetBuddies';

// ── Base builders ───────────────────────────────────────────────────────────

/** Standard footer: brand mark plus an optional note. */
function footer(note, iconURL) {
  return { text: note ? `${BRAND_NAME} ${EMOJI.dot} ${note}` : BRAND_NAME, iconURL: iconURL ?? undefined };
}

function base({ color = COLORS.brand, note, iconURL } = {}) {
  return new EmbedBuilder().setColor(color).setFooter(footer(note, iconURL)).setTimestamp();
}

// ── Lightweight status embeds ───────────────────────────────────────────────

const success = (message, { title, note } = {}) =>
  base({ color: COLORS.success, note }).setDescription(`${EMOJI.check} ${message}`).setTitle(title ?? null);

const error = (message, { title, note } = {}) =>
  base({ color: COLORS.error, note }).setDescription(`${EMOJI.cross} ${message}`).setTitle(title ?? null);

const warning = (message, { title, note } = {}) =>
  base({ color: COLORS.warning, note }).setDescription(`${EMOJI.warn} ${message}`).setTitle(title ?? null);

const info = (message, { title, note } = {}) =>
  base({ color: COLORS.info, note }).setDescription(`${EMOJI.info} ${message}`).setTitle(title ?? null);

// ── Betslip ─────────────────────────────────────────────────────────────────

/**
 * The posted pick. Built entirely from the stored betslip document so that
 * regrading rebuilds the embed from scratch rather than patching old JSON.
 *
 * @param {object} bet      Betslip document (or plain object)
 * @param {object} options  { capperUser, settings, tailCount }
 */
function betslipCard(bet, { capperUser = null, settings = null, allowCustomEmoji = true } = {}) {
  const meta = statusMeta(bet.status);
  const confidence = CONFIDENCE_MAP[bet.confidence] ?? CONFIDENCE_MAP.standard;
  const decimalOdds = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
  const implied = odds.impliedProbability(bet.americanOdds);
  const payout = odds.totalReturn(bet.units, decimalOdds);
  const unitValue = settings?.unitValue || 0;

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${sportEmoji(bet.sport)} ${fmt.truncate(bet.title, 100)}`)
    .setDescription(
      [
        fmt.quote(fmt.truncate(bet.description, 1000)),
        '',
        `${confidence.emoji} **${confidence.label}** ${EMOJI.dot} ${'⭐'.repeat(confidence.stars)}`,
      ].join('\n'),
    );

  // Multi-leg picks list every leg with its own price.
  if (bet.legs?.length) {
    const legLines = bet.legs.map((leg, index) =>
      `\`${String(index + 1).padStart(2)}\` ${fmt.truncate(leg.description, 60)} `
      + `${EMOJI.arrowRight} \`${odds.formatAmerican(leg.americanOdds)}\``);

    embed.addFields({
      name: `🧩 ${bet.legs.length} Legs`,
      value: fmt.truncate(legLines.join('\n'), LIMITS.embedFieldValue),
      inline: false,
    });
  }

  embed.addFields(
    {
      name: `${EMOJI.coin} Stake`,
      value: unitValue > 0
        ? `**${bet.units}U**\n\`${fmt.currency(bet.units * unitValue, settings.currencySymbol)}\``
        : `**${bet.units}U**`,
      inline: true,
    },
    {
      name: `${EMOJI.chart} Odds`,
      value: `**${odds.formatAmerican(bet.americanOdds)}**\n\`${decimalOdds.toFixed(2)} dec\``,
      inline: true,
    },
    {
      name: `${EMOJI.money} To Return`,
      value: `**${payout}U**\n\`${implied ? fmt.percent(implied * 100, 1) : '—'} implied\``,
      inline: true,
    },
    {
      name: `${platformEmoji(bet.platform)} Book`,
      value: bet.platform,
      inline: true,
    },
    {
      name: `${betTypeEmoji(bet.betType)} Type`,
      value: bet.betType,
      inline: true,
    },
    {
      name: `${meta.emoji} Status`,
      value: bet.status === STATUS.PENDING
        ? '`Pending`'
        : `**${meta.label.toUpperCase()}** \`${fmt.units(bet.netUnits ?? odds.netUnits(bet.status, bet.units, decimalOdds))}\``,
      inline: true,
    },
  );

  if (capperUser) {
    embed.setAuthor({
      name: `${capperUser.username} ${EMOJI.dot} ${bet.sport}`,
      iconURL: capperUser.displayAvatarURL(),
    });
  } else if (bet.capperName) {
    embed.setAuthor({ name: `${bet.capperName} ${EMOJI.dot} ${bet.sport}` });
  }

  // Prefer the attachment reference: Discord CDN URLs expire, but an image
  // attached to this very message keeps resolving for the life of the message.
  if (bet.imageName) embed.setImage(`attachment://${bet.imageName}`);
  else if (bet.imageUrl) embed.setImage(bet.imageUrl);

  const graded = bet.status !== STATUS.PENDING && bet.gradedAt;
  embed.setFooter(
    footer(graded ? `graded ${meta.label.toLowerCase()}` : 'tap a result button to grade'),
  );
  embed.setTimestamp(new Date(bet.createdAt ?? Date.now()));

  return embed;
}

module.exports = {
  BRAND_NAME,
  base,
  footer,
  success,
  error,
  warning,
  info,
  betslipCard,
};
