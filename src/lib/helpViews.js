'use strict';

/**
 * The /help views, built with Discord's Components V2: each view is one
 * container holding sections, separators and menus.
 *
 *   home      what the bot does, a three-step start, and every section
 *   cat:KEY   one section, with every command and button explained
 *   cmd:NAME  one command: how to run it, its options and subcommands
 *
 * Views are stateless. Each button and menu carries the view it opens and the
 * user who may drive it, so help messages keep working after a restart, and
 * anyone else who clicks gets a private copy instead of changing it.
 */

const {
  ActionRowBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('./ui');
const emoji = require('./emoji');
const customId = require('./customId');
const { mention, ensureCommandIds } = require('./mentions');
const { inviteUrl } = require('./permissions');
const { CATEGORIES } = require('../config/help');

const NAMESPACE = 'help';
const SUBCOMMAND = 1;
const OPTION_TYPES = { 3: 'text', 4: 'whole number', 5: 'true or false', 6: 'user', 7: 'channel', 8: 'role', 9: 'user or role', 10: 'number', 11: 'file' };

const ENTRIES = CATEGORIES.flatMap((category) => category.commands.map((entry) => ({ ...entry, category })));

// ── Small helpers ───────────────────────────────────────────────────────────

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const plain = (value) => String(value ?? '').replace(/[`*]/g, '');
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const firstSentence = (value) => clip(plain(value).split(/(?<=\.)\s/)[0], 100);
/** End a description with exactly one full stop. */
const sentence = (value) => `${String(value ?? '').replace(/[.\s]+$/, '')}.`;

const text = (content) => new TextDisplayBuilder().setContent(emoji.text(content));
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const row = (...parts) => new ActionRowBuilder().addComponents(...parts);
const id = (action, owner, ...args) => customId.build(NAMESPACE, action, owner, ...args);

const findEntry = (name) => ENTRIES.find((entry) => entry.name === name) ?? null;
const findCategory = (key) => CATEGORIES.find((category) => category.key === key) ?? null;
const commandFor = (client, entry) => client.commands?.get(entry.name.split(' ')[0]) ?? null;
const isCommand = (client, entry) => Boolean(commandFor(client, entry));

function avatar(client) {
  return client.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? 'https://cdn.discordapp.com/embed/avatars/0.png';
}

// Entries that are not slash commands are buttons, unless they say they are
// used by mentioning the bot (`kind: 'mention'`).
const isMention = (entry) => entry.kind === 'mention';

function counts(client, category) {
  const commands = category.commands.filter((entry) => isCommand(client, entry)).length;
  const mentions = category.commands.filter((entry) => !isCommand(client, entry) && isMention(entry)).length;
  const buttons = category.commands.length - commands - mentions;
  return [commands && plural(commands, 'command'), buttons && plural(buttons, 'button'), mentions && plural(mentions, '@mention')]
    .filter(Boolean).join(' · ');
}

const payload = (container) => ({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });

// ── Shared controls ─────────────────────────────────────────────────────────

function sectionMenu(owner, current) {
  return row(new StringSelectMenuBuilder()
    .setCustomId(id('go', owner))
    .setPlaceholder('Jump to a section')
    .addOptions(
      { label: 'Home', value: 'home', emoji: '🏠', description: 'What BetBuddies does and how to start', default: current === 'home' },
      ...CATEGORIES.map((category) => ({
        label: category.name,
        value: `cat:${category.key}`,
        emoji: category.emoji,
        description: clip(plain(category.description), 100),
        default: current === `cat:${category.key}`,
      })),
    ));
}

function commandMenu(client, owner, category, current = null) {
  const entries = category.commands.filter((entry) => isCommand(client, entry));
  if (!entries.length) return null;
  return row(new StringSelectMenuBuilder()
    .setCustomId(id('cmd', owner))
    .setPlaceholder('Look up a command')
    .addOptions(entries.map((entry) => ({
      label: `/${entry.name}`,
      value: entry.name,
      emoji: entry.emoji,
      description: firstSentence(entry.description),
      default: entry.name === current,
    }))));
}

// The official site, dashboard and support server, unless the host sets its own.
const SITE_URL = 'https://betbuddies.xyz';
const DASHBOARD = 'https://dashboard.betbuddies.xyz';
const SUPPORT_SERVER = 'https://discord.gg/w9yaBpPaRM';
const siteUrl = () => (process.env.WEBSITE_URL || SITE_URL).replace(/\/+$/, '');
const dashboardUrl = () => (process.env.DASHBOARD_URL || DASHBOARD).replace(/\/+$/, '');
const supportUrl = () => process.env.SUPPORT_URL || SUPPORT_SERVER;

function linkButtons(client) {
  const buttons = [];
  buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`${siteUrl()}/docs/`).setLabel('Docs').setEmoji('📖'));
  buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(dashboardUrl()).setLabel('Dashboard').setEmoji('📊'));
  if (client.user?.id) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(process.env.INVITE_URL || inviteUrl(client.user.id))
      .setLabel('Add to a server').setEmoji('➕'));
  }
  buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(supportUrl()).setLabel('Support server').setEmoji('🛟'));
  return buttons;
}

// ── Views ───────────────────────────────────────────────────────────────────

function home(client, owner) {
  const container = new ContainerBuilder();

  container.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(text([
      '## BetBuddies',
      '**Track every pick. Rank every capper.**',
      'Cappers post picks as betslips, members tail or fade them, and every graded result '
        + 'lands on the record by itself.',
    ].join('\n')))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar(client)).setDescription('BetBuddies')));

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(text([
    '-# GET STARTED',
    `\`1\` ${mention(client, 'config plays-channel')} choose where picks are posted`,
    `\`2\` ${mention(client, 'addcapper')} let a member post picks`,
    `\`3\` ${mention(client, 'betslip')} post the first pick`,
    '-# Steps 1 and 2 need Manage Server.',
  ].join('\n')));
  container.addSeparatorComponents(divider());

  for (const category of CATEGORIES) {
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(text(`${category.emoji} **${category.name}**\n${category.description}\n-# ${counts(client, category)}`))
      .setButtonAccessory(new ButtonBuilder()
        .setCustomId(id('cat', owner, category.key))
        .setLabel('Open')
        .setStyle(ButtonStyle.Secondary)));
  }

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(text(
    `-# ${plural(client.commands?.size ?? 0, 'slash command')} · Look any of them up with ${mention(client, 'help')} and its command option`,
  ));
  const links = linkButtons(client);
  if (links.length) container.addActionRowComponents(row(...links));
  return payload(container);
}

