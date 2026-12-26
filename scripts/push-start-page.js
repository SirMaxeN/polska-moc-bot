// Sends start-page/ (the start page of the Discord application) to the folder of start.forge.komars.eu.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Deployment } from './Deployment.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = '/domains/start.forge.komars.eu/public_html';
const files = ['start.css', 'start.js', 'index.html'];
const deployment = new Deployment(root);
if (!deployment.winScp) throw new Error('WinSCP.com not found.');
const q = value => deployment.quote(value);
const work = mkdtempSync(join(tmpdir(), 'start-page-'));
try {
  const script = join(work, 'winscp.txt');
  writeFileSync(script, '\ufeff' + ['option batch abort', 'option confirm off',
    `open ${q(Deployment.session)} -explicit -timeout=30`, `cd ${q(folder)}`,
    ...files.map(file => `put -transfer=binary -nopreservetime -nopermissions -resumesupport=off ${q(join(root, 'start-page', file))} ${q(`${folder}/${file}`)}`),
    'ls', 'exit'].join('\r\n') + '\r\n');
  const result = spawnSync(deployment.winScp, ['/nointeractiveinput', `/script=${script}`], { stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error('WinSCP failed.');
} finally { rmSync(work, { recursive: true, force: true }); }
console.log('Start page sent. Check https://start.forge.komars.eu/');
