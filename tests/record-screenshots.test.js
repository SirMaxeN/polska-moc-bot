import test from 'node:test';
import assert from 'node:assert/strict';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { Database } from '../src/storage/Database.js';
import { RecordScreenshots } from '../src/discord/RecordScreenshots.js';
import { RecruitingCommands } from '../src/discord/RecruitingCommands.js';
import { CommandService } from '../src/discord/CommandService.js';
import { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '../src/storage/ControlStore.js';
import { ClanControl } from '../src/discord/ClanControl.js';
import { equipmentSlots } from '../src/vision/Equipment.js';
import { UserInputError } from '../src/domain/UserInputError.js';

const [app, guild, channel] = ['900', '100', '200'];
const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

/** Equipment with every slot at level 10 and the same drawing, except the given slots. */
const worn = (name, changes = {}) => ({ name, equipment: { skills: [], pets: [], fairy: [], ...Object.fromEntries(equipmentSlots.map(slot => {
  const { level = 10, drawing = 0 } = changes[slot] ?? {};
  return [slot, { level, icon: Buffer.alloc(339, drawing ? 0 : 200).toString('base64') }];
})) } });
const panel = { id: '1050', type: 0, author: { id: app, bot: true }, components: [{ components: [{ custom_id: 'recruiting:open:10:20' }] }] };

/** An in-memory Discord channel with threads; `names` maps attachment IDs to what the reader sees. */
function setup(t, names = {}) {
  const database = new Database(':memory:', new WarCalendar());
  t.after(() => database.close());
  const store = database.recordScreenshots;
  const world = { next: 5000, earlier: new Map(), messages: new Map(), threads: new Map(), errors: [], reads: 0, fail: null, store };
  world.record = (id, name) => {
    world.messages.set(id, { id, type: 0, author: { id: app, bot: true }, flags: 32, content: `**⚒️ Kartoteka Gracz:** ${name}`, thread: { name: `Kartoteka · ${name}` } });
    world.threads.set(id, []);
  };
  world.post = (id, attachments, extra = {}) => world.messages.set(id, { id, type: 0, author: { id: '300' }, content: '22.12 16:00', attachments: attachments.map(image => ({
    id: image, content_type: 'image/png', size: 100, width: 1179, height: 2556,
    url: `https://cdn.discordapp.com/${image}`, proxy_url: `https://media.discordapp.net/${image}?ex=1`, ...extra })) });
  const request = async (address, { method = 'GET', body } = {}) => {
    const url = new URL(address);
    if (url.hostname !== 'discord.com') return new Response(url.pathname.slice(1));
    const failure = world.fail?.(method, url.pathname);
    if (failure) return json({}, failure);
    const data = body instanceof FormData ? { ...JSON.parse(body.get('payload_json')), file: body.get('files[0]'),
      sentFiles: [...body.entries()].filter(([key]) => key.startsWith('files[')).map(([, file]) => file.name) } : body && JSON.parse(body);
    const [, target, messageId, threads] = /^\/api\/v10\/channels\/(\d+)\/messages(?:\/(\d+))?(\/threads)?$/.exec(url.pathname) ?? [];
    if (threads) { world.threads.set(messageId, []); Object.assign(world.messages.get(messageId), { flags: 32, thread: { name: data.name } }); return json({ id: messageId }); }
    if (!target) return world.threads.has('10') ? json({ parent_id: channel, owner_id: app, type: 11 }) : json({}, 404);
    if (target !== channel) {
      if (!world.threads.has(target)) return json({}, 404);
      if (method === 'GET') return json([...(world.earlier.get(target) ?? []), ...world.threads.get(target).filter(post => post.sentFiles?.length).map((post, index) => ({
        id: String(9000 + index), content: post.content, attachments: post.sentFiles.map(filename => ({ id: `9${index}`, filename, content_type: 'image/png', size: 9, width: 9, height: 9 })) }))]);
      world.threads.get(target).push(data);
      const reference = data.message_reference?.message_id;
      return json({ id: String(world.next++), ...(reference ? { message_reference: data.message_reference, message_snapshots: [{}] } : {}) });
    }
    if (method === 'POST') {
      const id = String(world.next++);
      world.messages.set(id, { ...data, id, type: data.message_reference ? 19 : 0, author: { id: app, bot: true } });
      return json({ id });
    }
    if (method === 'PATCH' && data.sentFiles) {
      const message = world.messages.get(messageId);
      if (!message) return json({}, 404);
      const kept = data.attachments.flatMap(({ id }) => message.attachments.find(attachment => attachment.id === id) ?? []);
      message.attachments = [...kept, ...data.sentFiles.map(filename => ({ id: String(world.next++), filename }))];
      return json(message);
    }
    if (method === 'DELETE') return world.messages.delete(messageId) ? json(null, 204) : json({}, 404);
    if (messageId) return world.messages.has(messageId) ? json(world.messages.get(messageId)) : json({}, 404);
    const after = BigInt(url.searchParams.get('after') ?? 0);
    return json([...world.messages.values()].filter(message => BigInt(message.id) > after).sort((a, b) => Number(b.id) - Number(a.id)));
  };
  const reader = { read: async data => {
    world.reads++;
    const seen = names[data.toString()];
    if (seen instanceof Error) throw seen;
    if (seen?.equipment) return { profile: true, ...seen };
    return typeof seen === 'string' ? { profile: true, name: seen } : { profile: false, name: '' };
  } };
  world.request = request;
  world.service = new RecordScreenshots(store, 'token', { request, reader, applicationId: app, logger: { error: (...text) => world.errors.push(text.join(' ')) } });
  world.sort = async (scope = '') => (await world.service.handle({ id: '1', type: 3, guild_id: guild, channel_id: channel, application_id: app,
    message: { components: [{ components: [{ custom_id: `recruiting:open${scope}` }] }] }, data: { custom_id: 'records:sort' } }).complete()).content;
  world.prompt = () => [...world.messages.values()].find(message => message.content?.startsWith('🔎'));
  world.press = async (action, attachment, name) => {
    const result = world.service.handle({ id: String(world.next++), type: name ? 5 : 3, guild_id: guild, channel_id: channel, application_id: app,
      data: { custom_id: `records:${action}:${attachment}`, components: name ? [{ component: { custom_id: 'player-name', value: name } }] : undefined } });
    return result.complete ? result.complete() : result;
  };
  return world;
}

test('a recognised screenshot moves to its record with author, time and text; the original is removed', async t => {
  const world = setup(t, { 71: 'Lunarri2' });
  world.record('1100', 'Lunarr12'); world.record('1101', 'swir');
  world.post('2000', ['71']);
  await world.sort();
  const [copy] = world.threads.get('1100');
  assert.match(copy.content, /^\*\*Autor:\*\* <@300> · <t:1420070400:f>\n22\.12 16:00$/);
  assert.deepEqual(copy.allowed_mentions, { parse: [] });
  assert.equal(copy.file.name, 'screen-71.png');
  assert.equal(world.messages.has('2000'), false);
  assert.equal(world.prompt(), undefined);
  await world.sort();
  assert.equal(world.reads, 1);
});

test('several players in one message are separated; the original stays until every screenshot is filed', async t => {
  const world = setup(t, { 71: 'swir', 72: 'Nowy' });
  world.record('1100', 'swir');
  world.post('2000', ['71', '72']);
  await world.sort();
  assert.equal(world.threads.get('1100').length, 1);
  assert.ok(world.messages.has('2000'));
  assert.match(world.prompt().content, /obraz 2.*\*\*Nowy\*\*/);
  assert.deepEqual(await world.press('create', '72'), { dismissOriginal: true });
  assert.equal(world.messages.has('2000'), false);
  assert.equal(world.threads.get('1100').length, 1);
});

test('a new player gets a record only after confirmation, and the panel returns to the bottom', async t => {
  const world = setup(t, { 71: 'Nowy' });
  world.messages.set('1050', { id: '1050', type: 0, author: { id: app, bot: true }, components: [{ components: [{ custom_id: 'recruiting:open:10:20' }] }] });
  world.post('2000', ['71']);
  await world.sort();
  assert.equal(world.threads.size, 0);
  await world.press('create', '71');
  const [[id, posts]] = world.threads;
  assert.equal(world.messages.get(id).thread.name, 'Kartoteka · Nowy');
  assert.equal(posts.length, 1);
  assert.equal(world.prompt(), undefined);
  assert.equal(world.messages.has('1050'), false);
  assert.equal([...world.messages.values()].at(-1).components[0].components[0].custom_id, 'recruiting:open:10:20');
  await assert.rejects(async () => world.press('create', '71'), /już obsłużony/);
});

test('a correction files into the existing record and is remembered for the next screenshot', async t => {
  const world = setup(t, { 71: 'StaryNick', 72: 'StaryNick' });
  world.record('1100', 'swir');
  world.post('2000', ['71']);
  await world.sort();
  assert.equal((await world.press('edit', '71')).data.components[0].component.value, 'StaryNick');
  await world.press('name', '71', 'SWIR');
  world.post('9000', ['72']);
  await world.sort();
  assert.equal(world.threads.get('1100').length, 2);
  assert.equal(world.threads.size, 1);
});

test('the suggested record can be chosen, and a screenshot can stay in the channel', async t => {
  const world = setup(t, { 71: 'Chesz', 72: '' });
  world.record('1100', 'Chest');
  world.post('2000', ['71']); world.post('2001', ['72']);
  await world.sort();
  assert.equal(world.prompt().components[0].components[0].label, 'To Chest');
  await world.press('use', '71');
  assert.equal(world.threads.get('1100').length, 1);
  assert.match(world.prompt().content, /Nie udało mi się odczytać/);
  await world.press('leave', '72');
  assert.ok(world.messages.has('2001'));
  assert.equal(world.prompt(), undefined);
});

test('ordinary pictures, bot posts and other files are not filed', async t => {
  const world = setup(t, { 74: 'swir', 75: 'swir' });
  world.record('1100', 'swir');
  world.post('2000', ['71']);
  world.post('2001', ['74'], { content_type: 'video/mp4' });
  world.post('2002', ['75']); world.messages.get('2002').author.bot = true;
  await world.sort();
  assert.equal(world.threads.get('1100').length, 0);
  assert.equal(world.prompt(), undefined);
  assert.equal(world.messages.size, 4);
});

test('a failed upload keeps the original and is retried without duplicates', async t => {
  const world = setup(t, { 71: 'swir' });
  world.record('1100', 'swir');
  world.post('2000', ['71']);
  world.fail = (method, path) => method === 'POST' && path.includes('/1100/') ? 500 : 0;
  await world.sort();
  assert.ok(world.messages.has('2000'));
  world.fail = null;
  await world.sort();
  assert.equal(world.threads.get('1100').length, 1);
  assert.equal(world.messages.has('2000'), false);
});

test('a screenshot the engine cannot process does not block later ones', async t => {
  const world = setup(t, { 71: new Error('engine'), 72: 'swir' });
  world.record('1100', 'swir');
  world.post('2000', ['71']); world.post('2001', ['72']);
  for (let pass = 0; pass < 3; pass++) await world.sort();
  assert.ok(world.messages.has('2000'));
  assert.equal(world.threads.get('1100').length, 1);
});

test('a deleted original closes the question; other channels cannot press its buttons', async t => {
  const world = setup(t, { 71: 'Nowy' });
  world.post('2000', ['71']);
  await world.sort();
  assert.throws(() => world.service.handle({ type: 3, channel_id: '999', data: { custom_id: 'records:create:71' } }), /już obsłużony/);
  world.messages.delete('2000');
  assert.match((await world.press('create', '71')).content, /nie ma już na kanale/);
  assert.equal(world.threads.size, 0);
  assert.equal(world.prompt(), undefined);
});

test('two sorts never run together', async t => {
  const world = setup(t);
  world.store.lease(channel, Date.now() + 60000);
  assert.match(await world.sort(), /właśnie trwa/);
  world.store.extend(channel, 0);
  assert.match(await world.sort(), /nic do posortowania/);
});

test('one press files screenshots and moves the conversation, keeping only what needs an answer', async t => {
  const world = setup(t, { 71: 'swir', 72: 'Nowy', 73: new Error('engine') });
  world.threads.set('10', []);
  world.record('800', 'swir');
  const talk = id => { world.post(id, []); world.messages.get(id).content = 'Czemu tu'; };
  talk('15'); world.post('900', ['71']); world.post('901', ['71', '72'].map(id => id === '71' ? '76' : id));
  talk('902'); world.post('903', ['74']); world.post('904', ['73']);
  const result = await world.sort(':10:20');
  assert.match(result, /kartotek: \*\*1\*\*\. Do Rozmowy: \*\*2\*\*/);
  assert.match(result, /odpowiedź: \*\*2\*\*.*channels\/100\/200\/\d+/);
  assert.match(result, /obsłużyć: \*\*1\*\*/);
  // 15 predates the panel; 901 waits for answers; 904 could not be read.
  assert.deepEqual(['15', '900', '901', '902', '903', '904'].filter(id => world.messages.has(id)), ['15', '901', '904']);
  assert.equal(world.threads.get('10').filter(post => post.message_reference).length, 2);
  assert.match(await world.sort(':10:20'), /kartotek: \*\*0\*\*.*\n.*odpowiedź: \*\*2\*\*/);
});

test('answering a question moves the conversation written meanwhile, but no other question or unsorted screenshot', async t => {
  const world = setup(t, { 71: 'Nowy', 72: 'Drugi', 73: 'Trzeci' });
  world.threads.set('10', []);
  world.messages.set('1050', { id: '1050', type: 0, author: { id: app, bot: true }, components: [{ components: [{ custom_id: 'recruiting:open:10:20' }] }] });
  world.post('2000', ['71']); world.post('2001', ['72']);
  await world.sort(':10:20');
  const questions = [...world.messages.values()].filter(message => message.content?.startsWith('🔎')).map(({ id }) => id);
  assert.equal(questions.length, 2);
  world.post('8000', []); world.post('8001', []);
  Object.assign(world.messages.get('8001'), { type: 19, message_reference: { message_id: questions[0] } });
  world.post('8002', ['73']);
  await world.press('create', '71');
  assert.deepEqual(['8000', '8001', '2000', questions[0]].filter(id => world.messages.has(id)), []);
  assert.deepEqual(['8002', '2001', questions[1]].filter(id => !world.messages.has(id)), []);
  assert.deepEqual(world.threads.get('10').flatMap(({ message_reference: reference }) => reference?.message_id ?? []), ['8000', '8001']);
  world.post('8100', []);
  await world.press('leave', '72');
  assert.equal(world.messages.has('8100'), false);
  assert.ok(world.messages.has('2001'));
  assert.deepEqual(world.errors, []);
  assert.ok(world.store.lease(channel, Date.now() + 1000), 'the lock is free again');
});

test('a deleted question is asked again on the next sort', async t => {
  const world = setup(t, { 71: 'swir', 72: 'Nowy' });
  world.record('800', 'swir');
  world.post('900', ['71', '72']);
  await world.sort();
  world.messages.delete(world.prompt().id);
  assert.match(await world.sort(), /odpowiedź: \*\*1\*\*/);
  assert.ok(world.prompt());
  assert.equal(world.threads.get('800').length, 1);
  await world.press('create', '72');
  assert.equal(world.messages.has('900'), false);
});

test('reporting a player leaves unsorted screenshots and open questions out of the discussion', async t => {
  const world = setup(t, { 71: 'Nowy' });
  world.post('900', ['71']);
  await world.sort();
  world.post('901', ['72']);
  world.post('902', []);
  const keep = id => world.store.isUnsorted(channel, world.messages.get(id));
  assert.deepEqual([keep('900'), keep(world.prompt().id), keep('901'), keep('902')], [true, true, true, false]);
  await world.press('leave', '71');
  assert.equal(keep('900'), true);
});

test('an older panel gains the sort button once and keeps its discussion', async () => {
  const edits = [];
  const recruiting = new RecruitingCommands(async (url, options) => { edits.push([url, options.method, JSON.parse(options.body)]); return json({}); });
  const message = { id: '50', author: { id: app }, components: recruiting.panelComponents('10:20') };
  const press = () => recruiting.addSortButton({ application_id: app, channel_id: channel, message, data: { custom_id: 'recruiting:open:10:20' } }, 'token');
  await press();
  assert.equal(edits.length, 0);
  message.components[0].components.pop();
  await press();
  assert.equal(edits[0][1], 'PATCH');
  assert.deepEqual(edits[0][2].components[0].components.map(button => button.custom_id), ['recruiting:open:10:20', 'records:sort']);
});

test('the bot routes the sort and question buttons', async t => {
  const database = new Database(':memory:', new WarCalendar());
  t.after(() => database.close());
  const commands = new CommandService(database, null, null);
  const click = custom_id => commands.handle({ type: 3, id: '1500', application_id: app, guild_id: guild, channel_id: channel,
    channel: { id: channel, type: 0 }, member: { user: { id: '300' } }, data: { custom_id } });
  assert.equal((await click('recruiting:open')).type, 9);
  database.recordScreenshots.add({ attachmentId: '71', channelId: channel, messageId: '2000', name: 'Nowy' });
  database.recordScreenshots.asked('71', '2001');
  assert.equal((await click('records:edit:71')).data.custom_id, 'records:name:71');
  assert.match((await click('records:edit:72')).data.content, /już obsłużony/);
});

test('the first sort compares with the newest screenshot already in the record, later ones with the remembered state', async t => {
  const world = setup(t, { 60: worn('swir', { weapon: { level: 1 } }), 61: worn('swir'), 71: worn('swir', { weapon: { level: 12 } }),
    72: worn('swir', { weapon: { level: 12 }, ring: { level: 7, drawing: 1 } }), 73: worn('swir', { weapon: { level: 12 }, ring: { level: 7, drawing: 1 } }) });
  world.threads.set('10', []);
  world.messages.set('1050', structuredClone(panel));
  world.record('1100', 'swir');
  const old = (id, image, content) => ({ id, content, attachments: [{ id: image, content_type: 'image/png', size: 9, width: 9, height: 9, proxy_url: `https://media.discordapp.net/${image}` }] });
  // The newer copy was posted first: its original time in the caption decides, not the order in the thread.
  world.earlier.set('1100', [old('1200', '60', '**Autor:** <@1> · <t:1420070000:f>'), old('1190', '61', '**Autor:** <@1> · <t:1420070100:f>'), old('1180', '99', 'x')]);
  const at = seconds => String(BigInt(seconds * 1000) << 22n);
  world.post(at(10), ['71']);
  assert.match(await world.sort(':10:20'), /Zmiany u graczy: \*\*1\*\* z 1/);
  const [picture, note] = world.threads.get('1100');
  assert.match(picture.content, /22\.12 16:00$/);
  assert.equal(note.content, '🛡️ **Zmiany** od <t:1420070100:d>:\n• **Broń** 10 → 12');
  assert.equal(note.flags, 4096);
  const posted = () => [...world.messages.values()].filter(message => message.content?.startsWith('🛡️'));
  assert.equal(posted().length, 0, 'changes are only in the records');
  assert.equal(world.threads.get('1100')[0].flags, 4096);
  const { reads } = world;
  assert.match(await world.sort(':10:20'), /nic do posortowania/);
  world.post(at(20), ['72']); world.post(at(30), ['73']);
  await world.sort(':10:20');
  assert.equal(world.reads, reads + 2, 'the remembered state is used');
  assert.match(world.threads.get('1100')[3].content, /\*\*Pierścień\*\* 🔁 10 → 7/);
  assert.match(world.threads.get('1100')[5].content, /bez zmian$/);
  assert.deepEqual(world.errors, []);
  // Everything filed so far was deleted from the record, so the older screenshot in it counts again.
  world.threads.set('1100', []);
  world.post(at(40), ['73']);
  world.store.db.prepare("DELETE FROM record_screenshots WHERE attachment_id='73'").run();
  await world.sort(':10:20');
  assert.match(world.threads.get('1100')[1].content, /od <t:1420070100:d>:\n• \*\*Pierścień\*\* 🔁 10 → 7\n• \*\*Broń\*\* 10 → 12$/);
});

test('accounts sharing one record are not compared with each other, and a failed comparison does not stop filing', async t => {
  const world = setup(t, { 71: worn('Pierwszy'), 72: worn('DrugiGracz', { belt: { level: 3 } }), 73: worn('Pierwszy', { belt: { level: 11 } }), 74: worn('swir') });
  world.record('1100', 'Pierwszy/DrugiGracz'); world.record('1101', 'swir');
  const at = seconds => String(BigInt(seconds * 1000) << 22n);
  for (const [index, image] of ['71', '72', '73'].entries()) world.post(at(10 + index), [image]);
  world.post(at(20), ['74']);
  world.fail = (method, path) => method === 'GET' && path.includes('/1101/') ? 500 : 0;
  await world.sort();
  const texts = world.threads.get('1100').map(({ content }) => content).filter(content => content.startsWith('🛡️'));
  assert.ok(texts.slice(0, 2).every(text => text === '🛡️ Nie mam wcześniejszego screena do porównania'), texts.join());
  assert.match(texts[2], /\*\*Pas\*\* 10 → 11/);
  assert.equal(world.threads.get('1101').length, 2);
  assert.match(world.errors[0], /Previous screenshot was not read/);
});

test('a screenshot stays filed once when the message about its equipment cannot be posted', async t => {
  const world = setup(t, { 71: worn('swir') });
  world.record('1100', 'swir');
  world.post('2000', ['71']);
  world.fail = (method, path) => method === 'POST' && path.includes('/1100/') && world.threads.get('1100').length ? 500 : 0;
  await world.sort();
  await world.sort();
  assert.equal(world.threads.get('1100').length, 1);
  assert.equal(world.messages.has('2000'), false);
  assert.match(world.errors[0], /Equipment changes were not posted/);
});

test('every open question is listed with its own link, and the record names who answered', async t => {
  const world = setup(t, { 71: 'Nowy', 72: 'Drugi' });
  world.post('2000', ['71']); world.post('2001', ['72']);
  const summary = await world.sort();
  const asked = [...world.messages.values()].filter(message => message.content?.startsWith('🔎'));
  assert.equal(asked.length, 2);
  for (const [index, name] of ['Nowy', 'Drugi'].entries()) assert.ok(summary.includes(`[${name}](https://discord.com/channels/100/200/${asked[index].id})`), summary);
  const press = world.service.handle({ id: '7000', type: 3, guild_id: guild, channel_id: channel, application_id: app, member: { user: { id: '301' } }, data: { custom_id: 'records:create:71' } });
  await press.complete();
  assert.match([...world.threads.values()][0][0].content, /Kartotekę wskazał\(a\): <@301>$/);
});

/** Discord describes the stored files when messages are read back. */
function describeFiles(world) {
  const set = world.messages.set.bind(world.messages);
  world.messages.set = (id, message) => set(id, message.sentFiles ? { ...message, attachments: message.sentFiles.map((name, index) => {
    const file = `${id}${index}`;
    return { id: file, content_type: 'image/jpeg', size: 2002, width: 1179, height: 2556, url: `https://cdn.discordapp.com/${file}`, proxy_url: `https://media.discordapp.net/${file}` };
  }) } : message);
}

test('a whole clan arrives in silent messages of ten, also after a failed or repeated request', async t => {
  const world = setup(t);
  const control = new ClanControl(world.store, 'token', { request: world.request, applicationId: app, logger: { error() {} } });
  world.store.control.db.prepare('INSERT INTO control_channels VALUES(?,?)').run(guild, channel);
  const device = { guild_id: guild, user_id: '300' };
  const session = '01234567-89ab-cdef-0123-456789abcdef';
  const image = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2000)]);
  const files = () => [...world.messages.values()].map(({ sentFiles }) => sentFiles.map(name => Number(/\d+/.exec(name)[0])));
  for (let player = 1; player < 10; player++) await control.upload(device, session, String(player), image);
  assert.deepEqual(files(), []);
  world.fail = () => 500;
  await assert.rejects(control.upload(device, session, '10', image), /HTTP 500/);
  world.fail = null;
  await control.upload(device, session, '10', image);
  await control.upload(device, session, '10', image);
  assert.deepEqual(files(), [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]);
  for (let player = 11; player <= 23; player++) await control.upload(device, session, String(player), image);
  assert.deepEqual(files().map(numbers => numbers.length), [10, 10]);
  await control.post(device, session, true);
  assert.deepEqual(files()[2], [21, 22, 23]);
  assert.ok([...world.messages.values()].every(({ flags }) => flags === 4096));
  assert.equal(world.store.control.waitingImages(session).length, 0);
  assert.equal(world.store.control.upload([...world.messages.keys()][0]).author_id, '300');
});