/** One command in a section. Only a restriction is worth a line: everything else is for everyone. */
function entryBlock(client, entry) {
  const title = isCommand(client, entry) ? mention(client, entry.name) : `**${entry.name}**`;
  return [`${entry.emoji} ${title}`, entry.description, entry.permission ? `-# ${entry.permission}` : null].filter(Boolean).join('\n');
}

function categoryView(client, owner, key) {
  const category = findCategory(key) ?? CATEGORIES[0];
  const container = new ContainerBuilder();

  container.addTextDisplayComponents(text(`## ${category.emoji} ${category.name}\n${category.description}`));
  container.addSeparatorComponents(divider());
  for (const entry of category.commands) container.addTextDisplayComponents(text(entryBlock(client, entry)));
  container.addSeparatorComponents(divider());

  const commands = commandMenu(client, owner, category);
  if (commands) container.addActionRowComponents(commands);
  container.addActionRowComponents(sectionMenu(owner, `cat:${category.key}`));
  return payload(container);
}

function optionLine(option) {
  const kind = [OPTION_TYPES[option.type] ?? 'value', option.required ? 'required' : 'optional'].join(', ');
  const choices = option.choices?.length
    ? ` One of: ${clip(option.choices.map((choice) => choice.name).join(', '), 120)}.`
    : '';
  return `\`${option.name}\` · ${kind} · ${sentence(option.description)}${choices}`;
}

