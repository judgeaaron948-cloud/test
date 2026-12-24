'use strict';

/**
 * The recap view behind /recap: the period as an image card, a period menu,
 * and for admins a button that posts the recap to the results channel.
 *
 * State: period.
 */

const moment = require('moment');
const { ButtonStyle, MessageFlags } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const { Betslip, Capper } = require('../models');
const { STATUS, SPORT_MAP } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const stats = require('../lib/stats');
const { mention } = require('../lib/mentions');
const { getSettings } = require('../lib/settings');
const { isAdmin, missingChannelPermissions } = require('../lib/permissions');
const { renderRecap } = require('../lib/cards/recap');
const { safe, accentFor, netOf, jumpUrl, pickLine, periodMenu, count, updated, avatarsFor } = require('./shared');
const logger = require('../lib/logger').child('recap');

let view;

const TITLES = { today: 'Today', yesterday: 'Yesterday', '7d': 'Weekly', '30d': 'Monthly', week: 'This week', month: 'This month', year: 'Year', all: 'All-time' };
// What one period is called in "Green day" and "Bet of the week".
const UNITS = { today: 'day', yesterday: 'day', '7d': 'week', week: 'week', '30d': 'month', month: 'month', year: 'year', all: null };
const bestLabel = (period) => (UNITS[period] ? `Bet of the ${UNITS[period]}` : 'Best bet');

/** Everything the recap shows, for both the card and the text. */
async function gather(guildId, period) {
  const [cappers, bets] = await Promise.all([
    Capper.find({ guildId }),
    Betslip.find({ guildId, ...stats.periodQuery(period) }),
  ]);
  const settled = bets.filter((bet) => stats.SETTLED.has(bet.status));
  const s = stats.computeStats(bets);
  const ranked = stats.buildLeaderboard(cappers, bets, { metric: 'profit', minBets: 1 }).filter((row) => row.stats.settled > 0);
  const best = settled
    .filter((bet) => bet.status === STATUS.WIN)
    .map((bet) => ({ bet, net: netOf(bet) }))
    .sort((a, b) => b.net - a.net)[0] ?? null;
  return { bets, settled, s, ranked, best };
}

