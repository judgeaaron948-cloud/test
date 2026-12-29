'use strict';

/**
 * The two live HQ messages, edited in place every 10 minutes:
 *
 *   #dashboard    reach, picks, results and bot health across every server
 *   #leaderboard  the top 10 profitable cappers anywhere, as an image, and
 *                 who posts the most this week
 *
 * Totals come from one GROUP BY over the betslips table, so the cost stays
 * flat as the history grows. Message IDs live in server_config.panels.
 */

const { MessageFlags } = require('discord.js');
const db = require('../lib/db');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const serverConfig = require('../server/config');
const { renderLeaderboard } = require('../lib/cards/leaderboard');
const { C } = require('../lib/cards/canvas');
const hq = require('./index');
const logger = require('../lib/logger').child('hq-live');

const EVERY_MS = 10 * 60 * 1000;
const SETTLED = "status IN ('win','loss','push')";
// ROI divides by stakes that resolved win or loss; a push is no action.
const DECIDED = "status IN ('win','loss')";

/** Per-capper totals across every server. */
async function capperTotals() {
  const { rows } = await db.query(`
    SELECT guild_id, capper_id, max(capper_name) AS capper_name,
           count(*)::int AS picks,
           count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS week,
           count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS today,
           count(*) FILTER (WHERE status = 'win')::int AS wins,
           count(*) FILTER (WHERE status = 'loss')::int AS losses,
           count(*) FILTER (WHERE status = 'push')::int AS pushes,
           coalesce(sum(net_units) FILTER (WHERE ${SETTLED}), 0)::float AS profit,
           coalesce(sum(units) FILTER (WHERE ${DECIDED}), 0)::float AS risked
      FROM betslips
     WHERE message_id NOT LIKE 'pending-%'
     GROUP BY guild_id, capper_id`);
  return rows.map((row) => ({
    ...row,
    settled: row.wins + row.losses + row.pushes,
    roi: row.risked > 0 ? (row.profit / row.risked) * 100 : 0,
    winRate: row.wins + row.losses > 0 ? (row.wins / (row.wins + row.losses)) * 100 : 0,
  }));
}

/** Server-wide numbers for the dashboard. */
async function totals() {
  const { rows } = await db.query(`
    SELECT count(*)::int AS picks,
           count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS picks_today,
           count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS picks_week,
           count(*) FILTER (WHERE status = 'pending')::int AS pending,
           count(*) FILTER (WHERE graded_at >= date_trunc('day', now()))::int AS graded_today,
           coalesce(sum(net_units) FILTER (WHERE ${SETTLED} AND graded_at >= date_trunc('day', now())), 0)::float AS profit_today,
           coalesce(sum(net_units) FILTER (WHERE ${SETTLED} AND graded_at >= now() - interval '7 days'), 0)::float AS profit_week,
           coalesce(sum(net_units) FILTER (WHERE ${SETTLED}), 0)::float AS profit_all,
           count(DISTINCT capper_id) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS cappers_today,
           count(DISTINCT guild_id)::int AS servers_with_picks
      FROM betslips
     WHERE message_id NOT LIKE 'pending-%'`);
  const cappers = await db.query('SELECT count(*) FILTER (WHERE active)::int AS active, count(*)::int AS total FROM cappers');
  const perGuild = await db.query("SELECT guild_id, count(*)::int AS picks FROM betslips WHERE message_id NOT LIKE 'pending-%' GROUP BY guild_id");
  return { ...rows[0], cappers: cappers.rows[0], perGuild: new Map(perGuild.rows.map((row) => [row.guild_id, row.picks])) };
}

const guildName = (client, id) => fmt.clean(client.guilds.cache.get(id)?.name ?? `server ${id}`);
const updated = () => `<t:${Math.floor(Date.now() / 1000)}:R>`;

async function leaderboardMessage(client) {
  const all = await capperTotals();
  const profitable = all.filter((row) => row.settled > 0 && row.profit > 0)
    .sort((a, b) => b.profit - a.profit || b.roi - a.roi)
    .slice(0, 10);
  const busiest = [...all].filter((row) => row.week > 0).sort((a, b) => b.week - a.week || b.picks - a.picks).slice(0, 5);

  const users = await Promise.all(profitable.map((row) => client.users.fetch(row.capper_id).catch(() => null)));
  const png = await renderLeaderboard({
    title: 'Global leaderboard',
    subtitle: `Top ${profitable.length} profitable cappers  ·  every server`,
    rows: profitable.map((row, i) => ({
      rank: i + 1,
      name: row.capper_name || users[i]?.username || 'Capper',
      avatarUrl: users[i]?.displayAvatarURL?.({ extension: 'png', size: 128 }),
      value: row.profit,
      valueText: fmt.units(row.profit),
      valueColor: C.green,
      detail: `${guildName(client, row.guild_id)}  ·  ${fmt.record(row)}  ·  ${row.picks} picks  ·  ${fmt.signedPercent(row.roi)} ROI`,
      streak: null,
    })),
  });

  const card = v2.card();
  if (png) card.image(png, 'global-leaderboard.png', `Top ${profitable.length} profitable cappers across every server`);
  else {
    card.head('Global leaderboard', { icon: '🏆' });
    if (profitable.length) {
      card.text(profitable.map((row, i) => `\`#${i + 1}\` **${fmt.clean(row.capper_name ?? 'Capper')}** · ${fmt.units(row.profit)} · ${fmt.record(row)} · ${row.picks} picks · ${guildName(client, row.guild_id)}`));
    }
  }
  if (!profitable.length) card.text('No capper is in profit yet. The board fills in as picks are graded.');

  card.divider();
  card.block('Most picks this week', busiest.length
    ? busiest.map((row, i) => `\`${i + 1}\` **${fmt.clean(row.capper_name ?? 'Capper')}** · **${row.week}** this week · ${row.picks} all time · ${guildName(client, row.guild_id)}`)
    : 'No picks in the last 7 days.');
  card.foot(`${all.length} cappers across ${new Set(all.map((row) => row.guild_id)).size} servers`, 'refreshes every 10 minutes', `updated ${updated()}`);
  return card;
}

