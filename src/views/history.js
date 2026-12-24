'use strict';

/**
 * The bet history behind /history: every pick for a capper or the server,
 * newest first, with result and period menus and pages.
 *
 * State: capper (user ID or empty), status, sport, period, page.
 */

const { Betslip, Capper } = require('../models');
const { STATUS, SPORTS, statusMeta } = require('../config/constants');
const { StringSelectMenuBuilder } = require('../lib/ui');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { safe, accentFor, pickLine, periodMenu, pager, count, updated } = require('./shared');

const PER_PAGE = 10;
const STATUSES = [
  { value: 'any', label: 'Every result', emoji: '📋' },
  { value: STATUS.PENDING, label: 'Pending', emoji: '🕗' },
  { value: STATUS.WIN, label: 'Wins', emoji: '✅' },
  { value: STATUS.LOSS, label: 'Losses', emoji: '❌' },
  { value: STATUS.PUSH, label: 'Pushes', emoji: '➖' },
];

let view;

async function render(ctx, state) {
  const { guildId, guild, owner } = ctx;
  const period = state.period ?? '30d';
  const status = STATUSES.some((item) => item.value === state.status) && state.status !== 'any' ? state.status : null;
  const { label: periodLabel } = stats.periodRange(period);

  const query = { guildId, ...stats.periodQuery(period) };
  if (state.capper) query.capperId = state.capper;
  if (status) query.status = status;
  if (state.sport) query.sport = state.sport;

  const [bets, capper] = await Promise.all([
    Betslip.find(query, { order: 'desc', limit: 500 }),
    state.capper ? Capper.findOne({ guildId, userId: state.capper }) : null,
  ]);
  const who = state.capper ? (capper?.displayName || capper?.username || 'This capper') : (guild?.name ?? 'This server');
  const filters = [status ? statusMeta(status).label : null, state.sport].filter(Boolean);
  const s = stats.computeStats(bets);

  const card = v2.card(accentFor(s.profit));
  card.text('## 📅 Bet history', `-# ${safe(who, 40)} · ${periodLabel}${filters.length ? ` · ${filters.join(' · ')}` : ''}`);

  if (!bets.length) {
    card.text(`No picks match in **${periodLabel}**. Widen the period or change the result filter.`);
  } else {
    const pageCount = Math.ceil(bets.length / PER_PAGE);
    const page = Math.min(Math.max(1, Number(state.page) || 1), pageCount);
    card.text(`${fmt.trendArrow(s.profit)} **${fmt.units(s.profit)}** · ${fmt.record(s)} · ${fmt.signedPercent(s.roi)} ROI · ${count(bets.length, 'pick')}${bets.length >= 500 ? ' (newest 500)' : ''}`);
    card.divider();
    card.text(bets.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((bet) => `${pickLine(bet, { showCapper: !state.capper })} · <t:${Math.floor(new Date(bet.createdAt).getTime() / 1000)}:R>`));
    card.divider();
    card.row(new StringSelectMenuBuilder()
      .setCustomId(view.id(owner, { ...state, page: 1 }, '=status'))
      .setPlaceholder('Filter by result')
      .addOptions(STATUSES.map((item) => ({ ...item, default: item.value === (status ?? 'any') }))));
    card.row(periodMenu(view.id, owner, { ...state, page: 1 }));
    if (pageCount > 1) card.row(pager(view.id, owner, { ...state, page }, pageCount));
    card.text(`-# ${updated()}`);
    return card.toMessage();
  }

  card.divider();
  card.row(new StringSelectMenuBuilder()
    .setCustomId(view.id(owner, { ...state, page: 1 }, '=status'))
    .setPlaceholder('Filter by result')
    .addOptions(STATUSES.map((item) => ({ ...item, default: item.value === (status ?? 'any') }))));
  card.row(periodMenu(view.id, owner, { ...state, page: 1 }));
  return card.toMessage();
}

view = views.define('history', {
  keys: ['capper', 'status', 'sport', 'period', 'page'],
  render,
  actions: { noop: (i) => i.deferUpdate(), page: (i) => i.deferUpdate(), end: (i) => i.deferUpdate() },
});

module.exports = view;
module.exports.SPORT_CHOICES = SPORTS.slice(0, 25);
