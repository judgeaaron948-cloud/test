'use strict';

/**
 * The profile view behind /mystats and /capperstats: one capper, or the whole
 * server when no capper is chosen.
 *
 * State: target (a capper's user ID, or empty for the server) and period.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('../lib/ui');
const { Betslip, Capper } = require('../models');
const { sportEmoji, betTypeEmoji } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { mention } = require('../lib/mentions');
const { getSettings } = require('../lib/settings');
const { renderProfile } = require('../lib/cards/profile');
const { safe, pickLine, periodMenu, chartRange, count, updated, avatarOf } = require('./shared');

const RECENT = 5;
const GROUPS = 4;
const WINDOWS = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']];

let view;

/** Opens the leaderboard for the same period. Required lazily: it links back here. */
function leaderboardButton(owner, period) {
  const board = require('./leaderboard');
  return new ButtonBuilder()
    .setCustomId(board.id(owner, { metric: 'profit', period, min: 5, page: 1 }))
    .setLabel('Leaderboard')
    .setEmoji('b_trophy')
    .setStyle(ButtonStyle.Secondary);
}

/** "Soccer · +17.19U · 11-3-1 · +71.6% ROI", one per sport or bet type. */
function groupLines(bets, field) {
  return stats.groupStats(bets, field)
    .filter((group) => group.stats.settled > 0)
    .slice(0, GROUPS)
    .map(({ key, stats: group }) => `${field === 'sport' ? sportEmoji(key) : betTypeEmoji(key)} **${safe(key, 24)}** · ${fmt.units(group.profit)}`
      + ` · ${fmt.record(group)} · ${fmt.signedPercent(group.roi)} ROI`);
}

function cashLine(settings, profit) {
  if (!(settings?.unitValue > 0)) return null;
  const symbol = settings.currencySymbol || '$';
  return `💰 At ${fmt.currency(settings.unitValue, symbol)} a unit, that is **${fmt.currency(profit * settings.unitValue, symbol)}**`;
}

/** Text-only headline, for hosts where the image cannot be drawn. */
function textHeadline(name, subtitle, s, series) {
  const spark = fmt.sparkline(series.slice(-30));
  return [
    `## ${safe(name, 40)}`,
    `-# ${subtitle}`,
    `### ${fmt.units(s.profit)} · ${fmt.signedPercent(s.roi)} ROI`,
    `${fmt.record(s)} · ${fmt.percent(s.winRate)} win rate · ${fmt.streakBadge(s.streaks.current)}`,
    spark ? `\`${spark}\`` : null,
  ].filter(Boolean).join('\n');
}

async function renderCapper(ctx, state) {
  const { client, guildId, owner } = ctx;
  const period = state.period ?? 'all';
  const { label: periodLabel } = stats.periodRange(period);

  const capper = await Capper.findOne({ guildId, userId: state.target });
  if (!capper) {
    const self = state.target === owner;
    return v2.notice(self
      ? `You are not a registered capper here yet, so there is nothing to show. An admin can add you with ${mention(client, 'addcapper')}.`
      : `That member is not a registered capper here. An admin can add them with ${mention(client, 'addcapper')}.`,
    { kind: 'info', title: 'No profile yet' }).toMessage();
  }

  const name = capper.displayName || capper.username;
  const [allBets, user, settings] = await Promise.all([
    Betslip.find({ guildId, capperId: state.target }, { order: 'desc' }),
    client.users.fetch(state.target).catch(() => null),
    getSettings(guildId),
  ]);
  const bets = stats.filterByPeriod(allBets, period);
  const s = stats.computeStats(bets);
  const series = stats.profitSeries(bets);
  const subtitle = `${capper.tier ? `${capper.tier} capper` : 'Capper'}  ·  ${periodLabel}`;

  const card = v2.card();
  const png = await renderProfile({ name, subtitle, avatarUrl: avatarOf(user), stats: s, series, range: chartRange(bets, period) });
  if (png) {
    card.image(png, 'profile.png', `${name}: ${fmt.units(s.profit)} profit, ${fmt.signedPercent(s.roi)} ROI, record ${fmt.record(s)}, ${periodLabel}`);
  } else {
    card.section(textHeadline(name, subtitle, s, series), { thumbnail: avatarOf(user) ?? undefined });
  }

  // A caption under the card: the same capper across the standard windows.
  if (allBets.length) {
    card.text(`-# ${WINDOWS.map(([key, label]) => `${label} ${fmt.units(stats.computeStats(stats.filterByPeriod(allBets, key)).profit)}`).join(' · ')}`);
  }

  if (!allBets.length) {
    card.text(`${safe(name)} has not posted a pick yet.${state.target === owner ? ` Post your first one with ${mention(client, 'betslip')}.` : ''}`);
  } else if (!bets.length) {
    card.text(`No picks in **${periodLabel}**. Pick another period below.`);
  }

  const sports = groupLines(bets, 'sport');
  const types = betTypeLines(bets);
  if (sports.length || types.length) {
    card.divider();
    card.block('By sport', sports);
    card.block('By bet type', types);
  }

  if (bets.length) {
    card.divider();
    card.block('Recent picks', bets.slice(0, RECENT).map((bet) => pickLine(bet)));
  }

  const notes = [];
  if (s.pending && state.target === owner) {
    notes.push(`⏳ ${count(s.pending, 'pick')} waiting on a result (${s.unitsPending}U in play). Grade them with ${mention(client, 'settle')} so they count.`);
  }
  const cash = s.settled ? cashLine(settings, s.profit) : null;
  if (cash) notes.push(cash);
  if (notes.length) card.text(notes);

  card.divider();
  card.row(periodMenu(view.id, owner, state));
  const history = require('./history');
  card.row(
    new ButtonBuilder().setCustomId(history.id(owner, { capper: state.target, period, page: 1 })).setLabel('Bet history').setEmoji('b_history').setStyle(ButtonStyle.Secondary),
    leaderboardButton(owner, period),
    new ButtonBuilder().setCustomId(view.id(owner, { target: null, period })).setLabel('Server overview').setEmoji('b_chart').setStyle(ButtonStyle.Secondary),
  );
  card.foot(count(s.settled, 'graded pick'), updated());
  return card.toMessage();
}

