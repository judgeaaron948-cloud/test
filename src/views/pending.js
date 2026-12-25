'use strict';

/**
 * Picks still waiting on a result, oldest first, behind /pending.
 *
 * Pending slips sit outside every statistic, so the old ones are flagged:
 * green under 6 hours, yellow under 24, orange under 72, red after that.
 *
 * State: capper (user ID or empty), stale ('1' for over 24 hours only), page.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const { Betslip } = require('../models');
const { STATUS } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const odds = require('../lib/odds');
const { mention } = require('../lib/mentions');
const { getSettings } = require('../lib/settings');
const { safe, jumpUrl, stakeLine, pager, count, updated } = require('./shared');

const PER_PAGE = 10;
const STALE_HOURS = 24;

let view;

function ageDot(createdAt) {
  const hours = (Date.now() - new Date(createdAt).getTime()) / 3_600_000;
  if (hours >= STALE_HOURS * 3) return '🔴';
  if (hours >= STALE_HOURS) return '🟠';
  if (hours >= 6) return '🟡';
  return '🟢';
}

async function render(ctx, state) {
  const { client, guildId, owner } = ctx;
  const staleOnly = state.stale === '1';
  const query = { guildId, status: STATUS.PENDING };
  if (state.capper) query.capperId = state.capper;
  if (staleOnly) query.createdTo = new Date(Date.now() - STALE_HOURS * 3_600_000);

  const [bets, settings] = await Promise.all([Betslip.find(query, { order: 'asc', limit: 200 }), getSettings(guildId)]);
  const toggle = new ButtonBuilder()
    .setCustomId(view.id(owner, { ...state, stale: staleOnly ? null : '1', page: 1 }))
    .setLabel(staleOnly ? 'Show every pending pick' : `Only over ${STALE_HOURS}h`)
    .setEmoji('b_hourglass')
    .setStyle(ButtonStyle.Secondary);
  // Refresh is the current state itself: no other control on the view uses it.
  const refresh = new ButtonBuilder().setCustomId(view.id(owner, { ...state, page: Number(state.page) || 1 })).setLabel('Refresh').setEmoji('b_refresh').setStyle(ButtonStyle.Secondary);

  const card = v2.card();
  card.head('Pending picks', { icon: '🕗', meta: [state.capper ? `<@${state.capper}>` : null, staleOnly ? `over ${STALE_HOURS}h only` : null, 'oldest first'] });

  if (!bets.length) {
    card.text(staleOnly
      ? `✅ Nothing has been waiting more than ${STALE_HOURS} hours.`
      : `✅ ${state.capper ? 'Every one of their picks is graded.' : 'Every pick in this server is graded. Nothing is outstanding.'}`);
    card.divider();
    card.row(toggle, refresh);
    return card.toMessage();
  }

  const atRisk = bets.reduce((sum, bet) => sum + (Number(bet.units) || 0), 0);
  const back = bets.reduce((sum, bet) => sum + odds.totalReturn(bet.units, bet.decimalOdds || odds.americanToDecimal(bet.americanOdds)), 0);
  const stale = bets.filter((bet) => Date.now() - new Date(bet.createdAt).getTime() >= STALE_HOURS * 3_600_000).length;
  const cash = settings?.unitValue > 0 ? ` (${fmt.currency(atRisk * settings.unitValue, settings.currencySymbol || '$')})` : '';

  card.text(
    `**${count(bets.length, 'pick')}** open${stale ? ` · ⚠️ **${stale}** over ${STALE_HOURS}h` : ''}`,
    `${atRisk.toFixed(2)}U in play${cash} · ${back.toFixed(2)}U back if every one lands`,
  );
  card.divider();

  const pageCount = Math.ceil(bets.length / PER_PAGE);
  const page = Math.min(Math.max(1, Number(state.page) || 1), pageCount);
  card.text(bets.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((bet) => {
    const url = jumpUrl(bet);
    const title = safe(bet.title, 40);
    return `${ageDot(bet.createdAt)} ${url ? `[${title}](${url})` : `**${title}**`} · <@${bet.capperId}> · ${stakeLine(bet)} · <t:${Math.floor(new Date(bet.createdAt).getTime() / 1000)}:R>`;
  }));
  card.divider();
  card.row(toggle, refresh);
  if (pageCount > 1) card.row(pager(view.id, owner, { ...state, page }, pageCount));
  card.text('-# Dot colour is age: green under 6h, yellow under 24h, orange under 3 days, red after.',
    `-# Grade with the buttons on each pick, or several at once with ${mention(client, 'settle')} · ${updated()}`);
  return card.toMessage();
}

view = views.define('pending', {
  keys: ['capper', 'stale', 'page'],
  render,
  actions: { noop: (i) => i.deferUpdate(), page: (i) => i.deferUpdate(), end: (i) => i.deferUpdate() },
});

module.exports = view;
