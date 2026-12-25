import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ActivityReport } from '../src/discord/ActivityReport.js';
import { CommandRegistrar } from '../src/discord/CommandRegistrar.js';
import { CommandService } from '../src/discord/CommandService.js';
import { ActivityHistory } from '../src/storage/ActivityHistory.js';

test('activity requires Administrator even when Discord accepts a command override', async () => {
  const command = CommandRegistrar.definitions().find(({ name }) => name === 'activity');
  assert.equal(command.default_member_permissions, '8');
  assert.deepEqual(command.contexts, [0]);
  const commands = new CommandService(null, null, null);
  commands.activity = { start: () => ({ accepted: true }) };
  const interaction = { type: 2, guild_id: '1', data: { name: 'activity' },
    member: { user: { id: '2' }, roles: ['management'], permissions: '32' } };
  const denied = await commands.handle(interaction);
  assert.equal(denied.data.flags, 64);
  assert.match(denied.data.content, /tylko dla administratora/);
  interaction.member.permissions = '40';
  assert.deepEqual(await commands.handle(interaction), { accepted: true });
});

test('activity reads paginated history and publishes combined human totals only in the invoking channel', async () => {
  const calls = [];
  const message = (id, authorId, extra = {}) => ({ id: String(id), type: 0, author: { id: authorId }, ...extra });
  const report = new ActivityReport(async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace('/api/v10', '');
    const before = searchParams.get('before');
    const json = (body, status = 200) => Response.json(body, { status });
    if (path === '/guilds/1/channels') return json([{ id: '10', type: 0 }, { id: '11', type: 4 }]);
    if (path === '/guilds/1/threads/active') return json({ threads: [{ id: '20' }] });
    if (path === '/guilds/1/members') return json({}, 403);
    if (path === '/guilds/1/members/42') return json({ nick: 'Alice', roles: [] });
    if (path === '/guilds/1/members/7') return json({ user: { username: 'Bob' }, roles: [] });
    if (path === '/guilds/1/members/9') return json({ user: { username: 'Other Channel' }, roles: [] });
    if (path === '/guilds/1/members/8') return json({}, 404);
    if (path === '/channels/10/threads/archived/public') {
      return json({ threads: [{ id: '20' }, { id: '21' }], has_more: false });
    }
    if (path === '/channels/10/threads/archived/private') return json({}, 403);
    if (path === '/channels/10/users/@me/threads/archived/private') {
      return json({ threads: [{ id: '22' }], has_more: false });
    }
    if (path === '/channels/10/messages' && before === '300') {
      return json(Array.from({ length: 100 }, (_, index) => message(200 - index, '42')));
    }
    if (path === '/channels/10/messages' && before === '101') return json([message(100, '42')]);
    if (path === '/channels/20/messages') {
      return json([message(90, '7', { type: 19 }), message(89, '3', { author: { id: '3', bot: true } }),
        message(88, '4', { webhook_id: '60' }), message(87, '9', { type: 21 })]);
    }
    if (path === '/channels/21/messages') return json({}, 403);
    if (path === '/channels/22/messages') return json([message(86, '7'), message(85, '8'), message(84, '9')]);
    if (path === '/channels/50/messages' && options.method === 'POST') {
      calls.push(JSON.parse(options.body));
      return json({ id: '500' });
    }
    assert.fail(`Unexpected Discord request: ${url}`);
  });
  const interaction = { guild_id: '1', id: '300', channel_id: '50' };
  const job = report.start(interaction, 'test-token');
  assert.equal(job.response.type, 4);
  assert.equal(job.response.data.flags, 64);
  assert.match(job.response.data.content, /Liczenie wiadomości/);
  assert.throws(() => report.start(interaction, 'test-token'), /już liczony/);
  await job.complete();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].allowed_mentions, { parse: [] });
  assert.match(calls[0].content, /1 kanałów lub wątków/);
  assert.match(calls[0].content, /Alice — \*\*101\*\*\nBob — \*\*2\*\*\nOther Channel — \*\*1\*\*$/);
  assert.doesNotMatch(calls[0].content, /<@\d+>/);
  assert.equal(report.running.size, 0);
});

test('large activity rankings keep every player within Discord message limits', () => {
  const authors = Array.from({ length: 300 }, (_, index) => ({
    userId: String(index + 100), name: `Player ${index + 100}`, count: index + 1,
  }));
  const pages = new ActivityReport().pages({ authors, skipped: 0 });
  assert.ok(pages.length > 1);
  assert.ok(pages.every(page => page.length <= 2000));
  assert.equal((pages.join('\n').match(/Player \d+/g) ?? []).length, authors.length);
});

test('activity persists completed channel totals and stops at the previous cutoff after restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'activity-history-'));
  let database = new DatabaseSync(join(directory, 'activity.sqlite'));
  t.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const message = (id, author) => ({ id: String(id), type: 0, author: { id: author } });
  const requests = [];
  let inaccessible = false;
  const request = async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/guilds/1/channels')) return Response.json([{ id: '10', type: 2 }]);
    if (pathname.endsWith('/guilds/1/threads/active')) return Response.json({ threads: [] });
    const before = searchParams.get('before');
    requests.push(before);
    if (inaccessible) return Response.json([]);
    if (before === '500') return Response.json(Array.from({ length: 100 }, (_, i) => message(499 - i, '42')));
    if (before === '400') return Response.json([message(399, '42')]);
    if (before === '510') return Response.json([message(504, '7'), message(500, '42'),
      ...Array.from({ length: 98 }, (_, i) => message(499 - i, '42'))]);
    assert.fail(`Unexpected request before ${before}`);
  };
  let history = new ActivityHistory(database);
  let report = new ActivityReport(request, history);
  assert.deepEqual((await report.scan('1', '500', 'token')).totals, new Map([['42', 101]]));
  assert.deepEqual(requests.splice(0), ['500', '400']);
  database.close();
  database = new DatabaseSync(join(directory, 'activity.sqlite'));
  history = new ActivityHistory(database);
  report = new ActivityReport(request, history);
  assert.deepEqual((await report.scan('1', '510', 'token')).totals, new Map([['42', 102], ['7', 1]]));
  assert.deepEqual(requests.splice(0), ['510']);
  inaccessible = true;
  assert.equal((await report.scan('1', '520', 'token')).totals.size, 0);
  assert.equal(history.get('1', '10'), null);
});
