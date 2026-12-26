import { NumberParser } from '../../src/domain/NumberParser.js';
import { ScoringService } from '../../src/domain/ScoringService.js';
import { ResourceImport } from '../../src/discord/ResourceImport.js';
import { call, explain, start, toast } from '../shared/discord.js';
import { dayNames, escapeHtml, fmt, plural, when } from '../shared/format.js';
import { initHelp } from '../shared/help.js';
import { icon } from '../shared/icons.js';
import { help } from './help.js';

const $ = selector => document.querySelector(selector);
const scoring = new ScoringService();
const groups = [
  ['Na wojnę', 'Z tego liczymy punkty.', [
    ['skill_tickets', 'Bilety umiejętności'], ['mount_keys', 'Klucze wierzchowców'], ['mounts', 'Wierzchowce', 'bez 1 bazowego'],
    ['hammers', 'Młotki'], ['pets', 'Zwierzaki lub jajka', 'bez 3 bazowych']]],
  ['Koszty przywołań', 'Zostają zapisane na kolejne tygodnie.', [['skill_cost_x5', 'Koszt 5 umiejętności'], ['mount_cost', 'Koszt 1 wierzchowca']]],
  ['Dodatkowe', 'Nie wpływają na punkty wojny. Zielone fiolki i diamenty liczą się w wyścigu klanu.', [
    ['green_vials', 'Zielone fiolki'], ['gems', 'Diamenty'], ['red_vials', 'Czerwone fiolki'], ['shells', 'Skorupki'], ['coins', 'Monety']]],
];
const keys = groups.flatMap(([, , list]) => list.map(([key]) => key));
const isCost = key => key.includes('cost');
let data;
let saved;
let saving = false;
let asking = false;
/** Counts the fills, so an answer asked for before a save cannot bring old numbers back. */
let revision = 0;
/** The text every field got from the bot: a different one means that the player has typed. */
const shown = {};
/** Fields the player is changing while a newer number has been saved elsewhere, usually by the scanner. */
const newer = new Set();

const rowHtml = ([key, label, small]) => `<div class="row" data-key="${key}">
  <label for="${key}">${icon(key)}<span>${label}${small ? `<small>${small}</small>` : ''}</span></label>
  ${isCost(key) ? '<span></span>' : `<button type="button" class="btn zero" tabindex="-1" data-zero="${key}" aria-label="Wyzeruj: ${label}">0</button>`}
  <span class="field"><input id="${key}" inputmode="decimal" autocomplete="off" maxlength="128" aria-describedby="${key}-note" placeholder=" " enterkeyhint="next">
  <button type="button" class="clear" tabindex="-1" data-clear="${key}" aria-label="Wyczyść: ${label}">✕</button></span>
  <div class="note" id="${key}-note" aria-live="polite"></div>
  <div class="newer" hidden><span></span> <button type="button" class="btn" tabindex="-1" data-take="${key}">Weź tę liczbę</button></div></div>`;
$('#fields').innerHTML = groups.map(([title, text, list]) => `<fieldset><legend>${title}</legend><p class="muted">${text}</p>${list.map(rowHtml).join('')}</fieldset>`).join('');

const operators = [['+', '+', 'Dodaj'], ['-', '−', 'Odejmij'], ['*', '×', 'Pomnóż'], ['/', '÷', 'Podziel']];
const bar = Object.assign(document.createElement('div'), { className: 'keys' });
bar.innerHTML = operators.map(([key, sign, label]) => `<button type="button" class="btn" tabindex="-1" data-op="${key}" aria-label="${label}">${sign}</button>`).join('')
  + '<button type="button" class="btn next" tabindex="-1" data-next></button>';