/** The card and text for a period, shared by the view and the public post. */
async function build(ctx, period, { postButton = true, owner = ctx.owner } = {}) {
  const { client, guild, guildId } = ctx;
  const { label: periodLabel, end } = stats.periodRange(period);
  const { bets, settled, s, ranked, best } = await gather(guildId, period);
  const name = guild?.name ?? 'BetBuddies';
  const title = `${TITLES[period] ?? periodLabel} recap`;
  const dateLine = period === 'today' ? moment().format('dddd, MMM D') : period === 'yesterday' ? moment().subtract(1, 'day').format('dddd, MMM D') : periodLabel;

  const card = v2.card(accentFor(s.profit));
  if (!settled.length) {
    card.text(
      `## 📌 ${title}`,
      `-# ${name} · ${dateLine}`,
      `Nothing was graded in **${periodLabel}** yet${bets.length ? `, though ${count(bets.length, 'pick')} ${bets.length === 1 ? 'is' : 'are'} still pending` : ''}.`,
    );
  } else {
    const top = ranked.slice(0, 3);
    const faces = await avatarsFor(client, top.map((row) => row.capper.userId));
    // The bars always show the last two weeks, for context around any period.
    const daily = stats.dailyProfit(await Betslip.find({ guildId, ...stats.periodQuery('30d') }), 14);
    const png = await renderRecap({
      title,
      subtitle: `${name}  ·  ${dateLine}`,
      stats: s,
      unit: UNITS[period],
      bestLabel: bestLabel(period),
      daily,
      range: { from: moment(daily[0]?.date).format('MMM D'), to: end && end.isBefore(moment().startOf('day')) ? end.format('MMM D') : 'Today' },
      top: top.map((row) => ({
        name: row.capper.displayName || row.capper.username,
        avatarUrl: faces.get(row.capper.userId),
        profit: row.stats.profit,
        record: fmt.record(row.stats),
      })),
      best: best ? {
        sport: SPORT_MAP[best.bet.sport]?.emoji,
        title: best.bet.title,
        line: `${best.bet.capperName ?? 'Capper'}  ·  ${best.bet.units}U at ${best.bet.americanOdds}  ·  ${best.bet.sport}`,
        net: best.net,
      } : null,
    });

    const medals = ['🥇', '🥈', '🥉'];
    if (png) {
      card.image(png, 'recap.png', `${title}: ${fmt.units(s.profit)}, ${fmt.record(s)}, ${fmt.signedPercent(s.roi)} ROI`);
    } else {
      card.text(`## 📌 ${title}`, `-# ${name} · ${dateLine}`, `### ${s.profit >= 0 ? '🔥' : '🧊'} ${fmt.units(s.profit)} · ${fmt.record(s)} · ${fmt.signedPercent(s.roi)} ROI`);
      if (top.length) card.text('### 🏆 Top performers', top.map((row, i) => `${medals[i]} **${safe(row.capper.displayName || row.capper.username, 24)}** · \`${fmt.units(row.stats.profit)}\` · ${fmt.record(row.stats)}`));
      if (best) card.text(`### ✨ ${bestLabel(period)}`, pickLine(best.bet, { showCapper: true }));
    }
    // The image cannot link, so the bet of the day gets a jump link under it.
    if (png && best && jumpUrl(best.bet)) {
      card.text(`-# ✨ ${bestLabel(period)}: [${safe(best.bet.title, 50)}](${jumpUrl(best.bet)}) by ${safe(best.bet.capperName ?? 'a capper', 24)} · \`${fmt.units(best.net)}\``);
    }
  }

  {
    card.divider();
    card.row(periodMenu(view.id, owner, { period }));
    const buttons = [];
    if (postButton && isAdmin(ctx.interaction)) {
      buttons.push(new ButtonBuilder().setCustomId(view.id(owner, { period }, '!post')).setLabel('Post to results channel').setEmoji('b_share').setStyle(ButtonStyle.Primary).setDisabled(!settled.length));
    }
    buttons.push(new ButtonBuilder().setCustomId(require('./leaderboard').id(owner, { metric: 'profit', period, min: 1, page: 1 })).setLabel('Leaderboard').setEmoji('b_trophy').setStyle(ButtonStyle.Secondary));
    card.row(buttons);
  }
  card.text(`-# ${count(settled.length, 'graded pick')} · ${updated()}`);
  return card;
}

/** Post the recap publicly. Returns a short message for the admin. */
async function post(ctx, period) {
  const settings = await getSettings(ctx.guildId);
  const channelId = settings?.resultsChannelId || settings?.playsChannelId || settings?.logsChannelId;
  if (!channelId) return { kind: 'warning', text: `No results or plays channel is set, so nothing was posted. Set one with ${mention(ctx.client, 'config results-channel')}.` };
  const channel = await ctx.client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return { kind: 'error', text: 'The configured results channel no longer exists.' };
  const missing = missingChannelPermissions(channel, ctx.guild);
  if (missing.length) return { kind: 'error', text: `I cannot post in <#${channelId}>: missing **${missing.join(', ')}**.` };

  // Nobody owns the public copy, so its menu gives everyone a private copy and the post stays as posted.
  const card = await build(ctx, period, { postButton: false, owner: '0' });
  const posted = await channel.send(card.toMessage());
  logger.info(`${ctx.viewer.tag} posted a ${period} recap to #${channel.name}`);
  return { kind: 'success', text: `Recap posted in <#${channelId}>. [Jump to it](${posted.url})` };
}

view = views.define('recap', {
  keys: ['period'],
  render: async (ctx, state) => (await build(ctx, state.period ?? 'today')).toMessage(),
  actions: {
    async post(interaction, ctx, state) {
      if (!isAdmin(interaction)) {
        return interaction.reply(v2.notice('Only admins can post a recap publicly.', { kind: 'warning' }).toMessage({ ephemeral: true }));
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await post(ctx, state.period ?? 'today');
      return interaction.editReply({ ...v2.notice(result.text, { kind: result.kind }).toMessage(), flags: MessageFlags.IsComponentsV2 });
    },
  },
});

module.exports = { ...view, post };
