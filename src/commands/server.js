'use strict';

/**
 * /server — the admin dashboard for the BetBuddies server itself: status,
 * statistics, panels, announcements, editable panel text, tickets, and the
 * channel and role map every feature reads from.
 */

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonStyle,
} = require('discord.js');
const { ButtonBuilder } = require('../lib/ui');

const embeds = require('../lib/embeds');
const brand = require('../server/brand');
const serverConfig = require('../server/config');
const panels = require('../server/panels');
const tickets = require('../server/tickets');
const { LAYOUT, ROLES, SPORTS, ALERTS } = require('../server/layout');
const { Betslip } = require('../models');

const { COLOR } = brand;
const FORM_TIMEOUT_MS = 10 * 60 * 1000;

const PANEL_CHOICES = Object.keys(panels.PANELS);

const TEMPLATES = {
  general: { label: 'General announcement', title: '📢 Announcement', color: COLOR.crimson },
  coverage: { label: 'New sports coverage', title: '🆕 New Coverage', color: COLOR.green },
  feature: { label: 'New feature', title: '✨ New Feature', color: COLOR.blue },
  vip: { label: 'VIP update', title: '💎 VIP Update', color: COLOR.amber },
  event: { label: 'Community event', title: '📅 Community Event', color: COLOR.crimson },
  important: { label: 'Important update', title: '🚨 Important Update', color: COLOR.red },
};

const CHANNEL_KEYS = LAYOUT.flatMap((category) => [
  { key: category.key, name: category.name },
  ...category.channels.map((spec) => ({ key: spec.key, name: spec.name })),
]);
const ROLE_KEYS = ROLES.map((spec) => ({ key: spec.key, name: spec.name }));

const input = (id, label, style, { required = false, max, value, placeholder } = {}) => {
  const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
  if (max) field.setMaxLength(max);
  if (value) field.setValue(String(value).slice(0, max ?? 4000));
  if (placeholder) field.setPlaceholder(placeholder);
  return new ActionRowBuilder().addComponents(field);
};

const check = (ok) => (ok ? '✅' : '❌');

// ── Subcommands ─────────────────────────────────────────────────────────────

