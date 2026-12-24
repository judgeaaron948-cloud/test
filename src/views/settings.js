'use strict';

/**
 * The /config dashboard: every setting on one card, changed in place with
 * channel and role pickers, toggle buttons, a reminder menu and a unit value
 * form. Each change is saved at once and the card redraws.
 *
 * Only members with Manage Server can change anything; the card is private
 * to the admin who opened it.
 */

const {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('../lib/ui');
const { COLORS } = require('../config/constants');
const views = require('../lib/views');
const v2 = require('../lib/v2');
const fmt = require('../lib/format');
const { mention } = require('../lib/mentions');
const { getSettings, updateSettings, playsChannelId } = require('../lib/settings');
const { missingChannelPermissions } = require('../lib/permissions');

const REMINDER_HOURS = [0, 3, 6, 12, 24, 48, 72];
const POST_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

let view;

const canManage = (interaction) => Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
const onOff = (value) => (value ? 'on' : 'off');

/** A redraw for an update: V2 flag only, and no files key. */
const asUpdate = (payload) => {
  const { files, flags, ...rest } = payload;
  void files; void flags;
  return { ...rest, flags: MessageFlags.IsComponentsV2 };
};

async function render(ctx, state, { note = null } = {}) {
  const { client, guild, guildId, owner } = ctx;
  const s = await getSettings(guildId, { fresh: true });
  const plays = playsChannelId(s);
  const remindersOn = s?.reminderHours > 0 && s?.reminderMode !== 'off';
  const id = (op) => view.id(owner, state, op);

  const card = v2.card(plays ? COLORS.success : COLORS.warning);
  card.section([
    '## ⚙️ BetBuddies settings',
    `-# ${fmt.clean(guild?.name ?? 'This server')} · changes save as soon as you make them`,
    plays
      ? `✅ Ready. Cappers can post with ${mention(client, 'betslip')}.`
      : '⚠️ **No plays channel set.** Pick one below before cappers can post.',
  ].join('\n'), { thumbnail: guild?.iconURL?.({ extension: 'png', size: 128 }) ?? undefined });
  if (note) card.text(note);

  card.divider();
  card.text('### 📌 Channels', `**Plays** · ${plays ? `<#${plays}>` : '*not set*'} · where new picks are posted`,
    `**Results** · ${s?.resultsChannelId ? `<#${s.resultsChannelId}>` : '*not set*'} · graded results and recaps`);
  const playsMenu = new ChannelSelectMenuBuilder().setCustomId(id('!plays')).setPlaceholder('Choose the plays channel')
    .setChannelTypes(...POST_TYPES).setMinValues(1).setMaxValues(1);
  if (plays) playsMenu.setDefaultChannels(plays);
  const resultsMenu = new ChannelSelectMenuBuilder().setCustomId(id('!results')).setPlaceholder('Choose the results channel (clear to turn off)')
    .setChannelTypes(...POST_TYPES).setMinValues(0).setMaxValues(1);
  if (s?.resultsChannelId) resultsMenu.setDefaultChannels(s.resultsChannelId);
  card.row(playsMenu);
  card.row(resultsMenu);

  card.text('### 👥 Roles', `**Ping on new pick** · ${s?.pingRoleId ? `<@&${s.pingRoleId}>` : '*nobody*'}`,
    `**Capper role** · ${s?.capperRoleId ? `<@&${s.capperRoleId}>` : '*not set*'} · members with it can post without ${mention(client, 'addcapper')}`);
  const pingMenu = new RoleSelectMenuBuilder().setCustomId(id('!ping')).setPlaceholder('Role to ping on new picks (clear for none)').setMinValues(0).setMaxValues(1);
  if (s?.pingRoleId) pingMenu.setDefaultRoles(s.pingRoleId);
  const capperMenu = new RoleSelectMenuBuilder().setCustomId(id('!capper')).setPlaceholder('Capper role (clear for none)').setMinValues(0).setMaxValues(1);
  if (s?.capperRoleId) capperMenu.setDefaultRoles(s.capperRoleId);
  card.row(pingMenu);
  card.row(capperMenu);

  const tailing = s?.allowTailing !== false;
  card.text('### ⚙️ Options',
    `**Reminders** · ${remindersOn ? `after ${s.reminderHours}h, ${s.reminderMode === 'dm' ? 'by direct message' : 'in the results channel'}` : '*off*, ungraded picks stay out of every stat'}`,
    `**Unit value** · ${s?.unitValue > 0 ? `1 unit = ${fmt.currency(s.unitValue, s.currencySymbol || '$')}` : '*units only*'}`);
  const toggle = (op, label, on) => new ButtonBuilder().setCustomId(id(op)).setLabel(`${label}: ${onOff(on)}`)
    .setEmoji(on ? 'b_check' : 'b_cancel').setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary);
  card.row(
    toggle('!tailing', 'Tailing', tailing),
    toggle('!image', 'Screenshot required', Boolean(s?.requireImage)),
    toggle('!thread', 'Auto-thread', Boolean(s?.autoThread)),
  );
  card.row(new StringSelectMenuBuilder().setCustomId(id('!remind')).setPlaceholder('Grading reminders')
    .addOptions(REMINDER_HOURS.map((hours) => ({
      label: hours ? `Remind after ${hours} hours` : 'No reminders',
      value: String(hours),
      emoji: hours ? '⏳' : '❌',
      default: remindersOn ? s.reminderHours === hours : hours === 0,
    }))));
  card.row(
    new ButtonBuilder().setCustomId(id('!where')).setLabel(s?.reminderMode === 'channel' ? 'Reminders go to: channel' : 'Reminders go to: DM')
      .setEmoji('b_bell').setStyle(ButtonStyle.Secondary).setDisabled(!remindersOn),
    new ButtonBuilder().setCustomId(id('!unit')).setLabel('Set unit value').setEmoji('b_coins').setStyle(ButtonStyle.Secondary),
  );
  return card.toMessage();
}

/** Save a change and redraw, or explain why it was refused. */
async function apply(interaction, ctx, state, patch, note) {
  if (!canManage(interaction)) {
    return interaction.reply(v2.notice('Only members with **Manage Server** can change settings.', { kind: 'warning' }).toMessage({ ephemeral: true }));
  }
  if (patch) await updateSettings(interaction.guildId, patch);
  return interaction.update(asUpdate(await render(ctx, state, { note })));
}

async function setChannel(interaction, ctx, state, field) {
  const id = interaction.values?.[0] ?? null;
  if (!id) return apply(interaction, ctx, state, { [field]: null }, '✅ Results channel cleared.');
  const channel = interaction.guild.channels.cache.get(id) ?? await interaction.guild.channels.fetch(id).catch(() => null);
  const missing = channel ? missingChannelPermissions(channel, interaction.guild) : ['View Channel'];
  if (missing.length) return apply(interaction, ctx, state, null, `❌ I cannot post in <#${id}>. Grant me **${missing.join(', ')}** there first.`);
  // The legacy field stays in step so an older running instance still works.
  const patch = field === 'playsChannelId' ? { playsChannelId: id, logsChannelId: id } : { resultsChannelId: id };
  return apply(interaction, ctx, state, patch, field === 'playsChannelId' ? `✅ New picks will be posted in <#${id}>.` : `✅ Results and recaps will go to <#${id}>.`);
}

async function setRole(interaction, ctx, state, field) {
  const id = interaction.values?.[0] ?? null;
  let note = id ? `✅ Saved <@&${id}>.` : '✅ Cleared.';
  if (id && field === 'pingRoleId') {
    const role = interaction.guild.roles.cache.get(id);
    const canMentionEveryone = interaction.guild.members.me?.permissions?.has(PermissionFlagsBits.MentionEveryone) ?? false;
    if (role && !role.mentionable && !canMentionEveryone) {
      note = `⚠️ Saved <@&${id}>, but it is not mentionable and I lack **Mention Everyone**, so the ping may not notify anyone.`;
    }
  }
  return apply(interaction, ctx, state, { [field]: id }, note);
}

function unitModal(ctx, state, settings) {
  const amount = new TextInputBuilder().setCustomId('amount').setLabel('Cash value of one unit (0 for units only)')
    .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true).setPlaceholder('50');
  if (settings?.unitValue > 0) amount.setValue(String(settings.unitValue));
  const symbol = new TextInputBuilder().setCustomId('symbol').setLabel('Currency symbol').setStyle(TextInputStyle.Short)
    .setMaxLength(3).setRequired(false).setValue(settings?.currencySymbol || '$');
  return new ModalBuilder().setCustomId(view.id(ctx.owner, state, '!unitsave')).setTitle('Unit value')
    .addComponents(new ActionRowBuilder().addComponents(amount), new ActionRowBuilder().addComponents(symbol));
}

