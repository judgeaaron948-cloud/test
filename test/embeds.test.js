'use strict';

/**
 * Embeds and components are validated by discord.js at build time, and a
 * violation only surfaces when a real user runs the command. These tests build
 * every surface with both ordinary and adversarial data so a limit breach is
 * caught here instead.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const embeds = require('../src/lib/embeds');
const v2 = require('../src/lib/v2');
const builders = require('../src/lib/builders');
const pickCard = require('../src/lib/pickCard');
const draw = require('../src/lib/cards/canvas');
const { renderProfile } = require('../src/lib/cards/profile');
const { renderLeaderboard } = require('../src/lib/cards/leaderboard');
const { renderRecap } = require('../src/lib/cards/recap');
const { renderCompare } = require('../src/lib/cards/compare');
const components = require('../src/lib/components');
const customId = require('../src/lib/customId');
const stats = require('../src/lib/stats');
const odds = require('../src/lib/odds');
const { COLORS, LIMITS, SPORTS, PLATFORMS, BET_TYPES, statusMeta } = require('../src/config/constants');

// ── Fixtures ────────────────────────────────────────────────────────────────

const LONG = 'x'.repeat(3000);

const fakeUser = (name = 'TestCapper') => ({
  id: '123456789012345678',
  username: name,
  displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
});

const fakeGuild = {
  name: 'Test Server',
  iconURL: () => 'https://cdn.discordapp.com/embed/avatars/1.png',
};

function fakeBet(overrides = {}) {
  const american = overrides.americanOdds ?? '-110';
  const decimalOdds = odds.americanToDecimal(american);
  const status = overrides.status ?? 'pending';
  const units = overrides.units ?? 1.5;

  return {
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    guildId: 'g1',
    capperId: '123456789012345678',
    capperName: 'TestCapper',
    messageId: 'm1',
    channelId: 'c1',
    platform: 'FanDuel',
    sport: 'NBA',
    betType: 'Spread',
    confidence: 'strong',
    title: 'Lakers vs Celtics',
    description: 'Celtics -4.5 at home off two days rest.',
    units,
    americanOdds: american,
    decimalOdds,
    netUnits: odds.netUnits(status, units, decimalOdds),
    status,
    createdAt: new Date(),
    gradedAt: status === 'pending' ? null : new Date(),
    imageUrl: null,
    imageName: null,
    tailedBy: [],
    fadedBy: [],
    ...overrides,
  };
}

/** Assert an embed is inside every Discord limit. */
function assertValidEmbed(embed, label) {
  const json = embed.toJSON();

  const descriptionLength = json.description?.length ?? 0;
  assert.ok(
    descriptionLength <= LIMITS.embedDescription,
    `${label}: description is ${descriptionLength}, limit ${LIMITS.embedDescription}`,
  );

  const fields = json.fields ?? [];
  assert.ok(fields.length <= LIMITS.embedFields, `${label}: ${fields.length} fields, limit ${LIMITS.embedFields}`);

  for (const field of fields) {
    assert.ok(field.name.length <= 256, `${label}: field name "${field.name}" too long`);
    assert.ok(field.value.length > 0, `${label}: field "${field.name}" has an empty value`);
    assert.ok(
      field.value.length <= LIMITS.embedFieldValue,
      `${label}: field "${field.name}" is ${field.value.length}, limit ${LIMITS.embedFieldValue}`,
    );
  }

  const total = (json.title?.length ?? 0)
    + descriptionLength
    + (json.footer?.text?.length ?? 0)
    + (json.author?.name?.length ?? 0)
    + fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);

  assert.ok(total <= LIMITS.embedTotal, `${label}: total ${total} characters, limit ${LIMITS.embedTotal}`);
  return json;
}

// ── Status embeds ───────────────────────────────────────────────────────────

test('status embeds build and carry their colour', () => {
  assertValidEmbed(embeds.success('Done.'), 'success');
  assertValidEmbed(embeds.error('Broke.'), 'error');
  assertValidEmbed(embeds.warning('Careful.'), 'warning');
  assertValidEmbed(embeds.info('Heads up.'), 'info');

  assert.equal(embeds.success('Done.').toJSON().color, COLORS.success);
  assert.equal(embeds.error('Broke.').toJSON().color, COLORS.error);
});

// ── Betslip ─────────────────────────────────────────────────────────────────

