'use strict';

/**
 * Support tickets.
 *
 * A ticket is a private channel under SUPPORT CENTER that only its member,
 * the staff roles and the bot can see. One open ticket per member is enforced
 * by a unique index, so double clicks cannot open two. Closing saves an HTML
 * transcript to the staff transcripts channel and sends the member a copy.
 */

const {
  ActionRowBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const db = require('../lib/db');
const brand = require('./brand');
const serverConfig = require('./config');
const logs = require('./logs');
const logger = require('../lib/logger').child('tickets');

const TICKET_TYPES = {
  general: { label: 'General Support', emoji: '🛟', style: ButtonStyle.Primary, blurb: 'Questions about the server or the bot.' },
  vip: { label: 'VIP Support', emoji: '💎', style: ButtonStyle.Success, blurb: 'Joining VIP, access and VIP channels.' },
  payment: { label: 'Payment Issues', emoji: '💳', style: ButtonStyle.Secondary, blurb: 'Billing, renewals and refunds.' },
  technical: { label: 'Technical Issues', emoji: '🛠️', style: ButtonStyle.Secondary, blurb: 'Something isn\'t working.' },
  other: { label: 'Other', emoji: '📨', style: ButtonStyle.Secondary, blurb: 'Anything else.' },
};

const CLOSE_DELAY_MS = 5000;
const MAX_TRANSCRIPT_MESSAGES = 2000;

const label = (ticket) => `#${String(ticket.number).padStart(4, '0')}`;
const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'member';

// ── Data ────────────────────────────────────────────────────────────────────

async function findOpen(guildId, userId) {
  const { rows } = await db.query("SELECT * FROM tickets WHERE guild_id = $1 AND user_id = $2 AND status = 'open'", [guildId, userId]);
  return rows[0] ?? null;
}

async function byId(id) {
  if (!/^\d{1,18}$/.test(String(id))) return null;
  const { rows } = await db.query('SELECT * FROM tickets WHERE id = $1', [id]);
  return rows[0] ?? null;
}

async function byChannel(channelId) {
  const { rows } = await db.query('SELECT * FROM tickets WHERE channel_id = $1', [channelId]);
  return rows[0] ?? null;
}

/** Mark a ticket closed. Returns null if it was already closed, so a close only happens once. */
async function markClosed(id, { closedBy = null, reason = null } = {}) {
  const { rows } = await db.query(
    "UPDATE tickets SET status = 'closed', closed_by = $2, close_reason = $3, closed_at = now() WHERE id = $1 AND status = 'open' RETURNING *",
    [id, closedBy, reason],
  );
  return rows[0] ?? null;
}

async function listOpen(guildId) {
  const { rows } = await db.query("SELECT * FROM tickets WHERE guild_id = $1 AND status = 'open' ORDER BY created_at", [guildId]);
  return rows;
}

async function counts(guildId) {
  const { rows } = await db.query(
    "SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'closed')::int AS closed FROM tickets WHERE guild_id = $1",
    [guildId],
  );
  return rows[0];
}

// ── Opening ─────────────────────────────────────────────────────────────────

function modal(type) {
  const meta = TICKET_TYPES[type];
  return new ModalBuilder()
    .setCustomId(`ticket:modal:${type}`)
    .setTitle(`${meta.label}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('subject').setLabel('What do you need help with?').setStyle(TextInputStyle.Short)
        .setPlaceholder('A short summary').setMaxLength(100).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('details').setLabel('Details').setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('Anything that helps: what happened, what you\'ve tried, links').setMaxLength(1000).setRequired(false)),
    );
}

function controls(ticket, { claimed = false } = {}) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket:claim:${ticket.id}`).setLabel(claimed ? 'Claimed' : 'Claim').setEmoji('🙋')
      .setStyle(ButtonStyle.Primary).setDisabled(claimed),
    new ButtonBuilder().setCustomId(`ticket:close:${ticket.id}`).setLabel('Close').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  )];
}

