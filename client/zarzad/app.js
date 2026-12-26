import { call, explain, start, toast } from '../shared/discord.js';
import { escapeHtml as esc, plural, when } from '../shared/format.js';
import { initHelp } from '../shared/help.js';
import { help } from './help.js';

const $ = selector => document.querySelector(selector);
const main = $('#main'), box = $('#box');
const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 24);
const screens = [['missing', 'Braki'], ['orders', 'Rozkazy'], ['tech', 'Technologia'], ['players', 'Gracze'], ['season', 'Sezon'], ['settings', 'Ustawienia']];
let data, settings, current = 'missing', orderChannel = '', channels;

/** Runs one action at a time per button and shows a failure as a message. */
async function busy(button, action) {
  if (button) button.disabled = true;
  try { return await action(); }
  catch (error) {
    if (error.code === 'new-week') { data = await call('data').catch(() => data); toast('Zaczął się nowy tydzień. Lista została odświeżona.', true); show(current); }
    else toast(explain(error), true);
    return undefined;
  } finally { if (button?.isConnected) button.disabled = false; }
}

/** Opens the dialog and calls `save` until it succeeds; closing it changes nothing. */
function dialog({ title, body, action, danger = false, ready = () => true, save }) {
  box.innerHTML = `<h2>${esc(title)}</h2>${body}<div class="actions"><button type="button" class="btn" data-close>Anuluj</button><button type="button" class="btn ${danger || action ? 'primary' : ''}" data-ok>${esc(action)}</button></div>`;
  const ok = box.querySelector('[data-ok]');
  const check = () => { ok.disabled = !ready(); };
  box.oninput = check;
  check();
  ok.addEventListener('click', () => busy(ok, async () => { await save(); box.close(); }));
  box.showModal();
}
box.addEventListener('click', event => { if (event.target === box || event.target.closest('[data-close]')) box.close(); });

const optionHtml = (option, type, chosen) => `<label data-name="${esc(option.name.toLocaleLowerCase('pl'))}"><input type="${type}" name="pick" value="${esc(option.id)}" ${chosen.includes(option.id) ? 'checked' : ''}>
  ${option.color === undefined ? '' : `<span class="dot"${option.color ? ` style="--c:#${option.color.toString(16).padStart(6, '0')}"` : ''}></span>`}<span>${esc(option.name)}${option.note ? `<small class="${option.warn ? 'warn' : ''}">${esc(option.note)}</small>` : ''}</span></label>`;

/** A searchable list of channels, roles or members. */
function picker({ title, text, options, many = false, chosen = [], limit = Infinity, action = 'Zapisz', save }) {
  const picked = () => [...box.querySelectorAll('[name=pick]:checked')].map(input => input.value);
  dialog({ title, action, body: `<p class="muted">${esc(text)}</p>${options.length > 8 ? '<input type="search" placeholder="Szukaj" aria-label="Szukaj na liście">' : ''}<div class="pick">${options.map(option => optionHtml(option, many ? 'checkbox' : 'radio', chosen)).join('') || '<p>Brak pozycji.</p>'}</div>`,
    ready: () => (many || picked().length === 1) && picked().length <= limit, save: () => save(many ? picked() : picked()[0]) });
  box.querySelector('[type=search]')?.addEventListener('input', event => {
    const text = event.target.value.trim().toLocaleLowerCase('pl');
    for (const label of box.querySelectorAll('.pick label')) label.hidden = !label.dataset.name.includes(text);
  });
}
const channelOptions = list => list.map(channel => ({ id: channel.id, name: `#${channel.name}`, note: channel.canPost ? channel.group : 'Bot nie może tu pisać', warn: !channel.canPost }));

