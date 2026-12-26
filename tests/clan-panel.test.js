import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Database } from '../src/storage/Database.js';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { ScoringService } from '../src/domain/ScoringService.js';
import { ReportService } from '../src/discord/ReportService.js';
import { CommandService } from '../src/discord/CommandService.js';
import { ClanPanel } from '../src/discord/ClanPanel.js';

const guild = '100000000000000001', first = '100000000000000011', second = '100000000000000012';
const link = { name: 'raporty', label: 'Raporty', emoji: '📊' };

function discord() {
  const state = { calls: [], next: 100000000000000100n, status: {} };
  state.request = async (url, { method, body }) => {
    state.calls.push([method, url.replace('https://discord.com/api/v10', ''), body && JSON.parse(body)]);
    if (state.status[method]) return Response.json({}, { status: state.status[method] });
    return method === 'POST' ? Response.json({ id: String(state.next++) }) : new Response(null, { status: 204 });
  };
  return state;
}

function open(t) {
  const calendar = new WarCalendar(), scoring = new ScoringService(), db = new Database(':memory:', calendar);
  t.after(() => db.close());
  return { db, service: new CommandService(db, new ReportService(calendar, scoring), scoring, null, [link]) };
}

test('a post moves between channels and never leaves two posts behind', async t => {
  const { db } = open(t), api = discord();
  const panel = new ClanPanel(db, 'token', 'reports', [link, { ...link, name: 'dane' }], api.request);
  assert.match(await panel.publish(guild, first, 'one'), /^Opublikowano post\.$/);
  const sent = api.calls[0][2];
  assert.equal(sent.nonce, 'one');
  assert.match(sent.embeds[0].image.url, /reports-panel\.png$/);
  assert.deepEqual(sent.components[0].components[0], { type: 2, style: 1, label: 'Raporty', emoji: { name: '📊' }, custom_id: 'activity:raporty' });
  assert.equal(sent.components[0].components.length, 1);
  assert.deepEqual(sent.components[1].components.map(button => button.custom_id), ['welcome:help']);
  await panel.publish(guild, second, 'two');
  assert.deepEqual(api.calls.slice(1).map(([method, path]) => [method, path]),
    [['POST', `/channels/${second}/messages`], ['DELETE', `/channels/${first}/messages/100000000000000100`]]);
  assert.deepEqual(db.clanPanel(guild, 'reports'), { channelId: second, messageId: '100000000000000101' });
  assert.match(await panel.publish(guild, null, 'three'), /wyłączono/);
  assert.equal(db.clanPanel(guild, 'reports'), null);
});

test('a refused post keeps the previous one, and without activities the menu buttons remain', async t => {
  const { db } = open(t), api = discord();
  const panel = new ClanPanel(db, 'token', 'reports', [], api.request);
  assert.equal(panel.message().components.length, 1);
  await panel.publish(guild, first, 'one');
  const saved = db.clanPanel(guild, 'reports');
  api.status.POST = 403;
  assert.match(await panel.publish(guild, second, 'two'), /uprawnienia/);
  assert.deepEqual(db.clanPanel(guild, 'reports'), saved);
  assert.equal(api.calls.some(([method]) => method === 'DELETE'), false);
  api.status = { DELETE: 500 };
  assert.match(await panel.publish(guild, null, 'three'), /Nie udało się usunąć/);
  assert.deepEqual(db.clanPanel(guild, 'reports'), saved);
});

