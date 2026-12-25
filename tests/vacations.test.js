import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { CommandService } from '../src/discord/CommandService.js';
import { VacationRoles } from '../src/discord/VacationRoles.js';
import { VacationAnnouncements } from '../src/discord/VacationAnnouncements.js';
import { VacationCommands } from '../src/discord/VacationCommands.js';
import { seasonalVacationBanners, themedVacationBanner, vacationSeason } from '../src/discord/VacationBanners.js';
import { WarCalendar } from '../src/domain/WarCalendar.js';
import { Database } from '../src/storage/Database.js';
import { InteractionServer } from '../src/http/InteractionServer.js';

const now = new Date('2026-12-10T12:00:00Z');
const id = '100000000000000001';
const nextId = '100000000000000002';

test('vacation panel, private calendar, public reason, and cancellation check the caller and dates', async t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const commands = new CommandService(db, null, null);
  const call = (type, user, permissions, data, interactionId = id) => commands.handle({
    id: interactionId, guild_id: '100', guild: { id: '100', owner_id: '10' },
    channel_id: '500', type, data, member: { user: { id: user }, permissions },
    ...([3, 5].includes(type) ? { message: { id: '100000000000000050' } } : {}),
  }, now);
  const publish = { name: 'vacation', options: [{ name: 'panel' }] };
  assert.equal((await call(2, '10', '0', publish)).data.flags, 64);
  assert.match((await call(2, '11', '8', publish)).data.content, /tylko właściciel serwera/);
  const settings = await call(3, '10', '8', { custom_id: 'setup:10:save-vacation-role', values: ['200'],
    resolved: { roles: { 200: { id: '200', permissions: '0' } } } });
  assert.match(settings.data.content, /Zapisano rolę urlopową/);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const server = new InteractionServer(publicHex, { handle: interaction => commands.handle(interaction, now) }, '123');
  await server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  const body = JSON.stringify({ type: 2, id: '456', guild_id: '100', guild: { id: '100', owner_id: '10' },
    application_id: '123', token: 'test-token',
    member: { user: { id: '10' }, permissions: '8' }, data: publish });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString('hex');
  const response = await fetch(`http://127.0.0.1:${server.server.address().port}/interactions`, {
    method: 'POST', headers: { 'x-signature-timestamp': timestamp, 'x-signature-ed25519': signature }, body,
  });
  assert.equal(response.status, 200);
  const panel = await response.json();
  assert.equal(panel.type, 4);
  assert.equal(panel.data.flags, undefined);
  assert.match(panel.data.embeds[0].image.url, /\/vacation-panel\.png$/);
  const opened = await call(3, '20', '0', { custom_id: panel.data.components[0].components[0].custom_id });
  assert.equal(opened.data.flags, 64);
  const control = (view, action) => view.data.components.flatMap(row => row.components)
    .find(component => component.custom_id?.split(':')[2] === action);
  const chooseDecember = async (view, user = '20', permissions = '0') => {
    assert.ok(control(view, 'year-select').options.every(option => !option.default));
    assert.equal(control(view, 'month-select').disabled, true);
    assert.equal(control(view, 'enter-day').disabled, true);
    const year = await call(3, user, permissions, { custom_id: control(view, 'year-select').custom_id, values: ['2026'] });
    const month = control(year, 'month-select');
    assert.ok(month.options.every(option => !option.default));
    assert.equal(control(year, 'enter-day').disabled, true);
    assert.match((await call(3, user, permissions, { custom_id: month.custom_id, values: ['2026-11'] })).data.content, /bieżący lub późniejszy/);
    return call(3, user, permissions, { custom_id: month.custom_id, values: ['2026-12'] });
  };
  const field = (custom_id, value) => ({ component: { custom_id, value } });
  const enterDay = view => call(3, '20', '0', { custom_id: control(view, 'enter-day').custom_id });
  const submitDay = (form, day) => call(5, '20', '0', { custom_id: form.data.custom_id, components: [field('day', day)] });
  const start = control(opened, 'enter-day').custom_id;
  assert.match((await call(3, '30', '0', { custom_id: start })).data.content, /innej osoby/);
  const startForm = await enterDay(await chooseDecember(opened));
  const endResult = await submitDay(startForm, '23');
  assert.deepEqual(endResult.response, { type: 6 });
  const end = { data: await endResult.complete() };
  assert.match(end.data.embeds[0].title, /Krok 2 z 3.*Wybierz datę końcową/);
  assert.notEqual(opened.data.embeds[0].color, end.data.embeds[0].color);
  assert.doesNotMatch(JSON.stringify(end.data.embeds), /Wybrany miesiąc/);
  for (const step of [opened, end]) {
    const buttons = step.data.components.flatMap(row => row.components).filter(component => component.type === 2);
    assert.deepEqual(buttons.map(button => button.label), [
      step === opened ? 'Wpisz dzień rozpoczęcia' : 'Wpisz dzień końcowy', 'Anuluj',
    ]);
  }
  const dismissed = await call(3, '20', '0', { custom_id: control(end, 'dismiss-calendar').custom_id });
  assert.equal(dismissed.type, 7);
  assert.deepEqual(dismissed.data.embeds, []);
  assert.deepEqual(dismissed.data.components, []);
  assert.equal(db.vacations.list('100', '2026-12-10', 0).length, 0);
  const form = await enterDay(await chooseDecember(end));
  assert.equal(form.type, 9);
  assert.match(form.data.components[0].description, /od 23 do 31/);
  const reasonView = { data: await (await submitDay(form, '31')).complete() };
  const reasonMenu = control(reasonView, 'reason');
  assert.equal(reasonMenu.options.length, 12);
  assert.ok(['Szpital', 'Impreza', 'Wyjazd na narty/góry'].every(label => reasonMenu.options.some(option => option.label === label)));
  const other = await call(3, '20', '0', { custom_id: reasonMenu.custom_id, values: ['other'] });
  assert.equal(other.type, 9);
  const submission = { custom_id: other.data.custom_id, components: [field('reason', 'Wyjazd @everyone')] };
  const submitted = await call(5, '20', '0', submission);
  assert.deepEqual(submitted.response, { type: 6 });
  assert.deepEqual(db.vacations.announcementIds('2026-12-10', Date.now()), [id]);
  assert.match((await call(5, '20', '0', submission)).data.content, /już zapisane/);
  assert.match((await call(5, '20', '0', submission, nextId)).data.content, /już urlop/);
  const listCommand = { name: 'vacation', options: [{ name: 'list' }] };
  assert.match((await call(2, '20', '0', listCommand)).data.content, /tylko dla administratora/);
  assert.deepEqual((await call(2, '10', '8', listCommand)).response, { type: 5, data: { flags: 64 } });
  const listing = await new VacationCommands(db.vacations, async () => Response.json({ nick: 'Gracz Ola' }))
    .namedList('10', '100', '2026-12-10', 0, '', 'test-token');
  assert.match(listing.content, /Gracz Ola.*Wyjazd/);
  const menu = listing.components[0].components[0];
  assert.equal(menu.options[0].label, 'Gracz Ola · 2026-12-23 → 2026-12-31');
  const cancel = menu.custom_id;
  assert.match((await call(3, '10', '0', { custom_id: cancel, values: [id] })).data.content, /tylko dla administratora/);
  assert.deepEqual((await call(3, '10', '8', { custom_id: cancel, values: [id] })).response, { type: 6 });
  await call(5, '20', '0', submission, nextId);
  const cancelled = await call(3, '20', '0', { custom_id: 'vacation:20:confirm' });
  assert.match(cancelled.data.content, /\*\*1\*\*/);
  assert.equal(db.vacations.list('100', '2026-12-10', 0).length, 0);

  const futureYear = await call(3, '20', '0', { custom_id: control(opened, 'year-select').custom_id, values: ['2028'] });
  const february = await call(3, '20', '0', { custom_id: control(futureYear, 'month-select').custom_id, values: ['2028-02'] });
  const februaryDay = await enterDay(february);
  assert.match(februaryDay.data.components[0].description, /od 1 do 29/);
  assert.match((await submitDay(februaryDay, '30')).data.content, /prawidłowy dzień/);
  const leapDay = { data: await (await submitDay(februaryDay, '29')).complete() };
  assert.match(leapDay.data.embeds[0].description, /2028-02-29/);
  const endYear = await call(3, '20', '0', { custom_id: control(leapDay, 'year-select').custom_id, values: ['2029'] });
  const endMonth = await call(3, '20', '0', { custom_id: control(endYear, 'month-select').custom_id, values: ['2029-01'] });
  const futureForm = await enterDay(endMonth);
  assert.equal(futureForm.data.custom_id, 'vacation:20:enter-day:2028-02-29:2029-01');

  const player = '100000000000000030';
  const addCommand = { name: 'vacation', options: [{ name: 'add', options: [{ name: 'player', value: player }] }],
    resolved: { users: { [player]: { id: player } }, members: { [player]: { roles: [] } } } };
  assert.match((await call(2, '20', '0', addCommand)).data.content, /tylko dla administratora/);
  const adminStart = await call(2, '10', '8', addCommand);
  assert.equal(adminStart.data.flags, 64);
  assert.match(adminStart.data.embeds[0].description, new RegExp(`Zgłoszenie za <@${player}>`));
  const adminButton = control(adminStart, 'enter-day').custom_id;
  assert.match((await call(3, '10', '0', { custom_id: adminButton })).data.content, /tylko dla administratora/);
  const adminDate = await chooseDecember(adminStart, '10', '8');
  const adminStartForm = await call(3, '10', '8', { custom_id: control(adminDate, 'enter-day').custom_id });
  const adminEnd = await call(5, '10', '8', { custom_id: adminStartForm.data.custom_id, components: [field('day', '26')] });
  const adminEndDate = await chooseDecember({ data: await adminEnd.complete() }, '10', '8');
  const adminEndForm = await call(3, '10', '8', { custom_id: control(adminEndDate, 'enter-day').custom_id });
  const adminReason = await call(5, '10', '8', { custom_id: adminEndForm.data.custom_id, components: [field('day', '29')] });
  const adminMenu = control({ data: await adminReason.complete() }, 'reason');
  const scheduledId = '100000000000000004';
  const scheduled = await call(3, '10', '8', { custom_id: adminMenu.custom_id, values: ['ski'] }, scheduledId);
  assert.deepEqual(scheduled.response, { type: 6 });
  const [vacation] = db.vacations.list('100', '2026-12-10', 0, player);
  assert.equal(vacation.ends_on, '2026-12-29');
  assert.equal(vacation.reason, 'Wyjazd na narty/góry');
  assert.equal(db.vacations.reserveBanner('100', scheduledId, 'winter', ['random.jpg']), 'reason-ski.jpg');
});