async function dashboardMessage(client) {
  const t = await totals();
  const members = [...client.guilds.cache.values()].reduce((sum, guild) => sum + (guild.memberCount || 0), 0);
  const database = await db.latency();
  const servers = [...client.guilds.cache.values()].sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0)).slice(0, 10);
  const signed = (value) => `**${fmt.units(value)}**`;

  return v2.card()
    .head('BetBuddies dashboard', {
      icon: '📊',
      meta: ['Every server the bot is in', 'refreshes every 10 minutes', `updated ${updated()}`],
      thumbnail: client.user?.displayAvatarURL?.({ extension: 'png', size: 128 }),
    })
    .divider()
    .block('Reach', `**${client.guilds.cache.size}** servers · **${members.toLocaleString('en-US')}** members · **${client.commands?.size ?? 0}** commands`)
    .block('Picks', `Today **${t.picks_today}** · 7 days **${t.picks_week}** · all time **${t.picks.toLocaleString('en-US')}**`,
      `Graded today **${t.graded_today}** · waiting on a result **${t.pending}**`)
    .block('Results, all servers', `Today ${signed(t.profit_today)} · 7 days ${signed(t.profit_week)} · all time ${signed(t.profit_all)}`)
    .block('Cappers', `**${t.cappers.active}** active of ${t.cappers.total} · **${t.cappers_today}** posted today`)
    .block('Bot', `Up **${fmt.duration(client.uptime)}** · gateway ${Math.round(client.ws.ping)}ms · database ${database === null ? '—' : `${database.toFixed(0)}ms`}`)
    .divider()
    .block('Servers', servers.map((guild, i) => `\`${i + 1}\` **${fmt.clean(guild.name)}** · ${(guild.memberCount || 0).toLocaleString('en-US')} members · ${t.perGuild.get(guild.id) ?? 0} picks`));
}

/** Edit the stored message, or post a new one and remember it. */
async function upsert(client, channelKey, panelKey, card) {
  const guildId = hq.HQ();
  const config = await serverConfig.getConfig(guildId, { fresh: true });
  const channelId = config.channels[channelKey];
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return;

  const { files, flags, ...rest } = card.toMessage();
  void flags;
  const existing = config.panels[panelKey] ? await channel.messages.fetch(config.panels[panelKey]).catch(() => null) : null;
  if (existing) {
    await existing.edit({ ...rest, flags: MessageFlags.IsComponentsV2, files, attachments: [] });
    return;
  }
  const posted = await channel.send({ ...rest, flags: MessageFlags.IsComponentsV2, files });
  await serverConfig.merge(guildId, 'panels', { [panelKey]: posted.id });
}

async function refresh(client) {
  if (!hq.HQ() || !client.isReady()) return;
  // Build any missing channels, e.g. once the bot is given Manage Channels.
  const config = await serverConfig.getConfig(hq.HQ(), { fresh: true }).catch(() => null);
  if (config && hq.CHANNELS.some((spec) => !config.channels[spec.key])) {
    const built = await hq.setup(client).catch((error) => ({ ok: false, reason: error.message }));
    if (!built.ok) return;
  }
  for (const [channelKey, panelKey, build] of [
    ['hq_dashboard', 'hq_dashboard_message', dashboardMessage],
    ['hq_leaderboard', 'hq_leaderboard_message', leaderboardMessage],
  ]) {
    try {
      await upsert(client, channelKey, panelKey, await build(client));
    } catch (error) {
      logger.warn(`Could not refresh ${channelKey}: ${error.message}`);
    }
  }
}

let timer = null;
function start(client) {
  if (timer || !hq.HQ()) return;
  setTimeout(() => refresh(client), 15_000).unref?.();
  timer = setInterval(() => refresh(client), EVERY_MS);
  timer.unref?.();
}

module.exports = { start, refresh, capperTotals, totals, leaderboardMessage, dashboardMessage };
