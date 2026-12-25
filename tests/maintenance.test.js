import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { Database } from '../src/storage/Database.js';

test('minute maintenance waits for a busy database and never sorts screenshots', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'maintenance-test-'));
  const path = join(directory, 'bot.sqlite');
  const database = new Database(path, new WarCalendar(), directory);
  t.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  database.db.exec('BEGIN IMMEDIATE');
  // The preload replaces Discord, so the test never leaves this computer.
  const preload = `data:text/javascript,${encodeURIComponent("globalThis.fetch = async url => { console.log('GET ' + new URL(url).pathname + new URL(url).search); return new Response('[]'); };")}`;
  const child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('../scripts/maintenance.js', import.meta.url))], {
    env: { ...process.env, DATABASE_PATH: path, BACKUP_DIRECTORY: directory, DISCORD_BOT_TOKEN: 'test' }, windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  setTimeout(() => database.db.exec('COMMIT'), 800);
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /GET /);
});
