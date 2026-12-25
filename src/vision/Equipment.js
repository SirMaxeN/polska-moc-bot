/** Reads levels and artwork of the equipment in the game's profile window. Works on RGBA pixels, no dependencies. */
export const equipmentSlots = ['helmet', 'armor', 'gloves', 'necklace', 'ring', 'weapon', 'shoes', 'belt', 'mount'];

// Every position is a share of the window's width, measured from its top left corner; the layout never changes.
const size = 0.1375;
const slots = equipmentSlots.map((name, index) => {
  if (name === 'mount') return { name, left: 0.597, top: 0.797, width: 0.2985, text: { left: 0.656, top: 0.868, width: 0.18, height: 0.048 } };
  const left = 0.1017 + (index % 5) * 0.1645;
  const top = index < 5 ? 0.6205 : 0.79;
  return { name, left, top, width: size, text: { left: left - 0.0135, top: top + 0.082, width: size + 0.027, height: 0.048 } };
});

/** The part of the window that holds all equipment, rendered at `equipmentWidth` pixels per window width. */
export const equipmentWidth = 1000;
export const equipmentArea = panel => ({
  left: panel.left + panel.width * 0.08, top: panel.top + panel.width * 0.61, width: panel.width * 0.84, height: panel.width * 0.33,
});

const [glyphWidth, glyphHeight] = [10, 14];

/** Digit shapes shared with the phone app: one "digit aspect bits" sample per line. */
export const parseDigits = text => text.split('\n').map(line => line.trim().split(' ')).filter(parts => parts.length === 3)
  .map(([digit, aspect, bits]) => ({ digit: Number(digit), aspect: Number(aspect), bits }));

function shapes(ink, width, height) {
  const seen = new Uint8Array(ink.length);
  const found = [];
  for (let first = 0; first < ink.length; first++) {
    if (!ink[first] || seen[first]) continue;
    const queue = [first];
    seen[first] = 1;
    let [left, right, top, bottom] = [width, 0, height, 0];
    for (const i of queue) {
      const [x, y] = [i % width, Math.floor(i / width)];
      left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      for (const next of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (next >= 0 && next < ink.length && ink[next] && !seen[next]) { seen[next] = 1; queue.push(next); }
      }
    }
    if (queue.length >= 3) found.push({ left, right, top, bottom, width: right - left, height: bottom - top });
  }
  return found;
}

/** The digits of a "Poz. 111" or "Lv. 111" label, or null when the label is not complete. */
export function labelDigits({ data, width, height }) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) ink[i] = Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) >= 205 ? 1 : 0;
  const parts = shapes(ink, width, height);
  const middle = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  // The row of letters is the most common baseline among tall shapes; artwork above it is not on it.
  const tall = parts.filter(part => part.height >= height * 0.38 && part.height <= height * 0.75);
  if (tall.length < 2) return null;
  const line = tall.map(anchor => tall.filter(part => Math.abs(part.bottom - anchor.bottom) <= 2 && Math.abs(part.height - anchor.height) <= 3))
    .sort((a, b) => b.length - a.length)[0];
  const [letter, baseline] = [middle(line.map(part => part.height)), middle(line.map(part => part.bottom))];
  const onLine = part => Math.abs(part.bottom - baseline) <= letter * 0.08;
  const letters = parts.filter(part => onLine(part) && part.height >= letter * 0.6 && part.height <= letter * 1.12).sort((a, b) => a.left - b.left);
  // "Poz" and "Lv" end with a short letter and digits are tall. The dot between them is often hidden by a star.
  const short = letters.findLastIndex(part => part.height < letter * 0.86);
  const digits = short > 0 ? letters.slice(short + 1) : [];
  if (!digits.length || digits.length > 3 || digits.some((part, i) => i && part.left - digits[i - 1].right > letter * 0.6) || digits.at(-1).right >= width) return null;
  return digits.map(part => {
    let bits = '';
    for (let y = 0; y < glyphHeight; y++) for (let x = 0; x < glyphWidth; x++) {
      const sx = part.left + Math.min(part.width - 1, Math.floor((x + 0.5) * part.width / glyphWidth));
      const sy = part.top + Math.min(part.height - 1, Math.floor((y + 0.5) * part.height / glyphHeight));
      bits += ink[sy * width + sx];
    }
    return { aspect: part.width / part.height, bits };
  });
}

function glyphError(a, b) {
  let union = 0;
  let common = 0;
  for (let i = 0; i < a.bits.length; i++) {
    const [x, y] = [a.bits[i] === '1', b.bits[i] === '1'];
    if (x || y) union++;
    if (x && y) common++;
  }
  return 1 - common / (union || 1) + Math.abs(a.aspect - b.aspect) * 0.5;
}

/** A level is returned only if every digit is clearly closer to one shape than to any other. */
export function readLevel(image, samples) {
  let level = '';
  for (const glyph of labelDigits(image) ?? []) {
    const best = new Map();
    for (const sample of samples) best.set(sample.digit, Math.min(best.get(sample.digit) ?? 9, glyphError(glyph, sample)));
    const [[digit, error], [, second]] = [...best].sort((a, b) => a[1] - b[1]);
    if (error > 0.32 || second - error < 0.07) return null;
    level += digit;
  }
  return /^[1-9]\d{0,2}$/.test(level) ? Number(level) : null;
}