function intro(ticket, { user, iconURL }) {
  const meta = TICKET_TYPES[ticket.type] ?? TICKET_TYPES.other;
  const embed = brand.embed({ section: `Ticket ${label(ticket)}`, iconURL })
    .setTitle(`${meta.emoji} Ticket ${label(ticket)} · ${meta.label}`)
    .setDescription(`Thanks for reaching out, ${user}. A member of the team will be with you shortly. `
      + 'Add anything that helps: screenshots, links, or what you\'ve already tried.')
    .addFields(
      { name: 'Subject', value: ticket.subject || '—' },
      ...(ticket.details ? [{ name: 'Details', value: ticket.details.slice(0, 1024) }] : []),
      { name: 'Opened by', value: `${user}`, inline: true },
      { name: 'Status', value: ticket.claimed_by ? `🟡 Claimed by <@${ticket.claimed_by}>` : '🟢 Open · waiting for staff', inline: true },
    )
    .setTimestamp(new Date(ticket.created_at));
  return embed;
}

/**
 * Open a ticket for the member behind an interaction.
 * @returns {Promise<{ticket: object, channel?: object, existing?: boolean}>}
 */
async function open(interaction, type, { subject, details }) {
  const { guild, user, client } = interaction;
  const meta = TICKET_TYPES[type];
  if (!meta) throw new Error(`Unknown ticket type "${type}"`);

  const already = await findOpen(guild.id, user.id);
  if (already) {
    const live = already.channel_id && await guild.channels.fetch(already.channel_id).catch(() => null);
    if (live) return { ticket: already, channel: live, existing: true };
    await markClosed(already.id, { reason: 'channel no longer exists' });
  }

  const config = await serverConfig.getConfig(guild.id);
  const number = await serverConfig.nextTicketNumber(guild.id);

  let ticket;
  try {
    ({ rows: [ticket] } = await db.query(
      'INSERT INTO tickets (guild_id, number, user_id, type, subject, details) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [guild.id, number, user.id, type, subject, details || null],
    ));
  } catch (error) {
    if (error.code === '23505') return { ticket: await findOpen(guild.id, user.id), existing: true };
    throw error;
  }

  const staff = serverConfig.staffRoleIds(config);
  const { ticketOverwrites } = require('./layout');
  const overwrites = ticketOverwrites({ everyone: guild.id, userId: user.id, staff, bot: client.user.id });

  let channel;
  try {
    const options = {
      name: `ticket-${String(number).padStart(4, '0')}-${slug(user.username)}`,
      type: ChannelType.GuildText,
      topic: `Ticket ${label(ticket)} · ${meta.label} · opened by ${user.tag} (${user.id})`,
      permissionOverwrites: overwrites,
      reason: `Ticket ${label(ticket)} opened by ${user.tag}`,
    };
    channel = await guild.channels.create({ ...options, parent: config.channels.cat_support ?? null })
      .catch((error) => {
        // A full category (50 channels) should not stop someone getting help.
        logger.warn(`Ticket category unavailable (${error.message}); creating the ticket without one`);
        return guild.channels.create(options);
      });
  } catch (error) {
    await db.query('DELETE FROM tickets WHERE id = $1', [ticket.id]);
    throw error;
  }

  await db.query('UPDATE tickets SET channel_id = $2 WHERE id = $1', [ticket.id, channel.id]);
  ticket.channel_id = channel.id;

  await channel.send({
    content: [`${user}`, ...staff.map((id) => `<@&${id}>`)].join(' '),
    embeds: [intro(ticket, { user, iconURL: brand.guildIcon(guild) })],
    components: controls(ticket),
    allowedMentions: { users: [user.id], roles: staff },
  });

  await logs.mod(client, guild.id, {
    color: brand.COLOR.blue,
    title: `🎫 Ticket ${label(ticket)} opened`,
    user,
    fields: [
      { name: 'Type', value: meta.label, inline: true },
      { name: 'Channel', value: `${channel}`, inline: true },
      { name: 'Subject', value: subject },
    ],
  });

  return { ticket, channel };
}

// ── Claiming ────────────────────────────────────────────────────────────────