const views = {
  async missing() {
    const info = await call('missing');
    if (!info.configured) return `<section><h2>Brakujące wpisy</h2><p>Bot nie wie jeszcze, kto jest w klanie. Administrator musi wybrać role w zakładce Ustawienia → Uczestnicy wojny.</p></section>`;
    const list = (title, text, names) => `<section><h2>${title}: ${names.length}</h2><p class="muted">${text}</p>${names.length ? `<ul class="list">${names.map(name => `<li>${esc(name)}</li>`).join('')}</ul>` : '<p>Nikogo tu nie ma. Wszystko gra.</p>'}</section>`;
    return `<div class="facts"><div><b class="num">${info.enrolled} z ${info.total}</b><span class="muted">osób z klanu ma wpis w tym tygodniu</span></div></div>
      ${list('Bez wpisu w tym tygodniu', 'Raporty nie liczą ich punktów.', info.missing)}${list('Bez dzisiejszej aktualizacji', 'Mają wpis, ale sprzed ostatniego resetu dnia gry.', info.stale)}
      ${info.outsiders.length ? list('Wpis spoza klanu', 'Mają wpis, ale nie mają roli uczestnika.', info.outsiders) : ''}`;
  },
  async orders() {
    ({ channels } = await call('channels'));
    const usable = channels.filter(channel => channel.canPost);
    if (!usable.some(channel => channel.id === orderChannel)) orderChannel = '';
    const channel = usable.find(item => item.id === orderChannel);
    const { allowed, target, groups } = data.orders;
    const problem = !allowed ? 'Twoja rola nie może wysyłać rozkazów. Administrator ustawia to w zakładce Ustawienia.' : !target ? 'Administrator musi najpierw wybrać w Ustawieniach, kogo powiadamiać.' : '';
    return `${problem ? `<p class="danger">${problem}</p>` : `<div class="item"><div><b>Wyślij na kanał</b><div class="now ${channel ? '' : 'off'}">${channel ? `#${esc(channel.name)}` : 'Najpierw wybierz kanał'}</div></div><button type="button" class="btn" data-do="orderChannel">Zmień</button></div>`}
      ${groups.map(group => `<section><h2>${esc(group.title)}</h2><div class="orders">${group.entries.map(order => `<button type="button" data-order="${order.key}" ${problem || !channel ? 'disabled' : ''}><b>${order.emoji} ${esc(order.label)}</b><small>${esc(order.description.replaceAll('**', ''))}</small></button>`).join('')}</div></section>`).join('')}`;
  },
  tech: () => `<section><h2>Bonusy klanu</h2><p class="muted">Ustaw to samo, co widać w grze. Zmiana zapisuje się od razu i działa we wszystkich raportach.</p>
    <div class="tech">${data.tech.map(techRow).join('')}</div></section>
    <section class="danger"><h2>Nowy sezon technologii</h2><p class="muted">Ustawia wszystkie bonusy na 0%.</p><button type="button" class="btn" data-do="resetTech">Wyzeruj wszystko</button></section>`,
  players: () => `<section><h2>Gracze w tym tygodniu: ${data.players.length}</h2><p class="muted">Usunięta osoba znika z raportów tego tygodnia. Jej koszty przywołań zostają.</p>
    ${data.players.length ? `<input type="search" id="find" placeholder="Szukaj gracza" aria-label="Szukaj gracza"><div class="players">${data.players.map(player => `<label data-name="${esc(player.name.toLocaleLowerCase('pl'))}"><input type="checkbox" name="player" value="${player.id}"><span>${esc(player.name)}<small>${when(player.updatedAt)}</small></span></label>`).join('')}</div>
    <div class="actions"><button type="button" class="btn primary" data-do="deletePlayers" disabled>Zaznacz graczy</button></div>` : '<p>Nikt jeszcze nie wpisał danych w tym tygodniu.</p>'}</section>`,
  season: () => `<section class="danger"><h2>Reset sezonu</h2><p class="muted">Kasuje zasoby i koszty wszystkich graczy oraz całą technologię. Zrób to tylko wtedy, gdy w grze zaczyna się nowy sezon.</p>
    <p>Gracze z wpisem w tym tygodniu: <b>${data.players.length}</b></p><br><button type="button" class="btn" data-do="season">Zresetuj sezon</button></section>`,
  async settings() { settings = await call('settings'); return settingsHtml(); },
};

const techRow = item => `<div class="item" data-tech="${item.key}"><b>${esc(item.label)}</b><div class="step"><button type="button" class="btn" data-step="-1" aria-label="Zmniejsz: ${esc(item.label)}" ${item.value <= 0 ? 'disabled' : ''}>−</button><b class="num">${item.value}%</b><button type="button" class="btn" data-step="1" aria-label="Zwiększ: ${esc(item.label)}" ${item.value >= item.max ? 'disabled' : ''}>+</button></div></div>`;

