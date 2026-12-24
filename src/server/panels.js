'use strict';

/**
 * The persistent panels: the welcome, rules, guide, FAQ, role, ticket and VIP
 * messages that live in their channels, plus the private replies their
 * buttons open.
 *
 * Every button and menu carries a fixed custom ID that the component router
 * handles, so they keep working after a restart. Publishing edits the existing
 * panel message when there is one, so running it again never duplicates.
 */

const {
  ActionRowBuilder,
  ButtonStyle,
  MessageFlags,
  Routes,
} = require('discord.js');
const { ButtonBuilder, StringSelectMenuBuilder } = require('../lib/ui');

const brand = require('./brand');
const serverConfig = require('./config');
const { SPORTS, ALERTS } = require('./layout');
const { TICKET_TYPES } = require('./tickets');

const { COLOR, channel: ch, role } = brand;

const button = (id, label, emoji, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);

const linkButton = (url, label, emoji) =>
  new ButtonBuilder().setURL(url).setLabel(label).setEmoji(emoji).setStyle(ButtonStyle.Link);

const row = (...parts) => new ActionRowBuilder().addComponents(...parts);

const channelUrl = (guildId, config, key) => (config.channels[key] ? `https://discord.com/channels/${guildId}/${config.channels[key]}` : null);

/** Editable panel text: /server edit-panel stores overrides in options. */
const text = (config, panel, field, fallback) => config.options?.panelText?.[panel]?.[field] || fallback;

// ── Ticket and role components, shared by panels and private replies ──────

function ticketButtons() {
  return [row(...Object.entries(TICKET_TYPES).map(([type, meta]) => button(`ticket:open:${type}`, meta.label, meta.emoji, meta.style)))];
}

/** The two role menus; `current` pre-selects what a member already has. */
function roleMenus(config, current = new Set()) {
  const menu = (id, placeholder, items) => {
    const options = items
      .filter((item) => config.roles[item.key])
      .map((item) => ({
        label: item.label,
        value: item.key,
        emoji: item.emoji,
        description: item.description,
        default: current.has(config.roles[item.key]),
      }));
    if (!options.length) return null;
    return row(new StringSelectMenuBuilder()
      .setCustomId(id)
      .setPlaceholder(placeholder)
      .setMinValues(0)
      .setMaxValues(options.length)
      .addOptions(options));
  };

  return [
    menu('roles:sports', '🏟️ Pick the sports you follow', SPORTS),
    menu('roles:alerts', '🔔 Pick the alerts you want', ALERTS),
    row(
      button('hub:vip', 'How to get VIP', '💎'),
      button('roles:clear', 'Clear my roles', '🧹'),
    ),
  ].filter(Boolean);
}

// ── Panels ──────────────────────────────────────────────────────────────────

