import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '../src/storage/Database.js';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { ScoringService } from '../src/domain/ScoringService.js';
import { MobileSync } from '../src/http/MobileSync.js';
import { ResourceForm } from '../src/discord/ResourceForm.js';
import { UserInputError } from '../src/domain/UserInputError.js';
import { InteractionServer } from '../src/http/InteractionServer.js';

function fixture(t, options = {}) {
  let time = Date.parse('2026-10-22T12:00:00Z');
  const db = new Database(':memory:', new WarCalendar());
  const mobile = new MobileSync(db, new ScoringService(), { clock: () => time, ...options });
  t.after(() => db.close());
  const payload = () => ({ request_id: randomUUID(), observed_at: new Date(time).toISOString(), values: {
    skill_tickets: 9880, mount_keys: 2840, hammers: 11026, pets: 28, mounts: 95, skill_cost_x5: 188, mount_cost: 50,
  } });
  return { db, mobile, payload, advance: delta => { time += delta; } };
}

test('pairing is private, one-use, expires and replaces/revokes only its account', t => {
  const { db, mobile, advance } = fixture(t);
  const code = mobile.code('22', '11', 'Alice');
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.throws(() => mobile.pair({ code: '000000' }), /Nieprawidłowy/);
  assert.equal(db.db.prepare('SELECT hash FROM mobile_pairings').get().hash.includes(code), false);
  const paired = mobile.pair({ code: code.toLowerCase() });
  assert.equal(mobile.authenticate(`Bearer ${paired.token}`).user_id, '11');
  assert.throws(() => mobile.pair({ code }), /wygasł/);
  const another = mobile.pair({ code: mobile.code('22', '12', 'Bob') });
  const replacement = mobile.pair({ code: mobile.code('22', '11', 'Alice') });
  assert.throws(() => mobile.authenticate(`Bearer ${paired.token}`));
  mobile.revoke('22', '11');
  assert.throws(() => mobile.authenticate(`Bearer ${replacement.token}`));
  assert.equal(mobile.authenticate(`Bearer ${another.token}`).user_id, '12');
  const expired = mobile.code('22', '11', 'Alice'); advance(600001);
  assert.throws(() => mobile.pair({ code: expired }));
});