test('a corrected screenshot replaces the earlier one before and after it was posted', async t => {
  const world = setup(t);
  const control = new ClanControl(world.store, 'token', { request: world.request, applicationId: app, logger: { error() {} } });
  world.store.control.db.prepare('INSERT INTO control_channels VALUES(?,?)').run(guild, channel);
  const device = { guild_id: guild, user_id: '300' };
  const session = '01234567-89ab-cdef-0123-456789abcdef';
  const image = fill => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2000, fill)]);
  await control.upload(device, session, '1', image(1));
  await control.upload(device, session, '1', image(2), 1);
  await control.upload(device, session, '1', image(3));
  const [waiting] = world.store.control.waitingImages(session);
  assert.deepEqual([waiting.revision, waiting.image[5]], [1, 2], 'an older picture never returns');
  for (let player = 2; player <= 10; player++) await control.upload(device, session, String(player), image(1));
  const [id, message] = [...world.messages][0];
  message.attachments = message.sentFiles.map((filename, index) => ({ id: `7${index}`, filename }));
  const names = () => world.messages.get(id).attachments.map(attachment => attachment.filename);
  await control.upload(device, session, '3', image(5), 1);
  await control.upload(device, session, '3', image(5), 1);
  assert.equal(names().length, 10);
  assert.equal(names().at(-1), 'kontrola-3.jpg');
  assert.ok(!message.attachments.some(attachment => attachment.id === '72'), 'the old picture is gone');
  assert.equal(world.messages.size, 1);
  world.fail = method => method === 'PATCH' ? 500 : 0;
  await assert.rejects(control.upload(device, session, '4', image(6), 1), /HTTP 500/);
  world.fail = null;
  await control.upload(device, session, '4', image(6), 1);
  assert.equal(world.store.control.uploaded(session, '4').revision, 1);
  // The message was removed meanwhile: the correction is posted again.
  world.messages.delete(id);
  await control.upload(device, session, '5', image(7), 1);
  await control.post(device, session, true);
  assert.deepEqual([...world.messages.values()].map(({ sentFiles }) => sentFiles), [['kontrola-5.jpg']]);
});

