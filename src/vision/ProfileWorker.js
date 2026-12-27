import { parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { companionArea, equipmentArea, equipmentWidth, parseDigits, readCompanions, readEquipment } from './Equipment.js';
import { hasBattleScene, letterImage, locatePanel, nameArea, nameLetters, panelWidth } from './ProfileImage.js';

// Deployment copies the few needed package files into assets; the host has no node_modules of ours.
const require = createRequire(import.meta.url);
const deployed = name => new URL(`../../assets/${name}`, import.meta.url);
const packaged = name => new URL(`../../node_modules/${name}`, import.meta.url);
const pick = (local, remote) => existsSync(packaged(local)) ? packaged(local) : deployed(remote);

async function load() {
  const { initWasm, Resvg } = await import(pick('@resvg/resvg-wasm/index.mjs', 'report-renderer/index.mjs'));
  await initWasm(await readFile(pick('@resvg/resvg-wasm/index_bg.wasm', 'report-renderer/index_bg.wasm')));
  const { fileURLToPath } = await import('node:url');
  const core = require(fileURLToPath(pick('tesseract.js-core/tesseract-core-simd-lstm.js', 'ocr/tesseract-core.cjs')));
  const wasmBinary = await readFile(pick('tesseract.js-core/tesseract-core-simd-lstm.wasm', 'ocr/tesseract-core.wasm'));
  const tesseract = await core({ wasmBinary, print() {}, printErr() {} });
  const language = await readFile(pick('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'ocr/eng.traineddata.gz'));
  tesseract.FS.writeFile('eng.traineddata', gunzipSync(language));
  const api = new tesseract.TessBaseAPI();
  if (api.Init(null, 'eng', 1)) throw new Error('OCR engine did not start');
  api.SetVariable('tessedit_pageseg_mode', '7');
  api.SetVariable('user_defined_dpi', '150');
  const digits = parseDigits(await readFile(deployed('game-digits.txt'), 'utf8'));
  return { Resvg, tesseract, api, digits };
}

/** Renders one area of the source image at the requested scale and returns its RGBA pixels. */
function pixels(Resvg, { href, width, height }, area, scale) {
  const [outWidth, outHeight] = [Math.max(1, Math.round(area.width * scale)), Math.max(1, Math.round(area.height * scale))];
  const svg = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${outWidth}" height="${outHeight}" viewBox="${area.left} ${area.top} ${area.width} ${area.height}" preserveAspectRatio="none"><image href="${href}" width="${width}" height="${height}"/></svg>`);
  try {
    const rendered = svg.render();
    try { return { data: Buffer.from(rendered.pixels), width: rendered.width, height: rendered.height }; }
    finally { rendered.free(); }
  } finally { svg.free(); }
}

/** Only for a real profile window: at least one level must be readable. */
function equipment({ Resvg, digits }, source, panel) {
  const found = readEquipment(pixels(Resvg, source, equipmentArea(panel), equipmentWidth / panel.width), digits);
  if (!Object.values(found).some(({ level }) => level > 0)) return {};
  return { equipment: { ...found, ...readCompanions(pixels(Resvg, source, companionArea(panel), equipmentWidth / panel.width), digits) } };
}

function read(engine, png) {
  const { Resvg, tesseract, api } = engine;
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const source = { href: `data:image/png;base64,${png.toString('base64')}`, width, height };
  const scale = Math.min(1, 1200 / width);
  const image = pixels(Resvg, source, { left: 0, top: 0, width, height }, scale);
  const panel = locatePanel(image);
  if (!panel) return { profile: false, name: '' };
  const profile = hasBattleScene(image, panel);
  for (const key of Object.keys(panel)) panel[key] /= scale;
  const worn = profile ? equipment(engine, source, panel) : {};
  const letters = nameLetters(pixels(Resvg, source, nameArea(panel), panelWidth / panel.width));
  if (!letters) return { profile, name: '', ...worn };
  tesseract.FS.writeFile('/input', letterImage(letters));
  if (api.SetImageFile(1, 0) === 1) throw new Error('OCR engine rejected the name image');
  api.Recognize(null);
  return { profile, name: api.GetUTF8Text().replace(/\s+/gu, ' ').trim(), ...worn };
}

let engine;
parentPort.on('message', async ({ id, image }) => {
  try {
    const png = Buffer.from(image);
    if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('Expected a PNG image');
    parentPort.postMessage({ id, result: read(await (engine ??= load()), png) });
  } catch (error) {
    parentPort.postMessage({ id, error: error?.message ?? String(error) });
  }
});