/** What the page would save now, with the note under every field. */
function read() {
  const values = {}, changes = {}, check = [], conflicts = [];
  let bad = 0;
  for (const key of keys) {
    const row = $(`[data-key=${key}]`), text = $(`#${key}`).value.trim();
    let error = '';
    try { values[key] = text === '' ? saved[key] : NumberParser.integer(text, { positive: isCost(key), implicitThousands: !isCost(key) }); }
    catch (reason) { error = reason.message; values[key] = saved[key]; bad++; }
    const changed = values[key] !== saved[key];
    if (changed) changes[key] = values[key];
    // Zero and missing values are only pointed out: both can be true, so they never block saving.
    const usual = isCost(key) && saved[key] === null ? { skill_cost_x5: 200, mount_cost: 50 }[key] : 0;
    const missing = text === '' && !usual, zero = !error && !missing && values[key] === 0;
    if (missing || zero) check.push(key);
    for (const [name, on] of Object.entries({ bad: !!error, changed, missing, zeroed: zero })) row.classList.toggle(name, on);
    const change = changed ? `= ${fmt(values[key])}${saved[key] === null ? '' : `, było ${fmt(saved[key])}`}` : '';
    row.querySelector('.note').textContent = error || (text === '' && usual ? `Puste, więc liczymy zwykły koszt: ${usual}` : missing ? (saved[key] === null ? 'Nie wpisane' : `Nie wpisane: zostaje ${fmt(saved[key])}`)
      : zero ? `${change ? `${change}. ` : ''}Masz 0, na pewno?` : change);
    const conflict = newer.has(key) && (changed || !!error), box = row.querySelector('.newer');
    if (conflict) conflicts.push(key);
    if (conflict === box.hidden) box.hidden = !conflict;
    if (conflict) box.querySelector('span').textContent = `W międzyczasie zapisano: ${fmt(saved[key])}`;
  }
  return { values, changes, bad, check, conflicts };
}

const points = values => {
  const player = { ...values };
  for (const key of ['skill_tickets', 'mount_keys', 'mounts', 'hammers', 'pets']) player[key] ??= 0;
  return scoring.player(player, data.tech).slice(0, 5).map(day => day.total);
};

function update() {
  const { values, changes, bad, check } = read();
  const count = Object.keys(changes).length;
  let now, before = points(saved), tooBig = false;
  try { now = points(values); } catch { now = before; tooBig = true; }
  const max = Math.max(...now, 1);
  $('#days').innerHTML = dayNames.map((name, index) => {
    const diff = now[index] - before[index], today = index + 1 === data.today;
    return `<div class="day num ${today ? 'today' : ''}"><div><span>${name}${today ? ' (dziś)' : ''}</span><span>${fmt(now[index])}${diff ? ` <small>${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}</small>` : ''}</span></div><i style="width:${now[index] / max * 100}%"></i></div>`;
  }).join('');
  const best = now.indexOf(Math.max(...now));
  const scored = data.today >= 1 && data.today <= 5;
  $('#when').textContent = scored ? 'Dziś możesz zdobyć' : `Najlepszy dzień: ${dayNames[best]}`;
  $('#now').textContent = `${fmt(now[scored ? data.today - 1 : best])} pkt`;
  $('#check').hidden = !check.length;
  $('#check').dataset.first = check[0] ?? '';
  $('#check').textContent = `Sprawdź ${plural(check.length, 'pole', 'pola', 'pól')}: zero albo nie wpisane`;
  $('#save').disabled = saving || !count || bad > 0 || tooBig;
  $('#save').textContent = saving ? 'Zapisuję…' : bad || tooBig ? 'Popraw błędy' : count ? `Zapisz (${count})` : 'Brak zmian';
}

/** Shows the stored numbers; `typed` keeps what the player has already entered. */
function fill(next, typed = {}) {
  data = next;
  saved = next.values;
  $('#who').textContent = `${next.name} · ${next.updatedAt ? `zapisane: ${when(next.updatedAt)}` : 'w tym tygodniu jeszcze nic nie zapisano'}`;
  revision++;
  newer.clear();
  for (const key of keys) {
    shown[key] = String(saved[key] ?? '');
    $(`#${key}`).value = typed[key] ?? shown[key];
  }
  update();
}

/** Takes over numbers saved elsewhere while the form is open. What the player is typing stays and gets a hint instead. */
function merge(next) {
  const typed = {}, fresh = [], known = new Set(newer), before = saved, newWeek = next.week !== data.week;
  for (const key of keys) {
    const text = $(`#${key}`).value, differs = next.values[key] !== before[key];
    if (text.trim() !== shown[key]) { typed[key] = text; if (differs) known.add(key); }
    else if (differs) fresh.push(key);
  }
  const active = document.activeElement, caret = active?.id in typed ? [active.selectionStart, active.selectionEnd] : null;
  fill(next, typed);
  if (caret) active.setSelectionRange(...caret);
  else if (fresh.includes(active?.id)) active.select();
  if (newWeek) {
    $('#notice').hidden = !Object.keys(typed).length;
    $('#notice').textContent = 'Zaczął się nowy tydzień i stare liczby zniknęły. Zostawiliśmy to, co przed chwilą wpisano. Sprawdź i zapisz jeszcze raz.';
    if ($('#notice').hidden) toast('Zaczął się nowy tydzień. Pola są puste.');
    return;
  }
  for (const key of known) newer.add(key);
  update();
  for (const key of fresh) {
    const row = $(`[data-key=${key}]`);
    row.classList.add('fresh');
    setTimeout(() => row.classList.remove('fresh'), 4000);
  }
  if (fresh.length) toast(`Wczytano nowe liczby: ${fresh.length}`);
}