// type: channel, roles, role (one), target, champion
const settingGroups = [
  ['Kanały', 'Gdzie bot pisze.', [
    ['reminders', 'channel', 'Przypomnienia', 'Codziennie o 20:00 i po tygodniowym resecie bot przypomina o danych.'],
    ['panel-reports', 'channel', 'Raporty', 'Bot publikuje tu post z grafiką i przyciskiem do raportów.'],
    ['panel-data', 'channel', 'Wpisywanie danych', 'Bot publikuje tu post z grafiką i przyciskiem do formularza.'],
    ['panel-management', 'channel', 'Panel zarządu', 'Bot publikuje tu post z przyciskiem do tego panelu. Wybierz kanał, który widzi tylko zarząd.'],
    ['control', 'channel', 'Kontrola', 'Tu trafiają screeny graczy z aplikacji Botysław Skaner.'],
    ['forge', 'channel', 'Kuźnia', 'Rankingi i wyniki tygodnia z gry Kuźnia Botysława.']]],
  ['Kto co może', 'Administrator zawsze może wszystko.', [
    ['management', 'roles', 'Role zarządu', 'Zmieniają technologię, usuwają graczy i resetują sezon. Nie zmieniają ustawień.'],
    ['participants', 'roles', 'Uczestnicy wojny', 'Osoby, które powinny wpisywać dane. Z tego powstaje lista braków.']]],
  ['Rozkazy', 'Kto wysyła i kto dostaje powiadomienie.', [
    ['ping', 'roles', 'Kto wysyła rozkazy', 'Bez tej roli nawet administrator nie wyśle rozkazu.'],
    ['target', 'target', 'Kogo powiadamia rozkaz', 'Jedna rola, wszyscy albo tylko osoby online.']]],
  ['Wzniesienia', 'Rola, którą gracz ma w czasie wzniesienia. Jego punkty z tych zasobów liczymy osobno.', [
    ['ascension-forge', 'roles', 'Kuźnia', 'Dotyczy młotków.'], ['ascension-pets', 'roles', 'Zwierzaki', 'Dotyczy zwierzaków i jajek do połączenia.'],
    ['ascension-mounts', 'roles', 'Wierzchowce', 'Dotyczy kluczy i wierzchowców.'], ['ascension-skills', 'roles', 'Umiejętności', 'Dotyczy biletów.']]],
  ['Pozostałe', '', [
    ['vacation', 'role', 'Rola urlopowa', 'Bot nadaje ją na czas urlopu i sam zdejmuje.'],
    ['champion', 'champion', 'Mistrz Kuźni', 'Ręczny wybór działa do poniedziałku, potem wraca ranking.']]],
];
const settingOf = key => settingGroups.flatMap(([, , list]) => list).find(([item]) => item === key);
const roleName = id => settings.roles.find(role => role.id === id)?.name ?? 'usunięta rola';

function currentText(key, type) {
  const value = settings.values[key];
  if (type === 'channel') { const channel = settings.channels.find(item => item.id === value); return !value ? ['Wyłączone', true] : channel ? [`#${channel.name}${channel.canPost ? '' : ' (bot nie może tu pisać)'}`, !channel.canPost] : ['Kanał usunięty', true]; }
  if (type === 'roles') return value.length ? [value.map(roleName).join(', ')] : key.startsWith('ascension') ? ['Rozpoznaję po nazwie roli'] : [key === 'management' ? 'Tylko administratorzy' : 'Nie wybrano', key !== 'management'];
  if (type === 'role') return value ? [roleName(value)] : ['Wyłączone', true];
  if (type === 'target') return !value ? ['Nie wybrano', true] : [value.kind === 'role' ? roleName(value.roleId) : value.kind === 'here' ? 'Osoby online (@here)' : 'Wszyscy (@everyone)'];
  return [value.mode === 'auto' ? 'Z rankingu' : value.mode === 'none' ? 'Bez mistrza' : settings.members.find(member => member.id === value.userId)?.name ?? 'Osoba spoza serwera'];
}

