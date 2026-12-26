import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Deployment } from '../scripts/Deployment.js';

test('deployment stages only runtime files, excludes credentials/data and restarts only after upload', t => {
  const root = mkdtempSync(join(tmpdir(), 'deployment-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, value = 'test') => { const path = join(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
  for (const path of Deployment.runtimeFiles) put(path);
  put('src/domain/Example.js'); put('src/.env', 'not-for-deployment');
  put('config/supporters.json', 'managed on the server');
  put('.env', 'private'); put('data/bot.sqlite'); put('backups/snapshot.sqlite'); put('docs/example.md');
  const deployment = new Deployment(root, { prepareOnly: true });
  const manifest = deployment.prepare();
  assert.equal(manifest.length, Deployment.runtimeFiles.length + 2);
  assert.match(JSON.parse(readFileSync(join(deployment.stage, 'config/release.json'), 'utf8')).release, /^release-/);
  assert.ok(manifest.every(file => !/\.env|sqlite|backups|docs/.test(file.path)));
  assert.ok(manifest.every(file => file.path !== 'config/supporters.json'));
  assert.ok(manifest.some(file => file.path === 'assets/ocr/tesseract-core.cjs'));
  assert.ok(manifest.every(file => !file.path.startsWith('node_modules/')));
  const commands = readFileSync(deployment.script, 'utf8');
  assert.ok(commands.includes('/discord_bots/botyslaw_smith/app'));
  assert.equal(Deployment.healthUrl, 'https://komars.eu/discord/botyslaw-smith/health');
  assert.match(commands, /open "srv80270@h51\.seohost\.pl" -explicit/);
  assert.ok(commands.indexOf('get -transfer=binary') < commands.indexOf('put -transfer=binary'));
  assert.ok(commands.indexOf('put -transfer=binary') < commands.indexOf('/tmp/restart.txt'));
  assert.ok(commands.indexOf('/tmp/restart.txt') < commands.indexOf('/tmp/reload-request.json'));
  assert.equal(JSON.parse(readFileSync(deployment.reloadRequest, 'utf8')).action, 'restart');
  assert.doesNotMatch(commands, / -delete| -mirror|certificate=\*|botyslaw-data|discord-bot-token|\brm\b/);
  const preview = new Deployment(root, { preview: true }); preview.prepare();
  const plan = readFileSync(preview.script, 'utf8');
  assert.match(plan, /synchronize remote -preview/);
  assert.doesNotMatch(plan, /get -transfer|\bput\b|restart\.txt/);
  assert.throws(() => new Deployment(root, { session: 'bad"\nexit' }));
  assert.throws(() => new Deployment(root, { session: 'ftp://user:password@host' }));
});

test('production deploy merges supporters before transfer and stops on a merge error', async () => {
  const winScp = 'C:/Tools/WinSCP.com';
  const stages = [];
  const deployment = new Deployment(process.cwd(), { winScp });
  deployment.findBaseline = async () => null;
  deployment.runNode = args => stages.push(args);
  deployment.prepare = () => stages.push('prepare');
  deployment.transfer = () => { stages.push('transfer'); throw new Error('Stop after transfer starts'); };
  await assert.rejects(deployment.run(), /Stop after transfer starts/);
  assert.deepEqual(stages, [
    ['scripts/build-activities.js'], ['--test'], 'prepare', ['scripts/push-supporters.js', '--apply', `--winscp=${winScp}`], 'transfer',
  ]);

  stages.length = 0;
  deployment.runNode = args => {
    if (args.includes('--apply')) throw new Error('Supporters conflict');
    stages.push(args);
  };
  await assert.rejects(deployment.run(), /Supporters conflict/);
  assert.deepEqual(stages, [['scripts/build-activities.js'], ['--test'], 'prepare']);
});

test('read-only and alternate-site deployments never apply production supporters changes', async () => {
  for (const options of [{ prepareOnly: true }, { preview: true }, { session: 'another saved site' }]) {
    const deployment = new Deployment(process.cwd(), options);
    const stages = [];
    deployment.runNode = args => stages.push(args);
    deployment.prepare = () => stages.push('prepare');
    deployment.transfer = () => {
      stages.push('transfer');
      if (!options.preview) throw new Error('Stop after transfer starts');
    };
    if (options.session) await assert.rejects(deployment.run(), /Stop after transfer starts/);
    else await deployment.run();
    assert.deepEqual(stages, options.prepareOnly ? [['scripts/build-activities.js'], ['--test'], 'prepare'] : [['scripts/build-activities.js'], ['--test'], 'prepare', 'transfer']);
  }
});

test('deployment rejects a healthy stale process until the expected release is running', async t => {
  const root = mkdtempSync(join(tmpdir(), 'deployment-health-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deployment = new Deployment(root);
  deployment.release = join(root, 'release-expected');
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ status: 'ok', release: ++requests === 1 ? 'release-stale' : 'release-expected' }) }));
  await deployment.verifyHealth();
  assert.equal(requests, 2);
});

test('only new and changed files are sent when the running release is verified', async t => {
  const root = mkdtempSync(join(tmpdir(), 'deployment-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, value) => { const path = join(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
  for (const path of Deployment.runtimeFiles) put(path, 'same');
  put('src/A.js', 'old');
  const first = new Deployment(root); first.prepare(); first.saveResult(false);
  const running = first.release.split(/[\\/]/).at(-1);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ status: 'ok', release: running }) }));
  put('src/A.js', 'new'); put('src/B.js', 'added');
  const next = new Deployment(root);
  next.baseline = await next.findBaseline();
  assert.equal(next.baseline.name, running);
  next.prepare();
  assert.deepEqual([...next.changed].sort(), ['config/release.json', 'src/A.js', 'src/B.js']);
  assert.equal(existsSync(join(next.upload, 'assets/bot-banner.png')), false);
  assert.equal(readFileSync(join(next.upload, 'src/A.js'), 'utf8'), 'new');
  const commands = readFileSync(next.script, 'utf8');
  assert.match(commands, /get [^\n]*app\/src\/A\.js/);
  assert.doesNotMatch(commands, /get [^\n]*(B\.js|assets)/);
  assert.match(commands, /put [^\n]*upload/);
  assert.equal(await new Deployment(root, { full: true }).findBaseline(), null);
  // An interrupted later upload may have left mixed files behind.
  put(`deployment/${next.release.split(/[\\/]/).at(-1)}/transfer-started`, 'x');
  utimesSync(join(next.release, 'transfer-started'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  assert.equal(await new Deployment(root).findBaseline(), null);
});