/** The open form follows the scanner. Without any typing for ten minutes it asks less often. */
function followScanner() {
  let busy = false, rounds = 0;
  const look = async () => {
    if (busy || saving || asking || document.hidden) return;
    busy = true;
    const at = revision;
    try {
      const next = await call('data.json');
      if (at === revision && !saving && !asking && JSON.stringify(next) !== JSON.stringify(data)) { rounds = 0; merge(next); }
    } catch { /* The next round asks again. */ }
    busy = false;
  };
  setInterval(() => { if (++rounds < 150 || rounds % 8 === 0) look(); }, 4000);
  document.addEventListener('visibilitychange', () => { rounds = 0; look(); });
  $('#form').addEventListener('input', () => { rounds = 0; });
}

/** Asks which number should stay, one by one. Returns the fields that keep the newer number, or null when the player goes back. */
function askWhich(conflicts, values) {
  const labels = Object.fromEntries(groups.flatMap(([, , list]) => list)), box = document.createElement('dialog'), chosen = {};
  box.className = 'leave which';
  box.innerHTML = `<h2>Którą liczbę zostawić?</h2><p>W międzyczasie zapisano nowsze dane, na przykład ze skanera.</p>
    ${conflicts.map(key => `<div class="pick"><b>${escapeHtml(labels[key])}</b><div><button type="button" class="btn" aria-pressed="false" data-key="${key}" data-pick="mine">Twoja<span>${fmt(values[key])}</span></button>
    <button type="button" class="btn" aria-pressed="false" data-key="${key}" data-pick="newer">Nowsza<span>${fmt(saved[key])}</span></button></div></div>`).join('')}
    <div class="end"><button type="button" class="btn" value="back">Wróć</button><button type="button" class="btn primary" value="save" disabled>Zapisz</button></div>`;
  document.body.append(box);
  box.showModal();
  return new Promise(resolve => {
    box.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.value) { box.close(button.value); return; }
      chosen[button.dataset.key] = button.dataset.pick;
      for (const other of box.querySelectorAll(`[data-key=${button.dataset.key}]`)) other.setAttribute('aria-pressed', String(other === button));
      box.querySelector('[value=save]').disabled = conflicts.some(key => !chosen[key]);
    });
    box.addEventListener('close', () => { box.remove(); resolve(box.returnValue === 'save' ? conflicts.filter(key => chosen[key] === 'newer') : null); });
  });
}

function take(key) {
  newer.delete(key);
  $(`#${key}`).value = shown[key];
}

async function save() {
  let { values, changes, bad, conflicts } = read();
  if (saving || asking || bad || !Object.keys(changes).length) return;
  if (conflicts.length) {
    asking = true;
    const taken = await askWhich(conflicts, values);
    asking = false;
    if (!taken) return;
    taken.forEach(take);
    conflicts.forEach(key => newer.delete(key));
    update();
    ({ changes } = read());
    if (!Object.keys(changes).length) { toast('Zostały nowsze liczby'); return; }
  }
  let again = false;
  saving = true;
  $('#fields').inert = true;
  update();
  try {
    const next = await call('data', { week: data.week, values: changes, base: Object.fromEntries(Object.keys(changes).map(key => [key, saved[key]])) });
    bar.remove();
    saving = false;
    $('#notice').hidden = true;
    fill(next);
    toast('Zapisano');
  } catch (error) {
    saving = false;
    if (error.code === 'new-week') {
      const next = await call('data').catch(() => null);
      if (next) {
        fill(next, changes);
        $('#notice').hidden = false;
        $('#notice').textContent = 'Zaczął się nowy tydzień i stare liczby zniknęły. Zostawiliśmy to, co przed chwilą wpisano. Sprawdź i zapisz jeszcze raz.';
        $('#notice').scrollIntoView({ block: 'center' });
      } else toast('Zaczął się nowy tydzień. Otwórz formularz ponownie.', true);
    } else if (error.code === 'changed') {
      // A scan arrived just before saving: nothing was written yet, so the player decides first.
      const next = await call('data').catch(() => null);
      if (next) merge(next);
      again = !!read().conflicts.length;
      if (!again) toast('Dane właśnie się zmieniły. Sprawdź i zapisz jeszcze raz.', true);
    } else toast(explain(error), true);
    update();
  } finally { $('#fields').inert = false; }
  if (again) await save();
}

