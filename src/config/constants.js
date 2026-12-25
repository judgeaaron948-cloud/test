'use strict';

/**
 * Central catalogue of brand colours, emoji, and the option lists that drive
 * the betslip builder. Everything visual flows from this file, so re-theming
 * the bot means editing one place.
 */

const { E } = require('../lib/emoji');

// ── Brand palette ───────────────────────────────────────────────────────────
// Taken from the logo: "Bet" is #D42735 and "Buddies" fades to #CC244C.
// Results keep their own colours so a pending pick never looks like a loss.
const COLORS = {
  brand: 0xd42735,       // logo red
  brandDark: 0xcc244c,   // logo crimson
  win: 0x3ddc84,
  loss: 0xff5a5f,
  push: 0x8b8d97,
  pending: 0xf5b942,
  info: 0xd42735,
  success: 0x3ddc84,
  warning: 0xf5b942,
  error: 0xff5a5f,
  neutral: 0x2b2d31,     // matches Discord dark embed background
  // Discord's own embed background (dark theme): an embed in this colour has
  // no visible colour bar, so it blends into the chat. Used by the pick card
  // and the info notices; a V2 card simply has no accent colour.
  blend: 0x2b2d31,
};

// ── Status vocabulary ───────────────────────────────────────────────────────
const STATUS = {
  PENDING: 'pending',
  WIN: 'win',
  LOSS: 'loss',
  PUSH: 'push',
  VOID: 'void',
};

const STATUS_META = {
  [STATUS.PENDING]: { label: 'Pending', emoji: '🕗', color: COLORS.pending, pip: '🟡' },
  [STATUS.WIN]:     { label: 'Win',     emoji: '✅', color: COLORS.win,     pip: '🟩' },
  [STATUS.LOSS]:    { label: 'Loss',    emoji: '❌', color: COLORS.loss,    pip: '🟥' },
  [STATUS.PUSH]:    { label: 'Push',    emoji: '➖', color: COLORS.push,    pip: '⬜' },
  [STATUS.VOID]:    { label: 'Void',    emoji: '🚫', color: COLORS.neutral, pip: '⬛' },
};

// ── General purpose emoji set ───────────────────────────────────────────────
const EMOJI = {
  trophy: '🏆',
  fire: '🔥',
  ice: '🧊',
  chart: '📈',
  chartDown: '📉',
  money: '💰',
  coin: '🪙',
  target: '🎯',
  ticket: '🎟️',
  clock: '🕗',
  calendar: '📅',
  sparkle: '✨',
  crown: '👑',
  rocket: '🚀',
  skull: '💀',
  check: '✅',
  cross: '❌',
  warn: '⚠️',
  info: 'ℹ️',
  dot: '•',
  arrowUp: '🔼',
  arrowDown: '🔽',
  arrowRight: '▸',
  link: '🔗',
  pin: '📌',
  people: '👥',
  person: '👤',
  shield: '🛡️',
  gear: '⚙️',
  wave: '🌊',
  star: '⭐',
  medals: ['🥇', '🥈', '🥉'],
};

// ── Sports ──────────────────────────────────────────────────────────────────
// `value` is what we store in the database; never rename a value without a migration.
const SPORTS = [
  { value: 'NBA', label: 'NBA', emoji: '🏀' },
  { value: 'WNBA', label: 'WNBA', emoji: '🏀' },
  { value: 'College Basketball', label: 'College Basketball', emoji: '🏀' },
  { value: 'NFL', label: 'NFL', emoji: '🏈' },
  { value: 'College Football', label: 'College Football', emoji: '🏈' },
  { value: 'MLB', label: 'MLB', emoji: '⚾' },
  { value: 'College Baseball', label: 'College Baseball', emoji: '⚾' },
  { value: 'NHL', label: 'NHL', emoji: '🏒' },
  { value: 'Soccer', label: 'Soccer', emoji: '⚽' },
  { value: 'Tennis', label: 'Tennis', emoji: '🎾' },
  { value: 'Golf', label: 'Golf', emoji: '⛳' },
  { value: 'MMA', label: 'MMA', emoji: '🥋' },
  { value: 'Boxing', label: 'Boxing', emoji: '🥊' },
  { value: 'Cricket', label: 'Cricket', emoji: '🏏' },
  { value: 'Rugby', label: 'Rugby', emoji: '🏉' },
  { value: 'Esports', label: 'Esports', emoji: '🎮' },
  { value: 'Motorsport', label: 'Motorsport', emoji: '🏎️' },
  { value: 'Multi-Sport', label: 'Multi-Sport', emoji: '🎯' },
  { value: 'Other', label: 'Other', emoji: '🎲' },
];

