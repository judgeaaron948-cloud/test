'use strict';

/**
 * The bot's emoji set, and the builders that swap it in for Unicode emoji.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SET = require('../src/config/emoji');
const emoji = require('../src/lib/emoji');
const ui = require('../src/lib/ui');
const { iconFile } = require('../src/scripts/emoji');

// Fake IDs, so these tests do not depend on what has been uploaded.
const ids = Object.fromEntries(SET.ALL.map((entry, index) => [entry.name, String(1_000_000_000_000_000_000n + BigInt(index))]));
const lookup = emoji.create(ids);
const tag = (name) => `<:${name}:${ids[name]}>`;

test('every emoji has a valid, unique name and a real icon', () => {
  const names = new Set();
  for (const entry of SET.ALL) {
    assert.match(entry.name, /^[A-Za-z0-9_]{2,32}$/, `${entry.name} is not a valid Discord emoji name`);
    assert.ok(!names.has(entry.name), `${entry.name} is listed twice`);
    names.add(entry.name);
    if (entry.icon) assert.ok(fs.existsSync(iconFile(entry.icon, entry.weight)), `${entry.name}: Phosphor has no "${entry.icon}"`);
  }
  assert.ok(SET.ALL.length <= 2000, 'an app can own at most 2000 emoji');
});

test('message text gets the custom emoji and code keeps the original', () => {
  assert.equal(lookup.text('🏆 Top `🏆 code` 🔥'), `${tag('trophy')} Top \`🏆 code\` ${tag('fire')}`);
  assert.equal(lookup.text('```\n🔥 chart\n```'), '```\n🔥 chart\n```');
  assert.equal(lookup.text('⚠️ careful'), `${tag('warn')} careful`, 'the variation selector goes with the emoji');
  assert.equal(lookup.text('🦄 not in the set'), '🦄 not in the set');
});

test('plain-text places lose their emoji and keep text symbols', () => {
  assert.equal(lookup.strip('🏟️ Pick the sports you follow'), 'Pick the sports you follow');
  assert.equal(lookup.strip(`BetBuddies • ${tag('gear')} 9 categories`), 'BetBuddies • 9 categories');
  assert.equal(lookup.strip('Win ✓'), 'Win ✓');
  assert.equal(lookup.strip('★★☆☆ · 2 of 4 stars'), '★★☆☆ · 2 of 4 stars');
  assert.equal(lookup.strip('🔒'), '🔒', 'a label made only of an emoji is kept');
});

test('buttons get the white icon and menu options get the tile', () => {
  assert.deepEqual(lookup.forButton('🟢'), { id: ids.b_check, name: 'b_check' });
  assert.deepEqual(lookup.forButton('↩️'), { id: ids.b_undo, name: 'b_undo' });
  assert.deepEqual(lookup.forOption('🏀'), { id: ids.basketball, name: 'basketball' });
  assert.deepEqual(lookup.forOption({ name: '🏀' }), { id: ids.basketball, name: 'basketball' });
  assert.equal(lookup.forButton('🦄'), '🦄');
});

test('everything falls back to Unicode until the set is uploaded', () => {
  const empty = emoji.create({});
  assert.equal(empty.text('🏆 Top'), '🏆 Top');
  assert.equal(empty.forButton('🟢'), '🟢');
  assert.equal(empty.E.props, '🎭');
  assert.equal(empty.E.book_fanduel, '🏦');
  assert.equal(lookup.E.book_fanduel, tag('book_fanduel'));
});

test('the ui builders put emoji only where Discord draws them', () => {
  const trophy = emoji.custom('trophy') ?? '🏆';
  const json = new ui.EmbedBuilder()
    .setTitle('🏆 Leaderboard')
    .addFields({ name: 'Form', value: 'W4 `🔥`' })
    .setFooter({ text: 'BetBuddies • ⚙️ 9 categories' })
    .setAuthor({ name: '👤 Mike' })
    .toJSON();
  assert.equal(json.title, `${trophy} Leaderboard`);
  assert.equal(json.fields[0].value, 'W4 `🔥`');
  assert.equal(json.footer.text, 'BetBuddies • 9 categories');
  assert.equal(json.author.name, 'Mike');

  const menu = new ui.StringSelectMenuBuilder()
    .setCustomId('sports')
    .setPlaceholder('🏟️ Pick the sports you follow')
    .addOptions({ label: 'NBA', value: 'nba', emoji: '🏀' })
    .toJSON();
  assert.equal(menu.placeholder, 'Pick the sports you follow');
  assert.equal(menu.options[0].emoji.id ?? null, emoji.ids.basketball ?? null);

  const button = new ui.ButtonBuilder().setCustomId('win').setLabel('Win').setEmoji('🟢').setStyle(1).toJSON();
  assert.equal(button.emoji.id ?? null, emoji.ids.b_check ?? null);
});

test('a swap never pushes text past Discord limits', () => {
  const one = new ui.EmbedBuilder().setDescription('🏆'.repeat(2048)).toJSON();
  assert.ok(one.description.length <= 4096);

  // A long list keeps whole lines; the cut never splits a line or an emoji.
  const lines = Array.from({ length: 12 }, (_, i) => `🟢 \`+1.00U\` 🏀 Pick number ${i + 1} on the board`);
  const value = lines.join('\n');
  const listed = new ui.EmbedBuilder().addFields({ name: 'Recent', value }).toJSON().fields[0].value;
  assert.ok(listed.length <= 1024);
  assert.ok(value.startsWith(listed.split('\n')[0].includes('<:') ? '' : listed.split('\n')[0]));
  for (const line of listed.split('\n')) assert.match(line, /Pick number \d+ on the board$/);

  // An embed that outgrows 6000 characters in total is sent as written.
  const big = new ui.EmbedBuilder();
  for (let i = 0; i < 6; i += 1) big.addFields({ name: `🏆 Field ${i}`, value: `${'🔥 hot streak line\n'.repeat(45)}`.slice(0, 1000) });
  const json = big.toJSON();
  const total = json.fields.reduce((sum, item) => sum + item.name.length + item.value.length, 0);
  assert.ok(total <= 6000, `total ${total}`);
});

test('every emoji the bot sends has a replacement in the set', () => {
  const src = path.join(__dirname, '..', 'src');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  // Channel and role names cannot show custom emoji; scripts print to a terminal.
  const skip = /[\\/]scripts[\\/]|layout\.js$|config[\\/]emoji\.js$/;
  // Arrows drawn as text, which Discord does not turn into emoji.
  const text = new Set(['↗', '◀', '▶']);
  const pictographic = /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}/gu;

  for (const file of walk(src).filter((name) => name.endsWith('.js') && !skip.test(name))) {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, index) => {
      for (const [char] of line.matchAll(pictographic)) {
        if (text.has(char)) continue;
        assert.ok(emoji.tileFor.has(char) || emoji.buttonFor.has(char),
          `${path.relative(src, file)}:${index + 1} uses ${char}, which has no replacement in src/config/emoji.js`);
      }
    });
  }
});
