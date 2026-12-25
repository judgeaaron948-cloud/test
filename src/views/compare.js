'use strict';

/**
 * The head-to-head view behind /compare.
 *
 * Each metric is scored on its own and the leader of each is marked, rather
 * than crowning one capper: someone can lead on profit while trailing on ROI
 * because they stake four times as much.
 *
 * State: a, b (capper user IDs), period.
 */

const { ButtonStyle } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const { Betslip, Capper } = require('../models');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const odds = require('../lib/odds');
const stats = require('../lib/stats');
const { renderCompare } = require('../lib/cards/compare');
const profile = require('./profile');
const { safe, periodMenu, count, updated, avatarsFor } = require('./shared');

let view;

const lead = (a, b, higher = true) => (a === b ? null : (higher ? a > b : a < b) ? 'a' : 'b');
const avgOdds = (s) => (s.avgDecimalOdds > 1 ? odds.formatAmerican(odds.decimalToAmerican(s.avgDecimalOdds)) : '—');

async function render(ctx, state) {
  const { client, guildId, owner } = ctx;
  const period = state.period ?? 'all';
  const { label: periodLabel } = stats.periodRange(period);

  if (!state.a || !state.b || state.a === state.b) {
    return v2.notice('Pick two different cappers to compare.', { kind: 'warning' }).toMessage();
  }
  const [capperA, capperB] = await Promise.all([
    Capper.findOne({ guildId, userId: state.a }),
    Capper.findOne({ guildId, userId: state.b }),
  ]);
  const missing = [capperA ? null : state.a, capperB ? null : state.b].filter(Boolean);
  if (missing.length) {
    return v2.notice(`${missing.map((id) => `<@${id}>`).join(' and ')} ${missing.length > 1 ? 'are not registered cappers' : 'is not a registered capper'} here.`, { kind: 'error' }).toMessage();
  }

  const [betsA, betsB, faces] = await Promise.all([
    Betslip.find({ guildId, capperId: state.a, ...stats.periodQuery(period) }),
    Betslip.find({ guildId, capperId: state.b, ...stats.periodQuery(period) }),
    avatarsFor(client, [state.a, state.b], 256),
  ]);
  const sa = stats.computeStats(betsA);
  const sb = stats.computeStats(betsB);
  const nameA = capperA.displayName || capperA.username;
  const nameB = capperB.displayName || capperB.username;

  const rows = [
    { label: 'Profit', a: sa.profit, b: sb.profit, aText: fmt.units(sa.profit), bText: fmt.units(sb.profit), lead: lead(sa.profit, sb.profit) },
    { label: 'ROI', a: sa.roi, b: sb.roi, aText: fmt.signedPercent(sa.roi), bText: fmt.signedPercent(sb.roi), lead: lead(sa.roi, sb.roi) },
    { label: 'Win rate', a: sa.winRate, b: sb.winRate, aText: fmt.percent(sa.winRate), bText: fmt.percent(sb.winRate), lead: lead(sa.winRate, sb.winRate) },
    { label: 'Graded picks', a: sa.settled, b: sb.settled, aText: String(sa.settled), bText: String(sb.settled), lead: lead(sa.settled, sb.settled) },
    { label: 'Best win run', a: sa.streaks.longestWin, b: sb.streaks.longestWin, aText: `W${sa.streaks.longestWin}`, bText: `W${sb.streaks.longestWin}`, lead: lead(sa.streaks.longestWin, sb.streaks.longestWin) },
    // Average price is a style, not a score, so it never gets a leader.
    { label: 'Avg odds', a: sa.avgDecimalOdds, b: sb.avgDecimalOdds, aText: avgOdds(sa), bText: avgOdds(sb), lead: null },
  ];
  const leadsA = rows.filter((row) => row.lead === 'a').length;
  const leadsB = rows.filter((row) => row.lead === 'b').length;
  const scored = rows.filter((row) => row.label !== 'Avg odds').length;

  const card = v2.card();
  const png = await renderCompare({
    a: { name: nameA, avatarUrl: faces.get(state.a), record: fmt.record(sa) },
    b: { name: nameB, avatarUrl: faces.get(state.b), record: fmt.record(sb) },
    subtitle: periodLabel,
    rows,
  });
  if (png) {
    card.image(png, 'compare.png', `${nameA} against ${nameB}, ${periodLabel}: profit ${fmt.units(sa.profit)} to ${fmt.units(sb.profit)}`);
  } else {
    card.head(`${safe(nameA, 24)} vs ${safe(nameB, 24)}`, { icon: '🎯', meta: periodLabel });
    card.text(rows.map((row) => `**${row.label}** · ${row.aText}${row.lead === 'a' ? ' 🏆' : ''} vs ${row.bText}${row.lead === 'b' ? ' 🏆' : ''}`));
  }

  const lines = [`**${safe(nameA, 24)}** leads ${leadsA} of ${scored} · **${safe(nameB, 24)}** leads ${leadsB} of ${scored}`];
  const thin = [sa.settled < 20 ? nameA : null, sb.settled < 20 ? nameB : null].filter(Boolean);
  if (thin.length) lines.push(`-# ⚠️ ${thin.map((name) => safe(name, 24)).join(' and ')} ${thin.length > 1 ? 'have' : 'has'} under 20 graded picks here, so these rates will swing on the next few results.`);
  if (!sa.settled && !sb.settled) lines.push(`Neither has a graded pick in **${periodLabel}**. Try a longer period.`);
  card.text(lines);

  card.divider();
  card.row(periodMenu(view.id, owner, state));
  card.row(
    new ButtonBuilder().setCustomId(view.id(owner, { a: state.b, b: state.a, period })).setLabel('Swap sides').setEmoji('b_swap').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(profile.id(owner, { target: state.a, period })).setLabel(fmt.truncate(nameA, 30)).setEmoji('b_user').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(profile.id(owner, { target: state.b, period })).setLabel(fmt.truncate(nameB, 30)).setEmoji('b_user').setStyle(ButtonStyle.Secondary),
  );
  card.foot(`${count(sa.settled + sb.settled, 'graded pick')} compared`, updated());
  return card.toMessage();
}

view = views.define('vs', { keys: ['a', 'b', 'period'], render });
module.exports = view;