test('a post stays the last message, comes back when deleted and never chases another post', async t => {
  const { db } = open(t), api = discord(), channels = { [first]: [], [second]: [] };
  const request = async (url, options) => {
    const [, channel, id] = /channels\/(\d+)\/messages(?:\/(\d+))?/.exec(url);
    if (options.method === 'GET') { api.calls.push(['GET']); return Response.json([...channels[channel]].reverse()); }
    const response = await api.request(url, options);
    if (options.method === 'POST') channels[channel].push({ id: String(api.next - 1n), components: JSON.parse(options.body).components });
    else channels[channel] = channels[channel].filter(message => message.id !== id);
    return response;
  };
  const links = [link, { ...link, name: 'dane' }], check = () => ClanPanel.keepLast(db, 'token', links, request);
  const writes = async () => { api.calls.length = 0; await check(); return api.calls.filter(([method]) => method !== 'GET').map(([method]) => method); };
  await new ClanPanel(db, 'token', 'reports', links, request).publish(guild, first, 'one');
  await new ClanPanel(db, 'token', 'data', links, request).publish(guild, first, 'two');
  assert.deepEqual(await writes(), []);
  channels[first].push({ id: '7' });
  assert.deepEqual(await writes(), ['POST', 'DELETE', 'POST', 'DELETE']);
  assert.equal(channels[first][0].id, '7');
  assert.equal(channels[first].length, 3);
  assert.deepEqual(await writes(), []);
  channels[first].pop();
  assert.deepEqual(await writes(), ['POST', 'DELETE']);
  // A post from before the Activity was switched on gets its button.
  for (const message of channels[first]) message.components = [];
  assert.equal((await writes()).filter(method => method === 'POST').length, 2);
  assert.deepEqual(await writes(), []);
  const refused = await new ClanPanel(db, 'token', 'management', [], request).publish(guild, second, 'three');
  assert.match(refused, /nie jest jeszcze włączone/);
  assert.equal(channels[second].length, 0);
});

