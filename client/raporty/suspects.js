import { ScoringService } from '../../src/domain/ScoringService.js';
import { call, explain, toast } from '../shared/discord.js';
import { box, pick } from './publish.js';
import { ascensionTypes, byId, days, esc, fmt, manager, nameOf, players, data, scoring, setStaff, short, staff, tech } from './store.js';

const kinds = { loss: ['Utrata zasobów', '#ff5d68'], data: ['Dziwne dane', '#fdb022'], stale: ['Brak aktualizacji', '#aaa6a0'] };
const reasons = ['Utrata zasobów', 'Podejrzane dane', 'Brak aktywności', 'Inne'];
const res = { skill_tickets: ['Bilety', ['skillSummon'], 1000], mount_keys: ['Klucze', ['mountSummon', 'mountMerge'], 200], mounts: ['Wierzchowce', ['mountMerge'], 8], hammers: ['Młotki', ['forge'], 1500], pets: ['Zwierzaki', ['petMerge'], 8] };
// Scoring days follow the game day, which changes at 00:00 UTC: Tuesday is 1, Sunday 6, Monday 0.
const gameDay = time => (new Date(time).getUTCDay() + 6) % 7;
const stamp = time => new Date(time).toLocaleString('pl-PL', { weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
/** Someone who has no entry this week still has a history. */
const person = id => byId(id) ?? { id, name: nameOf(id), ascension: [], skill_tickets: 0, mount_keys: 0, mounts: 0, hammers: 0, pets: 0 };
const changesOf = id => staff.changes.filter(change => change.id === id);

const points = (p, key, amount) => { const list = scoring.player({ ...p, [key]: amount }, tech); return Math.max(...list.slice(0, 5).map(d => res[key][1].reduce((s, c) => s + (d.categories[c] ?? 0), 0))); };
/** The rules. They only point at something worth asking about; none of them proves bad faith. */
function detect(p, limit) {
  const found = [], push = (kind, id, at, title, text, weight, lost = 0) => found.push({ id: `${p.id}-${id}`, p, kind, at, title, text, weight, lost });
  for (const c of changesOf(p.id)) {
    const [label, cats, least] = res[c.field], drop = 1 - c.to / c.from, title = `${label}: ${fmt(c.from)} → ${fmt(c.to)}`, id = `${c.field}-${c.at}`;
    if (Math.abs(c.from - c.to) < least) continue;
    if (c.from > 0 && c.to > c.from * 3) { push('data', id, c.at, `${title} (+${fmt((c.to / c.from - 1) * 100)}%)`, 'Nagły wzrost w jednej aktualizacji. Może to pomyłka we wpisie.', 30); continue; }
    if (c.from === 0 || drop * 100 < limit) continue;
    if (Math.abs(c.to / c.from - .1) < .001) { push('data', id, c.at, `${title} (−${Math.round(drop * 100)}%)`, 'Liczba zmalała równo dziesięć razy. Może brakować cyfry.', 40); continue; }
    // A member with this ascension may spend the resource on it on any day.
    if (p.ascension.some(type => ascensionTypes[type].res.some(([key]) => key === c.field))) continue;
    // Spent somewhere between two updates: only a gap without any scoring day is surely wasted.
    const scoringDays = new Set(cats.flatMap(cat => ScoringService.categories[cat].days)), first = Math.floor(Date.parse(c.since) / 864e5), last = Math.floor(Date.parse(c.at) / 864e5);
    if (last - first > 6 || Array.from({ length: last - first + 1 }, (_, i) => gameDay((first + i) * 864e5)).some(day => scoringDays.has(day))) continue;
    const lost = Math.max(0, points(p, c.field, c.from) - points(p, c.field, c.to)), day = gameDay(c.at);
    push('loss', id, c.at, `${title} (−${Math.round(drop * 100)}%)`, `Ubyło w dniu bez punktów za ten zasób (${days[day - 1] ?? (day ? 'niedziela' : 'poniedziałek')}). Klan stracił około ${short(lost)} pkt.`, 100 + lost / 1000, lost);
  }
  if (p.updatedAt && p.hours > 48 && !staff.away.includes(p.id)) push('stale', `stale-${p.updatedAt}`, p.updatedAt, 'Brak nowych danych od ponad 2 dni', 'Prognoza klanu nadal liczy stare liczby. Gracz nie ma zgłoszonego urlopu.', 10 + p.hours / 10);
  return found;
}
const flag = id => staff?.flags.find(item => item.id === id), fine = { has: id => staff.cleared.includes(id) };
let who = '', limit = 50, kind = 'all', showFine = false;
const all = () => [...[...new Set([...players.map(p => p.id), ...staff.changes.map(change => change.id)])].flatMap(id => detect(person(id), limit))].sort((a, b) => b.weight - a.weight);
export const isFlagged = id => !!flag(id);
export const mark = id => manager && flag(id) ? ' <span class="flagged" title="Oznaczony jako podejrzany">🚩</span>' : '';
export const flagButton = p => !manager ? '' : `<button type="button" class="flag" data-flag="${esc(p.id)}" aria-pressed="${!!flag(p.id)}" aria-label="${flag(p.id) ? 'Zmień oznaczenie' : 'Oznacz jako podejrzanego'}: ${esc(p.name)}">⚑</button>`;
export const flagTool = id => !manager ? '' : `<button type="button" class="btn" data-flag="${esc(id)}">${flag(id) ? '🚩 Zmień oznaczenie' : '⚑ Oznacz jako podejrzanego'}</button>`;
export const openCount = () => all().filter(a => !fine.has(a.id)).length;

const named = p => p.name.toLocaleLowerCase('pl').includes(who.toLocaleLowerCase('pl').trim());
const shownOf = list => list.filter(a => named(a.p) && fine.has(a.id) === showFine && (kind === 'all' || a.kind === kind));
/** Notes stay with management: they are never part of what can be published. */
export function suspectSource() {
  const flagged = staff.flags.map(f => ({ key: `f:${f.id}`, cells: [f.name, `Oznaczony: ${f.reason.toLocaleLowerCase('pl')}`, stamp(f.at)] })), item = a => ({ key: `a:${a.id}`, cells: [a.p.name, a.title, stamp(a.at)] }), list = all();
  return { title: 'Podejrzani', secret: true, columns: ['Gracz', 'Co', 'Kiedy'].map(label => ({ label })), note: () => `Stan z: ${stamp(Date.now())}`, all: [...flagged, ...list.map(item)], current: [...flagged.filter(x => named({ name: x.cells[0] })), ...shownOf(list).map(item)], about: 'Notatki zarządu nie są wysyłane.' };
}
export function suspectView(root) {
  const names = [...new Set([...all().map(a => a.p.name), ...staff.flags.map(f => f.name)])].sort((a, b) => a.localeCompare(b, 'pl'));
  root.innerHTML = `<div class="tools stay"><input type="search" id="who" list="whos" placeholder="Filtruj po graczu" aria-label="Filtruj po graczu" autocomplete="off" value="${esc(who)}"><datalist id="whos">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist><span class="gap"></span><label class="limit">Spadek od <select id="limit" class="btn">${[30, 50, 70].map(v => `<option value="${v}" ${v === limit ? 'selected' : ''}>${v}%</option>`).join('')}</select></label></div><div class="war suspects" id="suspects"></div>`;
  suspectLists();
}
// Only the lists are repainted while somebody types, so the keyboard stays open on a phone.
function suspectLists() {
  const list = all().filter(a => named(a.p)), open = list.filter(a => !fine.has(a.id)), done = list.filter(a => fine.has(a.id)), shown = shownOf(list), picked = key => pick.on && pick.set.has(key) ? 'picked' : '', lost = open.reduce((s, a) => s + a.lost, 0), marked = staff.flags.filter(named);
  const base = showFine ? done : open, options = [['all', 'Wszystkie', base.length], ...Object.entries(kinds).map(([k, [l]]) => [k, l, base.filter(a => a.kind === k).length])];
  document.querySelector('#suspects').innerHTML = `<div class="facts full num"><div><b>${marked.length}</b><span class="muted">oznaczonych przez zarząd</span></div><div><b>${open.length}</b><span class="muted">sygnałów do sprawdzenia</span></div><div><b>${short(lost)}</b><span class="muted">punktów straconych w złe dni</span></div></div>
  <section class="panel full"><h2>Oznaczeni gracze</h2><p class="muted">Widzi ich tylko zarząd. Oznaczysz kogoś chorągiewką w tabeli albo na karcie gracza.</p>${marked.length ? `<ul class="edits">${marked.map(f => `<li data-key="f:${esc(f.id)}" class="${picked(`f:${f.id}`)}">${box(`f:${f.id}`)}<span><button type="button" class="link" data-player="${esc(f.id)}">🚩 ${esc(f.name)}</button> <span class="tag">${esc(f.reason)}</span><small class="muted">${f.note ? `${esc(f.note)} ` : ''}${esc(f.by)}, ${stamp(f.at)}</small></span><button type="button" class="btn" data-flag="${esc(f.id)}">Zmień</button></li>`).join('')}</ul>` : `<p>${who.trim() ? 'Nikt o takiej nazwie nie jest oznaczony.' : 'Nikt nie jest oznaczony.'}</p>`}</section>
  <section class="panel full"><h2>Podejrzane zmiany</h2><p class="muted">To podpowiedzi, nie dowody. Wydawanie zasobów w punktowane dni nie jest tu zgłaszane.</p>
  <div class="siftbar"><div class="chips">${options.map(([k, l, n]) => `<button type="button" class="btn" data-kind="${k}" aria-pressed="${kind === k}">${l} ${n}</button>`).join('')}</div><select id="kind" class="btn" aria-label="Rodzaj sygnału">${options.map(([k, l, n]) => `<option value="${k}" ${kind === k ? 'selected' : ''}>${l} (${n})</option>`).join('')}</select></div>
  <div class="alerts num">${shown.map(a => `<article data-key="a:${esc(a.id)}" class="${picked(`a:${a.id}`)}" style="--c:${kinds[a.kind][1]}">${box(`a:${a.id}`)}<div class="what"><button type="button" class="link" data-player="${esc(a.p.id)}">${esc(a.p.name)}${mark(a.p.id)}</button> <span class="tag">${kinds[a.kind][0]}</span><p><b>${a.title}</b></p><p class="muted">${a.text}</p><small class="muted">${a.kind === 'stale' ? 'Ostatnio' : 'Zauważone'}: ${stamp(a.at)}</small></div><div class="acts">${showFine ? `<button type="button" class="btn" data-fine="${esc(a.id)}">Przywróć</button>` : `<button type="button" class="btn" data-flag="${esc(a.p.id)}" data-why="${a.kind}">${flag(a.p.id) ? 'Zmień oznaczenie' : 'Oznacz'}</button><button type="button" class="btn" data-fine="${esc(a.id)}">W porządku</button>`}</div></article>`).join('') || '<p>Nie ma tu nic do sprawdzenia.</p>'}</div>
  ${done.length || showFine ? `<button type="button" class="btn" data-showfine>${showFine ? 'Wróć do sygnałów' : `Pokaż uznane za w porządku (${done.length})`}</button>` : ''}</section></div>`;
}
export function suspectInput(e) { if (e.target.id === 'who') { who = e.target.value; suspectLists(); } }
/** Recent changes for the player's card. */
export function historyOf(id) {
  const p = person(id), f = flag(id), list = changesOf(id).slice(0, 12), odd = new Set(detect(p, limit).map(a => a.id));
  return `<div class="cardtools">${flagTool(p.id)}</div>${f ? `<p class="flagnote">🚩 ${esc(f.reason)}${f.note ? `: ${esc(f.note)}` : ''} <span class="muted">${esc(f.by)}, ${stamp(f.at)}</span></p>` : ''}${list.length ? `<h3>Ostatnie zmiany</h3><ul class="changes num">${list.map(c => `<li class="${odd.has(`${p.id}-${c.field}-${c.at}`) ? 'odd' : ''}"><span>${odd.has(`${p.id}-${c.field}-${c.at}`) ? '⚠ ' : ''}${res[c.field][0]}: ${fmt(c.from)} → ${fmt(c.to)}</span><span class="muted">${stamp(c.at)}</span></li>`).join('')}</ul>` : ''}`;
}
function form(id, why) {
  const f = flag(id), start = f?.reason ?? { loss: reasons[0], data: reasons[1], stale: reasons[2] }[why] ?? (why ? 'Inne' : reasons[0]), card = document.querySelector('#card');
  card.innerHTML = `<div class="cardhead"><h2>${f ? 'Oznaczenie' : 'Oznacz gracza'}: ${esc(nameOf(id))}</h2><button type="button" class="btn" id="close">Zamknij</button></div><fieldset class="why"><legend>Powód</legend>${reasons.map(r => `<label><input type="radio" name="why" value="${r}" ${r === start ? 'checked' : ''}>${r}</label>`).join('')}</fieldset>
    <label class="note">Notatka dla zarządu (niewymagana)<textarea id="note" rows="3" maxlength="200">${esc(f?.note ?? '')}</textarea></label><p class="muted">Gracz nie dostanie wiadomości i nie zobaczy oznaczenia.</p><div class="cardtools"><button type="button" class="btn go" data-mark="${esc(id)}">${f ? 'Zapisz' : 'Oznacz'}</button>${f ? `<button type="button" class="btn" data-unmark="${esc(id)}">Usuń oznaczenie</button>` : ''}</div>`;
  if (!card.open) card.showModal(); card.scrollTop = 0;
}
/** Returns true when the click was about marking or alerts. */
export function suspectClick(e, refresh) {
  const el = e.target.closest?.('[data-flag],[data-mark],[data-unmark],[data-fine],[data-kind],[data-showfine]'); if (!el) return false;
  const d = el.dataset;
  if (!manager) return false;
  if (d.flag) { form(d.flag, d.why); return true; }
  if (d.mark || d.unmark || d.fine) {
    const [route, body, text] = d.mark ? ['flag', { id: d.mark, name: nameOf(d.mark), reason: document.querySelector('[name=why]:checked').value, note: document.querySelector('#note').value }, `Oznaczono: ${nameOf(d.mark)}`]
      : d.unmark ? ['unflag', { id: d.unmark }, 'Usunięto oznaczenie'] : ['clear', { signal: d.fine, cleared: !fine.has(d.fine) }, ''];
    el.disabled = true;
    call(route, body).then(result => { setStaff(result.staff); if (!d.fine) document.querySelector('#card').close(); refresh(text); })
      .catch(error => { el.disabled = false; toast(explain(error), true); });
    return true;
  }
  if (d.kind) kind = d.kind;
  if ('showfine' in d) { showFine = !showFine; kind = 'all'; }
  refresh(''); return true;
}
export function suspectChange(e, refresh) { if (e.target.id === 'kind') { kind = e.target.value; refresh(''); document.querySelector('#kind').focus(); } if (e.target.id === 'limit') { limit = Number(e.target.value); refresh(''); document.querySelector('#limit').focus(); } }