test('vacation announcements remove the message and retry archiving the thread after the last day', async t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const store = db.vacations;
  store.setRole('100', '200');
  store.add({ id, guildId: '100', userId: '20', channelId: '500',
    start: '2026-12-11', end: '2026-12-12', reason: 'Travel' });
  const messageId = '100000000000000055';
  const requests = [];
  let threadRequests = 0;
  let archiveRequests = 0;
  let deleted = false;
  const request = async (url, options) => {
    const path = new URL(url).pathname.replace('/api/v10', '');
    requests.push([options.method, path]);
    if (path === '/channels/500/messages') {
      assert.deepEqual(JSON.parse(options.body), {
        content: '**🏖️ Zgłoszono urlop**\n**Gracz:** Gracz\\_A\nOd **2026-12-11** do **2026-12-12** włącznie\nPowód: Travel',
        allowed_mentions: { parse: [] }, nonce: id, enforce_nonce: true,
      });
      return Response.json({ id: messageId });
    }
    if (path === '/guilds/100/members/20') return Response.json({ nick: 'Gracz_A' });
    if (path.endsWith('/threads')) {
      assert.equal(JSON.parse(options.body).name, 'Gracz_A · Urlop');
      return ++threadRequests === 1 ? Response.json({}, { status: 503 }) : Response.json({ code: 160004 }, { status: 400 });
    }
    if (path === `/channels/${messageId}/messages`) {
      assert.equal(options.method, 'POST');
      const payload = JSON.parse(options.body.get('payload_json'));
      assert.equal(payload.content, '**Gracz\\_A**, porozmawiajmy o Twoim urlopie.');
      assert.equal(payload.embeds, undefined);
      assert.ok(seasonalVacationBanners.winter.includes(payload.attachments[0].filename));
      assert.equal(payload.nonce, 't' + id);
      assert.equal(options.body.get('files[0]').type, 'image/jpeg');
      return Response.json({ id: '100000000000000056' });
    }
    if (path === `/channels/${messageId}`) {
      if (options.method === 'GET') return Response.json({ thread_metadata: { archived: archiveRequests > 0, locked: false } });
      assert.equal(options.method, 'PATCH');
      assert.equal(deleted, true);
      assert.deepEqual(JSON.parse(options.body), { archived: archiveRequests !== 1, locked: true });
      return Response.json({}, { status: ++archiveRequests === 1 ? 503 : 200 });
    }
    assert.equal(options.method, 'DELETE');
    const status = deleted ? 404 : 204;
    deleted = true;
    return new Response(null, { status });
  };
  const logger = { error() {} };
  await new VacationAnnouncements(store, 'token', request, logger).process(id, now);
  assert.equal(requests.length, 3);
  assert.deepEqual(store.announcementIds('2026-12-10', Date.now()), []);
  db.db.prepare('UPDATE vacation_announcements SET next_attempt = 0').run();
  const afterRestart = new VacationAnnouncements(store, 'token', request, logger);
  await afterRestart.run(now);
  assert.equal(requests.length, 6);
  assert.equal(requests[4][1], `/channels/500/messages/${messageId}/threads`);
  await afterRestart.run(new Date('2026-12-12T22:59:59Z'));
  assert.equal(requests.length, 6);
  await afterRestart.run(new Date('2026-12-12T23:00:00Z'));
  assert.deepEqual(requests[6], ['DELETE', `/channels/500/messages/${messageId}`]);
  assert.deepEqual(requests.slice(7), [['GET', `/channels/${messageId}`], ['PATCH', `/channels/${messageId}`]]);
  db.db.prepare('UPDATE vacation_announcements SET next_attempt = 0').run();
  await afterRestart.run(new Date('2026-12-13T10:00:00Z'));
  assert.equal(archiveRequests, 3);
  await afterRestart.run(new Date('2026-12-13T10:00:00Z'));
  assert.equal(requests.length, 13);
});