test('large screenshots are split before Discord would refuse the message', async t => {
  const world = setup(t);
  const control = new ClanControl(world.store, 'token', { request: world.request, applicationId: app, logger: { error() {} } });
  world.store.control.db.prepare('INSERT INTO control_channels VALUES(?,?)').run(guild, channel);
  const image = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(4 * 1024 * 1024 - 2)]);
  for (const player of ['1', '2', '3']) await control.upload({ guild_id: guild, user_id: '300' }, 'large', player, image);
  assert.deepEqual([...world.messages.values()].map(({ sentFiles }) => sentFiles.length), [2]);
});

test('uploads saved by the first version stay known when several screenshots share a message', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE control_uploads (session TEXT NOT NULL, player TEXT NOT NULL, author_id TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE, PRIMARY KEY(session, player));
    INSERT INTO control_uploads VALUES('old','1','300','777');`);
  for (const store of [new ControlStore(db), new ControlStore(db)]) {
    assert.equal(store.upload('777').author_id, '300');
    store.addUpload({ session: 'new', player: '1', authorId: '300', messageId: '888' });
    store.addUpload({ session: 'new', player: '2', authorId: '300', messageId: '888' });
    assert.ok(store.uploaded('new', '1') && store.uploaded('new', '2'));
  }
  db.close();
});

test('a clan check from the app is posted once per player, sorted on request and credited to its author', async t => {
  const world = setup(t);
  world.threads.set('10', []);
  world.messages.set('1050', structuredClone(panel));
  world.record('1100', 'swir');
  const names = ['swir', ''];
  const control = new ClanControl(world.store, 'token', { request: world.request, applicationId: app, logger: { error: (...text) => world.errors.push(text.join(' ')) },
    reader: { read: async () => { const name = names.shift(); return { profile: !!name, name }; } } });
  const device = { guild_id: guild, user_id: '300' };
  const session = '01234567-89ab-cdef-0123-456789abcdef';
  const image = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2000)]);
  await assert.rejects(control.upload(device, session, '1', image), /Kanał kontroli/);
  world.store.control.db.prepare('INSERT INTO control_channels VALUES(?,?)').run(guild, channel);
  await assert.rejects(control.upload(device, session, '1', Buffer.alloc(2000)), /Nieprawidłowy obraz/);
  const uploads = () => [...world.messages.values()].filter(message => message.content?.startsWith('📱'));
  await Promise.all([control.upload(device, session, '1', image), control.upload(device, session, '1', image)]);
  await control.upload(device, session, '1', image);
  await control.upload(device, session, '2', image);
  assert.equal(uploads().length, 0, 'an incomplete message waits for the request to sort');
  describeFiles(world);
  assert.throws(() => control.status(device, session), UserInputError);
  assert.equal(control.start(device, session).state, 'running');
  for (let wait = 0; control.status(device, session).state === 'running' && wait < 200; wait++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(control.status(device, session), { state: 'done', filed: 1, moved: 0, failed: 0, questions: 1, compared: 0, changed: 0 });
  assert.deepEqual(uploads().map(({ sentFiles, flags }) => [sentFiles, flags]), [[['kontrola-1.jpg', 'kontrola-2.jpg'], 4096]]);
  assert.equal(world.threads.get('1100')[0].flags, 4096);
  assert.equal(world.prompt().flags, 4096);
  assert.match(world.threads.get('1100')[0].content, /^\*\*Autor:\*\* <@300> .*\n📱 Kontrola z aplikacji$/);
  assert.equal(world.threads.get('1100')[1].content, '🛡️ Nie udało się odczytać ekwipunku z tego screena');
  assert.match(world.prompt().content, /Nie udało mi się odczytać/);
  assert.equal(control.start(device, session).state, 'done', 'a repeated request does not sort again');
  await assert.rejects(control.upload(device, session, '3', image), /już wysłana/);
  assert.throws(() => control.status({ guild_id: '999', user_id: '300' }, session), UserInputError);
  assert.deepEqual(world.errors, []);
});

test('an interrupted clan check can be started again', async t => {
  const world = setup(t);
  let now = 1.8e12;
  const control = new ClanControl(world.store, 'token', { request: world.request, applicationId: app, clock: () => now, reader: {}, logger: { error() {} } });
  const device = { guild_id: guild, user_id: '300' };
  world.store.control.db.prepare('INSERT INTO control_channels VALUES(?,?)').run(guild, channel);
  world.store.control.saveRun({ session: 's', guildId: guild, authorId: '300', state: 'running', result: { channelId: channel }, now });
  assert.equal(control.status(device, 's').state, 'running');
  now += 31000;
  assert.equal(control.status(device, 's').state, 'failed');
  assert.equal(control.start(device, 's').state, 'running');
  for (let wait = 0; control.status(device, 's').state === 'running' && wait < 200; wait++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(control.status(device, 's').state, 'done');
});
