import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { ScoringService } from '../src/domain/ScoringService.js';
import { UserInputError } from '../src/domain/UserInputError.js';
import { wilson } from '../src/domain/WarSimulation.js';
import { listImages } from '../src/discord/ListImage.js';
import { WarReport } from '../src/discord/WarReport.js';
import { Database } from '../src/storage/Database.js';
import { MobileSync } from '../src/http/MobileSync.js';
import { ReportsData } from '../src/activities/ReportsData.js';

const id = n => String(100000000000000000n + BigInt(n));
const guildId = id(1), manager = id(2), player = id(3), left = id(4);

function setup(t, start = '2026-12-26T12:00:00Z') {
  const state = { now: new Date(start), posts: [], announced: [], staff: new Set([manager]), roster: true };
  const database = new Database(':memory:', new WarCalendar());
  t.after(() => database.close());
  const mobile = new MobileSync(database, new ScoringService(), { clock: () => state.now.getTime(), announcer: { send: async (...args) => { state.announced.push(args); return true; } } });
  const members = [[manager, 'Szefowa'], [player, 'Kowal']].map(([user, nick]) => ({ user: { id: user }, nick, roles: [] }));
  const participation = { members: async () => { if (!state.roster) throw new Error('down'); return members; }, ascensions: async () => { if (!state.roster) throw new Error('down'); return new Map([[player, ['mounts']]]); }, enrollment: async () => null };
  const directory = { channels: async () => [{ id: id(30), name: 'raporty', canPost: true }, { id: id(31), name: 'zamek', canPost: false }], visible: async () => new Set([id(30)]),
    post: async (channel, message, nonce) => { state.posts.push({ channel, message, nonce }); return state.refuseFiles && message.files ? { ok: false, status: 403 } : { ok: true, status: 200 }; } };
  const data = new ReportsData(database, { directory, participation, mobile, clock: () => state.now, membership: async (_, user) => user === left ? 'gone' : 'member' });
  const as = userId => {
    const run = (method, route, body = null) => data.handle(method, route, { guildId, userId, name: 'X' }, body, async () => state.staff.has(userId));
    return { get: route => run('GET', route), post: (route, body) => run('POST', route, body) };
  };
  const lists = mobile.warLists;
  const war = (enemies = 3) => {
    const ours = ['A', 'B', 'C'].map((name, i) => ({ name, power: 300 - i })), rivals = Array.from({ length: enemies }, (_, i) => ({ name: `R${i + 1}`, power: 200 - i }));
    return { request_id: randomUUID(), observed_at: state.now.toISOString(), own_clan: 'My', enemy_clan: 'Oni', own_bonus: { damage: 0, health: 0 }, enemy_bonus: { damage: 0, health: 0 }, ours, enemies: rivals, profiles: { ours: ['secret'] },
      plan: { type: 'simulation', assignments: ours.map((ally, i) => ({ name: ally.name, ranged: true, matchups: rivals.map((rival, j) => { const wins = 900 - 100 * Math.abs(i - j); return { name: rival.name, ranged: true, wins, losses: 1000 - wins, draws: 0, trials: 1000, probability: wins / 1000, interval: wilson(wins, 1000) }; }) })) } };
  };
  const put = (table, payload, day = lists.officialDay()) => database.db.prepare(`INSERT OR REPLACE INTO ${table} VALUES(?,?,?,?,?,?)`).run(guildId, day, payload.request_id, manager, state.now.toISOString(), JSON.stringify(payload));
  const save = (user, values) => database.update(guildId, user, user, values, state.now);
  return { state, database, mobile, data, as, lists, war, put, save };
}

test('members read the reports but never see drafts, flags or resource changes', async t => {
  const { as, put, war, save, state, database } = setup(t);
  save(player, { hammers: 100 });
  state.now = new Date('2026-12-26T13:00:00Z');
  save(player, { hammers: 10 });
  put('war_drafts', war()); put('war_lists', war(), 'TEST'); put('war_lists', war(), '2026-12-20');
  database.reportStore.flag(guildId, player, { name: 'Kowal', reason: 'Inne', note: 'tajne', author: manager, authorName: 'Szefowa', at: state.now.toISOString() });
  const member = await as(player).get('data'), staff = await as(manager).get('data');
  assert.equal(member.manager, false);
  assert.equal(member.staff, undefined);
  assert.doesNotMatch(JSON.stringify(member), /tajne|hammers_before|Szefowa/);
  assert.deepEqual(member.wars.map(item => item.id), ['preview', '2026-12-20']);
  const preview = await as(player).get('war/preview');
  assert.deepEqual([preview.preview, preview.realTech, preview.published], [true, false, null]);
  assert.doesNotMatch(JSON.stringify(preview), /secret/);
  assert.deepEqual((await as(player).get('weeks')).weeks.map(week => week.id), ['2026-12-20']);
  assert.deepEqual(member.players[0].ascension, ['mounts']);
  assert.deepEqual(staff.wars.map(item => item.id), ['now', 'preview', '2026-12-20']);
  assert.deepEqual(staff.staff.changes.map(({ field, from, to, name }) => ({ field, from, to, name })), [{ field: 'hammers', from: 100, to: 10, name: player }]);
  await assert.rejects(as(player).get('war/now'), { status: 404 });
  await assert.rejects(as(player).get('channels'), { status: 403 });
  for (const route of ['war/publish', 'flag', 'unflag', 'clear', 'send']) await assert.rejects(as(player).post(route, {}), { status: 403 }, route);
  await assert.rejects(as(left).get('data'), { status: 403 });
  assert.doesNotMatch(JSON.stringify(await as(player).get('war/2026-12-20')), /secret/);
  state.roster = false;
  assert.equal((await as(player).get('data')).ascensionsKnown, false);
  // A removed role stops working at once.
  state.staff.clear();
  await assert.rejects(as(manager).post('flag', { id: player, name: 'Kowal', reason: 'Inne' }), { status: 403 });
});

