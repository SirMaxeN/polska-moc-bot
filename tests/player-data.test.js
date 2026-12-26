import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { ScoringService } from '../src/domain/ScoringService.js';
import { Database } from '../src/storage/Database.js';
import { PlayerData } from '../src/activities/PlayerData.js';

const player = { guildId: '100000000000000001', userId: '100000000000000002', name: 'Kowal' };
const other = { ...player, userId: '100000000000000003', name: 'Inny' };

function setup(t, membership = async () => 'member') {
  const directory = mkdtempSync(join(tmpdir(), 'player-data-'));
  const database = new Database(join(directory, 'db.sqlite'), new WarCalendar(), join(directory, 'backups'));
  t.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const state = { now: new Date('2026-12-24T12:00:00Z'), calls: [] };
  const mobile = { code: (...ids) => { state.calls.push(ids); return 'ABC234'; }, revoke: (...ids) => state.calls.push(ids) };
  return { database, state, data: new PlayerData(database, new ScoringService(), { mobile, membership, clock: () => state.now }) };
}
const week = data => data.load(player).week;

test('a player saves only their own changed numbers and the rest stays', async t => {
  const { data } = setup(t);
  assert.equal(data.load(player).today, 3);
  assert.equal(data.load(player).values.hammers, null);
  await data.handle('POST', 'data', player, { week: week(data), values: { hammers: 1000, gems: 5, mount_cost: 40 } });
  const saved = await data.handle('POST', 'data', player, { week: week(data), values: { hammers: 0 }, userId: other.userId });
  assert.deepEqual([saved.values.hammers, saved.values.gems, saved.values.mount_cost], [0, 5, 40]);
  assert.equal(data.load(other).values.gems, null);
});

test('wrong fields and numbers are refused', async t => {
  const { data } = setup(t);
  const save = values => data.save(player, { week: week(data), values });
  for (const values of [{ hammers: -1 }, { hammers: 1.5 }, { hammers: '5' }, { mount_cost: 0 }, { user_id: 1 }, {}, null, [1]]) await assert.rejects(save(values), JSON.stringify(values));
  await assert.rejects(save({ hammers: Number.MAX_SAFE_INTEGER }), /zbyt duże/);
});

test('a page opened before the weekly reset cannot save over the new week', async t => {
  const { data, state } = setup(t);
  const old = week(data);
  state.now = new Date('2026-12-30T12:00:00Z');
  await assert.rejects(data.save(player, { week: old, values: { hammers: 5 } }), { code: 'new-week' });
  assert.equal(data.load(player).values.hammers, null);
});

test('a scan saved while the form is open is not overwritten without asking', async t => {
  const { data, database, state } = setup(t);
  const save = (values, base) => data.save(player, { week: week(data), values, base });
  await save({ hammers: 1000, gems: 5 }, { hammers: null, gems: null });
  database.update(player.guildId, player.userId, player.name, { hammers: 1500 }, state.now);
  assert.equal((await data.handle('GET', 'data.json', player)).values.hammers, 1500);
  await assert.rejects(save({ hammers: 1100, gems: 6 }, { hammers: 1000, gems: 5 }), { code: 'changed' });
  assert.deepEqual([data.load(player).values.hammers, data.load(player).values.gems], [1500, 5]);
  // Other fields, the same number and a decision made after seeing the newer number go through.
  assert.equal((await save({ gems: 7 }, { gems: 5 })).values.hammers, 1500);
  assert.equal((await save({ hammers: 1500 }, { hammers: 1000 })).values.hammers, 1500);
  assert.equal((await save({ hammers: 1100 }, { hammers: 1500 })).values.hammers, 1100);
});

test('leaving the server ends saving and only clan members connect a phone', async t => {
  let answer = 'gone';
  const { data, state } = setup(t, async () => { if (answer === 'down') throw new Error('Discord is down'); return answer; });
  const values = { hammers: 5 };
  await assert.rejects(data.save(player, { week: week(data), values }), { code: 'not-a-member' });
  answer = 'down';
  assert.equal((await data.save(player, { week: week(data), values })).values.hammers, 5);
  await assert.rejects(data.pair(player));
  answer = 'outsider';
  await assert.rejects(data.pair(player), /tylko dla członków klanu/);
  assert.equal(state.calls.length, 0);
  answer = 'member';
  assert.deepEqual(await data.handle('POST', 'phone', player, {}), { code: 'ABC234', minutes: 10 });
  assert.deepEqual(state.calls[0], [player.guildId, player.userId, 'Kowal']);
});
