import { NumberParser } from '../../src/domain/NumberParser.js';
import { ScoringService } from '../../src/domain/ScoringService.js';
import { ResourceImport } from '../../src/discord/ResourceImport.js';
import { call, explain, start, toast } from '../shared/discord.js';
import { dayNames, fmt, plural, when } from '../shared/format.js';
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

const rowHtml = ([key, label, small]) => `<div class="row" data-key="${key}">
  <label for="${key}">${icon(key)}<span>${label}${small ? `<small>${small}</small>` : ''}</span></label>
  ${isCost(key) ? '<span></span>' : `<button type="button" class="btn zero" tabindex="-1" data-zero="${key}" aria-label="Wyzeruj: ${label}">0</button>`}
  <span class="field"><input id="${key}" inputmode="decimal" autocomplete="off" maxlength="128" aria-describedby="${key}-note" placeholder=" " enterkeyhint="next">
  <button type="button" class="clear" tabindex="-1" data-clear="${key}" aria-label="Wyczyść: ${label}">✕</button></span>
  <div class="note" id="${key}-note" aria-live="polite"></div></div>`;
$('#fields').innerHTML = groups.map(([title, text, list]) => `<fieldset><legend>${title}</legend><p class="muted">${text}</p>${list.map(rowHtml).join('')}</fieldset>`).join('');

const operators = [['+', '+', 'Dodaj'], ['-', '−', 'Odejmij'], ['*', '×', 'Pomnóż'], ['/', '÷', 'Podziel']];
const bar = Object.assign(document.createElement('div'), { className: 'keys' });
bar.innerHTML = operators.map(([key, sign, label]) => `<button type="button" class="btn" tabindex="-1" data-op="${key}" aria-label="${label}">${sign}</button>`).join('')
  + '<button type="button" class="btn next" tabindex="-1" data-next></button>';

/** What the page would save now, with the note under every field. */
function read() {
  const values = {}, changes = {}, check = [];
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
  }
  return { values, changes, bad, check };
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
  for (const key of keys) $(`#${key}`).value = typed[key] ?? saved[key] ?? '';
  update();
}

async function save() {
  const { changes, bad } = read();
  if (saving || bad || !Object.keys(changes).length) return;
  saving = true;
  $('#fields').inert = true;
  update();
  try {
    const next = await call('data', { week: data.week, values: changes });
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
    } else toast(explain(error), true);
    update();
  } finally { $('#fields').inert = false; }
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
  form.addEventListener('pointerdown', event => { if (event.target.closest('[data-clear],[data-zero],.keys')) event.preventDefault(); });
  form.addEventListener('click', event => {
    const { clear, zero, op } = event.target.dataset;
    if (clear) { $(`#${clear}`).value = ''; $(`#${clear}`).focus(); update(); }
    else if (zero) { $(`#${zero}`).value = '0'; update(); }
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
start(async () => { fill(await call('data')); wire(); wireScanner(); }, () => !!document.querySelector('.row.changed, .row.bad'));