test('the paired iPad tester can replace one private pet clip', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pet-clip-'));
  const diagnosticsDirectory = join(root, 'diagnostics');
  const petClipTesterId = '110000000000000001';
  writeFileSync(join(root, 'ios-pet-clip-tester.id'), petClipTesterId);
  const { mobile } = fixture(t, { diagnosticsDirectory });
  const { publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const server = new InteractionServer(key, {}, '123', mobile);
  await server.listen(0, '127.0.0.1');
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.server.address().port}/mobile/pets-clip`;
  const auth = user => `Bearer ${mobile.pair({ code: mobile.code('22', user, 'Tester') }).token}`;
  const authorization = auth(petClipTesterId);
  const session = randomUUID();
  const headers = { authorization, 'content-type': 'application/octet-stream', 'x-botyslaw-session': session,
    'x-botyslaw-build': '1034', 'x-botyslaw-width': '4', 'x-botyslaw-height': '3', 'x-botyslaw-pitch': '8' };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: auth('110000000000000002') } })).status, 403);
  assert.deepEqual(await (await fetch(url, { headers })).json(), { status: 'available' });
  const post = body => fetch(url, { method: 'POST', headers, body });
  assert.equal((await post(Buffer.alloc(20, 8))).status, 200);
  assert.equal((await post(Buffer.alloc(40, 9))).status, 200);
  assert.equal((await post(Buffer.alloc(19))).status, 400);
  const directory = join(diagnosticsDirectory, 'pet-clips');
  assert.deepEqual(readdirSync(directory), ['latest.bspets']);
  const file = readFileSync(join(directory, 'latest.bspets'));
  const separator = file.indexOf(10);
  assert.deepEqual(JSON.parse(file.subarray(0, separator)), { version: 1, session, build: '1034', width: 4, height: 3, pitch: 8, frames: 2 });
  assert.deepEqual(file.subarray(separator + 1), Buffer.alloc(40, 9));
});

test('resource updates bind identity to credential, validate atomically and replay once', t => {
  const { db, mobile, payload, advance } = fixture(t);
  const auth = `Bearer ${mobile.pair({ code: mobile.code('22', '11', 'Alice') }).token}`;
  const body = payload(); const result = mobile.update(auth, body);
  assert.equal(db.profile('22', '11').mounts, 95);
  assert.equal(db.profile('22', '11').skill_cost_x5, 188);
  advance(1000);
  assert.deepEqual(mobile.update(auth, body), result);
  assert.equal(db.profile('22', '11').updated_at, result.updated_at);
  for (const wrong of [ { ...payload(), user_id: '12' }, { ...payload(), values: { ...body.values, pets: -1 } },
    { ...payload(), values: { ...body.values, mount_cost: 0 } }, { ...payload(), values: { ...body.values, hammers: '2' } },
    { ...payload(), values: { ...body.values, pets: 2.3 } }, { ...payload(), observed_at: '2001-01-01' } ]) {
    assert.throws(() => mobile.update(auth, wrong));
    assert.equal(db.profile('22', '11').updated_at, result.updated_at);
  }
  assert.equal(db.profile('22', '12'), undefined);
  mobile.revoke('22', '11'); assert.throws(() => mobile.update(auth, payload()));
});

test('mobile HTTP requires JSON/auth, rejects oversized bodies and preserves Discord verification', async t => {
  const { mobile, payload, db } = fixture(t);
  const { publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const server = new InteractionServer(key, { handle: () => { throw Error('Must not run'); } }, '123', mobile);
  await server.listen(0, '127.0.0.1'); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.server.address().port}/discord/botyslaw-smith/mobile/`;
  assert.equal((await fetch(url + 'resources', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(url + 'pair', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(url + 'pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(4097) })).status, 413);
  assert.equal((await fetch(url + 'pair')).status, 405);
  const response = await fetch(url + 'pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: mobile.code('22', '11', 'Alice') }) });
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  const paired = await response.json();
  const saved = await fetch(url + 'resources', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${paired.token}` }, body: JSON.stringify(payload()) });
  assert.equal(saved.status, 200); assert.equal((await saved.json()).status, 'saved');
  assert.equal(db.profile('22', '11').pets, 28);
  assert.equal((await fetch(url.replace('/mobile/', '/interactions'), { method: 'POST', body: '{}' })).status, 401);
});

 test('fresh resource and cost modals reflect mobile updates and use distinct draft identities', t => {
  const { db, mobile, payload } = fixture(t);
  const auth = `Bearer ${mobile.pair({ code: mobile.code('22', '11', 'Alice') }).token}`;
  mobile.update(auth, payload());
  const first = ResourceForm.open('11', db.profile('22', '11'));
  const body = payload(); body.values.pets = 333; body.values.mount_keys = 4500; body.values.mount_cost = 47;
  mobile.update(auth, body);
  const second = ResourceForm.open('11', db.profile('22', '11'));
  assert.notEqual(first.data.custom_id, second.data.custom_id);
  assert.equal(second.data.components.find(row => row.component.custom_id === 'pets').component.value, '333');
  assert.equal(second.data.components.find(row => row.component.custom_id === 'mount_keys').component.value, '4500');
  const costs = ResourceForm.costs('11', db.profile('22', '11'));
  assert.equal(costs.data.components[1].component.value, '47');
  assert.notEqual(costs.data.custom_id, ResourceForm.costs('11', db.profile('22', '11')).data.custom_id);
});

test('only current clan members keep a connected phone; leaving the server or the clan disconnects it', async t => {
  const states = new Map([['11', 'member'], ['12', 'member'], ['13', 'member']]);
  let calls = 0; let outage = false;
  const { mobile, advance } = fixture(t, { membership: async (guild, user) => { calls++; if (outage) throw new Error('down'); return states.get(user); } });
  const { publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const server = new InteractionServer(key, {}, '123', mobile);
  await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.server.address().port}/mobile/session`;
  const token = user => mobile.pair({ code: mobile.code('22', user, `U${user}`) }).token;
  const session = auth => fetch(base, { method: 'POST', headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, body: '{}' });
  const alice = token('11'), bob = token('12'), carol = token('13');

  const ok = await session(alice);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { status: 'ok', name: 'U11' });
  await session(alice);
  assert.equal(calls, 1, 'a confirmed membership is cached');

  states.set('12', 'gone');
  const gone = await session(bob);
  assert.equal(gone.status, 401);
  assert.match((await gone.json()).error, /Nie ma Cię już na serwerze/);
  assert.throws(() => mobile.authenticate(`Bearer ${bob}`), /cofnięte/);

  states.set('13', 'outsider');
  const outsider = await session(carol);
  assert.equal(outsider.status, 401);
  assert.match((await outsider.json()).error, /tylko dla członków klanu/);

  advance(10 * 60000 + 1); outage = true;
  assert.equal((await session(alice)).status, 200, 'a Discord outage does not lock members out');
});

test('clan checks are for management only and accept one JPEG per player', async t => {
  let manager = false;
  const calls = [];
  const { mobile } = fixture(t, { isManager: async () => manager, control: {
    describe: async guild => ({ status: 'ready', channel: guild }),
    upload: async (device, session, player, image) => { calls.push([device.user_id, session, player, image.length]); return { status: 'saved' }; },
    start: () => ({ state: 'running' }), status: () => { throw new UserInputError('Nie znaleziono tej kontroli.'); },
  } });
  const { publicKey } = generateKeyPairSync('ed25519');
  const server = new InteractionServer(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex'), {}, '123', mobile);
  await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const session = randomUUID();
  const authorization = `Bearer ${mobile.pair({ code: mobile.code('22', '11', 'Alice') }).token}`;
  const post = (route, headers = {}, body = '{}') => fetch(`http://127.0.0.1:${server.server.address().port}/mobile/control-${route}`,
    { method: 'POST', headers: { authorization, 'x-botyslaw-session': session, ...headers }, body });
  assert.equal((await post('channel', { authorization: 'Bearer x' })).status, 401);
  assert.equal((await post('upload', { 'x-botyslaw-player': '1' })).status, 403);
  manager = true;
  assert.deepEqual(await (await post('channel')).json(), { status: 'ready', channel: '22' });
  assert.equal((await post('upload', { 'x-botyslaw-player': '1' }, Buffer.alloc(900000))).status, 200);
  assert.deepEqual(calls, [['11', session, '1', 900000]]);
  assert.equal((await post('upload', { 'x-botyslaw-player': 'x' })).status, 400);
  assert.equal((await post('sort', { 'x-botyslaw-session': 'x' })).status, 400);
  assert.equal((await post('sort')).status, 200);
  const missing = await post('status');
  assert.deepEqual([missing.status, await missing.json()], [409, { error: 'Nie znaleziono tej kontroli.' }]);
});
