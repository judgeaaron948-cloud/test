'use strict';

/**
 * The bot's own emoji set.
 *
 * Every emoji is a Phosphor icon (fill weight, MIT licence), the same set the
 * website uses. A few boxed icons use the bold weight, which reads better at
 * 22px. `npm run emoji` renders them and uploads them as application
 * emoji, which work in every server and DM the bot is in without the Use
 * External Emojis permission.
 *
 * Four looks:
 *   tile      a coloured icon on a dark rounded tile, for embed text and menus
 *   glyph     a coloured icon on its own, for small marks such as stars
 *   button    a white icon on its own, for buttons of any colour
 *   monogram  a sportsbook's initials on a tile
 *
 * `unicode` lists the emoji the code is written with. src/lib/ui.js swaps them
 * for these once the set is uploaded and leaves them alone until then.
 */

/** Icon colours, matched to the website's icon palette and the logo's red. */
const PALETTE = {
  red: '#F33F54',
  gold: '#F5B942',
  green: '#3DDC84',
  loss: '#FF5A5F',
  orange: '#FF7A3D',
  ice: '#6CC4FF',
  grey: '#B5BAC1',
  dark: '#6D6F78',
  silver: '#C7CCD4',
  bronze: '#D08A56',
  white: '#FFFFFF',
};

const tile = (name, icon, color, ...unicode) => ({ kind: 'tile', name, icon, color: PALETTE[color], unicode });
const glyph = (name, icon, color, ...unicode) => ({ kind: 'glyph', name, icon, color: PALETTE[color], unicode });
const button = (name, icon, ...unicode) => ({ kind: 'button', name, icon, color: PALETTE.white, unicode });
const monogram = (name, text, color) => ({ kind: 'monogram', name, text, color, unicode: [], fallback: '🏦' });

