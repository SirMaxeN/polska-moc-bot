import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const width = 900;
const limit = 4 * 1024 * 1024;
const fontNames = ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf'];
const colors = ['#ffcf83', '#d6e1eb', '#e8a27e'];
const movementColors = { '↑': '#7fe0a8', '↓': '#ff8895', '=': '#aebccc', N: '#90c6ff' };
let renderer;

const xml = value => String(value).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const text = (x, y, value, size, color, bold = false, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${bold ? 700 : 400}" text-anchor="${anchor}">${xml(value)}</text>`;
const box = (x, y, w, h, fill, r = 9) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;

function wrap(value, columns) {
  const lines = [];
  let line = '';
  for (const word of value.split(/\s+/u)) {
    const characters = Array.from(word);
    for (let offset = 0; offset < characters.length; offset += columns) {
      const part = characters.slice(offset, offset + columns).join('');
      if (line && Array.from(line + ' ' + part).length > columns) {
        lines.push(line);
        line = '';
      }
      line += (line ? ' ' : '') + part;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function page(title, subtitle, body, height, accent) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${box(0, 0, width, height, '#101720', 20)}
    <g font-family="Liberation Sans">${box(30, 26, 840, 4, accent, 2)}
    ${text(38, 62, 'POLSKAMOC', 18, accent, true)}${text(38, 114, title, 46, '#fff0dd', true)}
    ${text(40, 145, subtitle, 20, '#bac6d3')}${body}</g></svg>`;
}

export function rankingSvg({ clan, date, label, rows }) {
  let body = '';
  let y = 198;
  for (const [x, value] of [[48, 'MIEJSCE'], [157, 'GRACZ'], [620, 'MOC'], [744, 'WYGRANE'], [847, 'SKUT.']]) {
    body += text(x, 184, value, 16, '#bac6d3', true, x > 600 ? 'end' : 'start');
  }
  for (const [index, row] of rows.entries()) {
    const names = wrap(row.name, 32);
    const height = 46 + (names.length - 1) * 25;
    body += box(33, y, 834, height, index % 2 ? '#171f29' : '#1c2732');
    const placeColor = colors[index] ?? '#a9bdcf';
    body += box(48, y + 8, 41, 30, placeColor + '26', 6);
    body += text(68, y + 30, row.place, 22, placeColor, true, 'middle');
    if (row.movement) body += text(100, y + 30, row.movement, 16, movementColors[row.movement[0]], true);
    for (const [i, name] of names.entries()) body += text(157, y + 30 + i * 25, name, 23, '#f4eee8', true);
    body += text(620, y + 30, row.power, 21, '#d7e0e9', true, 'end');
    body += text(744, y + 30, row.wins, 21, '#d7e0e9', true, 'end');
    body += text(847, y + 30, row.rate, 20, '#ffcf83', true, 'end');
    y += height + 5;
  }
  return page('Ranking klanu', `${clan} · ${label} · ${date}`, body, y + 27, '#ffb875');
}

async function loadRenderer() {
  const bundled = new URL('../../assets/report-renderer/', import.meta.url);
  let wasmPath;
  let module;
  try {
    wasmPath = require.resolve('@resvg/resvg-wasm/index_bg.wasm');
    module = await import('@resvg/resvg-wasm');
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(error.code)) throw error;
    wasmPath = new URL('index_bg.wasm', bundled);
    module = await import(new URL('index.mjs', bundled));
  }
  const [wasm, ...fontBuffers] = await Promise.all([
    readFile(wasmPath), ...fontNames.map(name => readFile(new URL(`../../assets/report-fonts/${name}`, import.meta.url))),
  ]);
  await module.initWasm(wasm);
  return { Resvg: module.Resvg, font: { fontBuffers: fontBuffers.map(font => new Uint8Array(font)), defaultFontFamily: 'Liberation Sans' } };
}

export async function reportPng(name, svg, logger = console) {
  try {
    const { Resvg, font } = await (renderer ??= loadRenderer());
    const converted = new Resvg(svg, { font });
    try {
      const pixels = converted.render();
      try {
        const data = Buffer.from(pixels.asPng());
        if (data.length > limit) throw new RangeError('Report PNG exceeds attachment limit');
        return { name, contentType: 'image/png', data };
      } finally { pixels.free(); }
    } finally { converted.free(); }
  } catch (error) {
    logger.error('Report image could not be rendered:', error.code ?? error.message);
    return null;
  }
}