const PANELS = {
  welcome: {
    channel: 'welcome',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('welcome');
      const body = brand.embed({ section: 'Welcome', iconURL: icon })
        .setAuthor({ name: guild.name, iconURL: icon ?? undefined })
        .setTitle(text(config, 'welcome', 'title', 'Welcome to BetBuddies'))
        .setDescription(text(config, 'welcome', 'description', [
          'The home of honest picks. Our cappers post every pick as a betslip, grade it when the game ends, '
            + 'and the bot keeps the record. No deleted losses, no edited screenshots: just results anyone can check.',
          '',
          'New here? Press **Get Started**.',
        ].join('\n')))
        .addFields(
          { name: '🆓 Free picks', value: `Daily picks in ${ch(config, 'free_picks')}, tracked to the unit.`, inline: true },
          { name: '💎 VIP', value: `Premium picks, results and a private lounge in ${ch(config, 'vip_picks')}.`, inline: true },
          brand.spacer(),
          { name: '📈 Real records', value: 'Every capper\'s profit, ROI and streaks, rebuilt from graded slips.', inline: true },
          { name: '🤝 Community', value: `Sweat the games with people who take betting seriously in ${ch(config, 'general')}.`, inline: true },
          brand.spacer(),
          {
            name: '📍 Start here',
            value: [
              `**1.** Read ${ch(config, 'rules')} and press **Agree & Continue**`,
              `**2.** Pick your sports in ${ch(config, 'role_selection')}`,
              `**3.** Catch the next pick in ${ch(config, 'free_picks')}`,
            ].join('\n'),
          },
        );

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), body],
        components: [row(
          button('hub:start', 'Get Started', '🚀', ButtonStyle.Primary),
          button('hub:rules', 'Read Rules', '📜'),
          button('hub:roles', 'Choose Roles', '🎭'),
          button('hub:support', 'Get Support', '🎫'),
        )],
      };
    },
  },

  rules: {
    channel: 'rules',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('rules');
      const rules = brand.embed({ section: 'Rules', iconURL: icon })
        .setTitle(text(config, 'rules', 'title', 'Community Rules'))
        .setDescription(text(config, 'rules', 'description',
          'Keep BetBuddies a place people trust. Breaking these rules gets you warned, timed out or removed.'))
        .addFields(
          { name: '1 · Respect everyone', value: 'No harassment, hate speech, threats or personal attacks. Argue with the pick, not the person.' },
          { name: '2 · No spam or self-promotion', value: 'No ads, invite links, referral codes or unsolicited DMs without staff approval.' },
          { name: '3 · No misleading claims', value: 'No fake or edited slips, and no claiming results you didn\'t have. Every pick here is tracked for a reason.' },
          { name: '4 · No outside paid picks', value: 'Selling picks or services outside BetBuddies VIP isn\'t allowed.' },
          { name: '5 · Right channel, right topic', value: `Picks go through the bot, chat goes in ${ch(config, 'general')}, and help goes in ${ch(config, 'open_ticket')}.` },
          { name: '6 · Protect privacy', value: 'Never share anyone\'s personal information, including your own account details.' },
          { name: '7 · Follow Discord\'s rules', value: 'Discord\'s Terms of Service and Community Guidelines apply here too.' },
          { name: '⚖️ Enforcement', value: '⚠️ Warning → ⏳ Timeout → 🚫 Removal. Serious violations skip straight to a ban.' },
        );

      const disclaimer = brand.embed({ color: COLOR.amber })
        .setTitle('⚠️ Betting Disclaimer')
        .setDescription([
          'BetBuddies shares opinions and tracks results for entertainment and education. Nothing here is financial '
            + 'advice or a guarantee, and past results don\'t predict future ones.',
          '',
          '• Only bet if you are of legal age where you live (18+ or 21+).',
          '• Only stake what you can afford to lose, and follow your local laws.',
          '• Need help? Call **1-800-GAMBLER** (US) or visit **begambleaware.org** (UK).',
        ].join('\n'));

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), rules, disclaimer],
        components: [row(button('verify:agree', 'Agree & Continue', '✅', ButtonStyle.Success))],
      };
    },
  },

  guide: {
    channel: 'guide',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('guide');
      const body = brand.embed({ section: 'How to use', iconURL: icon })
        .setTitle(text(config, 'guide', 'title', 'How BetBuddies Works'))
        .setDescription(text(config, 'guide', 'description',
          'Six steps from new member to regular. Press a button for the details; only you will see them.'))
        .addFields(
          { name: '1 · Find your way', value: '📌 **START HERE** has the essentials, 🏆 **HQ** is for chat, and 📊 **SPORTS & PICKS** is where picks drop.' },
          { name: '2 · Pick your roles', value: `Choose sports and alerts in ${ch(config, 'role_selection')} so you only get pinged for what you follow.` },
          { name: '3 · Get free picks', value: `Free picks land in ${ch(config, 'free_picks')}, and every graded result goes to ${ch(config, 'results')}.` },
          { name: '4 · Go VIP', value: `VIP members get ${ch(config, 'vip_picks')}, VIP results and a private lounge.` },
          { name: '5 · Get help', value: `Open a private ticket in ${ch(config, 'open_ticket')}. Only you and staff can see it.` },
          { name: '6 · Join in', value: `Talk games in ${ch(config, 'sports_talk')}, share slips in ${ch(config, 'wins_losses')}, and run bot commands in ${ch(config, 'bot_commands')}.` },
        );

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), body],
        components: [
          row(
            button('hub:guide:navigate', 'Navigate', '🧭'),
            button('hub:guide:roles', 'Roles', '🎭'),
            button('hub:guide:free', 'Free Picks', '🆓'),
            button('hub:guide:vip', 'VIP', '💎'),
            button('hub:guide:support', 'Support', '🎫'),
          ),
          row(button('hub:guide:community', 'Community', '💬'), button('hub:guide:bot', 'Bot Commands', '🤖')),
        ],
      };
    },
  },

  faq: {
    channel: 'faq',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('faq');
      const body = brand.embed({ section: 'FAQ', iconURL: icon })
        .setTitle(text(config, 'faq', 'title', 'Frequently Asked Questions'))
        .setDescription(text(config, 'faq', 'description', 'Pick a question below. Only you will see the answer.'))
        .addFields({ name: 'Still stuck?', value: `Open a ticket in ${ch(config, 'open_ticket')} and the team will help.` });

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), body],
        components: [row(new StringSelectMenuBuilder()
          .setCustomId('hub:faq')
          .setPlaceholder('❓ Choose a question')
          .addOptions(Object.entries(FAQ).map(([value, item]) => ({ label: item.q, value, emoji: item.emoji }))))],
      };
    },
  },

  roles: {
    channel: 'role_selection',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('roles');
      const list = (items) => items.filter((item) => config.roles[item.key]).map((item) => role(config, item.key)).join(' ') || '`not set up`';
      const body = brand.embed({ section: 'Roles', iconURL: icon })
        .setTitle(text(config, 'roles', 'title', 'Choose Your Roles'))
        .setDescription(text(config, 'roles', 'description',
          'Pick the sports you follow and the alerts you want. Change them any time; choose nothing in a menu to clear it.'))
        .addFields(
          { name: '🏟️ Sports', value: list(SPORTS) },
          { name: '🔔 Alerts', value: list(ALERTS) },
          { name: '💎 VIP', value: 'VIP isn\'t self-assigned. Press **How to get VIP** to find out how to join.' },
        );

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), body],
        components: roleMenus(config),
      };
    },
  },

  tickets: {
    channel: 'open_ticket',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('tickets');
      const body = brand.embed({ section: 'Support', iconURL: icon })
        .setTitle(text(config, 'tickets', 'title', 'Support Center'))
        .setDescription(text(config, 'tickets', 'description',
          'Need a hand? Open a private ticket and the team will get back to you. Only you and staff can see it.'))
        .addFields(
          ...Object.values(TICKET_TYPES).map((meta) => ({ name: `${meta.emoji} ${meta.label}`, value: meta.blurb, inline: true })),
          brand.spacer(),
          { name: 'Before you open one', value: `Check ${ch(config, 'faq')} first. You can have one open ticket at a time, so put everything in it.` },
        );

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file)] : []), body],
        components: ticketButtons(),
      };
    },
  },

  vip: {
    channel: 'vip_announcements',
    build({ config, guild }) {
      const icon = brand.guildIcon(guild);
      const file = brand.art('vip');
      const body = brand.embed({ color: COLOR.amber, section: 'VIP', iconURL: icon })
        .setTitle(text(config, 'vip', 'title', 'Welcome to VIP'))
        .setDescription(text(config, 'vip', 'description', 'You\'re in the room where the premium picks drop. Here\'s where everything lives.'))
        .addFields(
          { name: '💎 VIP picks', value: ch(config, 'vip_picks'), inline: true },
          { name: '📊 VIP results', value: ch(config, 'vip_results'), inline: true },
          brand.spacer(),
          { name: '💬 VIP lounge', value: ch(config, 'vip_discussion'), inline: true },
          { name: '🔊 VIP voice', value: ch(config, 'voice_vip'), inline: true },
          brand.spacer(),
          { name: '🎫 VIP support', value: 'Questions about your membership? Open a VIP ticket any time.' },
        );

      return {
        files: file ? [file] : [],
        embeds: [...(file ? [brand.header(file, COLOR.amber)] : []), body],
        components: [row(button('ticket:open:vip', 'VIP Support', '💎', ButtonStyle.Success))],
      };
    },
  },
};

