import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Deployment } from './Deployment.js';
import { mergeSupporters, validateSupporters } from './SupportersMerge.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = join(root, 'config', 'supporters.json');
const state = join(root, 'local-artifacts', 'operations');
const baseline = join(state, 'supporters-last-sync.json');
const url = 'https://komars.eu/discord/botyslaw-smith/mobile/supporters';
const serialize = list => JSON.stringify(list, null, 2) + '\n';

async function readServer() {
  const response = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Supporters endpoint returned HTTP ${response.status}.`);
  return validateSupporters(await response.json(), 'server');
}

function readBaseline(revision) {
  if (!revision) return existsSync(baseline) ? validateSupporters(JSON.parse(readFileSync(baseline, 'utf8')), 'baseline') : null;
  if (!/^[a-f\d]{7,40}$/i.test(revision)) throw new Error('Give a Git commit hash for --base.');
  const result = spawnSync('git', ['show', `${revision}:config/supporters.json`], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error('Cannot read the supporters list from that Git commit.');
  return validateSupporters(JSON.parse(result.stdout), 'baseline');
}

function upload(list, winScp) {
  const deployment = new Deployment(root, { winScp });
  if (!deployment.winScp) throw new Error('WinSCP.com not found.');
  const q = value => deployment.quote(value);
  const work = mkdtempSync(join(tmpdir(), 'supporters-'));
  try {
    const file = join(work, 'supporters.json');
    const script = join(work, 'winscp.txt');
    writeFileSync(file, serialize(list));
    writeFileSync(script, '\ufeff' + ['option batch abort', 'option confirm off', 'option reconnecttime 30',
      `open ${q(Deployment.session)} -explicit -timeout=30`,
      `put -transfer=binary -nopreservetime -nopermissions -resumesupport=off ${q(file)} ${q(`${Deployment.remoteRoot}/config/supporters.json`)}`,
      'exit'].join('\r\n') + '\r\n');
    const result = spawnSync(deployment.winScp, ['/nointeractiveinput', `/script=${script}`], { stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw new Error('WinSCP failed. Check the live list before retrying.');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function showChanges(label, before, after) {
  console.log(label);
  if (before.title !== after.title) console.log(`  Title: ${before.title} → ${after.title}`);
  for (const name of before.supporters.filter(name => !after.supporters.includes(name))) console.log(`  - ${name}`);
  for (const name of after.supporters.filter(name => !before.supporters.includes(name))) console.log(`  + ${name}`);
  if (!isDeepStrictEqual(before.supporters, after.supporters)) console.log(`  Final order: ${after.supporters.join(', ')}`);
  if (isDeepStrictEqual(before, after)) console.log('  No changes.');
}

try {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply' && !/^--base=[a-f\d]{7,40}$/i.test(arg) && !/^--winscp=.+$/.test(arg))) {
    throw new Error('Usage: npm run supporters -- [--apply] [--base=<commit>] [--winscp=<path>]');
  }
  const apply = args.includes('--apply');
  const revision = args.find(arg => arg.startsWith('--base='))?.slice(7);
  const winScp = args.find(arg => arg.startsWith('--winscp='))?.slice(9);
  const original = readFileSync(source, 'utf8');
  const local = validateSupporters(JSON.parse(original), 'local');
  const server = await readServer();
  const { list, conflicts } = mergeSupporters(readBaseline(revision), local, server);
  if (conflicts.length) throw new Error(conflicts.join('\n'));
  validateSupporters(list, 'merged');
  showChanges('Local changes:', local, list);
  showChanges('Server changes:', server, list);
  if (apply) {
    if (!isDeepStrictEqual(server, await readServer()) || readFileSync(source, 'utf8') !== original) {
      throw new Error('The local or server list changed during sync. Run the preview again.');
    }
    if (!isDeepStrictEqual(server, list)) {
      upload(list, winScp);
      if (!isDeepStrictEqual(await readServer(), list)) throw new Error('The live list differs from the merged list.');
    }
    if (readFileSync(source, 'utf8') !== original) throw new Error('The local list changed during sync. Run the preview again.');
    if (!isDeepStrictEqual(local, list)) {
      const pending = `${source}.${process.pid}.tmp`;
      try {
        writeFileSync(pending, serialize(list));
        renameSync(pending, source);
      } finally {
        rmSync(pending, { force: true });
      }
    }
    mkdirSync(state, { recursive: true });
    writeFileSync(baseline, serialize(list));
    console.log(`Verified sync: ${list.supporters.length} names.`);
  } else {
    console.log('Preview only. Run with --apply to sync.');
  }
} catch (error) {
  console.error(`Supporters sync stopped: ${error.message}`);
  process.exitCode = 1;
}
