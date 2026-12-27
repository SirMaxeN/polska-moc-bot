import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareEquipment, equipmentSlots, parseDigits, readCompanions, readEquipment, readLevel } from '../src/vision/Equipment.js';

const samples = parseDigits(readFileSync(new URL('../assets/game-digits.txt', import.meta.url), 'utf8'));

function canvas(width, height, colour) {
  const data = Buffer.alloc(width * height * 4, 255);
  const fill = (left, top, w, h, [r, g, b]) => {
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) data.set([r, g, b], (y * width + x) * 4);
  };
  fill(0, 0, width, height, colour);
  return { data, width, height, fill };
}

/** Draws "Poz" as three blocks and the level with the game's own digit shapes. */
function label(image, left, top, level) {
  const white = [255, 255, 255];
  image.fill(left + 8, top + 10, 18, 26, white);
  image.fill(left + 30, top + 15, 18, 21, white);
  image.fill(left + 52, top + 15, 16, 21, white);
  let x = left + 80;
  for (const digit of String(level)) {
    const { aspect, bits } = samples.find(sample => sample.digit === Number(digit));
    const width = Math.round(26 * aspect);
    for (let py = 0; py < 26; py++) for (let px = 0; px < width; px++) {
      if (bits[Math.floor(py * 14 / 26) * 10 + Math.floor(px * 10 / width)] === '1') image.fill(x + px, top + 10 + py, 1, 1, white);
    }
    x += width + 4;
  }
}

test('levels are read from the game digits; an incomplete label gives no number', () => {
  for (const level of [1, 9, 20, 107, 113]) {
    const image = canvas(165, 48, [40, 40, 160]);
    label(image, 0, 0, level);
    assert.equal(readLevel(image, samples), level);
  }
  assert.equal(readLevel(canvas(165, 48, [40, 40, 160]), samples), null);
});

/** A window with an outlined block in every slot; `items` may change the level, block position or slot colour, or empty the slot. */
function equipment(items = {}) {
  const image = canvas(840, 330, [68, 74, 96]);
  for (const [index, name] of equipmentSlots.entries()) {
    const { level = 20, at = 0, colour = [255, 90, 90] } = items[name] ?? {};
    const mount = name === 'mount';
    const [left, top] = mount ? [517, 187] : [Math.round((0.0217 + index % 5 * 0.1645) * 1000), index < 5 ? 11 : 180];
    if (!level) continue;
    image.fill(left, top, mount ? 298 : 137, 133, colour);
    const centre = mount ? 88 : 0;
    image.fill(left + centre + 30 + at, top + 20 + at / 2, 25, 40, [10, 10, 10]);
    if (mount) label(image, 576, 258, level); else label(image, left - 14, top + 82, level);
  }
  return readEquipment(image, samples);
}

test('a new level, another item, another colour and an empty slot are told apart', () => {
  const before = equipment({ gloves: { level: 0 } });
  assert.deepEqual(equipmentSlots.map(slot => before[slot].level), [20, 20, 0, 20, 20, 20, 20, 20, 20]);
  assert.deepEqual(compareEquipment(before, equipment({ gloves: { level: 0 } })), []);
  const after = equipment({ helmet: { level: 21 }, gloves: { level: 5 }, ring: { at: 40 }, weapon: { level: 0 }, mount: { level: 9, at: 40, colour: [90, 90, 255] } });
  assert.deepEqual(compareEquipment(before, after), [
    { slot: 'helmet', kind: 'level', from: 20, to: 21 },
    { slot: 'gloves', kind: 'added', from: 0, to: 5 },
    { slot: 'ring', kind: 'replaced', from: 20, to: 20 },
    { slot: 'weapon', kind: 'removed', from: 20, to: 0 },
    { slot: 'mount', kind: 'replaced', from: 20, to: 9 },
  ]);
  // An unreadable level is never reported as a change.
  const unread = { ...before, belt: { ...before.belt, level: null } };
  assert.deepEqual(compareEquipment(before, unread), []);
});

/** The row of skills, pets and the fairy: a coloured block and a level for each. `star` marks an ascended pet. */
function companions(items, window = [255, 255, 255]) {
  const image = canvas(840, 160, window);
  const centres = [69, 172, 275, 377, 481, 584, 776];
  for (const [index, { level, colour, star }] of items.entries()) {
    const left = centres[index] - 40;
    image.fill(left, 22, 80, 80, [10, 10, 10]);
    image.fill(left + 3, 25, 74, 74, colour);
    if (star) image.fill(centres[index] - 10, 90, 20, 20, [255, 190, 20]);
    if (!level) continue;
    const text = canvas(104, 48, [10, 10, 10]);
    label(text, 0, 0, level);
    const top = star ? 38 : index < 3 ? 78 : 90;
    // The label is drawn at the size it has in the game.
    for (let y = 0; y < 30; y++) for (let x = 0; x < 96; x++) {
      const from = (Math.min(47, Math.round(y / 0.72)) * 104 + Math.min(103, Math.round(x / 0.72))) * 4;
      image.data.set(text.data.subarray(from, from + 3), ((top + y) * 840 + left + x) * 4);
    }
  }
  return readCompanions(image, samples);
}

test('skills, pets and the fairy are compared by level and picture, whatever their order', () => {
  const [red, green, blue, grey] = [[230, 60, 60], [60, 200, 60], [60, 60, 220], [120, 120, 120]];
  const row = [{ level: 5, colour: red }, { level: 7, colour: green }, { level: 9, colour: blue }, { level: 1, colour: red },
    { level: 1, colour: green }, { level: 9, colour: blue, star: true }, { level: 6, colour: red }];
  const read = companions(row);
  assert.deepEqual([...read.skills, ...read.pets, ...read.fairy].map(({ level }) => level), [5, 7, 9, 1, 1, 9, 6]);
  const compare = (changes, window) => compareEquipment(read, companions(row.map((item, index) => ({ ...item, ...changes[index] })), window));
  assert.deepEqual(compare({}, [66, 73, 96]), [], 'the dark theme changes nothing');
  assert.deepEqual(compare({ 0: row[2], 2: row[0], 3: row[4], 4: row[3] }), [], 'another order is not a change');
  assert.deepEqual(compare({ 1: { level: 9 }, 3: { colour: grey }, 5: { star: false }, 6: { colour: green } }), [
    { slot: 'skills', kind: 'level', from: 7, to: 9 }, { slot: 'pets', kind: 'replaced', from: 1, to: 1 },
    { slot: 'pets', kind: 'replaced', from: 9, to: 9 }, { slot: 'fairy', kind: 'replaced', from: 6, to: 6 }]);
  assert.deepEqual(compare({ 4: { level: 0, colour: grey } }), [], 'an unreadable label is not a change');
  assert.deepEqual(compareEquipment({}, read), [], 'an older reading has no such row');
});