/** Bet types are only worth a block when there is more than one. */
function betTypeLines(bets) {
  const lines = groupLines(bets, 'betType');
  return lines.length > 1 ? lines : [];
}

async function renderServer(ctx, state) {
  const { client, guild, guildId, owner } = ctx;
  const period = state.period ?? 'all';
  const { label: periodLabel } = stats.periodRange(period);

  const [cappers, bets] = await Promise.all([
    Capper.find({ guildId }),
    Betslip.find({ guildId, ...stats.periodQuery(period) }),
  ]);
  if (!cappers.length) {
    return v2.notice(`No cappers are registered here yet. Add one with ${mention(client, 'addcapper')}.`, { title: 'Nothing to show yet' }).toMessage();
  }

  const s = stats.computeStats(bets);
  const series = stats.profitSeries(bets);
  const ranked = stats.buildLeaderboard(cappers, bets, { metric: 'profit', minBets: 1 });
  const name = guild?.name ?? 'This server';
  const subtitle = `Server  ·  ${periodLabel}`;
  const active = new Set(bets.map((bet) => bet.capperId)).size;

  const card = v2.card();
  const png = await renderProfile({
    name,
    subtitle,
    avatarUrl: guild?.iconURL?.({ extension: 'png', size: 256 }) ?? null,
    stats: s,
    series,
    range: chartRange(bets, period),
    tiles: [
      { icon: 'ticket', color: '#FF4D6D', label: 'Record', value: fmt.record(s) },
      { icon: 'target', color: '#FF4D6D', label: 'Win rate', value: s.decided ? fmt.percent(s.winRate) : '—' },
      { icon: 'users', color: '#FF4D6D', label: 'Active cappers', value: String(active) },
      { icon: 'clock', color: '#F5B942', label: 'Pending', value: String(s.pending) },
    ],
  });
  if (png) card.image(png, 'server.png', `${name}: ${fmt.units(s.profit)} profit, ${fmt.signedPercent(s.roi)} ROI, ${periodLabel}`);
  else card.section(textHeadline(name, subtitle, s, series), { thumbnail: guild?.iconURL?.({ extension: 'png', size: 256 }) ?? undefined });

  if (!bets.length) card.text(`No picks were posted in **${periodLabel}**. Pick another period below.`);

  const top = ranked.filter((row) => row.stats.settled > 0).slice(0, 3);
  const sports = groupLines(bets, 'sport');
  if (top.length || sports.length) card.divider();
  const medals = ['🥇', '🥈', '🥉'];
  card.block('Top cappers', top.map((row, i) => `${medals[i]} **${safe(row.capper.displayName || row.capper.username, 24)}** · ${fmt.units(row.stats.profit)}`
    + ` · ${fmt.record(row.stats)} · ${fmt.signedPercent(row.stats.roi)} ROI`));
  card.block('Strongest sports', sports);

  card.divider();
  card.row(periodMenu(view.id, owner, state));
  card.row(leaderboardButton(owner, period));
  const listed = ranked.slice(0, 25);
  if (listed.length) {
    card.row(new StringSelectMenuBuilder()
      .setCustomId(view.id(owner, state, '=target'))
      .setPlaceholder('Open a capper\'s profile')
      .addOptions(listed.map((row) => ({
        label: fmt.truncate(row.capper.displayName || row.capper.username, 100),
        value: row.capper.userId,
        description: `${fmt.units(row.stats.profit)} · ${fmt.record(row.stats)} · ${fmt.signedPercent(row.stats.roi)} ROI`,
        emoji: '👤',
      }))));
  }
  card.foot(`${count(s.settled, 'graded pick')} from ${count(active, 'capper')}`, updated());
  return card.toMessage();
}

view = views.define('profile', {
  keys: ['target', 'period'],
  render: (ctx, state) => (state.target ? renderCapper(ctx, state) : renderServer(ctx, state)),
});

module.exports = view;
