'use strict';

/**
 * Round trips against a real PostgreSQL database.
 *
 * Skipped unless TEST_DATABASE_URL is set, so `npm test` never writes to a
 * database by accident. Everything is written under a throwaway guild ID and
 * deleted afterwards.
 *
 *   TEST_DATABASE_URL=postgresql://… npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const url = process.env.TEST_DATABASE_URL;

test('postgres round trips', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, async (t) => {
  const db = require('../src/lib/db');
  const { Betslip, Capper, Settings } = require('../src/models');
  const grading = require('../src/lib/grading');
  const { COLORS } = require('../src/config/constants');

  const guildId = `test-${process.pid}-${Date.now()}`;
  let sequence = 0;

  const newBet = (overrides = {}) => Betslip.create({
    guildId,
    capperId: 'capper-1',
    capperName: 'Tester',
    messageId: `${guildId}-msg-${(sequence += 1)}`,
    channelId: 'chan-1',
    platform: 'FanDuel',
    sport: 'NBA',
    betType: 'Spread',
    title: 'Lakers vs Celtics',
    description: 'Celtics -4.5',
    units: 1,
    americanOdds: '+100',
    decimalOdds: 2,
    status: 'pending',
    ...overrides,
  });

  await db.connect(url);

  t.after(async () => {
    await db.query('DELETE FROM betslips WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM cappers WHERE guild_id = $1', [guildId]);
    await db.query('DELETE FROM guild_settings WHERE guild_id = $1', [guildId]);
    await db.disconnect();
  });

  await t.test('the health check reports a live connection', async () => {
    assert.equal(typeof (await db.latency()), 'number');
    assert.equal(db.status().healthy, true);
    assert.ok(db.status().version);
  });

  await t.test('settings are created with defaults and patched in place', async () => {
    assert.equal(await Settings.findOne({ guildId }), null);

    const created = await Settings.upsert(guildId, { playsChannelId: 'chan-1', logsChannelId: 'chan-1' });
    assert.equal(created.playsChannelId, 'chan-1');
    assert.equal(created.allowTailing, true);
    assert.equal(created.reminderHours, 12);
    assert.equal(created.reminderMode, 'dm');
    assert.equal(created.currencySymbol, '$');
    assert.equal(created.brandColor, COLORS.brand);
    assert.equal(created.publicProfiles, true, 'cappers may share a public record page unless an admin says no');

    const patched = await Settings.upsert(guildId, { unitValue: 2.5, resultsChannelId: null });
    assert.equal(patched.unitValue, 2.5);
    assert.equal(patched.playsChannelId, 'chan-1', 'fields outside the patch are kept');

    assert.ok((await Settings.findWithReminders()).some((row) => row.guildId === guildId));
    await Settings.upsert(guildId, { reminderMode: 'off' });
    assert.ok(!(await Settings.findWithReminders()).some((row) => row.guildId === guildId));

    await assert.rejects(Settings.upsert(guildId, { reminderMode: 'sometimes' }), /Invalid reminder mode/);
  });

  await t.test('cappers register once per guild and save their changes', async () => {
    const capper = await Capper.create({ guildId, userId: 'capper-1', username: 'tester', addedBy: 'admin' });
    assert.equal(capper.active, true);
    assert.equal(capper.wins, 0);

    await assert.rejects(
      Capper.create({ guildId, userId: 'capper-1', username: 'again' }),
      (error) => error.code === '23505',
    );

    capper.active = false;
    capper.tier = 'Pro';
    await Capper.save(capper);

    const reloaded = await Capper.findOne({ guildId, userId: 'capper-1' });
    assert.equal(reloaded.active, false);
    assert.equal(reloaded.tier, 'Pro');
    assert.equal((await Capper.find({ guildId, active: true })).length, 0);

    reloaded.active = true;
    await Capper.save(reloaded);
    assert.equal(await Capper.count({ guildId, active: true }), 1);

    // A public record page's link is unique across every server.
    const slug = `db-test-${guildId}`;
    assert.equal(reloaded.publicSlug, null, 'public pages start off');
    await Capper.update({ guildId, userId: 'capper-1' }, { publicSlug: slug });
    assert.equal((await Capper.findOne({ publicSlug: slug })).userId, 'capper-1');
    await Capper.create({ guildId, userId: 'capper-2', username: 'second' });
    await assert.rejects(Capper.update({ guildId, userId: 'capper-2' }, { publicSlug: slug }), (error) => error.code === '23505');
    await Capper.update({ guildId, userId: 'capper-1' }, { publicSlug: null });
    assert.equal(await Capper.findOne({ publicSlug: slug }), null);
    await Capper.deleteOne({ guildId, userId: 'capper-2' });
  });

  await t.test('a betslip round trips with its defaults', async () => {
    const legs = [{ description: 'Leg A', americanOdds: '-110', decimalOdds: 1.9091 }];
    const bet = await newBet({ legs });

    assert.ok(Betslip.isValidId(bet.id));
    assert.equal(bet.status, 'pending');
    assert.equal(bet.confidence, 'standard');
    assert.equal(bet.netUnits, 0);
    assert.deepEqual(bet.tailedBy, []);
    assert.deepEqual(bet.gradeHistory, []);
    assert.deepEqual(bet.legs, legs);
    assert.ok(bet.createdAt instanceof Date);

    const found = await Betslip.findOne({ id: bet.id, guildId });
    assert.deepEqual({ ...found }, { ...bet });

    assert.equal(await Betslip.findOne({ id: bet.id, guildId: 'another-guild' }), null, 'lookups are scoped to a guild');
    assert.equal(await Betslip.findOne({ id: 'not-an-id', guildId }), null);
    await assert.rejects(newBet({ status: 'maybe' }), /Invalid betslip status/);
  });

  await t.test('filters, ordering, and limits', async () => {
    const posted = await newBet({ title: 'posted' });
    const unposted = await newBet({ title: 'unposted', messageId: `pending-${guildId}` });

    const postedIds = (await Betslip.find({ guildId, posted: true })).map((bet) => bet.id);
    assert.ok(postedIds.includes(posted.id));
    assert.ok(!postedIds.includes(unposted.id));

    const newest = await Betslip.find({ guildId }, { order: 'desc', limit: 2 });
    assert.equal(newest.length, 2);
    assert.ok(newest[0].createdAt >= newest[1].createdAt);

    const inAnHour = new Date(Date.now() + 3_600_000);
    assert.equal((await Betslip.find({ guildId, createdFrom: inAnHour })).length, 0);
    assert.ok((await Betslip.find({ guildId, createdTo: inAnHour })).length >= 2);

    assert.ok((await Betslip.count({ guildId, status: 'pending' })) >= 2);
    assert.equal(await Betslip.count({ guildId, status: [] }), 0);
  });

  await t.test('grading writes the result, the audit trail, and the capper cache', async () => {
    const bet = await newBet({ units: 2, americanOdds: '+150', decimalOdds: 2.5 });
    const offline = { graderId: 'admin', client: null, settings: null, message: null };

    const graded = await grading.gradeBet({ bet, outcome: 'win', ...offline });
    assert.equal(graded.ok, true);
    assert.equal(graded.net, 3);

    const stored = await Betslip.findOne({ id: bet.id });
    assert.equal(stored.status, 'win');
    assert.equal(stored.netUnits, 3);
    assert.equal(stored.gradedBy, 'admin');
    assert.equal(stored.gradeHistory.length, 1);
    assert.ok(stored.gradeHistory[0].at instanceof Date);

    const capper = await Capper.findOne({ guildId, userId: 'capper-1' });
    assert.equal(capper.wins, 1);
    assert.equal(capper.profit, 3);

    assert.equal((await grading.undoGrade({ bet: stored, ...offline })).ok, true);
    const reverted = await Betslip.findOne({ id: bet.id });
    assert.equal(reverted.status, 'pending');
    assert.equal(reverted.gradeHistory.length, 2);
    assert.equal((await Capper.findOne({ guildId, userId: 'capper-1' })).wins, 0);
  });

  await t.test('history entries added at the same moment are both kept', async () => {
    const bet = await newBet();
    const first = await Betslip.findOne({ id: bet.id });
    const second = await Betslip.findOne({ id: bet.id });

    first.editHistory.push({ by: 'a', at: new Date(), changes: 'one' });
    second.editHistory.push({ by: 'b', at: new Date(), changes: 'two' });
    await Betslip.save(first);
    await Betslip.save(second);

    const stored = await Betslip.findOne({ id: bet.id });
    assert.deepEqual(stored.editHistory.map((entry) => entry.by), ['a', 'b']);
  });

  await t.test('tail and fade clicks are atomic and survive a later save', async () => {
    const bet = await newBet();
    const stale = await Betslip.findOne({ id: bet.id });

    let updated = await Betslip.takeSide(bet.id, 'member-1', 'tail');
    assert.deepEqual(updated.tailedBy, ['member-1']);

    updated = await Betslip.takeSide(bet.id, 'member-1', 'tail');
    assert.deepEqual(updated.tailedBy, ['member-1'], 'no duplicates');

    updated = await Betslip.takeSide(bet.id, 'member-1', 'fade');
    assert.deepEqual(updated.tailedBy, []);
    assert.deepEqual(updated.fadedBy, ['member-1']);

    await Betslip.takeSide(bet.id, 'member-2', 'tail');

    stale.title = 'Edited after the clicks';
    await Betslip.save(stale);

    const stored = await Betslip.findOne({ id: bet.id });
    assert.equal(stored.title, 'Edited after the clicks');
    assert.deepEqual(stored.fadedBy, ['member-1']);
    assert.deepEqual(stored.tailedBy, ['member-2']);

    updated = await Betslip.leaveSide(bet.id, 'member-1', 'fade');
    assert.deepEqual(updated.fadedBy, []);

    assert.equal(await Betslip.takeSide('999999999999', 'member-1', 'tail'), null);
  });

  await t.test('reminders are recorded once per slip', async () => {
    const bet = await newBet();

    const before = (await Betslip.find({ guildId, reminded: false })).map((row) => row.id);
    assert.ok(before.includes(bet.id));

    assert.equal(await Betslip.markReminded([bet.id]), 1);

    const after = (await Betslip.find({ guildId, reminded: false })).map((row) => row.id);
    assert.ok(!after.includes(bet.id));
  });

  await t.test('deletes report what they removed and refuse an empty filter', async () => {
    const bet = await newBet({ capperId: 'capper-2' });
    assert.equal(await Betslip.deleteById(bet.id), true);
    assert.equal(await Betslip.deleteById(bet.id), false);

    await newBet({ capperId: 'capper-2' });
    await newBet({ capperId: 'capper-2' });
    assert.equal(await Betslip.deleteMany({ guildId, capperId: 'capper-2' }), 2);

    await assert.rejects(Betslip.deleteMany({}), /Refusing/);
    assert.equal(await Capper.deleteOne({ guildId, userId: 'nobody' }), false);
  });
});
