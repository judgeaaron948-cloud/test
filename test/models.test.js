'use strict';

/**
 * The Postgres model layer without a database: row mapping, the SQL each
 * operation builds, and connection-string handling.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { defineTable } = require('../src/models/table');
const { Betslip } = require('../src/models');
const db = require('../src/lib/db');
const stats = require('../src/lib/stats');

// ── Fixtures ────────────────────────────────────────────────────────────────

const things = defineTable({
  name: 'things',
  key: ['id'],
  columns: {
    id: { readOnly: true },
    guildId: {},
    title: {},
    history: { type: 'json' },
    tags: { type: 'array' },
    createdAt: { readOnly: true },
  },
});

const row = (overrides = {}) => ({
  id: '7',
  guild_id: 'g1',
  title: 'Lakers vs Celtics',
  history: [{ by: 'u1' }],
  tags: ['a'],
  created_at: new Date('2024-01-15T18:00:00Z'),
  ...overrides,
});

// ── Row mapping and SQL building ────────────────────────────────────────────

test('rows map to camelCase fields', () => {
  const thing = things.fromRow(row());

  assert.deepEqual(Object.keys(thing), ['id', 'guildId', 'title', 'history', 'tags', 'createdAt']);
  assert.equal(thing.guildId, 'g1');
  assert.equal(things.fromRow(undefined), null);
});

test('insert leaves out undefined fields so column defaults apply', () => {
  const { text, values } = things.insert({ guildId: 'g1', title: undefined, history: [{ by: 'u1' }], tags: ['a'] });

  assert.equal(text, 'INSERT INTO things (guild_id, history, tags) VALUES ($1, $2::jsonb, $3::text[]) RETURNING *');
  assert.deepEqual(values, ['g1', '[{"by":"u1"}]', ['a']]);
});

test('unknown fields are rejected rather than silently dropped', () => {
  assert.throws(() => things.insert({ nope: 1 }), /no field "nope"/);
  assert.throws(() => things.where({ nope: 1 }, []), /no field "nope"/);
});

test('save writes only the fields that changed', () => {
  const thing = things.fromRow(row());
  assert.equal(things.update(thing), null, 'nothing changed, so nothing is written');

  thing.title = 'Knicks vs Heat';
  const { text, values } = things.update(thing);

  assert.equal(text, 'UPDATE things SET title = $1, updated_at = now() WHERE id = $2 RETURNING *');
  assert.deepEqual(values, ['Knicks vs Heat', '7']);
});

test('a list that only grew is appended to, so concurrent additions both survive', () => {
  const thing = things.fromRow(row());
  thing.history.push({ by: 'u2' });

  const { text, values } = things.update(thing);
  assert.match(text, /history = history \|\| \$1::jsonb/);
  assert.equal(values[0], '[{"by":"u2"}]');
});

test('a list that was edited is replaced', () => {
  const thing = things.fromRow(row());
  thing.tags = ['b'];

  const { text, values } = things.update(thing);
  assert.match(text, /tags = \$1::text\[\]/);
  assert.deepEqual(values[0], ['b']);
});

test('read-only fields are never written by save', () => {
  const thing = things.fromRow(row());
  thing.id = '8';
  thing.createdAt = new Date();

  assert.equal(things.update(thing), null);
});

test('save refuses objects that did not come from the database', () => {
  assert.throws(() => things.update({ id: '7', title: 'x' }), /loaded from the database/);
});

// ── Betslip queries ─────────────────────────────────────────────────────────

test('betslip filters become parameterised SQL', () => {
  const from = new Date('2024-01-01T00:00:00Z');
  const to = new Date('2024-01-31T23:59:59Z');

  const { text, values } = Betslip.buildFind(
    { guildId: 'g1', status: ['pending', 'win'], posted: true, createdFrom: from, createdTo: to, reminded: false },
    { order: 'desc', limit: 25 },
  );

  assert.equal(
    text,
    'SELECT * FROM betslips WHERE guild_id = $1 AND status = ANY($2::text[]) '
      + "AND message_id NOT LIKE 'pending-%' AND created_at >= $3 AND created_at <= $4 "
      + 'AND reminder_sent_at IS NULL ORDER BY created_at DESC, id DESC LIMIT $5',
  );
  assert.deepEqual(values, ['g1', ['pending', 'win'], from, to, 25]);
});

test('an unusable betslip id matches nothing instead of erroring', () => {
  // Buttons on picks posted while the bot used MongoDB carry ObjectIds.
  const { text, values } = Betslip.buildFind({ id: '507f1f77bcf86cd799439011', guildId: 'g1' });

  assert.match(text, /WHERE false AND guild_id = \$1/);
  assert.deepEqual(values, ['g1']);
});

test('betslip ids are positive integers that fit in a bigint', () => {
  for (const id of ['1', '42', '123456789012345678']) assert.ok(Betslip.isValidId(id), id);

  for (const id of ['0', '-1', '1.5', '507f1f77bcf86cd799439011', '1234567890123456789', '', 42, null, undefined]) {
    assert.ok(!Betslip.isValidId(id), String(id));
  }
});

test('period filters bound the posting date', () => {
  assert.deepEqual(stats.periodQuery('all'), {});

  const { createdFrom, createdTo } = stats.periodQuery('today');
  assert.ok(createdFrom instanceof Date && createdTo instanceof Date);
  assert.ok(createdFrom <= new Date() && new Date() <= createdTo);
});

// ── Connection strings ──────────────────────────────────────────────────────

test('a Neon connection string keeps strict TLS without the sslmode warning', () => {
  const options = db.poolOptions(
    'postgresql://user:pass@ep-x-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  );
  const url = new URL(options.connectionString);

  assert.equal(url.searchParams.get('sslmode'), 'verify-full');
  assert.equal(url.searchParams.has('channel_binding'), false);
  assert.equal(url.password, 'pass');
  assert.equal(options.enableChannelBinding, true);
});

test('a connection string without TLS settings passes through unchanged', () => {
  const plain = 'postgresql://user:pass@localhost:5432/betbuddies';
  const options = db.poolOptions(plain);

  assert.equal(options.connectionString, plain);
  assert.equal(options.enableChannelBinding, false);
});

test('a leftover MongoDB URI fails with a clear message', () => {
  assert.throws(() => db.poolOptions('mongodb+srv://u:p@cluster0.example.net/'), /postgresql:\/\//);
});