function wire() {
  const form = $('#form');
  const inputs = keys.map(key => $(`#${key}`));
  const rowInput = event => event.target.matches('.row input');
  const operator = (input, sign) => {
    const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    if (all) input.setSelectionRange(input.value.length, input.value.length);
    input.setRangeText(sign, input.selectionStart, input.selectionEnd, 'end');
    update();
  };
  const next = input => {
    const following = inputs[inputs.indexOf(input) + 1];
    if (following) following.focus();
    else { input.blur(); bar.remove(); $('#save').focus(); }
  };
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('input', event => { if (rowInput(event)) update(); });
  $('#check').addEventListener('click', event => $(`#${event.currentTarget.dataset.first}`).focus());
  $('#save').addEventListener('click', save);
  // Touching a field selects its number: digits replace it, while + and − continue from it.
  form.addEventListener('focusin', event => {
    if (!rowInput(event)) return;
    const row = event.target.closest('.row');
    row.append(bar);
    bar.querySelector('.next').textContent = event.target === inputs.at(-1) ? 'Gotowe' : 'Dalej ↓';
    requestAnimationFrame(() => { if (document.activeElement === event.target) event.target.select(); row.scrollIntoView({ block: 'nearest' }); });
  });
  form.addEventListener('beforeinput', event => {
    if (rowInput(event) && event.target.value && /^[-+*/]$/.test(event.data ?? '')) { event.preventDefault(); operator(event.target, event.data); }
  });
  form.addEventListener('keydown', event => { if (event.key === 'Enter' && rowInput(event)) { event.preventDefault(); next(event.target); } });
  // The helper buttons never take the focus, so the phone keyboard stays open.
  form.addEventListener('pointerdown', event => { if (event.target.closest('[data-clear],[data-zero],[data-take],.keys')) event.preventDefault(); });
  form.addEventListener('click', event => {
    const { clear, zero, op, take: taken } = event.target.dataset;
    if (clear) { $(`#${clear}`).value = ''; $(`#${clear}`).focus(); update(); }
    else if (zero) { $(`#${zero}`).value = '0'; update(); }
    else if (taken) { take(taken); update(); }
    else if (op) { const input = bar.closest('.row').querySelector('input'); input.focus(); operator(input, op); }
    else if ('next' in event.target.dataset) next(bar.closest('.row').querySelector('input'));
  });
  // Where the keyboard covers the page instead of shrinking it, the save bar moves above it.
  const view = window.visualViewport;
  const lift = () => { $('footer').style.bottom = `${Math.max(0, innerHeight - view.height - view.offsetTop)}px`; };
  view?.addEventListener('resize', lift);
  view?.addEventListener('scroll', lift);
}

function wireScanner() {
  $('#fill').addEventListener('click', () => {
    const text = $('#paste').value;
    try {
      const values = ResourceImport.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      for (const [key, value] of Object.entries(values)) $(`#${key}`).value = value;
      $('#paste').value = '';
      update();
      $('#fields').scrollIntoView({ block: 'start' });
      toast('Pola wypełnione. Sprawdź i zapisz.');
    } catch (error) { toast(error.message, true); }
  });
  const run = (button, action) => button.addEventListener('click', async () => {
    button.disabled = true;
    try { await action(); } catch (error) { toast(explain(error), true); } finally { button.disabled = false; }
  });
  run($('#pair'), async () => {
    const { code, minutes } = await call('phone', {});
    $('#code').innerHTML = `<div class="code"></div><p class="muted">Ważny ${minutes} minut. Nie pokazuj go innym. Nowe połączenie zastąpi poprzednie.</p>`;
    $('.code').textContent = code;
  });
  // The first press only asks, so a phone is never disconnected by accident.
  run($('#unpair'), async () => {
    const button = $('#unpair');
    if (!button.dataset.sure) {
      button.dataset.sure = '1';
      button.textContent = 'Na pewno odłączyć?';
      setTimeout(() => { delete button.dataset.sure; button.textContent = 'Odłącz telefony'; }, 5000);
      return;
    }
    await call('phone/revoke', {});
    $('#code').textContent = '';
    toast('Odłączono wszystkie telefony.');
  });
}

initHelp(() => help);
start(async () => { fill(await call('data')); wire(); wireScanner(); followScanner(); }, () => !!document.querySelector('.row.changed, .row.bad'));