// ── Private replies behind the buttons ──────────────────────────────────────

const FAQ = {
  what: { emoji: '🎟️', q: 'What is BetBuddies?', a: (c) => `A sports betting community built around honest tracking. Cappers post picks as betslips, grade them when the game ends, and the BetBuddies bot keeps every record, so you can see who is actually winning. Start in ${ch(c, 'welcome')}.` },
  picks: { emoji: '🧾', q: 'How do picks work?', a: (c) => `Each pick is posted by the bot with the stake, the odds and what it returns. When the game ends the capper grades it Win, Push or Loss, and the result goes to ${ch(c, 'results')}. Tail or fade any pick with its buttons.` },
  free: { emoji: '🆓', q: 'Where are free picks posted?', a: (c) => `In ${ch(c, 'free_picks')}. Turn on **Pick Alerts** in ${ch(c, 'role_selection')} to get pinged when one drops.` },
  vip: { emoji: '💎', q: 'How does VIP work?', a: (c) => `VIP members get premium picks in ${ch(c, 'vip_picks')}, their results in ${ch(c, 'vip_results')}, a private lounge and VIP voice. To join, open a **VIP Support** ticket in ${ch(c, 'open_ticket')}.` },
  record: { emoji: '📈', q: 'Can I trust the records?', a: () => 'Yes. Every number is rebuilt from the graded betslips, nothing is typed in by hand, and graded picks can\'t be edited. Run `/capperstats` or `/leaderboard` to check anyone.' },
  support: { emoji: '🎫', q: 'How do I get support?', a: (c) => `Open a private ticket in ${ch(c, 'open_ticket')}. Choose the type that fits; only you and staff can see it, and you get a transcript when it closes.` },
  report: { emoji: '🚩', q: 'How do I report an issue?', a: (c) => `For a member breaking the rules or a bug in the bot, open a ticket in ${ch(c, 'open_ticket')} with screenshots. Please don't call people out in public channels.` },
  bot: { emoji: '🤖', q: 'What can the bot do?', a: (c) => `Track picks, grade them, and show profiles, leaderboards, streaks and recaps. Try \`/mystats\`, \`/leaderboard\`, \`/odds\` and \`/help\` in ${ch(c, 'bot_commands')}.` },
};