async function status(interaction) {
  const config = await serverConfig.getConfig(interaction.guildId, { fresh: true });
  const { guild } = interaction;

  const channelLines = (category) => [category, ...category.channels].map((spec) => {
    const id = config.channels[spec.key];
    const live = id && guild.channels.cache.get(id);
    return `${check(live)} \`${spec.key}\` ${live ? (live.type === ChannelType.GuildCategory ? `**${live.name}**` : `${live}`) : '*not set*'}`;
  }).join('\n');

  const roleLine = (spec) => {
    const ids = [].concat(config.roles[spec.key] ?? []).filter((id) => guild.roles.cache.has(id));
    return `${check(ids.length)} \`${spec.key}\` ${ids.length ? ids.map((id) => `<@&${id}>`).join(' ') : '*not set*'}`;
  };

  const me = guild.members.me;
  const needs = ['ManageChannels', 'ManageRoles', 'ManageMessages', 'ModerateMembers', 'ViewAuditLog', 'ManageGuild'];

  const layout = brand.embed({ section: 'Server status', iconURL: brand.guildIcon(guild) })
    .setTitle('🛠️ Server Status · Channels')
    .addFields(LAYOUT.map((category) => ({ name: category.name, value: channelLines(category).slice(0, 1024) })));

  const rest = brand.embed({ section: 'Server status' })
    .setTitle('🛠️ Server Status · Roles, panels and permissions')
    .addFields(
      { name: 'Roles', value: ROLES.filter((spec) => !SPORTS.concat(ALERTS).some((item) => item.key === spec.key)).map(roleLine).join('\n') },
      { name: 'Sport and alert roles', value: SPORTS.concat(ALERTS).map(roleLine).join('\n') },
      {
        name: 'Panels',
        value: PANEL_CHOICES.map((key) => {
          const panel = config.panels[key];
          return `${check(panel?.messageId)} \`${key}\` ${panel?.messageId ? `[view](https://discord.com/channels/${guild.id}/${panel.channelId}/${panel.messageId})` : '*not published*'}`;
        }).join('\n'),
      },
      { name: 'Bot permissions', value: needs.map((flag) => `${check(me?.permissions.has(PermissionFlagsBits[flag]))} ${flag}`).join('\n') },
    );

  return interaction.editReply({ embeds: [layout, rest] });
}

async function stats(interaction) {
  const { guild } = interaction;
  const config = await serverConfig.getConfig(guild.id);
  const members = await guild.members.fetch();
  const humans = members.filter((member) => !member.user.bot);
  const withRole = (key) => {
    const ids = [].concat(config.roles[key] ?? []);
    return ids.length ? humans.filter((member) => ids.some((id) => member.roles.cache.has(id))).size : null;
  };
  const joinedWithin = (days) => humans.filter((member) => Date.now() - member.joinedTimestamp < days * 86_400_000).size;

  const [ticketCounts, picks, pending] = await Promise.all([
    tickets.counts(guild.id),
    Betslip.count({ guildId: guild.id }),
    Betslip.count({ guildId: guild.id, status: 'pending' }),
  ]);

  const sportLines = SPORTS.map((sport) => `${sport.emoji} ${sport.label} \`${withRole(sport.key) ?? '—'}\``).join(' · ');

  const embed = brand.embed({ section: 'Server stats', iconURL: brand.guildIcon(guild) })
    .setTitle(`📊 ${guild.name} · Server Stats`)
    .setThumbnail(brand.guildIcon(guild))
    .addFields(
      { name: '👥 Members', value: `**${humans.size}** people\n\`${members.size - humans.size}\` bots`, inline: true },
      { name: '✅ Verified', value: `**${withRole('member') ?? '—'}**\nagreed to the rules`, inline: true },
      { name: '💎 VIP', value: `**${withRole('vip') ?? '—'}**\nmembers`, inline: true },
      { name: '📥 New members', value: `\`${joinedWithin(7)}\` this week\n\`${joinedWithin(30)}\` this month`, inline: true },
      { name: '🎫 Tickets', value: `\`${ticketCounts.open}\` open\n\`${ticketCounts.closed}\` closed`, inline: true },
      { name: '🎟️ Picks', value: `\`${picks}\` posted\n\`${pending}\` pending`, inline: true },
      { name: '🏟️ Sports followed', value: sportLines },
      { name: '📅 Server created', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true },
      { name: '🎯 Cappers', value: `\`${withRole('capper') ?? '—'}\``, inline: true },
    )
    .setTimestamp();

  return interaction.editReply({ embeds: [embed] });
}

async function openTickets(interaction) {
  const open = await tickets.listOpen(interaction.guildId);
  const lines = open.slice(0, 25).map((ticket) => {
    const meta = tickets.TICKET_TYPES[ticket.type] ?? tickets.TICKET_TYPES.other;
    return `${meta.emoji} **${tickets.label(ticket)}** <#${ticket.channel_id}> · <@${ticket.user_id}> · `
      + `<t:${Math.floor(new Date(ticket.created_at).getTime() / 1000)}:R>${ticket.claimed_by ? ` · 🙋 <@${ticket.claimed_by}>` : ' · unclaimed'}`;
  });
  return interaction.editReply({
    embeds: [brand.embed({ section: 'Tickets' }).setTitle(`🎫 Open Tickets (${open.length})`).setDescription(lines.join('\n') || 'No open tickets. 🎉')],
  });
}

async function publish(interaction) {
  const choice = interaction.options.getString('panel');
  const keys = choice === 'all' ? PANEL_CHOICES : [choice];
  const lines = [];
  for (const key of keys) {
    try {
      const message = await panels.publish(interaction.client.rest, interaction.guildId, key);
      lines.push(`✅ \`${key}\` [view](https://discord.com/channels/${interaction.guildId}/${message.channel_id}/${message.id})`);
    } catch (error) {
      lines.push(`❌ \`${key}\` ${error.message}`);
    }
  }
  return interaction.editReply({ embeds: [brand.embed({ section: 'Panels' }).setTitle('🧩 Panels').setDescription(lines.join('\n'))] });
}

async function announce(interaction) {
  const template = TEMPLATES[interaction.options.getString('template')];
  const config = await serverConfig.getConfig(interaction.guildId);
  const target = interaction.options.getChannel('channel')
    ?? interaction.guild.channels.cache.get(config.channels.announcements);
  const ping = interaction.options.getRole('ping');

  if (!target?.isTextBased()) {
    return interaction.reply({ embeds: [embeds.error('Pick a channel, or set the announcements channel with `/server set-channel`.')], flags: MessageFlags.Ephemeral });
  }

  const id = `server:announce:${interaction.id}`;
  await interaction.showModal(new ModalBuilder().setCustomId(id).setTitle(template.label).addComponents(
    input('title', 'Title', TextInputStyle.Short, { required: true, max: 100, placeholder: template.title }),
    input('body', 'Message', TextInputStyle.Paragraph, { required: true, max: 3500 }),
    input('image', 'Image URL (optional)', TextInputStyle.Short, { max: 400, placeholder: 'https://…' }),
    input('link', 'Button link (optional)', TextInputStyle.Short, { max: 400, placeholder: 'https://…' }),
    input('linkLabel', 'Button label (optional)', TextInputStyle.Short, { max: 60, placeholder: 'Learn more' }),
  ));

  const form = await interaction.awaitModalSubmit({ time: FORM_TIMEOUT_MS, filter: (m) => m.customId === id && m.user.id === interaction.user.id }).catch(() => null);
  if (!form) return undefined;
  await form.deferReply({ flags: MessageFlags.Ephemeral });

  const value = (name) => form.fields.getTextInputValue(name).trim();
  const url = (raw) => { try { const parsed = new URL(raw); return /^https?:$/.test(parsed.protocol) ? parsed.toString() : null; } catch { return null; } };
  const image = value('image') ? url(value('image')) : null;
  const link = value('link') ? url(value('link')) : null;
  if ((value('image') && !image) || (value('link') && !link)) {
    return form.editReply({ embeds: [embeds.error('Links must be full URLs starting with https://.')] });
  }

  const key = Object.keys(TEMPLATES).find((name) => TEMPLATES[name] === template);
  const file = brand.art(`announce-${key}`);
  const icon = brand.guildIcon(interaction.guild);
  const body = brand.embed({ color: template.color, section: 'Announcement', iconURL: icon })
    .setAuthor({ name: interaction.guild.name, iconURL: icon ?? undefined })
    .setTitle(`${template.title.split(' ')[0]} ${value('title')}`.slice(0, 256))
    .setDescription(value('body'))
    .setTimestamp();
  if (image) body.setImage(image);

  const posted = await target.send({
    content: ping ? `${ping}` : undefined,
    embeds: [...(file ? [brand.header(file, template.color)] : []), body],
    files: file ? [{ attachment: file.data, name: file.name }] : [],
    components: link ? [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setURL(link).setLabel(value('linkLabel') || 'Learn more').setStyle(ButtonStyle.Link),
    )] : [],
    allowedMentions: ping ? { roles: [ping.id] } : { parse: [] },
  });

  return form.editReply({ embeds: [embeds.success(`Announcement posted in ${target}. [View it](${posted.url})`)] });
}

