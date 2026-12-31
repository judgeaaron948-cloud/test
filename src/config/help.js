'use strict';

/**
 * The /help catalogue: every command and button, grouped into sections.
 *
 * Written by hand rather than generated from the command descriptions: a
 * one-line slash command description cannot explain when to reach for
 * `/settle` over the buttons, and that is the part people need. The website
 * docs are generated from this too (src/scripts/build-docs.js).
 */

const CATEGORIES = [
  {
    key: 'picks',
    name: 'Posting Picks',
    emoji: '🎟️',
    description: 'Create picks and settle them once the game finishes.',
    commands: [
      {
        name: 'betslip',
        emoji: '🎟️',
        description: 'The pick builder. Choose book, sport, and bet type, then enter the line, and a live preview shows the card before it posts. Odds accept American (`-110`) or decimal (`1.91`) and are validated before anything is saved.',
        usage: '/betslip [image] [channel]',
        permission: 'Registered cappers',
      },
      {
        name: 'parlay',
        emoji: '🧩',
        description: 'Multi-leg picks. Add legs one at a time and the combined price is calculated from them, '
          + 'so a slip can never show a price its legs do not support.',
        usage: '/parlay [image] [channel]',
        permission: 'Registered cappers',
      },
      {
        name: 'editbet',
        emoji: '📝',
        description: 'Fix a typo in a pending pick without reposting it, keeping the message link and any tails. '
          + 'Graded picks are locked, since their numbers are already in someone\'s record.',
        usage: '/editbet [bet]',
        permission: 'Pick owner or admin',
      },
      {
        name: 'deletebet',
        emoji: '🗑️',
        description: 'Remove a pick posted by mistake, after a confirmation. Deleting a graded pick is admin-only '
          + 'because it changes the capper\'s profit and ROI.',
        usage: '/deletebet [bet] [keep-message]',
        permission: 'Pick owner or admin',
      },
    ],
  },
  {
    key: 'grading',
    name: 'Grading Results',
    emoji: '✅',
    description: 'Until a pick is graded it sits outside every statistic, so settling matters more than it looks.',
    commands: [
      {
        name: 'Win / Push / Loss buttons',
        emoji: '🟢',
        description: 'Sit under every posted pick. The capper who posted it or an admin can grade. '
          + 'Each button carries that slip\'s ID, so a click can only settle the pick it belongs to.',
        permission: 'Pick owner or admin',
      },
      {
        name: 'Undo Grade button',
        emoji: '↩️',
        description: 'Appears under a settled pick. Reverses the result and recomputes the capper\'s totals '
          + 'from their full history, so nothing is left half-counted.',
        permission: 'Admin',
      },
      {
        name: 'settle',
        emoji: '⚖️',
        description: 'Grade several picks at once. Select everything that shared an outcome, press that result, '
          + 'and each posted card is repainted. Faster than hunting buttons in the channel.',
        usage: '/settle [capper]',
        permission: 'Pick owner or admin',
      },
      {
        name: 'pending',
        emoji: '🕗',
        description: 'Every pick still waiting on a result, oldest first and colour-coded by age, with how many units are in play. One button shows only the ones over 24 hours old.',
        usage: '/pending [capper] [stale-only]',
      },
      {
        name: 'Tail / Fade buttons',
        emoji: '🤝',
        description: 'Members signal whether they are following a pick. Counts show on the card.',
      },
    ],
  },
  {
    key: 'stats',
    name: 'Stats & Tracking',
    emoji: '📈',
    description: 'Every number is recomputed from the full bet history, so results always reconcile with the picks posted.',
    commands: [
      {
        name: 'mystats',
        emoji: '👤',
        description: 'Your own profile card, private by default: profit, record, win rate, streak, average odds and your profit curve. Switch the period from the menu, and see how many of your picks are still ungraded.',
        usage: '/mystats [period] [share]',
      },
      {
        name: 'capperstats',
        emoji: '📊',
        description: 'A capper\'s profile card: profit, ROI, win rate, streak, average odds and the profit curve, with breakdowns by sport and bet type and their recent picks. Change the period from the menu. Omit the capper for the whole server, then open anyone\'s profile from the list.',
        usage: '/capperstats [capper] [period] [private]',
      },
      {
        name: 'leaderboard',
        emoji: '🏆',
        description: 'The ranked table as an image. Change what it ranks by and the period from the menus, page through, and open any capper\'s profile. A minimum sample size keeps one lucky 1-0 capper below someone 60-40 over hundreds of picks.',
        usage: '/leaderboard [metric] [period] [min-bets]',
      },
      {
        name: 'compare',
        emoji: '🎯',
        description: 'Two cappers head to head as an image, with the leader of each metric marked. Each metric is scored separately, because someone can lead on profit while trailing on ROI by staking four times as much.',
        usage: '/compare capper-a capper-b [period]',
      },
      {
        name: 'streaks',
        emoji: '🔥',
        description: 'The form guide: who is running hot, who is running cold, and each capper\'s last five results.',
        usage: '/streaks [period]',
      },
      {
        name: 'history',
        emoji: '📅',
        description: 'Every posted pick, newest first, with jump links. Filter by result and period from the menus and page through.',
        usage: '/history [capper] [status] [sport] [period]',
      },
      {
        name: 'recap',
        emoji: '📌',
        description: 'A shareable image card: the period\'s result, the last 14 days, the top three cappers and the bet of the period. Admins can post it to the results channel with one button.',
        usage: '/recap [period] [post]',
      },
      {
        name: 'cappers',
        emoji: '👥',
        description: 'The roster, best first, with each capper\'s record, profit and ROI. Open anyone\'s profile from the menu.',
        usage: '/cappers [include-inactive]',
      },
      {
        name: 'export',
        emoji: '📤',
        description: 'Bet history as a CSV, including a running profit column so the curve plots directly. '
          + 'You can export your own; admins can export anyone.',
        usage: '/export [capper] [period] [share]',
      },
    ],
  },
  {
    key: 'tools',
    name: 'Betting Tools',
    emoji: '📐',
    description: 'The same maths the tracker runs on, exposed so anyone can check it.',
    commands: [
      {
        name: 'odds convert',
        emoji: '📈',
        description: 'Convert a price between American, decimal, and fractional, see what it pays and what win rate it needs to break even, and switch the stake with one tap.',
        usage: '/odds convert price [units]',
      },
      {
        name: 'odds parlay',
        emoji: '🧩',
        description: 'Combine legs into one price, and compare the true hit rate against what the book prices in.',
        usage: '/odds parlay legs [units]',
      },
      {
        name: 'odds novig',
        emoji: '📐',
        description: 'Strip the book\'s margin from a two-way market to find the fair price. '
          + 'Beating that fair price is where an edge actually comes from.',
        usage: '/odds novig side-a side-b',
      },
      {
        name: 'Slip links',
        emoji: '🔗',
        kind: 'mention',
        description: 'Reply to any pick, typed or a slip screenshot, with `@BetBuddies` and a book, like `@BetBuddies draftkings`, '
          + 'and the bot replies with the slip as a ticket: every book that has it with its line and price, the best price '
          + 'stamped, and a button that opens each book with the bet already in your slip. Leave the book out to compare them all. '
          + 'Check the legs and the price before you place it.',
      },
    ],
  },
  {
    key: 'admin',
    name: 'Server Management',
    emoji: '⚙️',
    description: 'Setup and roster control. These need Manage Server.',
    commands: [
      {
        name: 'config',
        emoji: '⚙️',
        description: 'Every setting on one card: pick the plays and results channels and the ping and capper roles from menus, switch tailing, screenshots and threads on or off, set reminders and the unit value. Open it with `/config view`.',
        usage: '/config view | plays-channel | results-channel | ping-role | capper-role | unit-value | reminders | toggles',
        permission: 'Manage Server',
      },
      {
        name: 'config reminders',
        emoji: '🕗',
        description: 'Nudge cappers about picks they have not graded. Worth turning on: a forgotten pick quietly '
          + 'holds units out of ROI and leaves the record understated.',
        usage: '/config reminders after-hours [where]',
        permission: 'Manage Server',
      },
      {
        name: 'addcapper',
        emoji: '➕',
        description: 'Register a member as a capper. Re-adding someone restores their old record intact.',
        usage: '/addcapper user [display-name] [tier]',
        permission: 'Manage Server',
      },
      {
        name: 'removecapper',
        emoji: '➖',
        description: 'Deactivate a capper, keeping their history so past stats stay accurate. '
          + '`purge:true` deletes everything, after a confirmation.',
        usage: '/removecapper user [purge]',
        permission: 'Manage Server',
      },
      {
        name: 'ping',
        emoji: '📡',
        description: 'Latency, uptime, and database health, with a Refresh button.',
        usage: '/ping',
      },
      {
        name: 'help',
        emoji: '❓',
        description: 'This guide. Pass a section or a command to jump straight to it.',
        usage: '/help [category] [command]',
      },
      {
        name: 'server',
        emoji: '🛠️',
        description: 'The admin dashboard: `status` checks the whole setup, `stats` and `tickets` show the numbers, '
          + '`publish` posts or refreshes the panels, `announce` posts a branded announcement, `edit-panel` changes '
          + 'panel text, and `set-channel` / `set-role` point features at channels and roles.',
        usage: '/server status | stats | tickets | publish | announce | edit-panel | set-channel | set-role',
        permission: 'Manage Server',
      },
      {
        name: 'ticket',
        emoji: '🎫',
        description: 'Inside a support ticket: `add` or `remove` a member (staff), or `close` it with a reason. '
          + 'Closing saves a transcript for staff and sends the member a copy.',
        usage: '/ticket add | remove | close',
        permission: 'Ticket owner or staff',
      },
      {
        name: 'setupplayschannel',
        emoji: '📎',
        description: 'Legacy alias for `/config plays-channel`, kept so existing servers keep working. '
          + 'Prefer `/config`, which covers every setting.',
        usage: '/setupplayschannel channel',
        permission: 'Manage Server',
      },
    ],
  },
];

module.exports = { CATEGORIES };