view = views.define('settings', {
  keys: [],
  render: (ctx, state) => render(ctx, state),
  actions: {
    plays: (i, ctx, state) => setChannel(i, ctx, state, 'playsChannelId'),
    results: (i, ctx, state) => setChannel(i, ctx, state, 'resultsChannelId'),
    ping: (i, ctx, state) => setRole(i, ctx, state, 'pingRoleId'),
    capper: (i, ctx, state) => setRole(i, ctx, state, 'capperRoleId'),
    async tailing(i, ctx, state) {
      const s = await getSettings(i.guildId, { fresh: true });
      return apply(i, ctx, state, { allowTailing: s?.allowTailing === false }, null);
    },
    async image(i, ctx, state) {
      const s = await getSettings(i.guildId, { fresh: true });
      return apply(i, ctx, state, { requireImage: !s?.requireImage }, null);
    },
    async thread(i, ctx, state) {
      const s = await getSettings(i.guildId, { fresh: true });
      return apply(i, ctx, state, { autoThread: !s?.autoThread }, null);
    },
    async remind(i, ctx, state) {
      const hours = Number(i.values?.[0]) || 0;
      const s = await getSettings(i.guildId, { fresh: true });
      const mode = hours === 0 ? 'off' : (s?.reminderMode === 'channel' ? 'channel' : 'dm');
      return apply(i, ctx, state, { reminderHours: hours, reminderMode: mode },
        hours ? `✅ Cappers get a nudge about picks still pending after ${hours} hours.` : '⚠️ Reminders are off. Picks nobody grades stay out of every stat.');
    },
    async where(i, ctx, state) {
      const s = await getSettings(i.guildId, { fresh: true });
      return apply(i, ctx, state, { reminderMode: s?.reminderMode === 'channel' ? 'dm' : 'channel' }, null);
    },
    async unit(i, ctx, state) {
      if (!canManage(i)) return apply(i, ctx, state, null, null);
      return i.showModal(unitModal(ctx, state, await getSettings(i.guildId, { fresh: true })));
    },
    async unitsave(i, ctx, state) {
      const amount = Number(String(i.fields.getTextInputValue('amount')).replace(/[^0-9.]/g, ''));
      const symbol = (i.fields.getTextInputValue('symbol') || '$').trim().slice(0, 3) || '$';
      if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) {
        return apply(i, ctx, state, null, '❌ The unit value must be a number between 0 and 1,000,000.');
      }
      return apply(i, ctx, state, { unitValue: amount, currencySymbol: symbol },
        amount > 0 ? `✅ One unit is now worth ${fmt.currency(amount, symbol)}.` : '✅ Stats will show units only.');
    },
  },
});

module.exports = { ...view, render };
