'use strict';

/**
 * The /ping status card: gateway, response and database latency as traffic
 * lights, uptime and reach, and a Refresh button.
 */

const os = require('node:os');
const { ButtonStyle, version: djsVersion } = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');
const { COLORS } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const db = require('../lib/db');
const { updated, avatarOf } = require('./shared');

let view;

function light(ms) {
  if (ms === null || ms === undefined) return { dot: '⚫', word: 'unknown' };
  if (ms < 150) return { dot: '🟢', word: 'fast' };
  if (ms < 400) return { dot: '🟡', word: 'fair' };
  return { dot: '🔴', word: 'slow' };
}

async function render(ctx) {
  const { client, interaction, owner } = ctx;
  const gateway = Math.max(0, Math.round(client.ws.ping));
  // How long this answer has taken so far, from the moment the click or command arrived.
  const response = Math.max(0, Date.now() - (interaction.createdTimestamp ?? Date.now()));
  const database = await db.latency();
  const state = db.status();
  const worst = Math.max(gateway, response, database ?? 0);

  const headline = !state.healthy ? ['❌', `Database ${state.label.toLowerCase()}`, COLORS.error]
    : worst < 400 ? ['🚀', 'All systems go', COLORS.success]
      : ['⚠️', 'Running slow', COLORS.warning];
  const heap = process.memoryUsage().heapUsed / 1024 / 1024;

  // The colour bar is the health check's answer, so this card keeps one.
  const card = v2.card(headline[2]);
  card.head(headline[1], { icon: headline[0], meta: [`${client.user?.username ?? 'BetBuddies'} status`, updated()], thumbnail: avatarOf(client.user) });
  card.text(
    `${light(gateway).dot} **Gateway** · ${gateway}ms · ${light(gateway).word}`,
    `${light(response).dot} **Response** · ${response}ms · ${light(response).word}`,
    `${light(database).dot} **Database** · ${database === null ? '—' : `${database.toFixed(0)}ms`} · ${state.healthy ? light(database).word : state.label.toLowerCase()}`,
  );
  if (!state.healthy) card.text('⚠️ Commands that read or write picks will fail until the database reconnects.');
  card.divider();
  const servers = client.guilds.cache.size;
  const commands = client.commands?.size ?? 0;
  card.text(
    `Up **${fmt.duration(client.uptime)}** · **${servers}** ${fmt.plural(servers, 'server')} · **${commands}** ${fmt.plural(commands, 'command')}`,
    `-# Node ${process.version} · discord.js v${djsVersion} · PostgreSQL ${state.version ?? '?'} · ${heap.toFixed(0)} MB heap · ${os.cpus().length} cores`,
  );
  card.row(new ButtonBuilder().setCustomId(view.id(owner, {})).setLabel('Refresh').setEmoji('b_refresh').setStyle(ButtonStyle.Secondary));
  return card.toMessage();
}

view = views.define('status', { keys: [], render });
module.exports = view;