async function claim(interaction, ticket) {
  const { rows: [claimed] } = await db.query(
    "UPDATE tickets SET claimed_by = $2 WHERE id = $1 AND status = 'open' AND claimed_by IS NULL RETURNING *",
    [ticket.id, interaction.user.id],
  );
  if (!claimed) return { ok: false, ticket: await byId(ticket.id) };

  const opener = await interaction.client.users.fetch(claimed.user_id).catch(() => null);
  await interaction.message.edit({
    embeds: [intro(claimed, { user: opener ?? `<@${claimed.user_id}>`, iconURL: brand.guildIcon(interaction.guild) })],
    components: controls(claimed, { claimed: true }),
  }).catch((error) => logger.warn('Could not update ticket intro:', error.message));

  await logs.mod(interaction.client, interaction.guildId, {
    color: brand.COLOR.amber,
    title: `🙋 Ticket ${label(claimed)} claimed`,
    user: interaction.user,
    lines: [`<#${claimed.channel_id}>`],
  });

  return { ok: true, ticket: claimed };
}

// ── Transcripts ─────────────────────────────────────────────────────────────

const escape = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function fetchHistory(channel) {
  const messages = [];
  let before;
  while (messages.length < MAX_TRANSCRIPT_MESSAGES) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return messages.reverse();
}

