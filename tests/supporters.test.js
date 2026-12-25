import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '../src/storage/Database.js';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { ScoringService } from '../src/domain/ScoringService.js';
import { MobileSync } from '../src/http/MobileSync.js';
import { Supporters } from '../src/http/Supporters.js';
import { mergeSupporters, validateSupporters } from '../scripts/SupportersMerge.js';

const supporterList = (...supporters) => ({ title: 'Thank you', supporters });

test('sync merges edits on both sides, keeps server order and respects deletions', () => {
  const base = supporterList('First', 'Removed locally', 'Removed on server', 'Repeated');
  const local = supporterList('First', 'Removed on server', 'Repeated', 'Local addition');
  const server = supporterList('Repeated x2', 'First', 'Removed locally', 'Server addition');
  assert.deepEqual(mergeSupporters(base, local, server), {
    list: supporterList('Repeated x2', 'First', 'Server addition', 'Local addition'),
    conflicts: [],
  });
});

test('sync flags incompatible edits to one supporter and does not propose a merged list', () => {
  const base = supporterList('Repeated', 'Removed');
  const local = supporterList('Repeated x2');
  const server = supporterList('Repeated x3', 'Removed x2');
  const result = mergeSupporters(base, local, server);
  assert.equal(result.list, undefined);
  assert.deepEqual(result.conflicts, [
    'repeated: local = Repeated x2, server = Repeated x3',
    'removed: local = (removed), server = Removed x2',
  ]);
});

test('sync can initialize from identical lists and requires a known base when they differ', () => {
  const local = supporterList('First', 'Second');
  assert.deepEqual(mergeSupporters(null, local, supporterList('First', 'Second')), { list: local, conflicts: [] });
  assert.match(mergeSupporters(null, local, supporterList('First')).conflicts[0], /No previous sync/);
  assert.deepEqual(mergeSupporters(local, supporterList('Second', 'First'), local).list.supporters, ['Second', 'First']);
  assert.throws(() => validateSupporters(supporterList('Name', 'name x2'), 'local'), /Duplicate/);
});

test('the shipped supporters list is valid', () => {
  const list = new Supporters(new URL('../config/supporters.json', import.meta.url)).read();
  assert.ok(list.title.length > 0);
  assert.ok(list.supporters.includes('XlawoK'));
});

test('supporters are public, read fresh from the file and cleaned', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'supporters-'));
  const file = join(directory, 'supporters.json');
  writeFileSync(file, JSON.stringify({ supporters: ['Ala', ' Ala ', 'Bob\u0007', '', 'x'.repeat(80)] }));
  const db = new Database(':memory:', new WarCalendar());
  const mobile = new MobileSync(db, new ScoringService(), { supportersPath: file });
  const server = createServer((req, res) => mobile.receive(req, res, req.url, (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); return new Promise(resolve => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/discord/botyslaw-smith/mobile/supporters`;
  const first = await fetch(url);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { title: 'Dziękuję za wsparcie ❤', supporters: ['Ala', 'Bob', 'x'.repeat(40)] });
  writeFileSync(file, JSON.stringify({ title: 'Dzięki!', supporters: ['Cezary'] }));
  assert.deepEqual(await (await fetch(url)).json(), { title: 'Dzięki!', supporters: ['Cezary'] });
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
});
