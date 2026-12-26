import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import { Activities } from '../src/http/Activities.js';
import { InteractionServer } from '../src/http/InteractionServer.js';

const guildId = '100000000000000001', userId = '100000000000000002', clientId = '100000000000000003';
const settings = { dane: { clientId, clientSecret: 'test-secret-0123456789', guildId } };

async function start(t, { launches, member = { status: 200, body: { nick: 'Kowal', user: { id: userId, username: 'kowal' } } }, config = settings, isManager } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'activities-test-'));
  mkdirSync(join(directory, 'dane'));
  for (const file of ['index.html', 'app.js', 'styles.css']) writeFileSync(join(directory, 'dane', file), file === 'index.html' ? '<link href="styles.css"><script src="app.js"></script>' : file);
  const state = { now: Date.now(), calls: [] };
  const request = async (url, options) => {
    state.calls.push({ url, options });
    if (url.endsWith('/oauth2/token')) return options.body.get('code') === 'good' ? Response.json({ access_token: 'access' }) : Response.json({}, { status: 400 });
    return Response.json(member.body ?? {}, { status: member.status });
  };
  const activities = new Activities(config, { directory: pathToFileURL(`${directory}/`), request, clock: () => state.now, isManager, launches });
  const hex = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const server = new InteractionServer(hex, {}, '123', null, activities);
  await server.listen(0, '127.0.0.1');
  t.after(async () => { await server.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.server.address().port}/discord/botyslaw-smith/activity/dane`;
  const signIn = code => fetch(`${base}/api/session`, { method: 'POST', body: JSON.stringify({ code }) });
  const me = session => fetch(`${base}/api/me`, { headers: session ? { Authorization: `Bearer ${session}` } : {} });
  return { base, state, signIn, me };
}

test('an activity serves only its own files and allows Discord to embed them', async t => {
  const { base } = await start(t);
  // Discord lets the app keep files for hours: every address names the content.
  const html = await (await fetch(`${base}/`)).text();
  const versioned = [...html.matchAll(/(?:src|href)="((?:app\.js|styles\.css)\?v=[0-9a-f]{12})"/g)].map(match => match[1]);
  assert.equal(versioned.length, 2, html);
  assert.notEqual(versioned[0].split('=')[1], versioned[1].split('=')[1]);
  for (const file of versioned) assert.equal((await fetch(`${base}/${file}`)).status, 200, file);
  for (const path of ['', '/', '/index.html', '/app.js', '/styles.css']) assert.equal((await fetch(base + path)).status, 200, path);
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors [^;]*discordsays\.com/);
  for (const path of ['/activities.json', '/..%2f..%2fpackage.json', '/api/unknown']) assert.equal((await fetch(base + path)).status, 404, path);
  const config = await (await fetch(`${base}/api/config`)).json();
  assert.deepEqual(config, { clientId });
});

test('Discord confirms the player and only the signed session is trusted', async t => {
  const { state, signIn, me } = await start(t);
  const response = await signIn('good');
  assert.equal(response.status, 200);
  const { session, name } = await response.json();
  assert.equal(name, 'Kowal');
  assert.match(state.calls[1].url, new RegExp(`/guilds/${guildId}/member$`));
  assert.deepEqual(await (await me(session)).json(), { userId, name: 'Kowal', manager: false });
  const [payload, signature] = session.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), userId: '100000000000000009' })).toString('base64url');
  assert.equal((await me(`${forged}.${signature}`)).status, 401);
  assert.equal((await me()).status, 401);
  state.now += 13 * 3600000;
  assert.equal((await me(session)).status, 401);
});

test('a rejected code, a stranger and an unconfigured activity get no session', async t => {
  const first = await start(t);
  assert.equal((await first.signIn('bad')).status, 401);
  assert.equal((await first.signIn('')).status, 400);
  const stranger = await start(t, { member: { status: 404 } });
  assert.equal((await stranger.signIn('good')).status, 403);
  const disabled = await start(t, { config: {} });
  assert.equal((await fetch(`${disabled.base}/`)).status, 404);
  assert.throws(() => new Activities({ dane: { clientId: 'x' } }), /Invalid settings/);
});

test('management is read from Discord on every request and an outage gives no access', async t => {
  let answer = async () => true;
  const { signIn, me } = await start(t, { isManager: (...ids) => { assert.deepEqual(ids, [guildId, userId]); return answer(); } });
  const { session } = await (await signIn('good')).json();
  const manager = async () => (await (await me(session)).json()).manager;
  assert.equal(await manager(), true);
  answer = async () => false;
  assert.equal(await manager(), false);
  answer = async () => { throw new Error('Discord is down'); };
  assert.equal(await manager(), false);
});

test('only configured activities get a link button', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'activities-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'dane'));
  for (const file of ['index.html', 'app.js', 'styles.css']) writeFileSync(join(directory, 'dane', file), file);
  assert.deepEqual(new Activities({}).links(), []);
  assert.deepEqual(new Activities(settings, { directory: pathToFileURL(`${directory}/`) }).links(),
    [{ name: 'dane', label: 'Moje dane', emoji: '✏️' }]);
});

test('one private file switches on all screens of the bot application, or only the listed ones', t => {
  const directory = mkdtempSync(join(tmpdir(), 'activities-file-')), path = join(directory, 'activities.json');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of Activities.names) { mkdirSync(join(directory, name)); for (const file of ['index.html', 'app.js', 'styles.css']) writeFileSync(join(directory, name, file), 'x'); }
  const options = { directory: pathToFileURL(`${directory}/`) };
  const names = settings => { writeFileSync(path, JSON.stringify(settings)); return Activities.fromFile(path, options).links().map(link => link.name).sort(); };
  assert.deepEqual(names(settings.dane), ['dane', 'raporty', 'zarzad']);
  assert.deepEqual(names({ ...settings.dane, enabled: ['dane'] }), ['dane']);
  assert.deepEqual(Activities.fromFile(join(directory, 'missing.json'), options).links(), []);
});

test('the start page gets the screen a button asked for, once and only for its channel', async t => {
  const waiting = [['dane'], ['raporty'], ['kuznia']].map(([screen]) => screen), asked = [];
  const { base } = await start(t, { launches: { takeLaunch: (...place) => { asked.push(place); return waiting.shift() ?? null; } } });
  const launch = async (query, method = 'POST') => (await fetch(`${base.replace(/dane$/, 'launch.json')}?${query}`, { method })).json();
  const place = `guild_id=${guildId}&channel_id=${clientId}`;
  assert.deepEqual(await launch(place), { screen: 'dane' });
  // A screen that is switched off and the game both mean: open the game.
  assert.deepEqual(await launch(place), { screen: null });
  assert.deepEqual(await launch(place), { screen: null });
  assert.deepEqual(asked[0], [guildId, clientId]);
  assert.deepEqual(await launch('guild_id=x&channel_id=1'), { screen: null });
  assert.deepEqual(await launch(place, 'GET'), { error: 'method' });
  assert.equal(asked.length, 3);
});

test('an open screen learns about another button of the same player only', async t => {
  const { Database } = await import('../src/storage/Database.js');
  const { WarCalendar } = await import('../src/domain/WarCalendar.js');
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const { base, signIn } = await start(t, { launches: db });
  const { session } = await (await signIn('good')).json();
  const next = async () => (await fetch(`${base}/api/launch.json`, { headers: { Authorization: `Bearer ${session}` } })).json();
  assert.equal((await fetch(`${base}/api/launch.json`)).status, 401);
  db.addLaunch(guildId, clientId, '100000000000000009', 'kuznia');
  assert.deepEqual(await next(), { screen: null });
  db.addLaunch(guildId, clientId, userId, 'kuznia');
  assert.equal((await next()).screen, 'kuznia');
  assert.deepEqual(await next(), { screen: null });
  // Its own screen stays noted for the start page until the player is signed in there; a switched-off screen is never offered.
  db.addLaunch(guildId, clientId, userId, 'dane');
  assert.deepEqual(await next(), { screen: null });
  assert.equal(db.playerLaunch(guildId, userId).screen, 'dane');
  await signIn('good');
  assert.equal(db.playerLaunch(guildId, userId), null);
  db.addLaunch(guildId, clientId, userId, 'raporty');
  assert.deepEqual(await next(), { screen: null });
  // The game asks with the session of a screen, but every screen is a new one for it.
  const fromGame = async () => (await fetch(`${base}/api/launch.json?from=kuznia`, { headers: { Authorization: `Bearer ${session}` } })).json();
  db.addLaunch(guildId, clientId, userId, 'dane');
  await fetch(`${base}/api/session`, { method: 'POST', body: JSON.stringify({ code: 'good', from: 'kuznia' }) });
  assert.equal((await fromGame()).screen, 'dane');
  db.addLaunch(guildId, clientId, userId, 'kuznia');
  assert.deepEqual(await fromGame(), { screen: null });
  assert.equal(db.playerLaunch(guildId, userId).screen, 'kuznia');
});