function settingsHtml() {
  const { next, last } = settings.reminders;
  return settingGroups.map(([title, text, list]) => `<section><h2>${title}</h2>${text ? `<p class="muted">${text}</p>` : ''}${list.map(([key, type, label, about]) => {
    const [now, off] = currentText(key, type);
    const extra = key === 'reminders' && next ? `<small>Następne: ${when(next)}${last ? `. Ostatnie: ${when(last)}` : ''}.</small>` : '';
    return `<div class="item"><div><b>${label}</b><small>${about}</small><div class="now ${off ? 'off' : ''}">Teraz: ${esc(now)}</div>${extra}</div><button type="button" class="btn" data-setting="${key}" aria-label="Zmień: ${label}">Zmień</button></div>`;
  }).join('')}</section>`).join('');
}

function editSetting(key) {
  const [, type, title, text] = settingOf(key);
  const value = settings.values[key];
  const save = async next => {
    const { notice, ...fresh } = await call('settings', { item: key, value: next, requestId: newId() });
    settings = fresh;
    data = await call('data');
    main.innerHTML = settingsHtml();
    toast(notice);
  };
  const roles = settings.roles.map(role => ({ id: role.id, name: role.name, color: role.color }));
  if (type === 'channel') return picker({ title, text: `${text}${key.startsWith('panel-') ? ' Post pojawi się od razu po zapisaniu, a stary zniknie. Gdy ktoś napisze pod nim, bot w około minutę przeniesie go znowu na sam dół, bez powiadomień.' : ''}`, action: key.startsWith('panel-') ? 'Zapisz i opublikuj' : 'Zapisz',
    options: [{ id: 'off', name: 'Wyłączone' }, ...channelOptions(settings.channels)], chosen: [value ?? 'off'], save: id => save(id === 'off' ? null : id) });
  if (type === 'roles') { const limit = key.startsWith('ascension') ? 5 : 10; return picker({ title, text: `${text} Możesz zaznaczyć najwyżej ${limit}.`, many: true, limit, options: roles, chosen: value, save }); }
  if (type === 'role') return picker({ title, text, options: [{ id: 'off', name: 'Wyłączone' }, ...roles.filter(role => settings.roles.find(item => item.id === role.id).plain)], chosen: [value ?? 'off'], save: id => save(id === 'off' ? null : id) });
  if (type === 'target') return picker({ title, text, options: [{ id: 'everyone', name: 'Wszyscy (@everyone)' }, { id: 'here', name: 'Osoby online (@here)' }, ...roles], chosen: value ? [value.kind === 'role' ? value.roleId : value.kind] : [],
    save: id => save(['everyone', 'here'].includes(id) ? { kind: id } : { kind: 'role', roleId: id }) });
  return picker({ title, text, options: [{ id: 'auto', name: 'Z rankingu' }, { id: 'none', name: 'Bez mistrza' }, ...settings.members], chosen: [value.mode === 'user' ? value.userId : value.mode],
    save: id => save(['auto', 'none'].includes(id) ? { mode: id } : { mode: 'user', userId: id }) });
}

