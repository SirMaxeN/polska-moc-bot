import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileReader } from '../src/vision/ProfileReader.js';
import { reportPng } from '../src/discord/ReportImages.js';
import { foldName, matchRecord } from '../src/domain/RecordNames.js';

// A drawn stand-in for the game's profile window; no real player's screenshot is stored in the repository.
const profile = (name, { panel = '#ffffff', scene = true, scale = 1 } = {}) => `<svg xmlns="http://www.w3.org/2000/svg" width="${1179 * scale}" height="${2556 * scale}" viewBox="0 0 1179 2556">
  <rect width="1179" height="2556" fill="#111"/><rect x="59" y="421" width="1060" height="1789" rx="12" fill="${panel}"/>
  <rect x="140" y="475" width="125" height="125" rx="14" fill="#fff" stroke="#000" stroke-width="7"/><circle cx="200" cy="540" r="35" fill="#2a9"/>
  <g font-family="Liberation Sans" font-weight="bold" font-size="46"><text x="284" y="510" fill="#fff" stroke="#000" stroke-width="11" stroke-linejoin="round">${name}</text><text x="284" y="510" fill="#fff">${name}</text></g>
  <circle cx="${330 + name.length * 30}" cy="494" r="17" fill="#09f" stroke="#000" stroke-width="5"/>
  ${scene ? '<rect x="124" y="682" width="930" height="330" fill="#d9965a" stroke="#000" stroke-width="6"/><rect x="127" y="960" width="924" height="49" fill="#5bd048"/>' : ''}</svg>`;
const png = async (...options) => (await reportPng('profile.png', profile(...options))).data;

test('reads names from light, dark and small profile windows and survives a broken image', async t => {
  const reader = new ProfileReader();
  t.after(() => reader.close());
  assert.deepEqual(await reader.read(await png('TestPlayer')), { profile: true, name: 'TestPlayer' });
  assert.deepEqual(await reader.read(await png('Karolek', { panel: '#444a60' })), { profile: true, name: 'Karolek' });
  assert.equal((await reader.read(await png('Hammer', { scale: 0.5 }))).name, 'Hammer');
  assert.equal((await reader.read(await png('Notes', { scene: false }))).profile, false);
  await assert.rejects(reader.read(Buffer.from('not an image')), /Expected a PNG/);
  assert.equal((await reader.read(await png('Again'))).name, 'Again');
});

test('an image without a light window is not a profile', async t => {
  const reader = new ProfileReader();
  t.after(() => reader.close());
  const dark = await reportPng('dark.png', '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#123"/></svg>');
  assert.deepEqual(await reader.read(dark.data), { profile: false, name: '' });
});

test('record matching forgives lookalike letters and decorated titles but never guesses', () => {
  const records = names => names.map(name => ({ names: [name] }));
  const matched = (read, ...names) => matchRecord(read, records(names)).record?.names[0];
  assert.equal(foldName('Lunarr12'), foldName('Lunarri2'));
  assert.equal(matched('nikt', 'n1kt', 'swir'), 'n1kt');
  assert.equal(matched('DzikiRoman', '𝒟𝓏𝒾𝓀𝒾ℛℴ𝓂𝒶𝓃', 'swir'), '𝒟𝓏𝒾𝓀𝒾ℛℴ𝓂𝒶𝓃');
  assert.equal(matched('ZwyklyGFelsky', 'ZwykłyCfelski', 'swir'), 'ZwykłyCfelski');
  assert.equal(matched('Tortellini', 'Tortelini/Macia'), 'Tortelini/Macia');
  // One different letter in a short name, or two equally close records, needs a person.
  assert.deepEqual(matchRecord('Chesz', records(['Chest'])), { suggestion: { names: ['Chest'] } });
  assert.equal(matched('Max1', 'Maxl', 'Max1'), undefined);
  assert.deepEqual(matchRecord('Nowy', records(['swir', 'Leadbiz'])), {});
  assert.deepEqual(matchRecord('', records(['日本'])), {});
  assert.deepEqual(matchRecord('Nowy', []), {});
});