test('only management chooses the channels in /setup, and each kind keeps its own', async t => {
  const { db, service } = open(t), api = discord();
  const original = globalThis.fetch, token = process.env.DISCORD_BOT_TOKEN;
  globalThis.fetch = api.request; process.env.DISCORD_BOT_TOKEN = 'token';
  t.after(() => { globalThis.fetch = original; if (token === undefined) delete process.env.DISCORD_BOT_TOKEN; else process.env.DISCORD_BOT_TOKEN = token; });
  const click = (action, values, permissions = '8') => service.handle({ id: 'click', type: 3, guild_id: guild, member: { user: { id: '11', username: 'Kowal' }, roles: [], permissions },
    data: { custom_id: `setup:11:${action}`, values, resolved: { channels: { [first]: { id: first, type: 0 } } } } });
  assert.match((await click('save-panel-reports', [first], '0')).data.content, /tylko dla administratora/);
  assert.equal(api.calls.length, 0);
  const home = (await click('home')).data;
  assert.ok(home.components.every(row => row.components.length <= 5));
  assert.ok(home.components.flatMap(row => row.components).some(button => button.custom_id === 'setup:11:panel-reports'));
  const result = await click('save-panel-reports', [first]);
  assert.equal(result.response.type, 6);
  const view = await result.complete();
  assert.match(view.content, /Opublikowano post[^]*<#100000000000000011>/);
  assert.equal(view.components[1].components[0].custom_id, 'setup:11:repost-panel-reports');
  await (await click('repost-panel-reports')).complete();
  assert.deepEqual(api.calls.map(([method]) => method), ['POST', 'POST', 'DELETE']);
  const reports = db.clanPanel(guild, 'reports');
  await (await click('save-panel-data', [first])).complete();
  assert.deepEqual(db.clanPanel(guild, 'reports'), reports);
  assert.equal(db.clanPanel(guild, 'data').channelId, first);
  await (await click('save-panel-reports', [])).complete();
  assert.equal(db.clanPanel(guild, 'reports'), null);
  assert.ok(db.clanPanel(guild, 'data'));
});

test('every channel button in /setup opens its panel, publishes, reposts and switches off', async t => {
  const { db, service } = open(t), api = discord();
  service.activityLinks = Object.entries({ raporty: 'Raporty', dane: 'Moje dane', zarzad: 'Zarząd' }).map(([name, label]) => ({ name, label, emoji: '👑' }));
  const original = globalThis.fetch, token = process.env.DISCORD_BOT_TOKEN;
  globalThis.fetch = api.request; process.env.DISCORD_BOT_TOKEN = 'token';
  t.after(() => { globalThis.fetch = original; if (token === undefined) delete process.env.DISCORD_BOT_TOKEN; else process.env.DISCORD_BOT_TOKEN = token; });
  const click = (custom_id, values) => service.handle({ id: 'click', type: 3, guild_id: guild, member: { user: { id: '11', username: 'Kowal' }, roles: [], permissions: '8' },
    data: { custom_id, values, resolved: { channels: { [first]: { id: first, type: 0 } } } } });
  const buttons = (await click('setup:11:home')).data.components.flatMap(row => row.components).map(button => button.custom_id).filter(id => id.includes(':panel-'));
  assert.equal(buttons.length, Object.keys(ClanPanel.kinds).length);
  for (const button of buttons) {
    const kind = button.split('panel-')[1], panel = await click(button);
    const saved = await (await click(panel.data.components[0].components[0].custom_id, [first])).complete();
    assert.match(saved.content, /Opublikowano post/, kind);
    assert.equal(db.clanPanel(guild, kind).channelId, first);
    assert.match((await (await click(saved.components[1].components[0].custom_id)).complete()).content, /Opublikowano post/, kind);
    await (await click(`setup:11:save-panel-${kind}`, [])).complete();
    assert.equal(db.clanPanel(guild, kind), null);
  }
});

test('every button of both posts works for an ordinary player', async t => {
  const { db, service } = open(t);
  const press = id => service.handle({ id: 'press', type: 3, guild_id: guild, member: { user: { id: '12', username: 'Gracz' }, roles: [], permissions: '0' }, data: { custom_id: id } });
  const types = {};
  for (const kind of Object.keys(ClanPanel.kinds)) {
    for (const { custom_id: id } of new ClanPanel(db, 'token', kind).message().components.flatMap(row => row.components)) types[id] = (await press(id)).type;
  }
  assert.deepEqual(types, { 'welcome:reports': 4, 'welcome:help': 4, 'welcome:update': 9, 'welcome:costs': 9, 'welcome:extra': 9 });
  const reports = await press('welcome:reports');
  assert.equal(reports.data.flags, 64);
  assert.ok(reports.data.components.flatMap(row => row.components).some(button => button.custom_id === 'report:12:clan:0'));
});

test('the single start post of the previous release becomes the reports post', t => {
  const directory = mkdtempSync(join(tmpdir(), 'clan-panel-')), path = join(directory, 'bot.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  new Database(path, new WarCalendar(), join(directory, 'backups')).close();
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE start_panels (guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, message_id TEXT NOT NULL); INSERT INTO start_panels VALUES('${guild}','${first}','5')`);
  old.close();
  for (let run = 0; run < 2; run++) {
    const db = new Database(path, new WarCalendar(), join(directory, 'backups'));
    assert.deepEqual(db.clanPanel(guild, 'reports'), { channelId: first, messageId: '5' });
    assert.equal(db.clanPanel(guild, 'data'), null);
    db.close();
  }
});

test('the private menu opens the reports in place and always leads back', async t => {
  const { service } = open(t);
  const press = action => service.handle({ id: 'press', type: 3, guild_id: guild, member: { user: { id: '12', username: 'Gracz' }, roles: [], permissions: '0' }, data: { custom_id: `menu:12:${action}` } });
  const ids = result => result.data.components.flatMap(row => row.components).map(button => button.custom_id ?? button.url);
  const reports = await press('reports');
  assert.equal(reports.type, 7);
  assert.ok(reports.data.components.length <= 5);
  assert.ok(ids(reports).includes('report:12:clan:0') && ids(reports).includes('menu:12:start'));
  for (const action of ['start', 'tech-show']) assert.deepEqual(ids(await press(action)).slice(0, 2), ['resources:12:open', `activity:${link.name}`], action);
});

test('an Activity button opens the Activity without a public link and remembers its screen for a moment', async t => {
  const { db, service } = open(t);
  const press = (custom_id, permissions = String(1n << 39n)) => service.handle({ type: 3, guild_id: guild, channel_id: first, data: { custom_id }, member: { user: { id: '11', username: 'x' }, permissions, roles: [] } });
  assert.deepEqual(await press('activity:raporty'), { type: 12 });
  assert.equal(db.takeLaunch(guild, second), null);
  assert.equal(db.takeLaunch(guild, first), 'raporty');
  assert.equal(db.takeLaunch(guild, first), null);
  // A channel that forbids Activities: the bot says what is missing instead of Discord's unclear error.
  assert.match((await press('activity:raporty', '1024')).data.content, /Używanie aktywności/);
  assert.equal(db.takeLaunch(guild, first), null);
  assert.match((await press('activity:zarzad')).data.content, /wyłączony/);
  assert.equal(db.takeLaunch(guild, first), null);
  db.addLaunch(guild, first, '11', 'raporty', 1000); db.addLaunch(guild, first, '12', 'dane', 2000);
  assert.equal(db.takeLaunch(guild, first, 3000), 'raporty');
  assert.equal(db.takeLaunch(guild, first, 2001 + Database.launchMs), null);
});

test('every Activity has a command and the management one refuses other players', async t => {
  const { CommandRegistrar } = await import('../src/discord/CommandRegistrar.js');
  const { CommandService } = await import('../src/discord/CommandService.js');
  const { db, service } = open(t);
  service.activityLinks = ['raporty', 'dane', 'zarzad'].map(name => ({ name }));
  const run = (name, permissions = String(1n << 39n)) => service.handle({ type: 2, guild_id: guild, channel_id: first, data: { name }, member: { user: { id: '11', username: 'x' }, permissions, roles: [] } });
  const registered = CommandRegistrar.definitions().map(command => command.name);
  for (const [name, screen] of Object.entries(CommandService.screens)) {
    assert.ok(registered.includes(name), name);
    assert.deepEqual(await run(name, '8'), { type: 12 });
    assert.equal(db.takeLaunch(guild, first), screen);
  }
  assert.deepEqual(await run('activity-data'), { type: 12 });
  db.takeLaunch(guild, first);
  assert.match((await run('activity-management')).data.content, /zarządu/);
  assert.equal(db.takeLaunch(guild, first), null);
  service.activityLinks = [];
  assert.match((await run('activity-reports')).data.content, /wyłączony/);
});

test('registering commands keeps the launch command that Discord made', async t => {
  const { CommandRegistrar } = await import('../src/discord/CommandRegistrar.js');
  const launch = { id: '9', type: 4, name: 'launch', handler: 2 };
  let sent;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method !== 'PUT') return Response.json([launch, { id: '1', type: 1, name: 'old' }]);
    sent = JSON.parse(options.body);
    return Response.json(sent);
  });
  assert.equal(await new CommandRegistrar().register('1', 'token'), CommandRegistrar.definitions().length + 1);
  assert.deepEqual(sent.at(-1), launch);
  assert.ok(!sent.some(command => command.name === 'old'));
});

test('help explains the switched-on screens, keeps the commands and stays within Discord limits', async () => {
  const { PlayerHelp } = await import('../src/discord/PlayerHelp.js');
  const links = ['raporty', 'dane', 'zarzad'].map(name => ({ name })), text = panel => panel.embeds.map(embed => embed.description);
  const player = PlayerHelp.panel('12', links), manager = PlayerHelp.panel('12', links, true);
  assert.doesNotMatch(text(player)[0], /Zarząd|zarząd|Podejrzani/);
  assert.match(text(manager)[0], /Podejrzani[^]*Zarząd/);
  assert.equal(text(player)[1], text(PlayerHelp.panel('12'))[0]);
  assert.match(text(player)[1], /\/update[^]*\/extra[^]*\/costs[^]*\/import[^]*\/report player/);
  assert.deepEqual(player.components.flatMap(row => row.components).map(button => button.custom_id), ['activity:dane', 'activity:raporty', 'menu:12:start']);
  assert.ok(manager.embeds.reduce((sum, embed) => sum + embed.title.length + embed.description.length, 0) <= 6000);
  assert.ok(text(manager).every(value => value.length <= 4096));
});
