'use strict';

/**
 * Every slash command and button handler, run end to end against a real
 * PostgreSQL database and a fake Discord.
 *
 * Skipped unless TEST_DATABASE_URL is set. Everything is written under a
 * throwaway guild ID and deleted afterwards.
 *
 *   TEST_DATABASE_URL=postgresql://… npm test
 */

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.TEST_DATABASE_URL;

test('commands run end to end', { skip: url ? false : 'set TEST_DATABASE_URL to run', timeout: 300_000 }, async (t) => {
  const { ChannelType, Collection, MessageFlags } = require('discord.js');
  const v2 = require('../src/lib/v2');
  const db = require('../src/lib/db');
  const { Betslip, Capper, Settings } = require('../src/models');
  const { loadCommands } = require('../src/handlers/loadCommands');
  const { handlers } = require('../src/interactions');
  const reminders = require('../src/services/reminders');
  const customId = require('../src/lib/customId');
  const { LIMITS } = require('../src/config/constants');

  const guildId = `cmdtest-${process.pid}-${Date.now()}`;
  let sequence = 0;
  const nextId = () => String(9_100_000_000_000 + (sequence += 1));

  // ── Fake Discord ──────────────────────────────────────────────────────────

  const messages = new Map();
  const embedsChecked = { count: 0 };

  /** Fail on any embed Discord would reject. */
  function checkPayload(payload, label) {
    for (const embed of payload?.embeds ?? []) {
      const json = embed.toJSON ? embed.toJSON() : embed;
      const fields = json.fields ?? [];
      const total = (json.title?.length ?? 0) + (json.description?.length ?? 0)
        + (json.footer?.text?.length ?? 0) + (json.author?.name?.length ?? 0)
        + fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);

      assert.ok((json.description?.length ?? 0) <= LIMITS.embedDescription, `${label}: description too long`);
      assert.ok(fields.length <= LIMITS.embedFields, `${label}: too many fields`);
      for (const field of fields) {
        assert.ok(field.value.length > 0 && field.value.length <= LIMITS.embedFieldValue, `${label}: field "${field.name}"`);
      }
      assert.ok(total <= LIMITS.embedTotal, `${label}: embed total ${total}`);
      embedsChecked.count += 1;
    }
    for (const row of payload?.components ?? []) (row.toJSON ? row.toJSON() : row);
    // Components V2 views: Discord's 40-component and 4000-character limits.
    if (payload?.flags && (Number(payload.flags) & MessageFlags.IsComponentsV2)) {
      const { problems } = v2.check(payload);
      assert.deepEqual(problems, [], `${label}: ${problems.join(', ')}`);
      assert.ok(!payload.embeds?.length && !payload.content, `${label}: a V2 message cannot carry embeds or content`);
      embedsChecked.count += 1;
    }
  }

  const toRow = (row) => {
    const json = row.toJSON ? row.toJSON() : row;
    return { ...json, components: json.components.map((part) => ({ ...part, customId: part.custom_id })), toJSON: () => json };
  };

  function fakeMessage(payload, channelId) {
    const id = nextId();
    const message = {
      id,
      channelId,
      url: `https://discord.com/channels/${guildId}/${channelId}/${id}`,
      payload,
      components: (payload?.components ?? []).map(toRow),
      attachments: new Collection(),
      collector: null,
      async edit(next) {
        checkPayload(next, 'message.edit');
        message.payload = { ...message.payload, ...next };
        if (next.components) message.components = next.components.map(toRow);
        return message;
      },
      async delete() { messages.delete(id); },
      async startThread() { message.thread = true; return {}; },
      createMessageComponentCollector() {
        const handlersByEvent = {};
        message.collector = {
          handlersByEvent,
          on(event, fn) { handlersByEvent[event] = fn; return this; },
          stop(reason) { handlersByEvent.end?.(new Collection(), reason); },
        };
        return message.collector;
      },
      async awaitMessageComponent({ filter }) {
        // Buttons sit in rows, and on a V2 card the rows sit in a container.
        const parts = [];
        const walk = (node) => { if (node?.custom_id) parts.push(node); (node?.components ?? []).forEach(walk); };
        message.components.forEach(walk);
        const confirm = parts.find((part) => customId.parse(part.custom_id).action === 'yes');
        const click = component(message.owner, confirm.custom_id, { message });
        assert.ok(filter(click), 'confirmation click passes the filter');
        return click;
      },
    };
    messages.set(id, message);
    return message;
  }

  const plays = {
    id: 'chan-plays',
    name: 'plays',
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    toString: () => '<#chan-plays>',
    sent: [],
    async send(payload) {
      checkPayload(payload, 'channel.send');
      const message = fakeMessage(payload, plays.id);
      plays.sent.push(message);
      return message;
    },
    messages: { fetch: async (id) => messages.get(id) ?? Promise.reject(new Error('Unknown Message')) },
  };

  const guild = {
    id: guildId,
    name: 'Command Test Guild',
    ownerId: 'owner',
    iconURL: () => null,
    members: { me: { permissions: { has: () => true } } },
    channels: { cache: new Map([[plays.id, plays]]), fetch: async (id) => (id === plays.id ? plays : null) },
  };

  const users = new Map();
  function fakeUser(id, username) {
    const user = {
      id,
      username,
      tag: `${username}#0001`,
      bot: false,
      dms: [],
      displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
      toString: () => `<@${id}>`,
      async send(payload) { checkPayload(payload, 'dm'); user.dms.push(payload); return {}; },
    };
    users.set(id, user);
    return user;
  }

  const admin = fakeUser('u-admin', 'admin');
  const alice = fakeUser('u-alice', 'alice');
  const bob = fakeUser('u-bob', 'bob');
  const carol = fakeUser('u-carol', 'carol');
  const admins = new Set([admin.id]);

  const client = {
    user: fakeUser('u-bot', 'BetBuddies'),
    ws: { ping: 42 },
    uptime: 60_000,
    guilds: { cache: new Map([[guildId, guild]]) },
    commands: loadCommands(),
    channels: { fetch: async (id) => (id === plays.id ? plays : Promise.reject(new Error('Unknown Channel'))) },
    users: { fetch: async (id) => users.get(id) ?? Promise.reject(new Error('Unknown User')) },
  };

  let queuedModal = null;
  let lastModalId = null;

  /** Shared shape of command, component, and modal interactions. */
  function base(user, extra = {}) {
    const interaction = {
      id: nextId(),
      guildId,
      guild,
      user,
      client,
      member: { roles: { cache: new Map() } },
      memberPermissions: { has: () => admins.has(user.id) },
      inGuild: () => true,
      deferred: false,
      replied: false,
      log: [],
      replyMessage: null,
      async deferReply(options) { interaction.deferred = true; interaction.log.push(['deferReply', options]); },
      async deferUpdate() { interaction.deferred = true; interaction.log.push(['deferUpdate']); },
      async reply(payload) {
        checkPayload(payload, 'reply');
        interaction.replied = true;
        interaction.log.push(['reply', payload]);
        interaction.replyMessage = fakeMessage(payload, 'ephemeral');
        interaction.replyMessage.owner = user;
        return interaction.replyMessage;
      },
      async editReply(payload) {
        checkPayload(payload, 'editReply');
        interaction.log.push(['editReply', payload]);
        if (interaction.replyMessage && payload.components) interaction.replyMessage.components = payload.components.map(toRow);
        return interaction.replyMessage;
      },
      async update(payload) {
        checkPayload(payload, 'update');
        interaction.replied = true;
        interaction.log.push(['update', payload]);
      },
      async followUp(payload) { checkPayload(payload, 'followUp'); interaction.log.push(['followUp', payload]); },
      async fetchReply() { return interaction.replyMessage; },
      async respond(choices) { interaction.log.push(['respond', choices]); },
      async showModal(modal) { lastModalId = modal.toJSON().custom_id; interaction.log.push(['showModal', lastModalId]); },
      async awaitModalSubmit({ filter }) {
        const fields = queuedModal;
        queuedModal = null;
        assert.ok(fields, 'a modal answer was queued');
        const modal = base(user, { customId: lastModalId });
        modal.fields = { getTextInputValue: (name) => fields[name] ?? '' };
        assert.ok(filter(modal), 'modal submission passes the filter');
        return modal;
      },
      ...extra,
    };
    return interaction;
  }

  function command(user, { options = {}, subcommand = null } = {}) {
    const interaction = base(user);
    const get = (name) => options[name] ?? null;
    interaction.options = {
      getString: get,
      getUser: get,
      getBoolean: get,
      getInteger: get,
      getNumber: get,
      getChannel: get,
      getRole: get,
      getAttachment: get,
      getSubcommand: () => subcommand,
      getFocused: () => options.focused ?? '',
    };
    return interaction;
  }

  function component(user, id, { values = [], message = null } = {}) {
    return base(user, { customId: id, values, message, isStringSelectMenu: () => values.length > 0 });
  }

  async function run(name, user, input) {
    const interaction = command(user, input);
    await client.commands.get(name).execute(interaction, client);
    return interaction;
  }

  /** Drive a builder's collector the way clicks would. */
  async function click(interaction, id, options) {
    const collector = interaction.replyMessage.collector;
    assert.ok(collector, 'the command opened a collector');
    const event = component(interaction.user, id, options);
    await collector.handlersByEvent.collect(event);
    return event;
  }

  /** The last reply's embed, or for a Components V2 view its components. */
  const lastEmbed = (interaction) => {
    const entry = [...interaction.log].reverse().find(([, payload]) => payload?.embeds?.length || payload?.components?.length);
    if (!entry) return undefined;
    const [, payload] = entry;
    if (payload.embeds?.length) return payload.embeds[0]?.toJSON ? payload.embeds[0].toJSON() : payload.embeds[0];
    if (Number(payload.flags) & MessageFlags.IsComponentsV2) return payload.components.map((part) => (part.toJSON ? part.toJSON() : part));
    return undefined;
  };
  const text = (embed) => JSON.stringify(embed ?? {});

  // ── Run ──────────────────────────────────────────────────────────────────

  await db.connect(url);
  t.after(async () => {
    await db.query('DELETE FROM betslips WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM cappers WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM guild_settings WHERE guild_id = $1', [guildId]);
    await db.disconnect();
  });

  await t.test('/config and /setupplayschannel save settings', async () => {
    const view = await run('config', admin, { subcommand: 'view' });
    assert.match(text(lastEmbed(view)), /No plays channel set/);

    await run('config', admin, { subcommand: 'plays-channel', options: { channel: plays } });
    await run('setupplayschannel', admin, { options: { channel: plays } });
    await run('config', admin, { subcommand: 'unit-value', options: { amount: 25, symbol: '$' } });
    await run('config', admin, { subcommand: 'reminders', options: { 'after-hours': 12, where: 'dm' } });
    await run('config', admin, { subcommand: 'toggles', options: { 'auto-thread': true } });

    const settings = await Settings.findOne({ guildId });
    assert.equal(settings.playsChannelId, plays.id);
    assert.equal(settings.unitValue, 25);
    assert.equal(settings.reminderHours, 12);
    assert.equal(settings.autoThread, true);
  });

  await t.test('/addcapper registers cappers and refuses duplicates', async () => {
    await run('addcapper', admin, { options: { user: alice, 'display-name': 'The Closer' } });
    await run('addcapper', admin, { options: { user: bob } });
    const again = await run('addcapper', admin, { options: { user: alice } });

    assert.match(text(lastEmbed(again)), /already a capper/);
    assert.equal(await Capper.count({ guildId, active: true }), 2);
  });

  let straight;
  await t.test('/betslip builds and posts a pick', async () => {
    const interaction = await run('betslip', alice);
    await click(interaction, 'betslip:platform', { values: ['FanDuel'] });
    await click(interaction, 'betslip:sport', { values: ['NBA'] });
    await click(interaction, 'betslip:bettype', { values: ['Spread'] });
    await click(interaction, 'betslip:confidence', { values: ['strong'] });

    queuedModal = { title: 'Lakers vs Celtics', units: '2', odds: '-110', link: '', description: 'Celtics -4.5' };
    await click(interaction, 'betslip:details');
    await click(interaction, 'betslip:post');

    assert.equal(plays.sent.length, 1, 'the pick was posted to the plays channel');
    straight = await Betslip.findOne({ guildId, messageId: plays.sent[0].id });
    assert.ok(straight, 'the betslip was saved with the posted message ID');
    assert.equal(straight.units, 2);
    assert.equal(straight.americanOdds, '-110');
    assert.ok(plays.sent[0].thread, 'auto-thread opened a thread');
    assert.match(text(lastEmbed(interaction)), /Pick posted/);
    assert.equal((await Capper.findOne({ guildId, userId: alice.id })).pendingBets, 1);
  });

  let parlay;
  await t.test('/parlay builds and posts a multi-leg pick', async () => {
    const interaction = await run('parlay', bob);
    queuedModal = { description: 'Chiefs ML', price: '-150' };
    await click(interaction, 'parlay:addleg');
    queuedModal = { description: 'Eagles -3.5', price: '-110' };
    await click(interaction, 'parlay:addleg');
    await click(interaction, 'betslip:sport', { values: ['NFL'] });
    await click(interaction, 'betslip:platform', { values: ['DraftKings'] });
    queuedModal = { title: 'Sunday double', units: '1', description: 'Two favourites' };
    await click(interaction, 'parlay:details');
    await click(interaction, 'parlay:post');

    parlay = await Betslip.findOne({ guildId, capperId: bob.id });
    assert.ok(parlay, 'the parlay was saved');
    assert.equal(parlay.legs.length, 2);
    assert.equal(parlay.betType, 'Parlay');
    assert.ok(messages.get(parlay.messageId).thread, 'auto-thread applies to parlays too');
    assert.match(text(lastEmbed(interaction)), /Parlay posted/);
  });

  await t.test('"require image" blocks picks without a screenshot, parlays included', async () => {
    await Settings.upsert(guildId, { requireImage: true });
    require('../src/lib/settings').invalidate(guildId);

    for (const name of ['betslip', 'parlay']) {
      const blocked = await run(name, alice);
      assert.match(text(lastEmbed(blocked)), /requires a slip screenshot/, `/${name}`);
    }

    await Settings.upsert(guildId, { requireImage: false });
    require('../src/lib/settings').invalidate(guildId);
  });

  await t.test('tail and fade buttons record positions', async () => {
    const message = messages.get(straight.messageId);
    const tap = component(carol, `tail:tail:${straight.id}`, { message });
    await handlers.get('tail')(tap, 'tail', straight.id);

    assert.deepEqual((await Betslip.findOne({ id: straight.id })).tailedBy, [carol.id]);
    assert.match(text(lastEmbed(tap)), /tailed/);
  });

  await t.test('grade buttons settle, undo, and refuse strangers', async () => {
    const message = messages.get(straight.messageId);

    const stranger = component(carol, `grade:win:${straight.id}`, { message });
    await handlers.get('grade')(stranger, 'win', straight.id);
    assert.match(text(lastEmbed(stranger)), /Only the capper/);

    const win = component(alice, `grade:win:${straight.id}`, { message });
    await handlers.get('grade')(win, 'win', straight.id);
    assert.equal((await Betslip.findOne({ id: straight.id })).status, 'win');
    assert.match(text(lastEmbed(win)), /Graded \*\*WIN\*\*/);

    const undo = component(admin, `grade:undo:${straight.id}`, { message });
    await handlers.get('grade')(undo, 'undo', straight.id);
    assert.equal((await Betslip.findOne({ id: straight.id })).status, 'pending');

    const old = component(alice, 'grade:win:507f1f77bcf86cd799439011', { message });
    await handlers.get('grade')(old, 'win', '507f1f77bcf86cd799439011');
    assert.match(text(lastEmbed(old)), /invalid/);
  });

  await t.test('/settle grades several picks at once', async () => {
    const interaction = await run('settle', admin);
    await click(interaction, 'settle:pick', { values: [straight.id, parlay.id] });
    await click(interaction, 'settle:win');

    assert.equal((await Betslip.findOne({ id: straight.id })).status, 'win');
    assert.equal((await Betslip.findOne({ id: parlay.id })).status, 'win');
    assert.match(text(lastEmbed(interaction)), /Bulk Settle Complete/);
  });

  let extra;
  await t.test('/editbet corrects a pending pick and autocompletes', async () => {
    const posted = await plays.send({ embeds: [] });
    extra = await Betslip.create({
      guildId,
      capperId: alice.id,
      capperName: alice.username,
      messageId: posted.id,
      channelId: plays.id,
      platform: 'Stake',
      sport: 'NHL',
      betType: 'Money Line',
      title: 'Rangers vs Bruins',
      description: 'Rangers ML',
      units: 1,
      americanOdds: '+120',
      decimalOdds: 2.2,
      status: 'pending',
    });

    const suggest = command(alice);
    await client.commands.get('editbet').autocomplete(suggest);
    const [, choices] = suggest.log.find(([kind]) => kind === 'respond');
    assert.ok(choices.some((choice) => choice.value === extra.id), 'autocomplete offers the pending pick');

    queuedModal = { title: 'Rangers vs Bruins', units: '1.5', odds: '+125', link: '', description: 'Rangers ML' };
    const interaction = await run('editbet', alice, { options: { bet: extra.id } });

    const saved = await Betslip.findOne({ id: extra.id });
    assert.equal(saved.units, 1.5);
    assert.equal(saved.americanOdds, '+125');
    assert.equal(saved.editHistory.length, 1);
    assert.ok(interaction.log.some(([kind]) => kind === 'showModal'));
  });

  await t.test('without a pick chosen, admins get their own latest pick, not someone else\'s', async () => {
    const interaction = await run('deletebet', admin);
    assert.match(text(lastEmbed(interaction)), /no pending picks to delete/);
    assert.ok(await Betslip.findOne({ id: extra.id }), 'alice\'s pick was not offered for deletion');
  });

  await t.test('/deletebet removes a pick after confirmation', async () => {
    await run('deletebet', alice, { options: { bet: extra.id } });
    assert.equal(await Betslip.findOne({ id: extra.id }), null);
    assert.ok(!messages.has(extra.messageId), 'the posted message was deleted too');
  });

  await t.test('stats commands render', async () => {
    const cases = [
      ['mystats', alice, {}],
      ['capperstats', alice, { options: { capper: alice } }],
      ['capperstats', alice, {}],
      ['compare', alice, { options: { 'capper-a': alice, 'capper-b': bob } }],
      ['leaderboard', alice, { options: { 'min-bets': 1 } }],
      ['history', alice, { options: { period: 'all' } }],
      ['pending', alice, {}],
      ['recap', admin, { options: { period: 'all' } }],
      ['streaks', alice, {}],
      ['cappers', alice, { options: { 'include-inactive': true } }],
      ['export', admin, {}],
      ['ping', alice, {}],
      ['odds', alice, { subcommand: 'convert', options: { price: '-110' } }],
      ['odds', alice, { subcommand: 'parlay', options: { legs: '-110, +120' } }],
      ['odds', alice, { subcommand: 'novig', options: { 'side-a': '-110', 'side-b': '-110' } }],
    ];

    for (const [name, user, input] of cases) {
      const interaction = await run(name, user, input);
      assert.ok(lastEmbed(interaction), `/${name} replied with an embed or a view`);
      assert.doesNotMatch(text(lastEmbed(interaction)), /Something broke|Something went wrong/, `/${name}`);
    }

    // /help is laid out with Components V2 rather than an embed.
    const help = await run('help', alice);
    const [, helpBody] = help.log.find(([kind]) => kind === 'reply');
    assert.ok(helpBody.components?.length, '/help replied with its guide');

    const profile = text(lastEmbed(await run('mystats', alice)));
    assert.match(profile, /1-0/, 'the settled win shows in the record');

    const exported = await run('export', admin);
    const [, payload] = exported.log.find(([kind, body]) => kind === 'editReply' && body.files);
    assert.equal(payload.files.length, 1, '/export attached a CSV');
  });

  await t.test('reminders reach cappers with old pending picks once', async () => {
    const posted = await plays.send({ embeds: [] });
    const stale = await Betslip.create({
      guildId,
      capperId: alice.id,
      capperName: alice.username,
      messageId: posted.id,
      channelId: plays.id,
      platform: 'Stake',
      sport: 'MLB',
      betType: 'Money Line',
      title: 'Yankees vs Red Sox',
      description: 'Yankees ML',
      units: 1,
      americanOdds: '-120',
      decimalOdds: 1.8333,
      status: 'pending',
      createdAt: new Date(Date.now() - 13 * 3_600_000),
    });

    const before = alice.dms.length;
    await reminders.sweep(client);
    assert.equal(alice.dms.length, before + 1, 'alice got one reminder DM');
    assert.ok((await Betslip.findOne({ id: stale.id })).reminderSentAt, 'the slip is marked as reminded');

    await reminders.sweep(client);
    assert.equal(alice.dms.length, before + 1, 'no second reminder for the same slip');
  });

  await t.test('/removecapper deactivates, then purges after confirmation', async () => {
    await run('removecapper', admin, { options: { user: bob } });
    assert.equal((await Capper.findOne({ guildId, userId: bob.id })).active, false);

    await run('removecapper', admin, { options: { user: bob, purge: true } });
    assert.equal(await Capper.findOne({ guildId, userId: bob.id }), null);
    assert.equal(await Betslip.count({ guildId, capperId: bob.id }), 0);
  });

  assert.ok(embedsChecked.count > 40, `checked ${embedsChecked.count} embeds and V2 views against Discord's limits`);
});
