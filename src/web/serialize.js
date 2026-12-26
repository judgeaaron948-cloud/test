'use strict';

/**
 * What the dashboard receives: picks, stats, servers and form options as
 * plain JSON, with the bot's own emoji as image links so the website shows
 * the same icons Discord does.
 */

const {
  STATUS, SPORTS, PLATFORMS, BET_TYPES, CONFIDENCE, PERIODS, METRICS, CONFIDENCE_MAP,
  statusMeta, sportEmoji, platformEmoji, betTypeEmoji,
} = require('../config/constants');
const { emojiImage } = require('../lib/pickCard');
const odds = require('../lib/odds');
const fmt = require('../lib/format');
const { jumpUrl } = require('../views/shared');
const { can } = require('./access');
const { MULTI_LEG } = require('./publish');

/** The image of one of the bot's emoji, or null until the set is uploaded. */
const icon = (value) => (value ? emojiImage(value) ?? null : null);

const defaultAvatar = (id) => {
  try {
    return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
};

const userAvatar = (id, hash, size = 64) => (hash
  ? `https://cdn.discordapp.com/avatars/${id}/${hash}.${String(hash).startsWith('a_') ? 'gif' : 'webp'}?size=${size}`
  : defaultAvatar(id));

const guildIcon = (guild, size = 128) => guild?.iconURL?.({ extension: 'webp', size }) ?? null;

function guild(value) {
  return { id: value.id, name: value.name, icon: guildIcon(value), members: value.memberCount ?? null };
}

/** The numbers every view shows, from stats.computeStats(). */
function statsOf(s) {
  return {
    record: fmt.record(s),
    wins: s.wins,
    losses: s.losses,
    pushes: s.pushes,
    settled: s.settled,
    pending: s.pending,
    total: s.total,
    profit: s.profit,
    roi: s.roi,
    winRate: s.decided ? s.winRate : null,
    unitsRisked: s.unitsRisked,
    streak: s.streaks?.current?.count ? { type: s.streaks.current.type, count: s.streaks.current.count } : null,
    longestWin: s.streaks?.longestWin ?? 0,
  };
}

function netOf(bet) {
  if (bet.status === STATUS.PENDING) return 0;
  return bet.netUnits ?? odds.netUnits(bet.status, bet.units, bet.decimalOdds || odds.americanToDecimal(bet.americanOdds));
}

/** One pick, with what the viewer is allowed to do with it. */
function pick(bet, { access, userId, avatars = new Map() }) {
  const meta = statusMeta(bet.status);
  const confidence = CONFIDENCE_MAP[bet.confidence] ?? CONFIDENCE_MAP.standard;
  const decimal = bet.decimalOdds || odds.americanToDecimal(bet.americanOdds) || 0;
  const pending = bet.status === STATUS.PENDING;
  return {
    id: String(bet.id),
    title: bet.title,
    description: bet.description,
    capper: { id: bet.capperId, name: bet.capperName ?? 'Capper', avatar: avatars.get(bet.capperId) ?? defaultAvatar(bet.capperId) },
    sport: { value: bet.sport, icon: icon(sportEmoji(bet.sport)) },
    platform: { value: bet.platform, icon: icon(platformEmoji(bet.platform)) },
    betType: { value: bet.betType, icon: icon(betTypeEmoji(bet.betType)) },
    confidence: { value: confidence.value, label: confidence.label, stars: confidence.stars, icon: icon(confidence.emoji) },
    units: bet.units,
    odds: odds.formatAmerican(bet.americanOdds),
    returns: odds.totalReturn(bet.units, decimal),
    implied: odds.impliedProbability(bet.americanOdds),
    status: bet.status,
    statusLabel: meta.label,
    statusIcon: icon(meta.emoji),
    net: netOf(bet),
    legs: (bet.legs ?? []).map((leg) => ({ description: leg.description, odds: odds.formatAmerican(leg.americanOdds) })),
    link: bet.betslipLink && /^https?:\/\//i.test(bet.betslipLink) ? bet.betslipLink : null,
    url: jumpUrl(bet),
    tails: bet.tailedBy?.length ?? 0,
    fades: bet.fadedBy?.length ?? 0,
    createdAt: bet.createdAt,
    gradedAt: bet.gradedAt ?? null,
    can: {
      grade: pending && can.grade(access, bet, userId),
      undo: !pending && can.undo(access),
      remove: can.remove(access),
    },
  };
}

/** Everything the pick form chooses from. */
function formOptions() {
  return {
    sports: SPORTS.map(({ value, label, emoji }) => ({ value, label, icon: icon(emoji) })),
    platforms: PLATFORMS.map(({ value, label, emoji }) => ({ value, label, icon: icon(emoji) })),
    betTypes: BET_TYPES.map(({ value, label, emoji, description }) => ({ value, label, description, icon: icon(emoji), multi: MULTI_LEG.has(value) })),
    confidence: CONFIDENCE.map(({ value, label, emoji, stars }) => ({ value, label, stars, icon: icon(emoji) })),
    star: icon('⭐'),
  };
}

const periods = () => PERIODS.map(({ value, label }) => ({ value, label }));
const metrics = () => METRICS.map(({ value, label }) => ({ value, label }));

/** The status tiles, for the legend and the picks filter. */
function statuses() {
  return [STATUS.PENDING, STATUS.WIN, STATUS.LOSS, STATUS.PUSH].map((value) => ({ value, label: statusMeta(value).label, icon: icon(statusMeta(value).emoji) }));
}

module.exports = {
  icon, defaultAvatar, userAvatar, guildIcon, guild, statsOf, pick, formOptions, periods, metrics, statuses,
};