const usage = (client, path, options = []) => [
  mention(client, path),
  ...options.map((option) => (option.required ? `\`${option.name}\`` : `\`[${option.name}]\``)),
].join(' ');

function commandView(client, owner, name) {
  const entry = findEntry(name);
  if (!entry) return home(client, owner);

  const container = new ContainerBuilder();
  container.addTextDisplayComponents(text(`## ${entry.emoji} ${isCommand(client, entry) ? `/${entry.name}` : entry.name}\n${entry.description}`));
  container.addSeparatorComponents(divider());

  // Each labelled block is its own text display, so the blocks get a gap between them.
  const blocks = [];
  const command = commandFor(client, entry);
  if (command) {
    const json = command.data.toJSON();
    const sub = entry.name.split(' ')[1];
    const subJson = sub ? json.options?.find((option) => option.type === SUBCOMMAND && option.name === sub) : null;
    const subcommands = subJson ? [] : (json.options ?? []).filter((option) => option.type === SUBCOMMAND);

    if (subcommands.length) {
      blocks.push(['-# SUBCOMMANDS', ...subcommands.map((item) => `${usage(client, `${json.name} ${item.name}`, item.options)}\n-# ${sentence(item.description)}`)]);
    } else {
      const options = (subJson ?? json).options ?? [];
      blocks.push(['-# RUN IT', usage(client, entry.name, options)]);
      if (options.length) blocks.push(['-# OPTIONS', ...options.map(optionLine)]);
    }

    const meta = [entry.permission ?? 'Everyone'];
    if (command.cooldown) meta.push(`${command.cooldown}s cooldown`);
    if (command.guildOnly === false) meta.push('works in DMs');
    blocks.push([`-# ${meta.join(' · ')}`]);
  } else {
    const how = isMention(entry) ? 'mention the bot in a reply, not a slash command' : 'a button on the bot\'s messages, not a slash command';
    blocks.push([`-# ${entry.permission ?? 'Everyone'} · ${how}`]);
  }
  for (const block of blocks) container.addTextDisplayComponents(text(block.join('\n')));
  container.addSeparatorComponents(divider());

  const commands = commandMenu(client, owner, entry.category, entry.name);
  if (commands) container.addActionRowComponents(commands);

  const buttons = [
    new ButtonBuilder().setCustomId(id('cat', owner, entry.category.key)).setLabel(`Back to ${entry.category.name}`).setEmoji('◀').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(id('home', owner)).setLabel('Home').setEmoji('🏠').setStyle(ButtonStyle.Secondary),
  ];
  if (command) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`${siteUrl()}/docs/#cmd-${entry.name.split(' ')[0]}`).setLabel('Read the docs').setEmoji('📖'));
  }
  container.addActionRowComponents(row(...buttons));
  return payload(container);
}

/** Build a view by key: `home`, `cat:KEY` or `cmd:NAME`. */
function render(client, view, owner) {
  if (view?.startsWith('cat:')) return categoryView(client, owner, view.slice(4));
  if (view?.startsWith('cmd:')) return commandView(client, owner, view.slice(4));
  return home(client, owner);
}

/** Entries matching a search, slash commands first, for autocomplete. */
function search(client, query) {
  const needle = String(query ?? '').toLowerCase().replace(/^\//, '').trim();
  return ENTRIES
    .filter((entry) => isCommand(client, entry))
    .map((entry) => {
      const name = entry.name.toLowerCase();
      let score = -1;
      if (!needle) score = 1;
      else if (name.startsWith(needle)) score = 3;
      else if (name.includes(needle)) score = 2;
      else if (plain(entry.description).toLowerCase().includes(needle)) score = 1;
      return { entry, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.entry);
}

module.exports = { NAMESPACE, ENTRIES, render, search, findEntry, findCategory, mention, ensureCommandIds };