test('builder card says what to do next and previews the pick', () => {
  const user = fakeUser();
  const empty = { platform: null, sport: null, betType: null, confidence: 'standard', details: null, imageUrl: null };
  const emptyCard = builders.betslip(empty, { user }).toMessage();
  assert.deepEqual(v2.check(emptyCard).problems, []);
  assert.match(JSON.stringify(emptyCard.components), /Next: choose the sportsbook/);

  const filled = {
    platform: 'Stake', sport: 'NBA', betType: 'Parlay', confidence: 'lock', imageUrl: 'https://example.com/a.png', imageName: 'a.png',
    details: { title: 'Lakers vs Celtics', description: 'Reasoning here.', unitsValue: 2, americanOdds: '+150', decimalOdds: 2.5, betslipLink: null },
  };
  const ready = builders.betslip(filled, { user }).toMessage();
  assert.deepEqual(v2.check(ready).problems, []);
  assert.equal(ready.components[0].toJSON().accent_color, undefined, 'no colour strip: the Post button says it is ready');
  assert.match(JSON.stringify(ready.components), /Ready\. Check the preview/);
  assert.match(JSON.stringify(ready.components), /PREVIEW/);

  const parlay = builders.parlay({
    legs: [{ description: 'A', americanOdds: '-110' }, { description: 'B', americanOdds: '+120' }],
    sport: 'NFL', platform: 'Stake', confidence: 'standard', title: 'Two legs', description: '', stake: 1, imageUrl: null,
  }, { user, minLegs: 2, maxLegs: 12 }).toMessage();
  assert.deepEqual(v2.check(parlay).problems, []);
  assert.match(JSON.stringify(parlay.components), /combined/);
});

test('betslip card renders pending and every graded outcome', () => {
  for (const status of ['pending', 'win', 'loss', 'push']) {
    const bet = fakeBet({ status });
    const json = assertValidEmbed(
      embeds.betslipCard(bet, { capperUser: fakeUser() }),
      `card ${status}`,
    );

    assert.ok(json.title.includes('Lakers vs Celtics'), `${status}: title is preserved`);
    assert.equal(json.fields.length, 6, `${status}: all six stat fields are present`);

    // The original bug: regrading rebuilt the embed from the old JSON and lost
    // the title and fields. Rebuilding from the document keeps both.
    if (status !== 'pending') {
      const statusField = json.fields.find((field) => field.name.includes('Status'));
      assert.ok(statusField.value.includes(status.toUpperCase()), `${status}: outcome is shown`);
    }
  }
});

test('betslip card survives maximum-length user input', () => {
  const bet = fakeBet({
    title: LONG,
    description: LONG,
    status: 'win',
    units: 99.99,
    americanOdds: '+100000',
  });

  const json = assertValidEmbed(embeds.betslipCard(bet), 'card with long input');
  assert.ok(json.title.length <= 256);
});

test('betslip card prefers the attachment reference over a CDN URL', () => {
  const withName = embeds.betslipCard(fakeBet({ imageName: 'slip.png', imageUrl: 'https://cdn/expired' })).toJSON();
  assert.equal(withName.image.url, 'attachment://slip.png');

  const urlOnly = embeds.betslipCard(fakeBet({ imageUrl: 'https://cdn/image.png' })).toJSON();
  assert.equal(urlOnly.image.url, 'https://cdn/image.png');
});

test('betslip card shows cash values when a unit value is configured', () => {
  const json = embeds
    .betslipCard(fakeBet(), { settings: { unitValue: 50, currencySymbol: '$' } })
    .toJSON();

  const stake = json.fields.find((field) => field.name.includes('Stake'));
  assert.match(stake.value, /\$75\.00/, '1.5 units at $50 each');
});

test('every sport, platform and bet type renders', () => {
  for (const sport of SPORTS) {
    for (const platform of PLATFORMS.slice(0, 3)) {
      for (const betType of BET_TYPES.slice(0, 3)) {
        const bet = fakeBet({ sport: sport.value, platform: platform.value, betType: betType.value });
        assertValidEmbed(embeds.betslipCard(bet), `${sport.value}/${platform.value}/${betType.value}`);
      }
    }
  }
});