function crop({ data, width }, left, top, cropWidth, cropHeight) {
  const out = Buffer.alloc(cropWidth * cropHeight * 4);
  for (let y = 0; y < cropHeight; y++) data.copy(out, y * cropWidth * 4, ((top + y) * width + left) * 4, ((top + y) * width + left + cropWidth) * 4);
  return { data: out, width: cropWidth, height: cropHeight };
}

const iconColumns = 24;
const iconRows = 14;

/**
 * The slot's colour, then how much of each cell is black outline. The moving pattern behind an item is never black,
 * so it does not change the outline.
 */
function icon({ data, width }, left, top, iconWidth, iconHeight, colourAt) {
  const out = Buffer.alloc(3 + iconColumns * iconRows);
  const edge = [[], [], []];
  for (let y = 0; y < iconHeight; y++) for (let x = 0; x < 6; x++) for (let c = 0; c < 3; c++) edge[c].push(data[((top + y) * width + colourAt + x) * 4 + c]);
  for (let c = 0; c < 3; c++) out[c] = edge[c].sort((a, b) => a - b)[edge[c].length >> 1];
  for (let row = 0; row < iconRows; row++) for (let column = 0; column < iconColumns; column++) {
    const [x0, x1] = [Math.round(left + column * iconWidth / iconColumns), Math.round(left + (column + 1) * iconWidth / iconColumns)];
    const [y0, y1] = [Math.round(top + row * iconHeight / iconRows), Math.round(top + (row + 1) * iconHeight / iconRows)];
    let black = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (Math.max(data[i], data[i + 1], data[i + 2]) < 70) black++;
    }
    out[3 + row * iconColumns + column] = Math.round(255 * black / ((x1 - x0) * (y1 - y0)));
  }
  return out;
}

/** An empty slot shows the window's own colour inside its frame. */
function isEmpty({ data, width }, left, top, slotWidth) {
  const colour = (x, y) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
  const inset = Math.round(equipmentWidth * 0.012);
  // A costume badge covers the top right corner even without an item, so the right edge is checked below it.
  return [[0.05, inset], [0.07, inset], [0.085, slotWidth - inset]].every(([offset, x]) => {
    const y = top + Math.round(equipmentWidth * offset);
    const inside = colour(left + x, y);
    return colour(left - inset, y).every((value, c) => Math.abs(value - inside[c]) < 8);
  });
}

/** `image` is the rendered `equipmentArea`. Returns { helmet: { level, icon }, … }: level 0 is an empty slot, null an unreadable one. */
export function readEquipment(image, samples) {
  const at = value => Math.round(value * equipmentWidth);
  const equipment = {};
  for (const { name, left, top, width, text } of slots) {
    const art = left + (width - 0.1215) / 2;
    const label = crop(image, at(text.left - 0.08), at(text.top - 0.61), at(text.width), at(text.height));
    equipment[name] = {
      level: readLevel(label, samples) ?? (isEmpty(image, at(left - 0.08), at(top - 0.61), at(width)) ? 0 : null),
      icon: icon(image, at(art - 0.08), at(top - 0.61 + 0.008), at(0.1215), at(0.072), at(left - 0.08 + 0.01)).toString('base64'),
    };
  }
  return equipment;
}

/** How different two slots look: colour of the slot and outline of the item (both 0–255). */
export function iconDifference(first, second) {
  const [a, b] = [Buffer.from(first, 'base64'), Buffer.from(second, 'base64')];
  const colour = Math.max(...[0, 1, 2].map(c => Math.abs(a[c] - b[c])));
  let outline = 255;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    let difference = 0;
    let total = 0;
    for (let y = 1; y < iconRows - 1; y++) for (let x = 1; x < iconColumns - 1; x++) {
      // A costume badge can cover the top right corner.
      if (x >= 14 && y <= 8) continue;
      const [p, q] = [a[3 + y * iconColumns + x], b[3 + (y + dy) * iconColumns + x + dx]];
      difference += Math.abs(p - q);
      total += Math.max(p, q);
    }
    outline = Math.min(outline, 255 * difference / Math.max(total, 1));
  }
  return { colour, outline };
}

/**
 * Lists the slots that differ. Measured on 129 real profiles: the same item differs by up to 118, another item by 120
 * or more; the few closer pairs also have another slot colour.
 */
export function compareEquipment(before, after) {
  const changes = [];
  for (const slot of equipmentSlots) {
    const [from, to] = [before[slot], after[slot]];
    if (!from || !to || (from.level === 0 && to.level === 0)) continue;
    if (from.level === 0 || to.level === 0) {
      changes.push({ slot, kind: to.level === 0 ? 'removed' : 'added', from: from.level, to: to.level });
      continue;
    }
    const { colour, outline } = iconDifference(from.icon, to.icon);
    const known = from.level !== null && to.level !== null;
    const replaced = outline >= (known && from.level === to.level ? 130 : 119) || (outline >= 95 && colour >= 80);
    if (replaced || (known && from.level !== to.level)) changes.push({ slot, kind: replaced ? 'replaced' : 'level', from: from.level, to: to.level });
  }
  return changes;
}