test('a Sunday scan waits as a draft and management publishes it with its own choices', async t => {
  const { as, put, war, lists, state } = setup(t, '2026-12-27T10:00:00Z');
  put('war_drafts', war());
  assert.equal(lists.official(guildId), null);
  assert.match(lists.report(guildId, player, state.now).content, /Zarząd sprawdza/);
  const draft = await as(manager).get('war/now');
  assert.equal(draft.published, null);
  const edits = { pins: [['A', 'R3'], ['B', 'R3']], out: ['C'], skip: ['R1'] };
  for (const wrong of [{ pins: [['A', 'X']], out: [], skip: [] }, { pins: [], out: ['A', 'B', 'C'], skip: [] }, { pins: [['A', 'R1']], out: [], skip: ['R1'] }, null]) {
    await assert.rejects(as(manager).post('war/publish', { base: draft.base, published: null, edits: wrong }), UserInputError);
  }
  assert.equal(lists.official(guildId), null);
  const { war: published, notified } = await as(manager).post('war/publish', { base: draft.base, published: null, edits, ping: true });
  assert.equal(notified, true);
  assert.equal(state.announced.length, 1);
  assert.deepEqual(published.edits, edits);
  assert.equal(published.published.current, true);
  const { plan } = WarReport.compute(lists.official(guildId));
  assert.deepEqual(plan.assignments.map(item => [item.name, item.main]), [['A', 'R3'], ['B', 'R3']]);
  assert.deepEqual((await as(player).get('war/now')).edits, edits);
  // Somebody who still looks at the unpublished version cannot overwrite it.
  await assert.rejects(as(manager).post('war/publish', { base: draft.base, published: null, edits }), /zmieniła się w międzyczasie/);
  await as(manager).post('war/publish', { base: draft.base, published: published.published.id, edits: { pins: [], out: [], skip: [] }, ping: false });
  assert.equal(state.announced.length, 1);
  // The same list once more, this time on the channel but without a ping.
  const again = await as(manager).post('war/publish', { base: draft.base, published: lists.official(guildId).request_id, edits: { pins: [], out: [], skip: [] }, post: true, ping: false, intro: ' Bądźcie o 20\nDzięki ' });
  assert.deepEqual([again.posted, again.notified, state.announced.length], [true, false, 2]);
  assert.deepEqual(state.announced[1][4], { quiet: true, same: true, intro: 'Bądźcie o 20\nDzięki' });
  assert.deepEqual(state.announced[0][4], { quiet: false, same: false, intro: '' });
  assert.equal(WarReport.compute(lists.official(guildId)).plan.assignments.length, 3);
  // A newer scan is again a draft and keeps the choices that still make sense.
  await as(manager).post('war/publish', { base: draft.base, published: lists.official(guildId).request_id, edits, ping: false });
  put('war_drafts', war(2));
  const next = await as(manager).get('war/now');
  assert.equal(next.published.current, false);
  assert.deepEqual(next.edits, { pins: [], out: ['C'], skip: ['R1'] });
  assert.equal((await as(player).get('war/now')).enemies.length, 3);
  assert.deepEqual((await as(player).get('weeks')).weeks.map(week => week.of), [3]);
});