// ── Sportsbooks ─────────────────────────────────────────────────────────────
// Each book has a monogram emoji from the bot's own set (src/config/emoji.js).
const PLATFORMS = [
  { value: 'Stake', label: 'Stake', emoji: E.book_stake },
  { value: 'FanDuel', label: 'FanDuel', emoji: E.book_fanduel },
  { value: 'DraftKings', label: 'DraftKings', emoji: E.book_draftkings },
  { value: 'Bet365', label: 'Bet365', emoji: E.book_bet365 },
  { value: 'PrizePicks', label: 'PrizePicks', emoji: E.book_prizepicks },
  { value: 'Underdog', label: 'Underdog', emoji: E.book_underdog },
  { value: 'BetMGM', label: 'BetMGM', emoji: E.book_betmgm },
  { value: 'Caesars', label: 'Caesars', emoji: E.book_caesars },
  { value: 'ESPN Bet', label: 'ESPN Bet', emoji: E.book_espnbet },
  { value: 'Pinnacle', label: 'Pinnacle', emoji: E.book_pinnacle },
  { value: 'Hard Rock', label: 'Hard Rock', emoji: E.book_hardrock },
  { value: 'Other', label: 'Other', emoji: E.store },
];

// ── Bet types ───────────────────────────────────────────────────────────────
// Descriptions show under each option in the builder's menu.
const BET_TYPES = [
  { value: 'Money Line', label: 'Money Line', emoji: '💵', description: 'Pick the winner outright' },
  { value: 'Spread', label: 'Spread', emoji: '📏', description: 'Cover the point spread' },
  { value: 'Totals (Over/Under)', label: 'Totals (Over/Under)', emoji: '🔢', description: 'Combined score over or under a line' },
  { value: 'Props', label: 'Player / Team Props', emoji: E.props, description: 'A player or team stat line' },
  { value: 'Parlay', label: 'Parlay', emoji: '🧩', description: 'Several legs that all have to win' },
  { value: 'Same Game Parlay', label: 'Same Game Parlay', emoji: '🪢', description: 'A parlay built from one game' },
  { value: 'Round Robin', label: 'Round Robin', emoji: '🔄', description: 'Every smaller parlay from a set of picks' },
  { value: 'Teaser', label: 'Teaser', emoji: '🪄', description: 'A parlay with the lines moved your way' },
  { value: 'Live Bet', label: 'Live Bet', emoji: '🔴', description: 'Placed while the game is on' },
  { value: 'Futures', label: 'Futures', emoji: '🔮', description: 'Settles at the end of a season or event' },
];

// ── Confidence tiers (optional per-bet flavour) ─────────────────────────────
const CONFIDENCE = [
  { value: 'lean', label: 'Lean', emoji: '🤏', stars: 1 },
  { value: 'standard', label: 'Standard Play', emoji: '🎯', stars: 2 },
  { value: 'strong', label: 'Strong Play', emoji: '🔥', stars: 3 },
  { value: 'lock', label: 'Lock of the Day', emoji: '🔒', stars: 4 },
];

// ── Time periods for every stats surface ────────────────────────────────────
const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
  { value: 'year', label: 'Year to Date' },
  { value: 'all', label: 'All Time' },
];

// ── Leaderboard metrics ─────────────────────────────────────────────────────
const METRICS = [
  { value: 'profit', label: 'Profit (units)' },
  { value: 'roi', label: 'ROI %' },
  { value: 'winRate', label: 'Win Rate %' },
  { value: 'volume', label: 'Volume (bets placed)' },
];

// ── Lookup helpers ──────────────────────────────────────────────────────────
const indexBy = (list) => Object.fromEntries(list.map((item) => [item.value, item]));

const SPORT_MAP = indexBy(SPORTS);
const PLATFORM_MAP = indexBy(PLATFORMS);
const BET_TYPE_MAP = indexBy(BET_TYPES);
const CONFIDENCE_MAP = indexBy(CONFIDENCE);

const sportEmoji = (value) => SPORT_MAP[value]?.emoji ?? '🎲';
const betTypeEmoji = (value) => BET_TYPE_MAP[value]?.emoji ?? '🎟️';
const statusMeta = (value) => STATUS_META[value] ?? STATUS_META[STATUS.PENDING];

/** A sportsbook's monogram. App emoji work everywhere, so no fallback is needed. */
const platformEmoji = (value) => PLATFORM_MAP[value]?.emoji ?? E.store;

// ── Limits imposed by Discord ───────────────────────────────────────────────
const LIMITS = {
  embedDescription: 4096,
  embedFieldValue: 1024,
  embedFields: 25,
  embedTotal: 6000,
  selectOptions: 25,
  components: 5,
  autocompleteChoices: 25,
};

module.exports = {
  COLORS,
  STATUS,
  STATUS_META,
  EMOJI,
  SPORTS,
  PLATFORMS,
  BET_TYPES,
  CONFIDENCE,
  PERIODS,
  METRICS,
  SPORT_MAP,
  PLATFORM_MAP,
  BET_TYPE_MAP,
  CONFIDENCE_MAP,
  LIMITS,
  sportEmoji,
  platformEmoji,
  betTypeEmoji,
  statusMeta,
};
