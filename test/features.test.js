'use strict';

/**
 * Tests for the second wave of features: CSV export, the help guide, parlay
 * maths, reminder messaging, and bet lookup labels.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const csv = require('../src/lib/csv');
const odds = require('../src/lib/odds');
const betLookup = require('../src/lib/betLookup');
const reminders = require('../src/services/reminders');
const embeds = require('../src/lib/embeds');
const { CATEGORIES } = require('../src/commands/help');
const { LIMITS } = require('../src/config/constants');

// ── Fixtures ────────────────────────────────────────────────────────────────

function fakeBet(overrides = {}) {
  const american = overrides.americanOdds ?? '-110';
  const decimalOdds = odds.americanToDecimal(american);
  const status = overrides.status ?? 'win';
  const units = overrides.units ?? 1;

  return {
    guildId: 'g1',
    capperId: '123456789012345678',
    capperName: 'TestCapper',
    messageId: 'm1',
    channelId: 'c1',
    sport: 'NBA',
    betType: 'Spread',
    platform: 'FanDuel',
    title: 'Lakers vs Celtics',
    description: 'Celtics -4.5',
    confidence: 'standard',
    units,
    americanOdds: american,
    decimalOdds,
    netUnits: odds.netUnits(status, units, decimalOdds),
    status,
    createdAt: new Date('2024-01-15T18:00:00Z'),
    gradedAt: new Date('2024-01-15T22:00:00Z'),
    tailedBy: [],
    fadedBy: [],
    ...overrides,
  };
}

const parseRow = (line) => {
  // Minimal CSV reader, enough to verify quoting round trips.
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
      else if (char === '"') inQuotes = false;
      else current += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ',') { cells.push(current); current = ''; }
    else current += char;
  }
  cells.push(current);
  return cells;
};

// ── CSV export ──────────────────────────────────────────────────────────────

test('csv header matches the column count of every row', () => {
  const output = csv.betsToCsv([fakeBet(), fakeBet({ status: 'loss' })]);
  const lines = output.split('\r\n');

  assert.equal(lines.length, 3, 'header plus two rows');
  for (const line of lines) {
    assert.equal(parseRow(line).length, csv.COLUMNS.length);
  }
});

test('csv neutralises spreadsheet formula injection', () => {
  // A capper could name a pick anything; it must not execute on open.
  const malicious = '=HYPERLINK("http://evil.test","click")';
  const output = csv.betsToCsv([fakeBet({ title: malicious })]);
  const row = parseRow(output.split('\r\n')[1]);
  const titleIndex = csv.COLUMNS.indexOf('title');

  assert.ok(row[titleIndex].startsWith("'="), 'formula is prefixed with an apostrophe');
  assert.ok(!row[titleIndex].startsWith('='));

  for (const dangerous of ['=cmd', '+1+1', '-1+1', '@SUM(A1)', '\tx', '\rx']) {
    assert.ok(csv.cell(dangerous).replace(/^"/, '').startsWith("'"), `"${dangerous}" is escaped`);
  }
});

test('csv quotes commas, quotes and newlines', () => {
  assert.equal(csv.cell('a,b'), '"a,b"');
  assert.equal(csv.cell('say "hi"'), '"say ""hi"""');
  assert.equal(csv.cell('line1\nline2'), '"line1\nline2"');
  assert.equal(csv.cell('plain'), 'plain');
  assert.equal(csv.cell(null), '');
  assert.equal(csv.cell(undefined), '');
});

test('csv keeps american odds as text so spreadsheets do not read them as numbers', () => {
  const output = csv.betsToCsv([fakeBet({ americanOdds: '-110' })]);
  const row = parseRow(output.split('\r\n')[1]);
  const oddsIndex = csv.COLUMNS.indexOf('american_odds');

  assert.equal(row[oddsIndex], "'-110");
});

test('csv running profit accumulates across rows', () => {
  const output = csv.betsToCsv([
    fakeBet({ status: 'win', units: 1, americanOdds: '+100' }),  // +1.00
    fakeBet({ status: 'loss', units: 1, americanOdds: '-110' }), // -1.00
    fakeBet({ status: 'win', units: 2, americanOdds: '+100' }),  // +2.00
  ]);

  const rows = output.split('\r\n').slice(1).map(parseRow);
  const runningIndex = csv.COLUMNS.indexOf('running_profit');

  assert.deepEqual(rows.map((row) => row[runningIndex]), ['1.00', '0.00', '2.00']);
});

test('csv treats pending bets as zero, not as a loss', () => {
  const output = csv.betsToCsv([fakeBet({ status: 'pending', gradedAt: null })]);
  const row = parseRow(output.split('\r\n')[1]);

  assert.equal(row[csv.COLUMNS.indexOf('net_units')], '0.00');
  assert.equal(row[csv.COLUMNS.indexOf('date_graded')], '');
});

test('csv flattens parlay legs into one cell', () => {
  const output = csv.betsToCsv([
    fakeBet({
      betType: 'Parlay',
      legs: [
        { description: 'Celtics -4.5', americanOdds: '-110' },
        { description: 'Lakers over 220', americanOdds: '+100' },
      ],
    }),
  ]);

  const row = parseRow(output.split('\r\n')[1]);
  assert.equal(row[csv.COLUMNS.indexOf('legs')], 'Celtics -4.5 (-110) | Lakers over 220 (+100)');
});

test('csv omits a jump link for slips whose message never posted', () => {
  const output = csv.betsToCsv([fakeBet({ messageId: 'pending-999' })]);
  const row = parseRow(output.split('\r\n')[1]);

  assert.equal(row[csv.COLUMNS.indexOf('message_link')], '');
});

// ── Help guide ──────────────────────────────────────────────────────────────

test('every help view fits inside Discord limits and routes its controls', () => {
  const { MessageFlags } = require('discord.js');
  const { loadCommands } = require('../src/handlers/loadCommands');
  const views = require('../src/lib/helpViews');
  const { handlers } = require('../src/interactions');
  const customId = require('../src/lib/customId');

  const commands = loadCommands();
  const ids = new Map([...commands.keys()].map((name, index) => [`id-${index}`, { id: String(1_200_000_000_000_000_000n + BigInt(index)), name }]));
  const client = {
    user: { id: '1384053971399737414', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
    commands,
    application: { commands: { cache: ids } },
  };

  const keys = ['home', ...CATEGORIES.map((category) => `cat:${category.key}`), ...views.ENTRIES.map((entry) => `cmd:${entry.name}`)];
  for (const key of keys) {
    const body = views.render(client, key, '111111111111111111');
    assert.ok(body.flags & MessageFlags.IsComponentsV2, `${key}: sent as Components V2`);

    const json = body.components.map((part) => part.toJSON());
    let count = 0;
    let characters = 0;
    const controls = [];
    const walk = (node) => {
      count += 1;
      if (node.type === 10) characters += node.content.length;
      if (node.custom_id) controls.push(node);
      if (node.options) {
        assert.ok(node.options.length <= 25, `${key}: a menu has ${node.options.length} options`);
        for (const option of node.options) {
          assert.ok(option.label.length <= 100 && option.value.length <= 100, `${key}: option ${option.label}`);
          assert.ok((option.description ?? '').length <= 100, `${key}: option description ${option.label}`);
        }
      }
      for (const child of node.components ?? []) walk(child);
      if (node.accessory) walk(node.accessory);
    };
    json.forEach(walk);

    assert.ok(count <= 40, `${key}: ${count} components, Discord allows 40`);
    assert.ok(characters <= 4000, `${key}: ${characters} characters of text, Discord allows 4000`);
    assert.equal(new Set(controls.map((node) => node.custom_id)).size, controls.length, `${key}: custom IDs are unique`);
    for (const node of controls) {
      assert.ok(node.custom_id.length <= 100, `${key}: ${node.custom_id}`);
      assert.ok(handlers.has(customId.parse(node.custom_id).namespace), `${key}: ${node.custom_id} is routed`);
    }
  }

  // Command mentions become clickable once Discord's IDs are known.
  assert.match(JSON.stringify(views.render(client, 'home', '1').components[0].toJSON()), /<\/betslip:\d+>/);
});

test('the invite link asks for every permission the features use', () => {
  const { PermissionFlagsBits } = require('discord.js');
  const { INVITE_PERMISSIONS, inviteUrl } = require('../src/lib/permissions');

  for (const flag of ['ViewChannel', 'SendMessages', 'EmbedLinks', 'AttachFiles', 'CreatePublicThreads']) {
    assert.ok(INVITE_PERMISSIONS & PermissionFlagsBits[flag], `${flag} is requested`);
  }
  assert.ok(!(INVITE_PERMISSIONS & PermissionFlagsBits.Administrator), 'never asks for Administrator');
  assert.match(inviteUrl('123'), /client_id=123&permissions=\d+&scope=bot%20applications\.commands$/);
});

test('help covers every command the bot registers', () => {
  const { loadCommands } = require('../src/handlers/loadCommands');
  const registered = [...loadCommands().keys()];

  const documented = new Set(
    CATEGORIES.flatMap((category) => category.commands.map((command) => command.name.split(' ')[0])),
  );

  const undocumented = registered.filter((name) => !documented.has(name));
  assert.deepEqual(undocumented, [], `commands missing from /help: ${undocumented.join(', ')}`);
});

// ── Parlay maths ────────────────────────────────────────────────────────────

test('parlay price is the product of its legs', () => {
  // Three -110 legs: 1.9091^3 ≈ 6.9557 decimal ≈ +596.
  const legs = ['-110', '-110', '-110'];
  const combined = odds.parlayOdds(legs);
  const decimal = odds.americanToDecimal(combined);

  const expected = legs.reduce((product, leg) => product * odds.americanToDecimal(leg), 1);
  assert.ok(Math.abs(decimal - expected) < 0.01, `${decimal} should be about ${expected}`);
  assert.equal(combined, 596);
});

test('a parlay price is exactly the product of its legs, vig included', () => {
  // The combined price neither adds nor removes margin: it is the legs
  // multiplied. An earlier version of /odds claimed the book took extra hold
  // at this step, which is wrong — the margin compounds because it is already
  // inside each leg, not because stacking them adds more.
  const legs = ['-110', '-110', '-110', '-110'];
  const combined = odds.parlayOdds(legs);

  const productOfLegs = legs.reduce((product, leg) => product * odds.impliedProbability(leg), 1);
  const pricedChance = odds.impliedProbability(combined);

  assert.ok(
    Math.abs(productOfLegs - pricedChance) < 0.001,
    `${pricedChance} should equal the product of the legs, ${productOfLegs}`,
  );
});

test('stacking legs multiplies the margin already inside each one', () => {
  // One -110 leg needs 52.38% to break even. Four of them need 52.38%^4,
  // which is far below the 6.25% a fair coin-flip four-fold would need.
  const oneLeg = odds.impliedProbability('-110');
  const fourLegs = odds.impliedProbability(odds.parlayOdds(['-110', '-110', '-110', '-110']));

  const fairFourFold = 0.5 ** 4;
  const holdOneLeg = (oneLeg - 0.5) / oneLeg;
  const holdFourLegs = (fourLegs - fairFourFold) / fourLegs;

  assert.ok(holdFourLegs > holdOneLeg * 3, 'four legs hold far more than four times one leg');
});

test('a single leg parlay equals that leg', () => {
  assert.equal(odds.parlayOdds(['-110']), -110);
});

// ── Bet lookup ──────────────────────────────────────────────────────────────

test('autocomplete labels stay inside the 100 character limit', () => {
  const label = betLookup.choiceLabel(
    fakeBet({ title: 'A'.repeat(200), sport: 'College Basketball', status: 'pending' }),
  );

  assert.ok(label.length <= 100, `label is ${label.length} characters`);
});

test('relative age reads naturally at each scale', () => {
  const ago = (ms) => betLookup.timeAgo(new Date(Date.now() - ms));

  assert.equal(ago(30_000), 'just now');
  assert.equal(ago(5 * 60_000), '5m ago');
  assert.equal(ago(3 * 3_600_000), '3h ago');
  assert.equal(ago(2 * 86_400_000), '2d ago');
});

// ── Reminders ───────────────────────────────────────────────────────────────

test('reminder embed lists overdue picks and stays within limits', () => {
  const overdue = Array.from({ length: 25 }, (_, index) =>
    fakeBet({
      status: 'pending',
      title: `Pending game ${index} with a fairly long descriptive name`,
      createdAt: new Date(Date.now() - (index + 20) * 3_600_000),
    }));

  const embed = reminders.reminderEmbed(overdue, { guildName: 'Test Server', hours: 12 });
  const json = embed.toJSON();

  assert.ok(json.description.includes('25'), 'reports the true total');
  assert.ok(json.description.length <= LIMITS.embedDescription, 'within the description limit');
  assert.ok(!json.footer && !json.timestamp, 'reads like the other notices: no footer or timestamp');
  assert.ok(json.description.includes('and 20 more'), 'overflow is summarised rather than truncated silently');
});

test('reminder embed handles a single pick', () => {
  const embed = reminders.reminderEmbed([fakeBet({ status: 'pending' })], { guildName: 'Test', hours: 1 });
  const json = embed.toJSON();

  assert.ok(json.description.includes('**1** pick'), 'singular wording');
  assert.ok(json.description.includes('1 hour'), 'singular hour');
});
