'use strict';

/**
 * The leaderboard view behind /leaderboard: an image of the ranked table,
 * with menus for the metric and period, pages, and a menu that opens any
 * listed capper's profile.
 *
 * State: metric, period, min (minimum graded picks to qualify), page.
 *
 * The minimum sample size keeps a lucky 1-0 capper below someone who is
 * 60-40 over hundreds of picks.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('../lib/ui');
const { Betslip, Capper } = require('../models');
const { METRICS } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { mention } = require('../lib/mentions');
const { renderLeaderboard } = require('../lib/cards/leaderboard');
const { C } = require('../lib/cards/canvas');
const profile = require('./profile');
const { safe, periodMenu, pager, count, updated, avatarsFor } = require('./shared');

const PER_PAGE = 10;
const METRIC_EMOJI = { profit: '💰', roi: '📈', winRate: '🎯', volume: '🎟️' };
const METRIC_NAME = { profit: 'Profit', roi: 'ROI', winRate: 'Win rate', volume: 'Volume' };

let view;

function headline(metric, s) {
  switch (metric) {
    case 'roi': return { text: fmt.signedPercent(s.roi), value: s.roi, color: s.roi > 0 ? C.green : s.roi < 0 ? C.loss : C.text };
    case 'winRate': return { text: fmt.percent(s.winRate), value: s.winRate, color: C.text };
    case 'volume': return { text: count(s.settled, 'pick'), value: s.settled, color: C.text };
    default: return { text: fmt.units(s.profit), value: s.profit, color: s.profit > 0 ? C.green : s.profit < 0 ? C.loss : C.text };
  }
}

function detail(metric, s) {
  const parts = [fmt.record(s), `${fmt.percent(s.winRate)} WR`];
  parts.push(metric === 'profit' ? `${fmt.signedPercent(s.roi)} ROI` : fmt.units(s.profit));
  return parts.join('  ·  ');
}

const medal = (rank) => ['🥇', '🥈', '🥉'][rank - 1] ?? `\`#${rank}\``;

async function render(ctx, state) {
  const { client, guildId, owner } = ctx;
  const metric = METRIC_NAME[state.metric] ? state.metric : 'profit';
  const period = state.period ?? 'all';
  const minBets = Math.max(1, Number(state.min) || 5);
  const { label: periodLabel } = stats.periodRange(period);

  const [cappers, bets] = await Promise.all([
    Capper.find({ guildId, active: true }),
    Betslip.find({ guildId, ...stats.periodQuery(period) }),
  ]);
  if (!cappers.length) {
    return v2.notice(`No cappers are registered yet. An admin can add one with ${mention(client, 'addcapper')}.`, { title: 'No leaderboard yet' }).toMessage();
  }

  const ranked = stats.buildLeaderboard(cappers, bets, { metric, minBets });
  const base = { metric, period, min: minBets, page: 1 };
  const subtitle = `${METRIC_NAME[metric]}  ·  ${periodLabel}  ·  min ${minBets} graded`;

  const card = v2.card();
  if (!ranked.length) {
    const loose = stats.buildLeaderboard(cappers, bets, { metric, minBets: 1 })[0];
    card.head('Leaderboard', { icon: '🏆', meta: subtitle.split('  ·  ') });
    card.text(
      `Nobody has **${minBets}** graded ${fmt.plural(minBets, 'pick')} in **${periodLabel}** yet.`,
      loose ? `Closest is **${safe(loose.capper.displayName || loose.capper.username, 32)}** with ${count(loose.stats.settled, 'graded pick')}.` : null,
    );
    card.divider();
    card.row(periodMenu(view.id, owner, base));
    if (minBets > 1 && loose) {
      card.row(new ButtonBuilder().setCustomId(view.id(owner, { ...base, min: 1 })).setLabel('Show everyone').setEmoji('b_users').setStyle(ButtonStyle.Primary));
    }
    return card.toMessage();
  }

  const pageCount = Math.ceil(ranked.length / PER_PAGE);
  const page = Math.min(Math.max(1, Number(state.page) || 1), pageCount);
  const rows = ranked.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((row, i) => ({ ...row, rank: (page - 1) * PER_PAGE + i + 1 }));
  const faces = await avatarsFor(client, rows.map((row) => row.capper.userId));

  const png = await renderLeaderboard({
    title: 'Leaderboard',
    subtitle,
    rows: rows.map((row) => {
      const value = headline(metric, row.stats);
      return {
        rank: row.rank,
        name: row.capper.displayName || row.capper.username,
        avatarUrl: faces.get(row.capper.userId),
        value: value.value,
        valueText: value.text,
        valueColor: value.color,
        detail: detail(metric, row.stats),
        streak: row.stats.streaks.current,
      };
    }),
  });

  const lines = rows.map((row) => `${medal(row.rank)} **${safe(row.capper.displayName || row.capper.username, 28)}** · `
    + `${headline(metric, row.stats).text} · ${detail(metric, row.stats).replace(/ {2}/g, ' ')}`);
  if (png) {
    card.image(png, 'leaderboard.png', `Leaderboard by ${METRIC_NAME[metric]}, ${periodLabel}: ${lines.slice(0, 3).map((line) => line.replace(/[*`]/g, '')).join('; ')}`);
  } else {
    card.head('Leaderboard', { icon: '🏆', meta: subtitle.split('  ·  ') });
    card.text(lines);
  }

  // Where the viewer stands, if they are on the board.
  const mine = ranked.findIndex((row) => row.capper.userId === owner);
  if (mine >= 0) {
    card.text(`-# You are **#${mine + 1}** of ${ranked.length} with ${headline(metric, ranked[mine].stats).text}`);
  }

  card.divider();
  card.row(new StringSelectMenuBuilder()
    .setCustomId(view.id(owner, base, '=metric'))
    .setPlaceholder('Rank by')
    .addOptions(METRICS.map(({ value, label }) => ({ label: `Rank by ${label}`, value, emoji: METRIC_EMOJI[value], default: value === metric }))));
  card.row(periodMenu(view.id, owner, base));
  card.row(new StringSelectMenuBuilder()
    .setCustomId(profile.id(owner, { target: null, period }, '=target'))
    .setPlaceholder('Open a capper\'s profile')
    .addOptions(rows.map((row) => ({
      label: fmt.truncate(`#${row.rank} ${row.capper.displayName || row.capper.username}`, 100),
      value: row.capper.userId,
      description: fmt.truncate(`${headline(metric, row.stats).text} · ${detail(metric, row.stats).replace(/ {2}/g, ' ')}`, 100),
      emoji: '👤',
    }))));
  if (pageCount > 1) card.row(pager(view.id, owner, { ...base, page }, pageCount));
  card.foot(`${count(ranked.length, 'capper')} with ${minBets}+ graded ${fmt.plural(minBets, 'pick')}`, updated());
  return card.toMessage();
}

view = views.define('board', {
  keys: ['metric', 'period', 'min', 'page'],
  render,
  actions: {
    noop: (interaction) => interaction.deferUpdate(),
    page: (interaction) => interaction.deferUpdate(),
    end: (interaction) => interaction.deferUpdate(),
  },
});

module.exports = view;