const TILES = [
  // Results and status
  tile('win', 'check-circle', 'green', '✅', '✔'),
  tile('loss', 'x-circle', 'loss', '❌'),
  tile('cancel', 'x-circle', 'grey', '✖'),
  tile('push', 'minus-circle', 'grey', '➖'),
  tile('void', 'prohibit', 'grey', '🚫'),
  tile('pending', 'clock', 'gold', '🕗'),
  tile('todo', 'circle-dashed', 'grey', '▫'),
  tile('warn', 'warning', 'gold', '⚠'),
  tile('info', 'info', 'grey', 'ℹ'),
  tile('question', 'question', 'red', '❓'),

  // Status dots
  tile('dot_green', 'circle', 'green', '🟢', '🟩'),
  tile('dot_yellow', 'circle', 'gold', '🟡'),
  tile('dot_orange', 'circle', 'orange', '🟠'),
  tile('dot_red', 'circle', 'loss', '🔴', '🟥'),
  tile('dot_grey', 'circle', 'grey', '⚪', '⬜'),
  tile('dot_dark', 'circle', 'dark', '⚫', '⬛'),

  // Sports
  tile('basketball', 'basketball', 'red', '🏀'),
  tile('football', 'football', 'red', '🏈', '🏉'),
  tile('baseball', 'baseball', 'red', '⚾'),
  tile('hockey', 'hockey', 'red', '🏒'),
  tile('soccer', 'soccer-ball', 'red', '⚽'),
  tile('tennis', 'tennis-ball', 'red', '🎾'),
  tile('golf', 'golf', 'red', '⛳'),
  tile('mma', 'hand-fist', 'red', '🥋'),
  tile('boxing', 'boxing-glove', 'red', '🥊'),
  tile('cricket', 'cricket', 'red', '🏏'),
  tile('esports', 'game-controller', 'red', '🎮'),
  tile('motorsport', 'flag-checkered', 'red', '🏎'),
  tile('dice', 'dice-five', 'red', '🎲'),
  tile('stadium', 'court-basketball', 'red', '🏟'),

  // Bet types and confidence
  tile('moneyline', 'money-wavy', 'red', '💵'),
  { ...tile('spread', 'plus-minus', 'red', '📏'), weight: 'bold' },
  tile('totals', 'arrows-down-up', 'red', '🔢'),
  { ...tile('props', 'user-focus', 'red'), fallback: '🎭' },
  tile('parlay', 'puzzle-piece', 'red', '🧩'),
  tile('sgp', 'intersect-three', 'red', '🪢'),
  tile('roundrobin', 'arrows-clockwise', 'red', '🔄'),
  tile('teaser', 'magic-wand', 'red', '🪄'),
  tile('futures', 'calendar-star', 'red', '🔮'),
  tile('lean', 'gauge', 'grey', '🤏'),
  tile('target', 'target', 'red', '🎯'),
  tile('fire', 'fire', 'orange', '🔥'),
  tile('lock', 'lock', 'gold', '🔒'),

  // Numbers and records
  tile('trophy', 'trophy', 'gold', '🏆'),
  tile('medal_gold', 'medal', 'gold', '🥇'),
  tile('medal_silver', 'medal', 'silver', '🥈'),
  tile('medal_bronze', 'medal', 'bronze', '🥉'),
  tile('crown', 'crown', 'gold', '👑'),
  tile('ice', 'snowflake', 'ice', '🧊'),
  { ...tile('chart_up', 'chart-line-up', 'red', '📈'), weight: 'bold' },
  { ...tile('chart_down', 'chart-line-down', 'loss', '📉'), weight: 'bold' },
  tile('chart_bar', 'chart-bar', 'red', '📊'),
  tile('trend_up', 'trend-up', 'green', '🔼'),
  tile('trend_down', 'trend-down', 'loss', '🔽'),
  { ...tile('pulse', 'pulse', 'red', '🌊'), weight: 'bold' },
  tile('money', 'money', 'green', '💰'),
  tile('coins', 'coins', 'gold', '🪙'),
  tile('ticket', 'ticket', 'red', '🎟'),
  tile('calendar', 'calendar-dots', 'red', '📅'),
  tile('sparkle', 'sparkle', 'gold', '✨', '🆕'),
  tile('rocket', 'rocket-launch', 'red', '🚀'),
  tile('skull', 'skull', 'grey', '💀'),
  tile('ruler', 'ruler', 'red', '📐'),
  tile('pin', 'push-pin', 'red', '📌'),
  tile('map_pin', 'map-pin', 'red', '📍'),
  tile('link', 'link', 'grey', '🔗'),
  tile('scales', 'scales', 'grey', '⚖'),
  tile('store', 'storefront', 'grey', '🏦'),

  // People, server and support
  tile('users', 'users', 'red', '👥'),
  tile('roles', 'users-three', 'red', '🎭'),
  tile('user', 'user-circle', 'grey', '👤'),
  tile('user_joined', 'user-plus', 'green', '📥'),
  tile('user_left', 'user-minus', 'grey', '🚪'),
  tile('claim', 'user-check', 'gold', '🙋'),
  tile('wave', 'hand-waving', 'gold', '👋'),
  tile('handshake', 'handshake', 'red', '🤝'),
  tile('thumbs_down', 'thumbs-down', 'grey', '🙅'),
  tile('vip', 'diamond', 'gold', '💎'),
  tile('shield', 'shield-check', 'red', '🛡'),
  tile('gear', 'gear', 'grey', '⚙'),
  tile('wrench', 'wrench', 'grey', '🛠'),
  tile('robot', 'robot', 'red', '🤖'),
  tile('chat', 'chats-circle', 'red', '💬'),
  tile('megaphone', 'megaphone', 'red', '📢', '📣', '🗣'),
  tile('siren', 'siren', 'red', '🚨'),
  tile('bell', 'bell-ringing', 'red', '🔔'),
  tile('scroll', 'scroll', 'red', '📜'),
  tile('compass', 'compass', 'red', '🧭'),
  tile('free', 'gift', 'red', '🆓'),
  tile('support', 'lifebuoy', 'red', '🎫', '🛟'),
  tile('card', 'credit-card', 'grey', '💳'),
  tile('envelope', 'envelope-simple', 'grey', '📨', '💌'),
  tile('receipt', 'receipt', 'grey', '🧾'),
  tile('clip', 'paperclip', 'grey', '📎'),
  tile('flag', 'flag', 'red', '🚩'),
  tile('broom', 'broom', 'grey', '🧹'),
  tile('folder', 'folder', 'grey', '📁'),
  tile('tag', 'tag', 'grey', '🏷'),
  tile('trash', 'trash', 'grey', '🗑'),
  tile('edit', 'pencil-simple', 'grey', '✏'),
  tile('note', 'note-pencil', 'red', '📝'),
  tile('add', 'plus-circle', 'green', '➕'),
  tile('undo', 'arrow-counter-clockwise', 'grey', '↩'),
  tile('export', 'export', 'grey', '📤'),
  tile('clipboard', 'clipboard-text', 'grey', '📋'),
  tile('idea', 'lightbulb', 'gold', '💡'),
  tile('party', 'confetti', 'gold', '🎉'),
  tile('hammer', 'hammer', 'red', '🔨'),
  tile('recycle', 'recycle', 'green', '♻'),
  tile('boot', 'sneaker', 'red', '👢'),
  tile('timeout', 'hourglass-medium', 'gold', '⏳'),
  tile('timer', 'timer', 'grey', '⏱'),
  tile('signal', 'broadcast', 'red', '📡'),
  tile('database', 'database', 'grey', '🗄'),
  tile('cpu', 'cpu', 'grey', '🧠'),
  tile('globe', 'globe', 'grey', '🌐'),
  tile('speaker', 'speaker-high', 'red', '🔊'),
  tile('home', 'house', 'red', '🏠'),
  tile('docs', 'book-open-text', 'red', '📖'),
];