test('flags, dismissed signals and sent lists', async t => {
  const { as, state } = setup(t);
  const boss = as(manager);
  await assert.rejects(boss.post('flag', { id: player, name: 'Kowal', reason: 'Zmyślony' }), { status: 400 });
  await assert.rejects(boss.post('flag', { id: 'x', name: 'Kowal', reason: 'Inne' }), { status: 400 });
  await boss.post('flag', { id: 'gra:Nieznany', name: 'Nieznany', reason: 'Inne', note: 'a'.repeat(300) });
  const { staff } = await boss.post('flag', { id: player, name: 'Kowal', reason: 'Inne' });
  assert.deepEqual(staff.flags.map(flag => flag.id).sort(), [player, 'gra:Nieznany'].sort());
  assert.equal(staff.flags.find(flag => flag.id !== player).note.length, 200);
  assert.equal((await boss.post('unflag', { id: player })).staff.flags.length, 1);
  assert.deepEqual((await boss.post('clear', { signal: 's1', cleared: true })).staff.cleared, ['s1']);
  assert.deepEqual((await boss.post('clear', { signal: 's1', cleared: false })).staff.cleared, []);
  const list = { title: 'Zasoby', note: 'sortowanie: Młotki, malejąco', columns: [{ label: 'Gracz' }, { label: 'Bilety', color: 'skill' }, { label: 'Młotki', color: 'forge', sort: -1 }],
    rows: Array.from({ length: 150 }, (_, i) => [`@everyone **Gracz ${i}** z długą nazwą`, '5', '12 000']), requestId: 'request-0001', channelId: id(30), intro: 'Uwaga @everyone' };
  assert.deepEqual(await boss.post('send', list), { channel: 'raporty' });
  assert.equal(state.posts.length, 9);
  assert.equal(new Set(state.posts.map(post => post.nonce)).size, state.posts.length);
  for (const { message, nonce } of state.posts) {
    assert.deepEqual(message.allowed_mentions, { parse: [] });
    assert.ok(nonce.length <= 25 && message.files.length === 1 && message.files[0].data.subarray(1, 4).toString() === 'PNG');
  }
  // Where the bot may not attach files, the same list goes out as text with the sorted column first.
  state.posts.length = 0; state.refuseFiles = true;
  await boss.post('send', { ...list, requestId: 'request-0002' });
  const texts = state.posts.filter(post => !post.message.files);
  assert.ok(texts.length > 1);
  assert.match(texts[0].message.embeds[0].description, /sortowanie: Młotki[^]*\*\*1\. everyone Gracz 0 z długą nazwą\*\* · Młotki: 12 000\n-# Bilety: 5/);
  for (const { message } of texts) {
    assert.deepEqual(message.allowed_mentions, { parse: [] });
    assert.ok(message.embeds[0].description.length <= 4096);
    assert.doesNotMatch(message.embeds[0].description, /@everyone/);
  }
  for (const wrong of [{ channelId: id(31) }, { channelId: 'x' }, { rows: [] }, { rows: [['za mało']] }, { columns: [] }]) await assert.rejects(boss.post('send', { ...list, ...wrong }), UserInputError);
});

test('open pages learn about new numbers, marks and lists without asking Discord', async t => {
  const { state, data, as, lists, war, put, save } = setup(t), boss = as(manager), version = async () => (await as(player).get('version.json')).version;
  save(player, { hammers: 10 });
  assert.equal(await version(), (await boss.get('data')).version);
  const seen = new Set([await version()]);
  const changes = { cost: () => save(player, { mount_cost: 45 }), resources: () => save(player, { hammers: 11 }), draft: () => put('war_drafts', war()), mark: () => boss.post('flag', { id: player, name: 'Kowal', reason: 'Inne', note: '' }) };
  for (const [name, change] of Object.entries(changes)) {
    await change();
    state.now = new Date(state.now.getTime() + 2500);
    const next = await version();
    assert.ok(!seen.has(next), name);
    seen.add(next);
    assert.equal((await as(player).get('data')).version, next);
  }
  state.now = new Date(state.now.getTime() + 2500);
  assert.ok(seen.has(await version()));
  data.membership = async () => assert.fail('asked Discord');
  assert.match(await version(), /^[\w-]{22}$/);
});

test('the picture of a list keeps the order, names the sorting and cannot be broken by names', () => {
  const columns = [{ label: 'Gracz' }, { label: 'Razem', color: 'skill', sort: -1 }];
  const rows = Array.from({ length: 50 }, (_, i) => [i ? `Gracz ${i}` : '<script>&𝕯𝖔𝖓🔥', `${50 - i}`]);
  const images = listImages({ title: 'Lista', note: 'sortowanie: Razem, malejąco', columns, rows, shades: rows.map(() => [0, 40]), foot: ['Suma (50)', '1 275'] });
  assert.equal(images.length, 3);
  assert.match(images[0], /Lista \(1 z 3\)[^]*sortowanie: Razem, malejąco[^]*Razem ▼[^]*&#60;script&#62;&#38;Don[^]*Gracz 1</);
  assert.doesNotMatch(images.join(''), /<script|🔥/);
  assert.ok(!images[0].includes('Suma') && images[2].includes('Suma (50)'));
  assert.deepEqual([...images.join('').matchAll(/>Gracz (\d+)</g)].map(match => Number(match[1])), Array.from({ length: 49 }, (_, i) => i + 1));
});

test('the weekly reset keeps a summary of the week and the changes', async t => {
  const { as, save, state, database } = setup(t);
  save(player, { hammers: 1000, pets: 10 });
  const before = (await as(player).get('data')).weeks.length;
  state.now = new Date('2026-12-28T10:00:00Z');
  const { weeks, players } = await as(player).get('data');
  assert.equal(before, 0);
  assert.equal(players.length, 0);
  assert.equal(weeks.length, 1);
  assert.ok(weeks[0].players === 1 && weeks[0].days[4] > 0);
  save(player, { hammers: 5 });
  // The first entry of a new week is not a loss.
  assert.equal(database.reportStore.changes(guildId, '2026-01-01').length, 0);
});