async function editPanel(interaction) {
  const key = interaction.options.getString('panel');
  const config = await serverConfig.getConfig(interaction.guildId, { fresh: true });
  const current = config.options.panelText?.[key] ?? {};
  const id = `server:edit:${interaction.id}`;

  await interaction.showModal(new ModalBuilder().setCustomId(id).setTitle(`Edit the ${key} panel`).addComponents(
    input('title', 'Title (empty = default)', TextInputStyle.Short, { max: 200, value: current.title }),
    input('description', 'Intro text (empty = default)', TextInputStyle.Paragraph, { max: 3500, value: current.description }),
  ));

  const form = await interaction.awaitModalSubmit({ time: FORM_TIMEOUT_MS, filter: (m) => m.customId === id && m.user.id === interaction.user.id }).catch(() => null);
  if (!form) return undefined;
  await form.deferReply({ flags: MessageFlags.Ephemeral });

  const title = form.fields.getTextInputValue('title').trim();
  const description = form.fields.getTextInputValue('description').trim();
  const panelText = { ...(config.options.panelText ?? {}) };
  if (title || description) panelText[key] = { title: title || null, description: description || null };
  else delete panelText[key];

  await serverConfig.merge(interaction.guildId, 'options', { panelText });
  try {
    const message = await panels.publish(interaction.client.rest, interaction.guildId, key);
    return form.editReply({ embeds: [embeds.success(`Saved and republished. [View the ${key} panel](https://discord.com/channels/${interaction.guildId}/${message.channel_id}/${message.id})`)] });
  } catch (error) {
    return form.editReply({ embeds: [embeds.warning(`Saved, but the panel couldn't be republished: ${error.message}`)] });
  }
}