test('custom vacation artwork is shuffled without replacement and a retry reuses its assignment', t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const store = db.vacations;
  const banners = Array.from({ length: 10 }, (_, index) => `banner-${index}.jpg`);
  const firstDeck = Array.from({ length: 10 }, (_, index) => store.reserveBanner('100', `job-${index}`, 'summer', banners));
  assert.deepEqual([...firstDeck].sort(), banners);
  assert.equal(store.reserveBanner('100', 'job-4', 'summer', banners), firstDeck[4]);
  const nextDeck = Array.from({ length: 10 }, (_, index) => store.reserveBanner('100', `future-${index}`, 'summer', banners));
  assert.deepEqual([...nextDeck].sort(), banners);
  assert.notEqual(firstDeck.at(-1), nextDeck[0]);
  const dates = ['2026-12-01', '2027-02-28', '2027-03-01', '2027-06-01', '2027-09-01'];
  assert.deepEqual(dates.map(vacationSeason), ['winter', 'winter', 'spring', 'summer', 'autumn']);
  for (const reason of ['holidays', 'family']) {
    assert.deepEqual(dates.filter((_, index) => index !== 1).map(date => themedVacationBanner(reason, date)),
      [`reason-${reason}-winter.jpg`, `reason-${reason}-spring.jpg`, `reason-${reason}.jpg`, `reason-${reason}-autumn.jpg`]);
  }
  assert.equal(themedVacationBanner('ski', '2027-06-01'), 'reason-ski.jpg');
  const winter = store.reserveBanner('100', 'winter-1', 'winter', seasonalVacationBanners.winter);
  const spring = store.reserveBanner('100', 'spring-1', 'spring', seasonalVacationBanners.spring);
  assert.ok(seasonalVacationBanners.winter.includes(winter));
  assert.ok(seasonalVacationBanners.spring.includes(spring));
  assert.equal(store.reserveBanner('100', 'winter-1', 'winter', seasonalVacationBanners.winter), winter);
});