/** A self-contained HTML transcript, styled like the BetBuddies site. */
function renderTranscript({ ticket, guildName, channelName, messages, people = {} }) {
  const meta = TICKET_TYPES[ticket.type] ?? TICKET_TYPES.other;
  const when = (date) => new Date(date).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  const body = messages.map((message) => {
    const parts = [];
    if (message.content) parts.push(`<p>${escape(message.content).replace(/\n/g, '<br>')}</p>`);
    for (const embed of message.embeds ?? []) {
      const lines = [embed.title && `<b>${escape(embed.title)}</b>`, embed.description && escape(embed.description).replace(/\n/g, '<br>')]
        .concat((embed.fields ?? []).map((field) => `<b>${escape(field.name)}</b>: ${escape(field.value)}`))
        .filter(Boolean);
      if (lines.length) parts.push(`<blockquote>${lines.join('<br>')}</blockquote>`);
    }
    for (const file of message.attachments?.values?.() ?? []) {
      parts.push(`<p class="file">📎 <a href="${escape(file.url)}">${escape(file.name)}</a></p>`);
    }
    const author = message.author ?? {};
    return `<article><img src="${escape(author.displayAvatarURL?.() ?? '')}" alt=""><div>`
      + `<header><b>${escape(author.username ?? 'unknown')}</b>${author.bot ? ' <span class="bot">BOT</span>' : ''}`
      + ` <time>${when(message.createdTimestamp ?? message.createdAt)}</time></header>${parts.join('') || '<p class="dim">(no text)</p>'}</div></article>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ticket ${label(ticket)} · ${escape(guildName)}</title>
<style>
body{margin:0;background:#0c0709;color:#f6eff0;font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
.top{padding:28px 32px;border-bottom:1px solid #2a1a1e;background:linear-gradient(180deg,#22090f,#0c0709)}
.top h1{margin:0 0 6px;font-size:26px;letter-spacing:.02em;text-transform:uppercase}
.top h1 span{color:#e32b4c}.meta{display:flex;flex-wrap:wrap;gap:6px 22px;color:#a8979b;font-size:13px}
main{max-width:920px;margin:0 auto;padding:16px 32px 48px}article{display:flex;gap:12px;padding:12px 0;border-bottom:1px solid #1f1215}
img{width:36px;height:36px;border-radius:50%;background:#2b2d31;flex:none}header b{color:#fff}time{color:#8a7a7e;font-size:12px}
p{margin:4px 0}blockquote{margin:6px 0;padding:8px 12px;border-left:3px solid #e32b4c;background:#160b0e;border-radius:4px}
.bot{background:#5865f2;color:#fff;font-size:10px;padding:1px 4px;border-radius:3px}.dim{color:#8a7a7e}.file a{color:#ff8da1}
</style></head><body>
<div class="top"><h1><span>BetBuddies</span> · Ticket ${label(ticket)}</h1><div class="meta">
<span>${escape(meta.label)}</span><span>#${escape(channelName)}</span><span>Subject: ${escape(ticket.subject ?? '—')}</span>
<span>Opened by ${escape(people.opener ?? ticket.user_id)} · ${when(ticket.created_at)}</span>
<span>Closed by ${escape(people.closer ?? ticket.closed_by ?? '—')} · ${when(ticket.closed_at ?? Date.now())}</span>
<span>${messages.length} messages</span></div></div>
<main>
${body}
</main></body></html>
`;
}

// ── Closing ─────────────────────────────────────────────────────────────────

/** Close a ticket: transcript, member copy, log, then delete the channel. */
async function close(interaction, ticket, { reason = null } = {}) {
  const closed = await markClosed(ticket.id, { closedBy: interaction.user.id, reason });
  if (!closed) return { ok: false };

  const { client, guild } = interaction;
  const channel = await guild.channels.fetch(closed.channel_id).catch(() => null);
  const config = await serverConfig.getConfig(guild.id);
  const opener = await client.users.fetch(closed.user_id).catch(() => null);
  const meta = TICKET_TYPES[closed.type] ?? TICKET_TYPES.other;

  let file = null;
  let messageCount = 0;
  if (channel) {
    await channel.send({ embeds: [brand.embed({ color: brand.COLOR.red }).setDescription(`🔒 Closed by ${interaction.user}. Saving the transcript; this channel is deleted in a few seconds.`)] }).catch(() => {});
    try {
      const history = await fetchHistory(channel);
      messageCount = history.length;
      const html = renderTranscript({
        ticket: closed,
        guildName: guild.name,
        channelName: channel.name,
        messages: history,
        people: { opener: opener?.tag, closer: interaction.user.tag },
      });
      file = { attachment: Buffer.from(html, 'utf8'), name: `ticket-${String(closed.number).padStart(4, '0')}.html` };
    } catch (error) {
      logger.warn(`Transcript for ticket ${label(closed)} failed: ${error.message}`);
    }
  }

  const minutes = Math.max(1, Math.round((new Date(closed.closed_at) - new Date(closed.created_at)) / 60000));
  const summary = logs.entry({
    color: brand.COLOR.crimson,
    title: `🧾 Ticket ${label(closed)} · ${meta.label}`,
    fields: [
      { name: 'Opened by', value: `<@${closed.user_id}>`, inline: true },
      { name: 'Closed by', value: `${interaction.user}`, inline: true },
      { name: 'Claimed by', value: closed.claimed_by ? `<@${closed.claimed_by}>` : '—', inline: true },
      { name: 'Subject', value: closed.subject ?? '—' },
      ...(reason ? [{ name: 'Reason', value: reason }] : []),
      { name: 'Messages', value: String(messageCount), inline: true },
      { name: 'Open for', value: minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`, inline: true },
    ],
  });

  await logs.send(client, guild.id, 'ticket_transcripts', { embeds: [summary], files: file ? [file] : [] });
  await logs.mod(client, guild.id, { color: brand.COLOR.grey, title: `🔒 Ticket ${label(closed)} closed`, user: interaction.user, lines: reason ? [`Reason: ${reason}`] : [] });

  if (opener && file) {
    await opener.send({
      embeds: [brand.embed({ section: guild.name }).setTitle(`🧾 Your ticket ${label(closed)} was closed`)
        .setDescription(`Thanks for contacting ${guild.name} support. Here's a copy of the conversation.`)],
      files: [file],
    }).catch(() => logger.debug(`Could not DM transcript to ${opener.id}`));
  }

  if (channel) {
    setTimeout(() => {
      channel.delete(`Ticket ${label(closed)} closed by ${interaction.user.tag}`).catch((error) => logger.warn('Could not delete ticket channel:', error.message));
    }, CLOSE_DELAY_MS).unref?.();
  }

  return { ok: true, ticket: closed, config };
}

module.exports = {
  TICKET_TYPES,
  label,
  modal,
  open,
  claim,
  close,
  findOpen,
  byId,
  byChannel,
  markClosed,
  listOpen,
  counts,
  renderTranscript,
};