const GUIDE = {
  navigate: { title: '🧭 Finding your way', body: (c) => [
    `**📌 START HERE** · ${ch(c, 'welcome')}, ${ch(c, 'rules')}, ${ch(c, 'announcements')}, ${ch(c, 'faq')}`,
    `**🏆 HQ** · ${ch(c, 'general')}, ${ch(c, 'sports_talk')}, ${ch(c, 'betting_talk')}, ${ch(c, 'wins_losses')}`,
    `**📊 SPORTS & PICKS** · ${ch(c, 'free_picks')}, ${ch(c, 'live_betting')}, ${ch(c, 'results')}`,
    `**💎 VIP** · ${ch(c, 'vip_picks')}, ${ch(c, 'vip_discussion')}`,
    `**🎫 SUPPORT** · ${ch(c, 'open_ticket')}`,
  ].join('\n') },
  roles: { title: '🎭 Picking roles', body: (c) => `Open ${ch(c, 'role_selection')} and choose your sports and alerts from the menus. Pick again to change them; choose nothing to clear a menu. Sports roles keep you in the loop, and alert roles decide what pings you.` },
  free: { title: '🆓 Free picks', body: (c) => `Free picks are posted in ${ch(c, 'free_picks')} with the stake, odds and payout. Press **Tail** to follow one or **Fade** to bet against it. Graded results go to ${ch(c, 'results')}, and you can discuss them in ${ch(c, 'pick_discussion')}.` },
  vip: { title: '💎 VIP', body: (c) => `VIP unlocks ${ch(c, 'vip_picks')}, ${ch(c, 'vip_results')}, the VIP lounge and VIP voice. To join or ask about your membership, open a **VIP Support** ticket in ${ch(c, 'open_ticket')}.` },
  support: { title: '🎫 Support tickets', body: (c) => `Press a button in ${ch(c, 'open_ticket')}, describe what you need, and a private channel opens for you and the team. Close it when you're done and you'll get a transcript.` },
  community: { title: '💬 Joining in', body: (c) => `Say hi in ${ch(c, 'general')}, talk games in ${ch(c, 'sports_talk')}, strategy in ${ch(c, 'betting_talk')}, and post your slips in ${ch(c, 'wins_losses')}. Got an idea? ${ch(c, 'suggestions')}.` },
  bot: { title: '🤖 Bot commands', body: (c) => `Run commands in ${ch(c, 'bot_commands')}: \`/mystats\` for your record, \`/leaderboard\` for the rankings, \`/capperstats\` for any capper, \`/odds\` to work out a price, and \`/help\` for everything else.` },
};

const ephemeral = (embed, components = []) => ({ embeds: [embed], components, flags: MessageFlags.Ephemeral });