test('the V2 pick card fits Discord limits in every state', () => {
  const capperUser = fakeUser();
  const settings = { unitValue: 25, currencySymbol: '$', allowTailing: true, pingRoleId: '111111111111111111' };
  for (const status of ['pending', 'win', 'loss', 'push']) {
    for (const extra of [{}, { imageName: 'slip.png' }, { legs: Array.from({ length: 12 }, (_, i) => ({ description: `Leg ${i} ${'z'.repeat(90)}`, americanOdds: '-110' })) }]) {
      const bet = fakeBet({ id: '42', status, betslipLink: 'https://example.com', title: 'T'.repeat(200), description: LONG, ...extra });
      const payload = pickCard.pickCard(bet, { capperUser, settings, ping: true }).toMessage();
      assert.deepEqual(v2.check(payload).problems, [], status);
      const ids = v2.check(payload).ids.map((id) => customId.parse(id).namespace);
      assert.ok(ids.every((namespace) => ['grade', 'tail'].includes(namespace)), `${status}: routed buttons only`);
    }
  }
});

test('the pick card shows the screenshot from the message itself', () => {
  const card = pickCard.pickCard(fakeBet({ id: '7', imageName: 'slip.png', imageUrl: 'https://cdn.example.com/x.png' }), {}).toMessage();
  assert.match(JSON.stringify(card.components), /attachment:\/\/slip\.png/);
});

test('posting a pick pings the role and uploads the screenshot', () => {
  const settings = { pingRoleId: '222222222222222222' };
  const payload = pickCard.postPayload(fakeBet({ id: '8', imageName: 'slip.png' }), { capperUser: fakeUser(), settings, imageUrl: 'https://cdn.example.com/s.png' });
  assert.deepEqual(payload.allowedMentions, { parse: [], roles: ['222222222222222222'] });
  assert.match(payload.content, /^<@&222222222222222222> new pick from \*\*TestCapper\*\*$/, 'the ping is message text, where it notifies');
  assert.equal(payload.flags, undefined, 'a regular message, not V2');
  assert.equal(payload.files[0].name, 'slip.png');
  assert.equal(payload.embeds[0].toJSON().image.url, 'attachment://slip.png');
  const quiet = pickCard.postPayload(fakeBet({ id: '9' }), { capperUser: fakeUser(), settings: {} });
  assert.ok(!('files' in quiet), 'no files key without a screenshot');
  assert.ok(!('content' in quiet), 'no ping line without a ping role');
  const posted = { components: [], embeds: [{ image: { url: 'https://cdn.discordapp.com/attachments/1/2/slip.png' } }], attachments: { first: () => undefined } };
  assert.equal(pickCard.postedImageUrl(posted), 'https://cdn.discordapp.com/attachments/1/2/slip.png', 'the lasting link comes from the embed');
});

test('the pick embed has the capper on top and blends into Discord', () => {
  const capperUser = fakeUser();
  const settings = { unitValue: 25, currencySymbol: '$', allowTailing: true };
  for (const status of ['pending', 'win', 'loss', 'push']) {
    for (const extra of [{}, { imageName: 'slip.png' }, { legs: Array.from({ length: 12 }, (_, i) => ({ description: `Leg ${i} ${'z'.repeat(90)}`, americanOdds: '-110' })) }]) {
      const bet = fakeBet({ id: '42', status, gradedBy: '999999999999999999', betslipLink: 'https://example.com', title: 'T'.repeat(300), description: LONG, ...extra });
      const { embeds: [embed], components } = pickCard.pickEmbed(bet, { capperUser, settings });
      const json = assertValidEmbed(embed, `${status} embed`);
      assert.equal(json.color, COLORS.blend, `${status}: colour bar in Discord's embed colour`);
      assert.equal(json.author.name, 'TestCapper', `${status}: name on top`);
      assert.equal(json.author.icon_url, 'https://cdn.discordapp.com/embed/avatars/0.png', `${status}: avatar on top`);
      assert.equal(json.thumbnail, undefined, `${status}: no avatar on the side`);
      assert.ok(json.title.length <= 256 && json.footer.text.length > 0 && json.timestamp, `${status}: title, footer and time`);
      const totalLength = [json.title, json.description, json.footer.text, json.author.name].join('').length;
      assert.ok(totalLength <= 6000, `${status}: ${totalLength} characters in total`);
      assert.ok(components.length >= 1 && components.length <= 5, `${status}: ${components.length} rows`);
      for (const row of components.map((item) => item.toJSON())) {
        assert.ok(row.components.length <= 5, `${status}: five buttons a row at most`);
        for (const button of row.components.filter((item) => item.custom_id)) {
          assert.ok(['grade', 'tail'].includes(customId.parse(button.custom_id).namespace), `${status}: routed buttons only`);
        }
      }
      if (status === 'pending') assert.match(json.footer.text, /tap a result/);
      else assert.match(json.description, new RegExp(`### .+ ${status.toUpperCase()} · `), `${status}: the result stands out`);
    }
  }
});

