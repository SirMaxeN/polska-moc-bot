// The picture of a list sent from Raporty. Pure text in, SVG out: the page draws its preview with the same code.
const surface = '#1c1c1f', background = '#141416', line = '#36363b', ink = '#f1efec', muted = '#aaa6a0';
/** The column colours of the page (client/shared/base.css). */
export const palette = { skill: '#338ced', mountSummon: '#e76624', mountMerge: '#00a888', forge: '#d28e05', petMerge: '#e24d8b', dungeon: '#0aac23' };
const size = 20, pad = 24, gap = 26, rowHeight = 37, lineHeight = 25, rowsPerImage = 17, minWidth = 560, maxText = 430, maxName = 230;

const xml = value => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
/** The bundled font has Latin, Greek and Cyrillic letters; decorated letters become plain ones and emoji disappear. */
export const drawable = value => String(value ?? '').normalize('NFKC')
  .replace(/[^\u0020-\u007e\u00a1-\u024f\u0370-\u03ff\u0400-\u04ff\u1e00-\u1eff\u2010-\u2026\u2030-\u203a\u20ac\u2190-\u2193\u2212\u25b2\u25bc]/gu, '').replace(/\s+/g, ' ').trim();
/** Close to the real width of Liberation Sans, never much below it. */
const measure = (value, font = size) => [...value].reduce((sum, char) => sum + (/[ijlI.,:;'|!()[\]\s]/.test(char) ? .31 : /[mwMW%@—…▲▼]/.test(char) ? .92 : /[A-ZĄĆĘŁŃÓŚŹŻ]/.test(char) ? .74 : /[\u0020-\u024f]/.test(char) ? .57 : .75), 0) * font;
function wrap(value, limit, font = size) {
  const lines = [''];
  for (const word of value.split(' ')) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && measure(longer, font) > limit) lines.push(word); else lines[lines.length - 1] = longer;
  }
  return lines;
}
const mix = (color, percent) => `#${[1, 3, 5].map(at => Math.round(parseInt(color.slice(at, at + 2), 16) * percent / 100 + parseInt(surface.slice(at, at + 2), 16) * (1 - percent / 100)).toString(16).padStart(2, '0')).join('')}`;
const text = (x, y, value, font, color, { bold = false, end = false } = {}) => `<text x="${x}" y="${y}" font-size="${font}" fill="${color}"${bold ? ' font-weight="700"' : ''}${end ? ' text-anchor="end"' : ''}>${xml(value)}</text>`;

/**
 * `columns` start with the player: { label, color, sort: -1 | 0 | 1 }. `shades` are percents of the column colour per cell, `foot` an optional sum row.
 * Seventeen rows a picture keep the letters readable in the chat without opening it.
 */
export function listImages({ title, note = '', columns, rows, shades = null, foot = null }) {
  const cells = rows.map(row => row.map((cell, i) => drawable(cell) || (i ? '–' : 'Gracz'))), last = foot?.map(drawable) ?? null;
  const layout = columns.map((column, i) => {
    const values = [...cells.map(row => row[i]), ...(last ? [last[i]] : [])], number = i > 0 && values.every(value => !value || /^[+−–▲▼-]?\s?\d|^–$|^•?$/.test(value));
    const widest = Math.min(i ? maxText : maxName, Math.max(...values.map(value => measure(value)))), label = drawable(column.label);
    const head = wrap(label, Math.max(widest, 90), 17), arrow = column.sort ? 18 : 0;
    return { ...column, i, number, head, width: Math.max(widest, ...head.map(part => measure(part, 17) + arrow)) + gap };
  });
  const natural = pad * 2 + 46 + layout.reduce((sum, column) => sum + column.width, 0), width = Math.ceil(Math.max(minWidth, natural));
  // A narrow list grows to the smallest width through its first column.
  layout[0].width += width - natural;
  let x = pad + 46;
  for (const column of layout) { column.x = x; x += column.width; }
  const count = Math.ceil(rows.length / rowsPerImage), each = Math.ceil(rows.length / count);
  return Array.from({ length: count }, (_, part) => {
    const from = part * each, shown = cells.slice(from, from + each), notes = wrap(drawable(note), width - pad * 2, 17).filter(Boolean), headLines = Math.max(...layout.map(column => column.head.length));
    let y = 22, body = '';
    for (const item of wrap(`${drawable(title)}${count > 1 ? ` (${part + 1} z ${count})` : ''}`, width - pad * 2, 32)) { y += 34; body += text(pad, y, item, 30, ink, { bold: true }); }
    y += 6;
    for (const item of notes) { y += 23; body += text(pad, y, item, 17, muted); }
    y += 18;
    const headTop = y;
    y += headLines * 20 + 14;
    for (const column of layout) {
      const right = column.x + column.width - gap / 2;
      column.head.forEach((item, at) => { const arrow = column.sort && at === column.head.length - 1 ? (column.sort > 0 ? ' ▲' : ' ▼') : '';
        body += text(column.number ? right : column.x + gap / 2, headTop + 18 + (headLines - column.head.length + at) * 20, item + arrow, 17, column.sort ? ink : muted, { bold: true, end: column.number }); });
      if (palette[column.color]) body += `<rect x="${column.x + 2}" y="${y - 6}" width="${column.width - 4}" height="4" fill="${palette[column.color]}"/>`;
    }
    const row = (values, index, bold = false) => {
      const wrapped = values.map((value, i) => wrap(value, i ? maxText : maxName)), height = rowHeight + (Math.max(...wrapped.map(lines => lines.length)) - 1) * lineHeight;
      body += `<rect x="${pad}" y="${y}" width="${width - pad * 2}" height="${height}" fill="${bold ? '#26262a' : surface}"/>`;
      if (index != null) body += text(pad + 38, y + 25, String(index + 1), 17, muted, { end: true });
      for (const column of layout) {
        const shade = index == null ? 0 : shades?.[index]?.[column.i] ?? 0;
        if (shade && palette[column.color]) body += `<rect x="${column.x + 1}" y="${y}" width="${column.width - 2}" height="${height}" fill="${mix(palette[column.color], shade)}"/>`;
        wrapped[column.i].forEach((item, at) => { body += text(column.number ? column.x + column.width - gap / 2 : column.x + gap / 2, y + 25 + at * lineHeight, item, size, ink, { bold: bold || !column.i || !!column.sort, end: column.number }); });
      }
      y += height;
      body += `<rect x="${pad}" y="${y - 1}" width="${width - pad * 2}" height="1" fill="${line}"/>`;
    };
    shown.forEach((values, at) => row(values, from + at));
    if (last && part === count - 1) row(last, null, true);
    y += 20;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}"><rect width="${width}" height="${y}" fill="${background}"/><g font-family="Liberation Sans, Arial, sans-serif">${body}</g></svg>`;
  });
}