const GLYPHS = [
  glyph('star', 'star', 'gold', '⭐'),
];

const BUTTONS = [
  button('b_check', 'check-circle', '✅', '🟢'),
  button('b_push', 'minus-circle', '⚪'),
  button('b_loss', 'x-circle', '🔴'),
  button('b_cancel', 'x', '✖'),
  button('b_undo', 'arrow-counter-clockwise', '↩'),
  button('b_edit', 'note-pencil', '📝'),
  button('b_post', 'rocket-launch', '🚀'),
  button('b_trash', 'trash', '🗑'),
  button('b_tail', 'thumbs-up', '🤝'),
  button('b_fade', 'thumbs-down', '🙅'),
  button('b_first', 'caret-double-left', '⏮'),
  button('b_prev', 'caret-left', '◀'),
  button('b_next', 'caret-right', '▶'),
  button('b_last', 'caret-double-right', '⏭'),
  button('b_add', 'plus', '➕'),
  button('b_vip', 'diamond', '💎'),
  button('b_broom', 'broom', '🧹'),
  button('b_rules', 'scroll', '📜'),
  button('b_roles', 'users-three', '🎭'),
  button('b_support', 'lifebuoy', '🎫', '🛟'),
  button('b_compass', 'compass', '🧭'),
  button('b_free', 'gift', '🆓'),
  button('b_chat', 'chats-circle', '💬'),
  button('b_robot', 'robot', '🤖'),
  button('b_card', 'credit-card', '💳'),
  button('b_wrench', 'wrench', '🛠'),
  button('b_envelope', 'envelope-simple', '📨'),
  button('b_claim', 'user-check', '🙋'),
  button('b_lock', 'lock', '🔒'),
  button('b_link', 'link', '🔗'),
  button('b_home', 'house', '🏠'),
  button('b_docs', 'book-open-text', '📖'),
  // Buttons on the interactive views, set by name (e.g. setEmoji('b_trophy')).
  button('b_chart', 'chart-bar', '📊'),
  button('b_trophy', 'trophy', '🏆'),
  button('b_history', 'clock-counter-clockwise', '🕘'),
  button('b_refresh', 'arrows-clockwise', '🔄'),
  button('b_user', 'user-circle', '👤'),
  button('b_calendar', 'calendar-dots', '📅'),
  button('b_fire', 'fire', '🔥'),
  button('b_users', 'users', '👥'),
  button('b_hourglass', 'hourglass-medium', '⏳'),
  button('b_share', 'share-network', '📤'),
  button('b_swap', 'arrows-left-right', '🔁'),
  button('b_filter', 'funnel', '🔎'),
  button('b_gear', 'gear', '⚙'),
  button('b_ticket', 'ticket', '🎟'),
  button('b_target', 'target', '🎯'),
  button('b_pin', 'push-pin', '📌'),
  button('b_coins', 'coins', '🪙'),
  button('b_bell', 'bell-ringing', '🔔'),
];

/** Sportsbooks get their initials, tinted with a colour close to their own. */
const MONOGRAMS = [
  monogram('book_stake', 'S', '#4A9DFF'),
  monogram('book_fanduel', 'FD', '#1493FF'),
  monogram('book_draftkings', 'DK', '#53D337'),
  monogram('book_bet365', '365', '#FFD21F'),
  monogram('book_prizepicks', 'PP', '#A46BFF'),
  monogram('book_underdog', 'UD', '#FFC400'),
  monogram('book_betmgm', 'MGM', '#CBAA6B'),
  monogram('book_caesars', 'CZR', '#D9B45B'),
  monogram('book_espnbet', 'EB', '#FF5A36'),
  monogram('book_pinnacle', 'P', '#FF7A1A'),
  monogram('book_hardrock', 'HR', '#9B7BFF'),
  // Books and exchanges the slip links can open (src/lib/slipLinks.js).
  monogram('book_fanatics', 'FN', '#F04E5E'),
  monogram('book_thescore', 'SB', '#00B2FF'),
  monogram('book_pick6', 'P6', '#A3E635'),
  monogram('book_novig', 'NV', '#F472B6'),
  monogram('book_prophetx', 'PX', '#2DD4BF'),
  monogram('book_kalshi', 'K', '#00C97A'),
  monogram('book_polymarket', 'PM', '#4D7CFF'),
  monogram('book_underdogpm', 'UDP', '#FFB020'),
  monogram('book_betrivers', 'BR', '#5B8DEF'),
];

const ALL = [...TILES, ...GLYPHS, ...BUTTONS, ...MONOGRAMS];

module.exports = { PALETTE, TILES, GLYPHS, BUTTONS, MONOGRAMS, ALL };
