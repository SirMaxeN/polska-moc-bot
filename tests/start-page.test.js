import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../start-page/start.js', import.meta.url), 'utf8');
const place = 'guild_id=100000000000000001&channel_id=100000000000000002';

function open(search, answer) {
  const asked = [];
  return new Promise(resolve => runInNewContext(code, {
    URLSearchParams, AbortSignal: { timeout: () => undefined },
    fetch: async (url, { method }) => { asked.push([method, url]); return answer(); },
    location: { search, hash: '', replace: target => resolve({ target, asked }) },
  }));
}

test('the start page opens the screen the bot remembers, also when Discord sends custom_id=undefined', async () => {
  const reply = screen => () => Response.json({ screen });
  for (const search of [`?${place}`, `?custom_id=undefined&${place}`]) {
    const { target, asked } = await open(search, reply('raporty'));
    assert.equal(target, `/klan/raporty/${search}`);
    assert.deepEqual(asked, [['POST', `/klan/launch.json?${place}`]]);
    assert.equal((await open(search, reply(null))).target, `/kuznia/${search}`);
  }
});

test('an old link opens its screen at once, and a silent bot never blocks the game', async () => {
  const link = await open(`?custom_id=dane&${place}`, () => { throw new Error('not asked'); });
  assert.deepEqual([link.target, link.asked.length], [`/klan/dane/?custom_id=dane&${place}`, 0]);
  assert.equal((await open(`?${place}`, () => { throw new Error('offline'); })).target, `/kuznia/?${place}`);
  assert.equal((await open(`?${place}`, () => new Response('', { status: 429 }))).target, `/kuznia/?${place}`);
});
