import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { Database } from '../src/storage/Database.js';
import { GuildDirectory } from '../src/discord/GuildDirectory.js';
import { ParticipationReminders } from '../src/discord/ParticipationReminders.js';
import { ManagementData } from '../src/activities/ManagementData.js';

const id = n => String(100000000000000000n + BigInt(n));
const guildId = id(1), owner = id(10), admin = id(11), manager = id(12), player = id(13), bot = id(14);
const roles = [
  { id: guildId, name: '@everyone', permissions: '52224', position: 0 }, { id: id(20), name: 'Admin', permissions: '8', position: 5 },
  { id: id(21), name: 'Zarząd', permissions: '0', position: 4 }, { id: id(22), name: 'Klan', permissions: '0', position: 3 },
  { id: id(23), name: 'Integracja', permissions: '0', position: 2, managed: true }, { id: id(24), name: 'Do pingu', permissions: '0', position: 1, mentionable: true },
];
const member = (userId, held, extra = {}) => ({ user: { id: userId, username: `u${userId.slice(-2)}`, ...extra }, roles: held });

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'management-data-'));
  const database = new Database(join(directory, 'db.sqlite'), new WarCalendar(), join(directory, 'backups'));
  t.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  database.setManagementRoles(guildId, [id(21)]);
  const state = { posts: [], down: false, members: [member(owner, []), member(admin, [id(20)]), member(manager, [id(21), id(22)]), member(player, [id(22)]), member(bot, [], { bot: true })] };
  const channels = [
    { id: id(30), name: 'ogólny', type: 0, position: 1 }, { id: id(31), name: 'tajny', type: 0, position: 0, permission_overwrites: [{ id: guildId, allow: '0', deny: '1024' }] },
    { id: id(32), name: 'głosowy', type: 2, position: 2 }, { id: id(33), name: 'głośny', type: 5, position: 3, permission_overwrites: [{ id: bot, allow: '131072', deny: '0' }] }];
  const request = async (url, options = {}) => {
    if (state.down) return Response.json({}, { status: 500 });
    const path = url.replace('https://discord.com/api/v10', '');
    if (options.method) { state.posts.push({ path, method: options.method, body: options.body && JSON.parse(options.body) }); return Response.json({ id: id(90 + state.posts.length) }); }
    if (path === '/users/@me') return Response.json({ id: bot });
    if (path === `/guilds/${guildId}`) return Response.json({ owner_id: owner });
    if (path.endsWith('/roles')) return Response.json(roles);
    if (path.endsWith('/channels')) return Response.json(channels);
    if (path.includes('/members?')) return Response.json(state.members);
    const found = state.members.find(item => path.endsWith(`/members/${item.user.id}`));
    return found ? Response.json(found) : Response.json({}, { status: 404 });
  };
  const now = new Date('2026-12-24T12:00:00Z');
  const data = new ManagementData(database, { directory: new GuildDirectory('token', request), participation: new ParticipationReminders(database, 'token', request), token: 'token', request, clock: () => now });
  const as = userId => ({ get: route => data.handle('GET', route, { guildId, userId, name: 'X' }, null), post: (route, body) => data.handle('POST', route, { guildId, userId, name: 'X' }, body) });
  const save = (name, values) => database.update(guildId, name, name, values, now);
  return { database, state, as, save, now };
}

test('players are refused, management runs the week and only administrators see and change settings', async t => {
  const { as, database, state } = setup(t);
  for (const [method, route] of [['get', 'data'], ['get', 'settings'], ['post', 'tech'], ['post', 'settings'], ['post', 'season']]) {
    await assert.rejects(as(player)[method](route, { key: 'day1', value: 40 }), { status: 403 }, route);
  }
  await assert.rejects(as(id(99)).get('data'), { status: 403 });
  assert.equal((await as(manager).get('data')).admin, false);
  for (const change of [{ item: 'management', value: [] }, { item: 'reminders', value: id(30) }, { item: 'ascension-pets', value: [] }]) await assert.rejects(as(manager).post('settings', change), { status: 403 });
  await assert.rejects(as(manager).get('settings'), { status: 403 });
  assert.deepEqual(database.managementRoles(guildId), [id(21)]);
  for (const person of [owner, admin]) assert.equal((await as(person).get('data')).admin, true);
  // Rights are read on every request.
  state.members[1].roles = [];
  await assert.rejects(as(admin).get('settings'), { status: 403 });
  state.down = true;
  await assert.rejects(as(owner).get('data'));
});