async function setChannel(interaction) {
  const key = interaction.options.getString('key');
  const channel = interaction.options.getChannel('channel');
  if (!CHANNEL_KEYS.some((item) => item.key === key)) {
    return interaction.editReply({ embeds: [embeds.error(`\`${key}\` isn't a known channel key. Pick one from the list.`)] });
  }
  await serverConfig.merge(interaction.guildId, 'channels', { [key]: channel.id });
  return interaction.editReply({ embeds: [embeds.success(`\`${key}\` now points at ${channel}. Republish panels with \`/server publish\` to update links.`)] });
}

async function setRole(interaction) {
  const key = interaction.options.getString('key');
  const role = interaction.options.getRole('role');
  const spec = ROLES.find((item) => item.key === key);
  if (!spec) return interaction.editReply({ embeds: [embeds.error(`\`${key}\` isn't a known role key. Pick one from the list.`)] });
  if (role.managed || role.id === interaction.guildId) {
    return interaction.editReply({ embeds: [embeds.error('That role is managed by Discord or an integration and can\'t be used here.')] });
  }
  await serverConfig.merge(interaction.guildId, 'roles', { [key]: spec.multi ? [role.id] : role.id });
  return interaction.editReply({ embeds: [embeds.success(`\`${key}\` is now ${role}.`)] });
}

// ── Definition ──────────────────────────────────────────────────────────────

module.exports = {
  cooldown: 3,

  data: new SlashCommandBuilder()
    .setName('server')
    .setDescription('Run the server: panels, announcements, tickets, stats and settings')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('status').setDescription('Check every channel, role, panel and permission the server setup uses'))
    .addSubcommand((sub) => sub.setName('stats').setDescription('Members, verification, VIP, tickets and picks at a glance'))
    .addSubcommand((sub) => sub.setName('tickets').setDescription('List open support tickets'))
    .addSubcommand((sub) => sub
      .setName('publish')
      .setDescription('Post or refresh the welcome, rules, guide, FAQ, role, ticket and VIP panels')
      .addStringOption((option) => option.setName('panel').setDescription('Which panel').setRequired(true)
        .addChoices({ name: 'All panels', value: 'all' }, ...PANEL_CHOICES.map((key) => ({ name: key, value: key })))))
    .addSubcommand((sub) => sub
      .setName('announce')
      .setDescription('Publish a branded announcement')
      .addStringOption((option) => option.setName('template').setDescription('Announcement style').setRequired(true)
        .addChoices(...Object.entries(TEMPLATES).map(([value, item]) => ({ name: item.label, value }))))
      .addChannelOption((option) => option.setName('channel').setDescription('Where to post (default: announcements)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false))
      .addRoleOption((option) => option.setName('ping').setDescription('Role to mention').setRequired(false)))
    .addSubcommand((sub) => sub
      .setName('edit-panel')
      .setDescription('Change a panel\'s title and intro text')
      .addStringOption((option) => option.setName('panel').setDescription('Which panel').setRequired(true)
        .addChoices(...PANEL_CHOICES.map((key) => ({ name: key, value: key })))))
    .addSubcommand((sub) => sub
      .setName('set-channel')
      .setDescription('Point a part of the server setup at a channel')
      .addStringOption((option) => option.setName('key').setDescription('Which part').setAutocomplete(true).setRequired(true))
      .addChannelOption((option) => option.setName('channel').setDescription('The channel').setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('set-role')
      .setDescription('Point a part of the server setup at a role')
      .addStringOption((option) => option.setName('key').setDescription('Which part').setAutocomplete(true).setRequired(true))
      .addRoleOption((option) => option.setName('role').setDescription('The role').setRequired(true))),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const list = interaction.options.getSubcommand() === 'set-role' ? ROLE_KEYS : CHANNEL_KEYS;
    await interaction.respond(list
      .filter((item) => `${item.key} ${item.name}`.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((item) => ({ name: `${item.name} (${item.key})`.slice(0, 100), value: item.key })));
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    // These two open a form, which must be the first response.
    if (sub === 'announce') return announce(interaction);
    if (sub === 'edit-panel') return editPanel(interaction);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'status') return status(interaction);
    if (sub === 'stats') return stats(interaction);
    if (sub === 'tickets') return openTickets(interaction);
    if (sub === 'publish') return publish(interaction);
    if (sub === 'set-channel') return setChannel(interaction);
    if (sub === 'set-role') return setRole(interaction);
    return interaction.editReply({ embeds: [embeds.error('Unknown subcommand.')] });
  },
};

module.exports.TEMPLATES = TEMPLATES;