test('role synchronization honors Warsaw midnight, inclusive end, replacement and cancellation', async t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const store = db.vacations;
  store.setRole('100', '200');
  store.add({ id, guildId: '100', userId: '20', start: '2026-12-11', end: '2026-12-12', reason: 'Travel' });
  store.add({ id: nextId, guildId: '100', userId: '21', start: '2026-12-11', end: '2026-12-11', reason: 'Travel' });
  const calls = [];
  const sync = new VacationRoles(store, 'token', async (url, options) => {
    if (!options.method) return Response.json({});
    calls.push([options.method, new URL(url).pathname.split('/').slice(-3).join('/')]);
    return new Response(null, { status: 204 });
  });
  await sync.run(new Date('2026-12-10T22:59:59Z'));
  assert.deepEqual(calls, []);
  await sync.run(new Date('2026-12-10T23:00:00Z'));
  assert.deepEqual(calls.splice(0).sort(), [['PUT', '20/roles/200'], ['PUT', '21/roles/200']]);
  assert.equal(store.cancelPlanned('100', '20', '2026-12-11'), 0);
  const future = '100000000000000003';
  store.add({ id: future, guildId: '100', userId: '21', start: '2026-12-13', end: '2026-12-13', reason: 'Travel' });
  const commands = new CommandService(db, null, null);
  const pick = (user, requestedId) => commands.handle({ guild_id: '100', member: { user: { id: user } }, type: 3,
    data: { custom_id: `vacation:${user}:own-cancel:0`, values: [requestedId] } }, new Date('2026-12-11T12:00:00Z'));
  const personal = await commands.handle({ guild_id: '100', member: { user: { id: '21' } }, type: 3,
    data: { custom_id: 'vacation:cancel' } }, new Date('2026-12-11T12:00:00Z'));
  assert.deepEqual(personal.data.components[0].components[0].options.map(option => option.value), [nextId, future]);
  assert.match((await pick('20', nextId)).data.content, /nie jest już dostępny/);
  assert.deepEqual((await pick('21', nextId)).response, { type: 6 });
  assert.deepEqual(store.list('100', '2026-12-11', 0, '21').map(vacation => vacation.id), [future]);
  store.setRole('100', '300');
  await sync.run(new Date('2026-12-11T12:00:00Z'));
  assert.deepEqual(calls.splice(0).sort(), [['DELETE', '20/roles/200'], ['DELETE', '21/roles/200'], ['PUT', '20/roles/300']]);
  await sync.run(new Date('2026-12-12T22:59:59Z'));
  assert.deepEqual(calls, []);
  await sync.run(new Date('2026-12-12T23:00:00Z'));
  assert.deepEqual(calls, [['DELETE', '20/roles/300'], ['PUT', '21/roles/300']]);
});

