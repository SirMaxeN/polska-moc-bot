import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Activities } from '../src/http/Activities.js';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const name of Activities.names) {
  const out = `${root}dist/activities/${name}`;
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: [`${root}client/${name}/app.js`, `${root}client/${name}/styles.css`], outdir: out, bundle: true, format: 'esm', target: 'es2022', minify: true, logLevel: 'warning' });
  copyFileSync(`${root}client/${name}/index.html`, `${out}/index.html`);
  console.log(`Built activity: ${name}`);
}