const replies = {
  start(config, guildId) {
    const rulesUrl = channelUrl(guildId, config, 'rules');
    return ephemeral(
      brand.embed({ section: 'Getting started' })
        .setTitle('🚀 Let\'s get you set up')
        .setDescription([
          `**1.** Read the rules in ${ch(config, 'rules')} and press **Agree & Continue**. That unlocks the community channels.`,
          '**2.** Pick your sports and alerts with **Choose Roles** below.',
          `**3.** Catch free picks in ${ch(config, 'free_picks')} and say hi in ${ch(config, 'general')}.`,
          `**4.** Stuck? Open a ticket in ${ch(config, 'open_ticket')}.`,
        ].join('\n')),
      [row(
        ...(rulesUrl ? [linkButton(rulesUrl, 'Go to rules', '📜')] : []),
        button('hub:roles', 'Choose Roles', '🎭', ButtonStyle.Primary),
        button('hub:guide:navigate', 'Tour the server', '🧭'),
      )],
    );
  },

  rules(config) {
    return ephemeral(
      brand.embed({ section: 'Rules' })
        .setTitle('📜 The short version')
        .setDescription([
          'Be respectful, don\'t spam or self-promote, never fake a slip or a result, keep topics in the right channel, '
            + 'and remember that nothing here is financial advice.',
          '',
          `The full rules and betting disclaimer are in ${ch(config, 'rules')}. Agreeing unlocks the server.`,
        ].join('\n')),
      [row(button('verify:agree', 'Agree & Continue', '✅', ButtonStyle.Success))],
    );
  },

  support(config) {
    return ephemeral(
      brand.embed({ section: 'Support' })
        .setTitle('🎫 How can we help?')
        .setDescription(`Choose what it's about and a private ticket opens for you and the team. You can also use the panel in ${ch(config, 'open_ticket')}.`),
      ticketButtons(),
    );
  },

  vip(config) {
    return ephemeral(
      brand.embed({ color: COLOR.amber, section: 'VIP' })
        .setTitle('💎 Getting VIP')
        .setDescription([
          `VIP unlocks premium picks in ${ch(config, 'vip_picks')}, VIP results, a private lounge and VIP voice.`,
          '',
          'VIP is given by the team, so it can\'t be picked as a role. Open a VIP Support ticket and we\'ll get you set up.',
        ].join('\n')),
      [row(button('ticket:open:vip', 'Open a VIP ticket', '💎', ButtonStyle.Success))],
    );
  },

  roles(config, member) {
    const current = new Set(member?.roles?.cache?.keys?.() ?? []);
    return ephemeral(
      brand.embed({ section: 'Roles' })
        .setTitle('🎭 Your roles')
        .setDescription('Your current picks are already selected. Change them and they update straight away.'),
      roleMenus(config, current),
    );
  },

  guide(config, section) {
    const item = GUIDE[section];
    if (!item) return null;
    return ephemeral(brand.embed({ section: 'How to use' }).setTitle(item.title).setDescription(item.body(config)));
  },

  faq(config, key) {
    const item = FAQ[key];
    if (!item) return null;
    return ephemeral(brand.embed({ section: 'FAQ' }).setTitle(`${item.emoji} ${item.q}`).setDescription(item.a(config)));
  },
};

// ── Publishing ──────────────────────────────────────────────────────────────

const UNKNOWN_MESSAGE = 10008;

/**
 * Post a panel, or edit it in place if it is already posted. Returns the
 * message. Works with the bot's own REST client and from scripts.
 */
async function publish(rest, guildId, key) {
  const panel = PANELS[key];
  if (!panel) throw new Error(`Unknown panel "${key}"`);

  const config = await serverConfig.getConfig(guildId, { fresh: true });
  const channelId = config.channels[panel.channel];
  if (!channelId) throw new Error(`No channel is set for "${panel.channel}". Run the layout or /server set-channel first.`);

  const guild = await rest.get(Routes.guild(guildId));
  const { embeds, components, files } = panel.build({ config, guild });
  const body = {
    embeds: embeds.map((embed) => embed.toJSON()),
    components: components.map((component) => component.toJSON()),
    attachments: files.map((file, index) => ({ id: index, filename: file.name })),
    allowed_mentions: { parse: [] },
  };

  const existing = config.panels[key];
  let message = null;
  if (existing?.messageId && existing.channelId === channelId) {
    try {
      message = await rest.patch(Routes.channelMessage(channelId, existing.messageId), { body, files });
    } catch (error) {
      if (error.code !== UNKNOWN_MESSAGE) throw error;
    }
  }
  if (!message) message = await rest.post(Routes.channelMessages(channelId), { body, files });

  await serverConfig.merge(guildId, 'panels', { [key]: { channelId, messageId: message.id } });
  return message;
}

async function publishAll(rest, guildId, { log = () => {} } = {}) {
  const results = [];
  for (const key of Object.keys(PANELS)) {
    try {
      const message = await publish(rest, guildId, key);
      results.push({ key, ok: true, messageId: message.id, channelId: message.channel_id });
      log(`✔ panel ${key}`);
    } catch (error) {
      results.push({ key, ok: false, error: error.message });
      log(`✖ panel ${key}: ${error.message}`);
    }
  }
  return results;
}

module.exports = { PANELS, FAQ, GUIDE, replies, roleMenus, ticketButtons, publish, publishAll };