test('role synchronization keeps processing after members leave before a grant or removal', async t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const store = db.vacations;
  store.setRole('100', '200');
  store.track('100', '20', '200');
  store.applied('100', '20', '200');
  store.add({ id, guildId: '100', userId: '21', start: '2026-12-10', end: '2026-12-11', reason: 'Travel' });
  store.add({ id: nextId, guildId: '100', userId: '22', start: '2026-12-10', end: '2026-12-11', reason: 'Travel' });
  const calls = [];
  const logger = { error: (...args) => assert.fail(args.join(' ')) };
  const sync = new VacationRoles(store, 'token', async (url, options) => {
    const user = new URL(url).pathname.split('/').at(-3);
    calls.push([options.method, user]);
    return user === '22' ? new Response(null, { status: 204 }) : Response.json({ code: 10007 }, { status: 404 });
  }, logger);
  assert.equal(await sync.run(now), false);
  assert.deepEqual(calls, [['DELETE', '20'], ['PUT', '21'], ['PUT', '22']]);
  await sync.run(now);
  assert.equal(calls.length, 3);
  assert.deepEqual(store.roleChanges('2026-12-10', Date.now() + 301000).map(({ user_id, grant }) => [user_id, grant]),
    [['21', 1]]);
});

test('only expired vacations of confirmed departed members are purged and their announcements are still cleaned up', async t => {
  const db = new Database(':memory:', new WarCalendar());
  t.after(() => db.close());
  const store = db.vacations;
  const departed = '100000000000000005';
  const present = '100000000000000006';
  const future = '100000000000000007';
  const unavailable = '100000000000000008';
  store.setRole('100', '200');
  for (const [vacationId, userId, date] of [[departed, '20', '2026-12-10'], [present, '21', '2026-12-10'],
    [future, '20', '2026-12-13'], [unavailable, '22', '2026-12-10']]) {
    store.add({ id: vacationId, guildId: '100', userId, channelId: '500', start: date, end: date, reason: 'Travel' });
  }
  const messageId = '100000000000000055';
  store.saveAnnouncementMessage(departed, messageId);
  store.saveAnnouncementThread(departed);
  const queried = [];
  const logger = { error() {} };
  const sync = new VacationRoles(store, 'token', async url => {
    const userId = new URL(url).pathname.split('/').at(-1);
    queried.push(userId);
    if (userId === '20') return Response.json({ code: 10007 }, { status: 404 });
    if (userId === '22') return Response.json({}, { status: 503 });
    return Response.json({});
  }, logger);
  const nextDay = new Date('2026-12-10T23:00:00Z');
  await sync.run(nextDay);
  assert.deepEqual(queried, ['20', '21', '22']);
  const stored = db.db.prepare('SELECT id FROM vacations ORDER BY id').all().map(row => row.id);
  assert.deepEqual(stored, [present, future, unavailable]);
  await sync.run(nextDay);
  assert.equal(queried.length, 3);
  assert.ok(store.announcementIds('2026-12-11', Date.now()).includes(departed));
  const cleanup = [];
  await new VacationAnnouncements(store, 'token', async (url, options) => {
    cleanup.push([options.method, new URL(url).pathname]);
    return options.method === 'GET' ? Response.json({ thread_metadata: { archived: false } })
      : new Response(null, { status: 204 });
  }, logger).process(departed, nextDay);
  assert.deepEqual(cleanup, [['DELETE', `/api/v10/channels/500/messages/${messageId}`],
    ['GET', `/api/v10/channels/${messageId}`], ['PATCH', `/api/v10/channels/${messageId}`]]);
  assert.ok(!store.announcementIds('2026-12-11', Date.now()).includes(departed));
});