const actions = {
  orderChannel: () => picker({ title: 'Kanał rozkazów', text: 'Tu pojawi się rozkaz.', action: 'Wybierz', options: channelOptions(channels.filter(channel => channel.canPost)), chosen: [orderChannel], save: async id => { orderChannel = id; await show('orders'); } }),
  resetTech: () => dialog({ title: 'Wyzerować technologię?', body: '<p>Wszystkie bonusy będą miały 0%. Trzeba je będzie wpisać od nowa.</p>', action: 'Wyzeruj', danger: true,
    save: async () => { await call('tech/reset', { confirmed: true }); data = await call('data'); show('tech'); toast('Technologia wyzerowana.'); } }),
  deletePlayers: () => {
    const ids = [...main.querySelectorAll('[name=player]:checked')].map(input => input.value);
    const names = data.players.filter(player => ids.includes(player.id)).map(player => player.name);
    dialog({ title: `Usunąć z tego tygodnia: ${names.length}?`, body: `<p>${esc(names.join(', '))}</p><p class="muted">Wpisanych zasobów nie da się przywrócić.</p>`, action: 'Usuń', danger: true,
      save: async () => { const { count } = await call('players', { week: data.week, ids }); data = await call('data'); show('players'); toast(`Usunięto: ${plural(count, 'gracz', 'graczy', 'graczy')}.`); } });
  },
  season: () => {
    const requestId = newId();
    dialog({ title: 'Zresetować sezon?', body: '<p>Znikną zasoby i koszty wszystkich graczy oraz cała technologia. Z tego ekranu nie da się tego cofnąć.</p><p>Aby potwierdzić, wpisz <b>BYEBYESEASON</b></p><input type="text" id="word" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Hasło potwierdzające"><br><br>', action: 'Zresetuj sezon', danger: true,
      ready: () => $('#word').value.trim().toUpperCase() === 'BYEBYESEASON',
      save: async () => { await call('season', { confirmation: $('#word').value, requestId }); data = await call('data'); show('season'); toast('Sezon zresetowany.'); } });
  },
};

function order(key) {
  const item = data.orders.groups.flatMap(group => group.entries).find(entry => entry.key === key);
  const channel = channels.find(entry => entry.id === orderChannel), { target } = data.orders;
  const requestId = newId();
  dialog({ title: 'Wysłać rozkaz?', body: `<div class="quote"><b>${item.emoji} ${esc(item.label)}</b><br>${esc(item.description.replaceAll('**', ''))}</div><p>Kanał: <b>#${esc(channel.name)}</b><br>Powiadomienie dostanie: <b>${target.kind === 'everyone' ? 'każdy na kanale' : target.kind === 'here' ? 'każdy online na kanale' : 'wybrana rola'}</b></p>`, action: 'Wyślij',
    save: async () => { await call('order', { order: key, channelId: orderChannel, requestId }); toast('Rozkaz wysłany.'); } });
}

async function step(button) {
  const row = button.closest('[data-tech]'), item = data.tech.find(entry => entry.key === row.dataset.tech);
  row.inert = true;
  await busy(null, async () => { item.value = (await call('tech', { key: item.key, value: item.value + item.step * Number(button.dataset.step) })).value; });
  const side = button.dataset.step;
  row.outerHTML = techRow(item);
  main.querySelector(`[data-tech="${item.key}"] [data-step="${side}"]`)?.focus();
}

async function show(key) {
  current = key;
  for (const tab of document.querySelectorAll('nav button')) tab.setAttribute('aria-selected', String(tab.dataset.tab === key));
  main.innerHTML = '<p class="muted">Wczytuję…</p>';
  try { const html = await views[key](); if (current === key) main.innerHTML = html; }
  catch (error) { if (current === key) { main.innerHTML = '<p class="danger"></p><button type="button" class="btn" data-retry>Spróbuj ponownie</button>'; main.firstChild.textContent = explain(error); } }
}

main.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.do) actions[button.dataset.do]();
  else if (button.dataset.order) order(button.dataset.order);
  else if (button.dataset.step) step(button);
  else if (button.dataset.setting) editSetting(button.dataset.setting);
  else if ('retry' in button.dataset) show(current);
});
main.addEventListener('input', event => {
  if (event.target.id === 'find') {
    const text = event.target.value.trim().toLocaleLowerCase('pl');
    for (const label of main.querySelectorAll('.players label')) label.hidden = !label.dataset.name.includes(text);
  }
  if (event.target.name === 'player') {
    const count = main.querySelectorAll('[name=player]:checked').length, button = main.querySelector('[data-do=deletePlayers]');
    button.disabled = !count;
    button.textContent = count ? `Usuń z tygodnia (${count})` : 'Zaznacz graczy';
  }
});

initHelp(() => help[current]);
start(async () => {
  data = await call('data');
  $('nav').innerHTML = screens.filter(([key]) => key !== 'settings' || data.admin).map(([key, label]) => `<button type="button" role="tab" data-tab="${key}">${label}</button>`).join('');
  $('nav').addEventListener('click', event => { if (event.target.dataset.tab) show(event.target.dataset.tab); });
  await show('missing');
});