test('the HQ copy of a pick has no grade buttons, only a link back', () => {
  const { embeds: [embed], components } = pickCard.pickEmbed(fakeBet({ id: '5' }), {
    capperUser: fakeUser(), feed: { place: 'BetBuddies · #free-picks', url: 'https://discord.com/channels/1/2/3' },
  });
  const json = embed.toJSON();
  assert.match(json.description, /BetBuddies · #free-picks/);
  assert.equal(json.footer.text, 'Pending');
  const buttons = components.flatMap((row) => row.toJSON().components);
  assert.deepEqual(buttons.map((button) => [button.label, button.url]), [['Jump to the pick', 'https://discord.com/channels/1/2/3']]);
});

test('a pick already posted as V2 is redrawn without the side avatar or the colour strip', () => {
  const payload = pickCard.pickCard(fakeBet({ id: '6', status: 'win' }), { capperUser: fakeUser() }).toMessage();
  const container = payload.components[0].toJSON();
  assert.equal(container.accent_color, undefined, 'no colour strip');
  assert.ok(!JSON.stringify(container).includes('"type":11'), 'no thumbnail');
});

test('re-rendering keeps each posted pick in its own format', async () => {
  const grading = require('../src/lib/grading');
  const { MessageFlags } = require('discord.js');
  const client = { users: { fetch: async () => fakeUser() } };
  const edits = [];
  const message = (v2Flag) => ({
    flags: { has: (flag) => v2Flag && flag === MessageFlags.IsComponentsV2 },
    components: [],
    edit: async (payload) => { edits.push(payload); },
  });

  await grading.renderSlipMessage(message(true), fakeBet({ id: '3', status: 'win' }), { settings: {}, client });
  assert.equal(edits[0].flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2, 'a V2 pick stays V2');
  assert.deepEqual(edits[0].embeds, []);
  assert.ok(!('files' in edits[0]), 'the screenshot is not touched');

  await grading.renderSlipMessage(message(false), fakeBet({ id: '4', status: 'win', imageName: 'slip.png' }), { settings: {}, client });
  assert.equal(edits[1].embeds[0].toJSON().author.name, 'TestCapper', 'an embed pick gets the new embed');
  assert.equal(edits[1].embeds[0].toJSON().image.url, 'attachment://slip.png');
  assert.ok(!('files' in edits[1]) && !('attachments' in edits[1]) && !('content' in edits[1]), 'screenshot and ping line left alone');
});

test('result card carries the pick header and the result colour', () => {
  for (const status of ['win', 'loss', 'push']) {
    const payload = pickCard.resultCard(fakeBet({ status }), { capperUser: fakeUser(), jumpUrl: 'https://discord.com/channels/1/2/3' });
    const json = payload.embeds[0].toJSON();
    assert.equal(json.author.name, 'TestCapper', `${status}: capper on top, as on the pick`);
    assert.equal(json.url, 'https://discord.com/channels/1/2/3', `${status}: the title links to the pick`);
    assert.equal(json.color, statusMeta(status).color, `${status}: the colour bar is the result`);
    assert.match(json.description, new RegExp(`^## .+ ${status.toUpperCase()} · `), `${status}: the result is the headline`);
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  }
  const bare = pickCard.resultCard(fakeBet({ status: 'win', platform: '' }), {}).embeds[0].toJSON();
  assert.ok(!bare.url && !/· $/.test(bare.description), 'no link without a message, and no empty detail');
});

test('image cards render to PNG, with and without data', { skip: draw.available() ? false : 'canvas unavailable' }, async () => {
  process.env.CARDS_OFFLINE = '1';
  const bets = Array.from({ length: 50 }, (_, index) => fakeBet({
    status: index % 3 === 0 ? 'win' : index % 3 === 1 ? 'loss' : 'push',
    createdAt: new Date(Date.now() - index * 86_400_000),
  }));
  const full = stats.computeStats(bets);
  const isPng = (buffer) => Buffer.isBuffer(buffer) && buffer.subarray(1, 4).toString() === 'PNG';

  assert.ok(isPng(await renderProfile({ name: 'N'.repeat(60), subtitle: 'Capper · All Time', stats: full, series: stats.profitSeries(bets) })));
  assert.ok(isPng(await renderProfile({ name: 'Rookie', subtitle: 'Capper · Today', stats: stats.computeStats([]), series: [0] })), 'empty profile');

  const rows = Array.from({ length: 10 }, (_, i) => ({ rank: i + 1, name: `Capper ${i}`, value: 10 - i * 2, valueText: `${10 - i * 2}U`, detail: '1-1', streak: { type: 'win', count: 2 } }));
  assert.ok(isPng(await renderLeaderboard({ subtitle: 'Profit', rows })));
  assert.equal(await renderLeaderboard({ rows: [] }), null, 'no rows, no image');

  assert.ok(isPng(await renderRecap({ title: 'Today recap', subtitle: 'x', stats: full, daily: stats.dailyProfit(bets, 14),
    top: [{ name: 'A', profit: 3, record: '3-1' }], best: { sport: '🏀', title: 'Lakers', line: 'A · 1U at +150', net: 1.5 } })));
  assert.ok(isPng(await renderRecap({ title: 'Today recap', subtitle: 'x', stats: stats.computeStats([]), daily: [] })), 'bare recap');

  assert.ok(isPng(await renderCompare({ a: { name: 'A', record: '1-0' }, b: { name: 'B', record: '0-1' }, subtitle: 'All Time',
    rows: [{ label: 'Profit', a: 1, b: -1, aText: '+1U', bText: '-1U', lead: 'a' }] })));
});

// ── Components ──────────────────────────────────────────────────────────────

test('builder rows stay within the five-row component limit', () => {
  const rows = components.betslipBuilderRows({
    platform: 'Stake',
    sport: 'NBA',
    betType: 'Parlay',
    confidence: 'lock',
    details: { title: 'x' },
  });

  assert.ok(rows.length <= LIMITS.components, `${rows.length} rows, limit ${LIMITS.components}`);
  for (const row of rows) row.toJSON();
});

test('select menus stay within the option limit and build cleanly', () => {
  for (const build of [components.platformSelect, components.sportSelect, components.betTypeSelect, components.confidenceSelect]) {
    const json = build(null).toJSON();
    assert.ok(json.options.length <= LIMITS.selectOptions);
    assert.ok(json.options.every((option) => option.label.length <= 100));
    assert.ok(json.options.every((option) => option.value.length <= 100));
  }
});

test('grade buttons carry the betslip id so clicks cannot cross messages', () => {
  const id = '507f1f77bcf86cd799439011';
  const json = components.gradeRow(id).toJSON();

  assert.equal(json.components.length, 3);
  for (const button of json.components) {
    const parsed = customId.parse(button.custom_id);
    assert.equal(parsed.namespace, 'grade');
    assert.equal(parsed.args[0], id, 'the target document is encoded in the id');
    assert.ok(button.custom_id.length <= customId.MAX_LENGTH);
  }

  const outcomes = json.components.map((button) => customId.parse(button.custom_id).action);
  assert.deepEqual(outcomes, ['win', 'push', 'loss']);
});

test('graded rows are disabled and mark the winning outcome', () => {
  const json = components.gradeRow('507f1f77bcf86cd799439011', { disabled: true, graded: 'win' }).toJSON();
  assert.ok(json.components.every((button) => button.disabled));
  assert.ok(json.components[0].label.includes('✓'));
});

test('pagination row disables the edges correctly', () => {
  const firstPage = components.paginationRow({ token: 'abc123', page: 1, pageCount: 5 }).toJSON();
  assert.equal(firstPage.components[0].disabled, true, 'first is disabled on page 1');
  assert.equal(firstPage.components[3].disabled, false, 'next is available');

  const lastPage = components.paginationRow({ token: 'abc123', page: 5, pageCount: 5 }).toJSON();
  assert.equal(lastPage.components[3].disabled, true, 'next is disabled on the last page');
  assert.equal(lastPage.components[1].disabled, false, 'previous is available');
});

test('disableAll leaves link buttons clickable', () => {
  const rows = [
    components.linkRow('https://example.com', 'Stake', '🎰'),
    components.gradeRow('507f1f77bcf86cd799439011'),
  ];

  const disabled = components.disableAll(rows);
  assert.ok(!disabled[0].components[0].disabled, 'link buttons cannot be disabled by Discord');
  assert.ok(disabled[1].components.every((button) => button.disabled));
});

test('custom ids round trip', () => {
  const id = customId.build('grade', 'win', '507f1f77bcf86cd799439011');
  assert.equal(id, 'grade:win:507f1f77bcf86cd799439011');

  const parsed = customId.parse(id);
  assert.equal(parsed.namespace, 'grade');
  assert.equal(parsed.action, 'win');
  assert.deepEqual(parsed.args, ['507f1f77bcf86cd799439011']);

  assert.throws(() => customId.build('x'.repeat(101), 'y'), /exceeds 100/);
});
