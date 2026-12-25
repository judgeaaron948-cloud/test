'use strict';

/**
 * Pieces several views share: the period menu, pick lines, and safe text.
 */

const moment = require('moment');
const { StringSelectMenuBuilder } = require('../lib/ui');
const { PERIODS, STATUS, COLORS, statusMeta } = require('../config/constants');
const fmt = require('../lib/format');
const odds = require('../lib/odds');
const stats = require('../lib/stats');

/** User text for markdown: escaped, and no brackets to break a link. */
const safe = (value, max = 60) => fmt.clean(fmt.truncate(String(value ?? '').replace(/[[\]]/g, ''), max));

/** Colour for a result: green up, red down, none when flat. */
const accentFor = (value) => (value > 0 ? COLORS.win : value < 0 ? COLORS.loss : null);

const jumpUrl = (bet) => (bet.channelId && bet.messageId && !String(bet.messageId).startsWith('pending-')
  ? `https://discord.com/channels/${bet.guildId}/${bet.channelId}/${bet.messageId}`
  : null);

const netOf = (bet) => bet.netUnits ?? odds.netUnits(bet.status, bet.units, bet.decimalOdds || odds.americanToDecimal(bet.americanOdds));

/** "2U at -110": a pick's stake and price. */
const stakeLine = (bet) => `${bet.units}U at ${odds.formatAmerican(bet.americanOdds)}`;

/**
 * One pick: its result tile, the title as a link, then the result in bold
 * once graded, or the stake and price while it is pending.
 */
function pickLine(bet, { showCapper = false } = {}) {
  const url = jumpUrl(bet);
  const title = safe(bet.title, 46);
  const result = bet.status === STATUS.PENDING ? stakeLine(bet) : `**${fmt.units(netOf(bet))}**`;
  const who = showCapper && bet.capperName ? ` · ${safe(bet.capperName, 20)}` : '';
  return `${statusMeta(bet.status).emoji} ${url ? `[${title}](${url})` : `**${title}**`} · ${result}${who}`;
}

/** The period menu; its choice sets `key` in the view's state. */
function periodMenu(viewId, owner, state, key = 'period') {
  const current = state[key] ?? 'all';
  return new StringSelectMenuBuilder()
    .setCustomId(viewId(owner, state, `=${key}`))
    .setPlaceholder('Change the period')
    .addOptions(PERIODS.map(({ value, label }) => ({ label, value, default: value === current, emoji: '📅' })));
}

/** "Oct 2" for the oldest settled pick, and "Today" or the period's end. */
function chartRange(bets, period) {
  const settled = bets.filter((bet) => stats.SETTLED.has(bet.status));
  const first = settled.reduce((min, bet) => Math.min(min, new Date(bet.gradedAt || bet.createdAt).getTime()), Infinity);
  const { end } = stats.periodRange(period);
  const ended = end && end.isBefore(moment().startOf('day'));
  return {
    from: Number.isFinite(first) ? moment(first).format('MMM D') : null,
    to: ended ? end.format('MMM D') : 'Today',
  };
}

/**
 * Previous / page / next buttons. `state.page` is 1-based; the middle button
 * only shows where you are.
 */
function pager(viewId, owner, state, pageCount) {
  const page = Math.min(Math.max(1, Number(state.page) || 1), pageCount);
  const { ButtonBuilder } = require('../lib/ui');
  const { ButtonStyle } = require('discord.js');
  return [
    new ButtonBuilder().setCustomId(viewId(owner, { ...state, page: page - 1 || 1 }, page <= 1 ? '!noop' : null))
      .setEmoji('b_prev').setStyle(ButtonStyle.Secondary).setDisabled(page <= 1),
    new ButtonBuilder().setCustomId(viewId(owner, { ...state, page }, '!page')).setLabel(`Page ${page} of ${pageCount}`)
      .setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(viewId(owner, { ...state, page: Math.min(pageCount, page + 1) }, page >= pageCount ? '!end' : null))
      .setEmoji('b_next').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount),
  ];
}

/** "3 picks", "1 pick". */
const count = (n, word, many) => `${n} ${fmt.plural(n, word, many)}`;

/** "updated 2 minutes ago", as a Discord timestamp that stays current for every viewer. */
const updated = () => `updated <t:${Math.floor(Date.now() / 1000)}:R>`;

const avatarOf = (user, size = 256) => user?.displayAvatarURL?.({ extension: 'png', size }) ?? null;

/** Avatars for many members at once, from discord.js' cache when it has them. */
async function avatarsFor(client, ids, size = 128) {
  const found = await Promise.all(ids.map((id) => (client.users.cache?.get(id)
    ? Promise.resolve(client.users.cache.get(id))
    : client.users.fetch(id).catch(() => null))));
  return new Map(ids.map((id, i) => [id, avatarOf(found[i], size)]));
}

module.exports = {
  safe, accentFor, jumpUrl, netOf, stakeLine, pickLine, periodMenu, chartRange, pager, count, updated, avatarOf, avatarsFor,
};