test('an administrator changes every setting and wrong values are refused', async t => {
  const { as, database, state } = setup(t);
  const save = (item, value) => as(admin).post('settings', { item, value, requestId: 'request-0001' });
  for (const item of ['reminders', 'forge', 'control']) assert.equal((await save(item, id(30))).values[item], id(30));
  assert.equal((await save('reminders', null)).values.reminders, null);
  for (const item of ['management', 'participants', 'ping', 'ascension-forge', 'ascension-pets', 'ascension-mounts', 'ascension-skills']) assert.deepEqual((await save(item, [id(22)])).values[item], [id(22)]);
  assert.equal((await save('vacation', id(22))).values.vacation, id(22));
  assert.deepEqual((await save('target', { kind: 'here' })).values.target, { kind: 'here', roleId: null });
  assert.deepEqual((await save('target', { kind: 'role', roleId: id(24) })).values.target, { kind: 'role', roleId: id(24) });
  assert.deepEqual((await save('champion', { mode: 'user', userId: player })).values.champion, { mode: 'user', userId: player });
  assert.deepEqual((await save('champion', { mode: 'none' })).values.champion, { mode: 'none' });
  assert.deepEqual((await save('champion', { mode: 'auto' })).values.champion, { mode: 'auto' });
  const posted = await save('panel-reports', id(30));
  assert.equal(posted.notice, 'Opublikowano post.');
  assert.equal(state.posts.at(-1).path, `/channels/${id(30)}/messages`);
  const view = await as(admin).get('settings');
  assert.deepEqual(view.channels.map(channel => [channel.name, channel.canPost, channel.canMention]), [['tajny', false, false], ['ogólny', true, false], ['głośny', true, true]]);
  assert.ok(!view.roles.some(role => role.id === guildId) && !view.members.some(item => item.id === bot));
  for (const [item, value] of [['reminders', id(32)], ['reminders', 'x'], ['ping', [guildId]], ['ping', [id(77)]], ['ping', null], ['vacation', id(20)], ['vacation', id(23)],
    ['target', { kind: 'role', roleId: id(77) }], ['target', { kind: 'all' }], ['champion', { mode: 'user', userId: bot }], ['ascension-x', [id(22)]], ['panel-x', id(30)], ['other', 1]]) {
    await assert.rejects(save(item, value), `${item} ${JSON.stringify(value)}`);
  }
  assert.equal(database.vacations.role(guildId), id(22));
});

test('management edits technology, removes players and resets the season only when confirmed', async t => {
  const { as, database, save } = setup(t);
  const team = as(manager);
  assert.deepEqual(await team.post('tech', { key: 'day1', value: '12%' }), { value: 12 });
  for (const body of [{ key: 'day1', value: 13 }, { key: 'day1', value: 44 }, { key: 'x', value: 4 }]) await assert.rejects(team.post('tech', body));
  save(player, { hammers: 5, mount_cost: 40 }); save(admin, { hammers: 5 });
  const { week } = await team.get('data');
  await assert.rejects(team.post('players', { week: '2026-01-01', ids: [player] }), { code: 'new-week' });
  assert.deepEqual(await team.post('players', { week, ids: [player, player] }), { count: 1 });
  assert.deepEqual((await team.get('data')).players.map(item => item.id), [admin]);
  await assert.rejects(team.post('tech/reset', {}));
  await assert.rejects(team.post('season', { confirmation: 'tak', requestId: 'request-0002' }), /BYEBYESEASON/);
  assert.equal(database.profile(guildId, player).mount_cost, 40);
  assert.equal((await team.post('season', { confirmation: 'byebyeseason', requestId: 'request-0002' })).count, 2);
  assert.equal(database.profile(guildId, player).mount_cost, null);
});

test('orders need the /ping role, a usable channel and a recipient who gets the notification', async t => {
  const { as, database, state } = setup(t);
  const order = (extra = {}) => as(manager).post('order', { order: 'fight', channelId: id(30), requestId: 'request-0003', ...extra });
  await assert.rejects(order(), /Nie masz roli/);
  database.setPingRoles(guildId, [id(21)]);
  await assert.rejects(order(), /odbiorcę/);
  database.setPingTarget(guildId, 'everyone');
  await assert.rejects(order(), /wspominania/);
  await assert.rejects(order({ channelId: id(31) }), /nie może pisać/);
  assert.deepEqual(await order({ channelId: id(33) }), { channel: 'głośny' });
  assert.deepEqual(state.posts.at(-1).body.allowed_mentions, { parse: ['everyone'] });
  assert.equal(state.posts.at(-1).body.nonce, 'request-0003');
  database.setPingTarget(guildId, 'role', id(22));
  await assert.rejects(order(), /oznaczyć tej roli/);
  database.setPingTarget(guildId, 'role', id(24));
  await order();
  assert.match(state.posts.at(-1).body.content, new RegExp(id(24)));
});

test('missing updates separate no entry from an old entry', async t => {
  const { as, database } = setup(t);
  assert.deepEqual(await as(manager).get('missing'), { configured: false });
  database.setParticipationRoles(guildId, [id(22)]);
  database.update(guildId, player, 'x', { hammers: 1 }, new Date('2026-12-23T12:00:00Z'));
  const view = await as(manager).get('missing');
  assert.deepEqual([view.missing, view.stale, view.enrolled, view.total], [['u12'], ['u13'], 1, 2]);
});
