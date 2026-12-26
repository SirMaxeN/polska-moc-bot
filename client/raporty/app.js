import { Technology } from '../../src/domain/Technology.js';
import { call, explain, start, toast } from '../shared/discord.js';
import { when } from '../shared/format.js';
import { initHelp } from '../shared/help.js';
import { help } from './help.js';
import { box, pick, pickBar, publishChange, publishClick, stopPicking } from './publish.js';
import { boxes } from './scroll.js';
import { ascensionTypes, byId, cats, chat, data, days, esc, fmt, focusDay, load, manager, members, nameOf, players, ranking, short, tech, today } from './store.js';
import { flagButton, historyOf, isFlagged, mark, openCount, suspectChange, suspectClick, suspectInput, suspectSource, suspectView } from './suspects.js';
import { planClick, warChange, warScreen, warView } from './war.js';
const $ = s => document.querySelector(s);
const ago = h => h < 1 ? 'przed chwilą' : h < 24 ? `${Math.round(h)} godz. temu` : `${Math.round(h / 24)} dni temu`.replace(/^1 dni/, '1 dzień');
const asc = p => p.ascension.map(a => ascensionTypes[a].label).join(', ');
const phone = matchMedia('(max-width:760px)');
// Phones, upright or turned, get four tabs; the seven lists move to a menu in the header.
const grouped = matchMedia('(max-width:900px),(max-height:500px)');
const tiny = n => n == null ? '–' : n >= 1e6 ? short(n) : n >= 1e4 ? `${(n / 1000).toLocaleString('pl-PL', { maximumFractionDigits: n < 1e5 ? 1 : 0 })}k` : fmt(n);
const col = (key, label, color, extra = {}) => ({ key, label, color, get: p => p[key], show: n => phone.matches ? tiny(n) : fmt(n), sum: true, ...extra });
const res = [col('skill_tickets', 'Bilety', 'skill'), col('mount_keys', 'Klucze', 'mountSummon'), col('mounts', 'Wierzchowce', 'mountMerge', { s: 'Wierz.' }), col('hammers', 'Młotki', 'forge'), col('pets', 'Zwierzaki', 'petMerge', { s: 'Zwierz.' })];
const updated = col('hours', 'Aktualizacja', null, { show: ago, sum: false, get: p => p.hours });
const tables = {
  zasoby: { label: 'Zasoby', sort: ['skill_tickets', -1], cols: [...res, col('skill_cost_x5', 'Koszt 5 um.', null, { sum: false, off: true, get: p => p.skill_cost_x5 ?? 200 }), col('mount_cost', 'Koszt wierzch.', null, { sum: false, off: true, get: p => p.mount_cost ?? 50 }), updated] },
  punkty: { label: 'Punkty na dni', sort: ['best', -1], cols: [...days.map((d, i) => col(`d${i + 1}`, `Dzień ${i + 1}`, 'skill', { s: `Dz. ${i + 1}`, get: p => p.d[i], sub: d, day: i + 1 })), col('best', 'Najlepszy dzień', null, { sum: false })] },
  aktualizacje: { label: 'Aktualizacje', sort: ['hours', -1], cols: [updated, { key: 'state', label: 'Stan', get: p => p.fresh ? 1 : 0, show: v => v ? '✓ Zaktualizował dziś' : '◷ Czeka na aktualizację' }, col('best', 'Najlepszy dzień', 'skill', { sum: false })] },
  wzniesienia: { label: 'Wzniesienia', sort: ['name', 1], rows: p => p.ascension.length, cols: Object.entries(ascensionTypes).map(([type, a]) => col(`asc-${type}`, a.label, a.color, { get: p => p.asc[type]?.best.total ?? null, sub: 'punkty, najlepszy dzień' })) },
  wyscig: { label: 'Wyścig', sort: ['race', -1], rows: p => p.race != null, cols: [col('green_vials', 'Zielone fiolki', 'mountMerge'), col('vialPoints', 'Punkty z fiolek', 'mountMerge'), col('gems', 'Diamenty', 'skill'), col('gemPoints', 'Punkty z diamentów', 'skill'), col('race', 'Razem', 'forge')] },
  ranking: { label: 'Ranking', plain: true, src: () => ranking, empty: 'Nie ma jeszcze rankingu. Zarząd robi go w aplikacji Botysław Skaner.', sort: ['win', -1], cols: [col('win', 'Wygrane walki', 'mountMerge', { show: v => `${v}%`, sum: false, note: p => p.estimated ? ' (wg mocy)' : '' }), col('power', 'Moc', 'skill', { show: short, sum: false, byPlace: true }), col('move', 'Zmiana miejsca', null, { show: v => v > 0 ? `▲ ${v}` : v < 0 ? `▼ ${-v}` : '•', sum: false })] },
};
const chatTable = { label: 'Aktywność na czacie', plain: true, src: () => chat, empty: 'Nikt jeszcze nie policzył wiadomości. Użyj /activity na Discordzie.', sort: ['count', -1], cols: [col('count', 'Wiadomości', 'skill')] };
const ascTables = Object.fromEntries(Object.entries(ascensionTypes).map(([type, a]) => [type, { label: a.label, sort: ['best', -1], rows: p => p.asc[type], cols: [
  col('best', 'Razem', a.color, { get: p => p.asc[type].best.total, sub: 'najlepszy dzień' }),
  ...a.res.map(([key, label, color]) => col(key, label, color, key === 'mounts' ? { s: 'Wierz.' } : {})),
  ...a.days.map(day => col(`d${day}`, `Dzień ${day}`, a.color, { get: p => p.asc[type].byDay[day - 1], sub: days[day - 1], day })),
  ...(type === 'mounts' ? [col('summon', 'Za przyzwania', 'mountSummon', { get: p => p.asc.mounts.best.parts[0], sub: 'najlepszy dzień' }), col('merge', 'Za łączenia', 'mountMerge', { get: p => p.asc.mounts.best.parts[1], sub: 'najlepszy dzień' })] : []),
] }]));
const extras = { technologia: 'Technologia klanu', czat: 'Aktywność na czacie' };
const isTable = () => !!tables[state.tab] || state.tab === 'dodatkowe';
const listOf = t => t.src?.() ?? players;
const current = () => state.tab === 'dodatkowe' ? chatTable : state.tab === 'wzniesienia' && state.asc !== 'all' ? ascTables[state.asc] : tables[state.tab];
// Hidden columns are remembered on this device, separately for every list.
const columnMemory = 'raporty-kolumny';
let remembered = {};
try { remembered = JSON.parse(localStorage.getItem(columnMemory)) ?? {}; } catch { /* a private window starts with the usual columns */ }
for (const [id, t] of [...Object.entries(tables), ...Object.entries(ascTables).map(([type, t]) => [`wzniesienia-${type}`, t]), ['czat', chatTable]]) {
  t.id = id;
  t.hidden = new Set(t.cols.filter(c => Array.isArray(remembered[id]) ? remembered[id].includes(c.key) : c.off).map(c => c.key));
}
function hideColumns(t, hidden) {
  t.hidden = hidden;
  remembered[t.id] = [...hidden];
  try { localStorage.setItem(columnMemory, JSON.stringify(remembered)); } catch { /* stays until the window is closed */ }
  columnButton(t);
  sheet();
}
/** The button says how many columns are visible, so nobody looks for numbers that are only hidden. */
function columnButton(t) {
  const button = $('#cols'), all = t.cols.length, shown = all - t.hidden.size;
  button.innerHTML = `Kolumny${t.hidden.size ? ` <span class="count">${shown}/${all}</span>` : ''}`;
  button.setAttribute('aria-label', `Kolumny, widoczne ${shown} z ${all}`);
  const every = $('#allcols');
  if (every) every.disabled = !t.hidden.size;
}
function columnMenu(open) {
  const button = $('#cols'), t = current(), menu = button.nextElementSibling;
  menu.hidden = !open;
  button.setAttribute('aria-expanded', open);
  if (!open) return;
  menu.innerHTML = `<b>Pokaż kolumny</b>${t.cols.map(c => `<label><input type="checkbox" data-col="${c.key}" ${t.hidden.has(c.key) ? '' : 'checked'}>${c.label}${t.sort[0] === c.key ? ' <span class="muted">(sortowanie)</span>' : ''}</label>`).join('')}<button type="button" class="btn" id="allcols" ${t.hidden.size ? '' : 'disabled'}>Pokaż wszystkie</button><hr><label><input type="checkbox" id="heat" ${state.heat ? 'checked' : ''}>Kolory w komórkach</label><button type="button" class="btn" id="copy">Kopiuj do Excela</button>`;
}
const state = { tab: 'pulpit', q: '', filter: 'all', heat: true, day: 0, asc: 'all', extra: 'technologia' };

let lastTable = 'zasoby';
function tabs() {
  const list = isTable(), staff = manager ? [['podejrzani', `Podejrzani <span class="badge">${openCount()}</span>`]] : [], lists = [...Object.entries(tables).map(([k, t]) => [k, t.label]), ['dodatkowe', 'Dodatkowe informacje']];
  if (list) lastTable = state.tab;
  $('#tabs').innerHTML = (grouped.matches ? [['pulpit', 'Pulpit'], ['wojna', 'Wojna'], ['listy', 'Listy'], ...staff] : [['pulpit', 'Pulpit'], ['wojna', 'Wojna'], ...lists, ...staff]).map(([k, l]) => `<button role="tab" ${k === 'listy' ? 'data-group' : `data-tab="${k}"`} aria-selected="${k === state.tab || k === 'listy' && list}">${l}</button>`).join('');
  $('[aria-selected=true]').scrollIntoView({ block: 'nearest', inline: 'center' });
  const menu = $('#table'); menu.hidden = !(grouped.matches && list); $('h1').hidden = !menu.hidden;
  menu.innerHTML = lists.map(([k, l]) => `<option value="${k}" ${k === state.tab ? 'selected' : ''}>${l}</option>`).join('');
  $('#publish').hidden = !manager || !(tables[state.tab] || state.tab === 'podejrzani' || state.tab === 'dodatkowe' && state.extra === 'czat'); $('#publish').setAttribute('aria-pressed', pick.on);
  pickBar(source);
}
/** What the publish dialog may send: everything in this tab, and the part on screen now. */
function source() {
  if (state.tab === 'podejrzani') return suspectSource();
  const t = current(), { cols } = t, shade = shading(t, cols), flagged = state.filter === 'flag', sorted = key => t.sort[0] === key ? t.sort[1] : 0;
  const number = v => v >= 1e6 ? short(v) : fmt(v);
  const item = p => ({ key: `p:${p.id}`, p, cells: [p.name, ...cols.map(c => c.get(p) == null ? '–' : (c.sum || c.key === 'best' ? number(c.get(p)) : c.show(c.get(p))) + (c.note?.(p) ?? ''))], shades: [0, ...cols.map(c => shade(c, c.get(p)))] });
  const filters = { today: 'zaktualizowali dziś', stale: 'czekają na aktualizację', asc: 'ze wzniesieniem' }, by = cols.find(c => c.key === t.sort[0])?.label ?? 'Gracz';
  return { title: t === tables[state.tab] || t === chatTable ? t.label : `Wzniesienia, ${t.label.toLocaleLowerCase('pl')}`, secret: flagged, shaded: state.heat,
    columns: [{ label: 'Gracz', sort: sorted('name') }, ...cols.map(c => ({ label: c.label, color: c.color, sort: sorted(c.key), off: t.hidden.has(c.key) }))], all: rows(t, true).map(item), current: rows(t).map(item),
    // The filter of marked players is never named: the list may go to a channel the whole clan reads.
    note: picked => [`Stan z: ${when(new Date())}`, `sortowanie: ${by}, ${t.sort[1] > 0 ? 'rosnąco' : 'malejąco'}`, ...(picked ? ['wybrani gracze'] : [filters[state.filter] && `filtr: ${filters[state.filter]}`, state.q.trim() && `szukane: ${state.q.trim()}`])].filter(Boolean).join(' · '),
    foot: list => cols.some(c => c.sum) && list.length > 1 ? [`Suma (${list.length})`, ...cols.map(c => c.sum ? number(list.reduce((sum, { p }) => sum + (c.get(p) ?? 0), 0)) : '')] : null,
    about: 'Filtr i kolejność są jak w tabeli.' };
}
/** How strongly a cell is coloured, in percent of the column colour. */
function shading(t, cols) {
  const all = listOf(t).filter(p => !t.rows || t.rows(p)), max = Object.fromEntries(cols.filter(c => c.color).map(c => [c.key, Math.max(1, ...all.map(p => c.get(p) ?? 0))]));
  // Power differs by a factor of tens inside a clan, so its colour follows the place, not the amount.
  const place = Object.fromEntries(cols.filter(c => c.byPlace).map(c => [c.key, listOf(t).map(c.get).sort((x, y) => x - y)]));
  return (c, v) => c.color && v ? Math.round((c.byPlace ? place[c.key].indexOf(v) / place[c.key].length : v / max[c.key]) * 58) : 0;
}
function go(tab) { stopPicking(); state.tab = tab; state.filter = 'all'; render(); }
function rows(t, every = false) {
  const [key, dir] = t.sort, c = t.cols.find(x => x.key === key), q = state.q.toLocaleLowerCase('pl').trim();
  return listOf(t).filter(p => (!t.rows || t.rows(p)) && (every || p.name.toLocaleLowerCase('pl').includes(q)
    && (state.filter === 'all' || (state.filter === 'today' ? p.fresh : state.filter === 'stale' ? !p.fresh : state.filter === 'flag' ? isFlagged(p.id) : p.ascension.length))))
    .sort((a, b) => { const x = c ? c.get(a) : a.name, y = c ? c.get(b) : b.name;
      if (x == null || y == null) return (x == null) - (y == null);
      return (typeof x === 'string' ? x.localeCompare(y, 'pl') : x - y) * dir || a.name.localeCompare(b.name, 'pl'); });
}
function sheet() {
  const t = current(), list = rows(t), cols = t.cols.filter(c => !t.hidden.has(c.key));
  const shade = shading(t, cols);
  const head = (key, label, cls = '', sub = '', color) => { const on = t.sort[0] === key;
    return `<th class="${cls}" aria-sort="${on ? (t.sort[1] > 0 ? 'ascending' : 'descending') : 'none'}"><button data-sort="${key}">${label}${on ? (t.sort[1] > 0 ? ' ↑' : ' ↓') : ''}${sub ? `<small>${sub}</small>` : ''}</button>${color ? `<i style="background:var(--${color})"></i>` : ''}</th>`; };
  $('.sheet').innerHTML = !list.length ? `<p class="empty">${listOf(t).length ? 'Nikt nie pasuje do wyszukiwania i filtra.' : t.empty ?? 'Nikt jeszcze nie wpisał danych w tym tygodniu.'}</p>` : `<table><thead><tr><th class="rank"></th>${head('name', 'Gracz', 'name')}${cols.map(c => head(c.key, phone.matches && c.s || c.label, c.day === today && c.day ? 'today' : '', c.day === today && c.day ? `${c.sub}, dziś` : c.sub, c.color)).join('')}</tr></thead>
  <tbody>${list.map((p, i) => `<tr data-player="${esc(p.id)}" data-key="p:${esc(p.id)}" class="${pick.on && pick.set.has(`p:${p.id}`) ? 'picked' : ''}"><td class="rank">${box(`p:${p.id}`) || i + 1}</td><td class="name" tabindex="0"><div><span>${esc(p.name)}${p.ascension.length ? ' <span class="asc" title="Wzniesienie">⛰️</span>' : ''}</span>${flagButton(p)}</div></td>${cols.map(c => { const v = c.get(p);
    return `<td${c.color && state.heat && v ? ` style="background:color-mix(in srgb,var(--${c.color}) ${shade(c, v)}%,transparent)"` : ''}>${v == null ? '–' : esc(c.show(v) + (c.note?.(p) ?? ''))}</td>`; }).join('')}</tr>`).join('')}</tbody>
  <tfoot><tr><td class="rank"></td><td class="name">Suma (${list.length})</td>${cols.map(c => `<td>${c.sum ? (phone.matches ? tiny : fmt)(list.reduce((s, p) => s + (c.get(p) ?? 0), 0)) : ''}</td>`).join('')}</tr></tfoot></table>`;
  pickBar(source);
}
function tableView() {
  const t = current(), chip = (k, l) => `<button class="btn" data-filter="${k}" aria-pressed="${state.filter === k}">${l}</button>`;
  const has = type => players.filter(p => p.asc[type]);
  const choice = (key, label, color, list, points) => `<button data-asc="${key}" aria-pressed="${state.asc === key}" style="--c:var(--${color})"><b>${label}</b><span class="num">${list} graczy${points ? ` · ${short(points)} pkt` : ''}</span></button>`;
  const picker = state.tab !== 'wzniesienia' ? '' : grouped.matches ? `<div class="pickone"><select id="asc" class="btn" aria-label="Rodzaj wzniesienia"><option value="all">Wszystkie wzniesienia, ${players.filter(p => p.ascension.length).length} graczy</option>${Object.entries(ascensionTypes).map(([type, a]) => `<option value="${type}" ${state.asc === type ? 'selected' : ''}>${a.label}, ${has(type).length} graczy, ${short(has(type).reduce((s, p) => s + p.asc[type].best.total, 0))} pkt</option>`).join('')}</select></div>` : `<div class="picker" aria-label="Rodzaj wzniesienia">${choice('all', 'Wszystkie', 'text', players.filter(p => p.ascension.length).length)}${Object.entries(ascensionTypes).map(([type, a]) => choice(type, a.label, a.color, has(type).length, has(type).reduce((s, p) => s + p.asc[type].best.total, 0))).join('')}</div>`;
  $('#view').innerHTML = `${extraBar()}${picker}${state.tab === 'wzniesienia' && !data.ascensionsKnown ? '<p class="warn empty">Discord nie odpowiada, więc nie wiemy, kto ma rangę wzniesienia.</p>' : ''}${stamp(t)}<div class="tools"><input type="search" id="q" placeholder="Szukaj gracza" aria-label="Szukaj gracza" value="${esc(state.q)}"><select id="filter" class="btn" aria-label="Filtr">${[['all', 'Wszyscy'], ...(t.plain ? [] : [['today', 'Zaktualizowali'], ['stale', 'Czekają']]), ...(t.plain || state.tab === 'wzniesienia' ? [] : [['asc', 'Wzniesienia']]), ...(manager ? [['flag', 'Oznaczeni']] : [])].map(([k, l]) => `<option value="${k}" ${state.filter === k ? 'selected' : ''}>${l}</option>`).join('')}</select><div class="chips">${chip('all', 'Wszyscy')}${t.plain ? '' : chip('today', 'Zaktualizowali dziś') + chip('stale', 'Czekają')}${t.plain || state.tab === 'wzniesienia' ? '' : chip('asc', 'Ze wzniesieniem')}${manager ? chip('flag', '🚩 Oznaczeni') : ''}</div><span class="gap"></span>
  <div class="cols"><button type="button" class="btn" id="cols" aria-expanded="false"></button><div hidden></div></div></div><div class="sheet" tabindex="0" aria-label="Tabela: ${t.label}"></div>`;
  columnButton(t);
  sheet();
}
const stamp = t => { const at = t === tables.ranking ? data.ranking?.at : t === chatTable ? data.chat?.at : null; return at ? `<p class="muted stamp">Stan z: ${when(at)}</p>` : ''; };
const extraBar = () => state.tab !== 'dodatkowe' ? '' : `<div class="sub">${Object.entries(extras).map(([k, l]) => `<button type="button" class="btn" data-extra="${k}" aria-pressed="${state.extra === k}">${l}</button>`).join('')}</div>`;
function techView() {
  const scan = data.clanTech, percent = v => v == null ? '–' : `+${fmt(v)}%`;
  $('#view').innerHTML = `${extraBar()}<div class="war"><section class="panel side"><h2>Bonusy do punktów</h2><p class="muted">Tych wartości używają wszystkie raporty.</p><table class="cmp num"><tbody>${Technology.entries.map(([key, label]) => `<tr><td>${esc(label)}</td><td>${percent(tech[key])}</td></tr>`).join('')}</tbody></table></section>
  <section class="panel wide"><h2>Badania klanu</h2>${scan ? `<p class="muted">Skan: ${when(scan.at)}</p><table class="cmp num"><thead><tr><th>Badanie</th><th>Poziom</th><th>Bonus</th></tr></thead><tbody>${scan.nodes.map(node => `<tr><td>${esc(node.name)}</td><td>${node.level == null ? node.maxed ? 'maks.' : '–' : `${node.level}${node.max ? ` z ${node.max}` : ''}`}</td><td>${percent(node.percent)}</td></tr>`).join('')}</tbody></table>` : '<p>Nie ma jeszcze skanu. Zarząd robi go w aplikacji Botysław Skaner, przyciskiem „Badania klanu”.</p>'}</section></div>`;
}
const missingPanel = () => !data.missing.length ? '' : `<section class="panel full"><h2>Bez wpisu w tym tygodniu: ${data.missing.length}</h2><p class="muted">Raporty nie liczą ich punktów.</p><ul class="names">${data.missing.map(name => `<li>${esc(name)}</li>`).join('')}</ul></section>`;
const catSum = (day, cat) => players.reduce((s, p) => s + (p.days[day - 1].ascensionCategories.includes(cat) ? 0 : p.days[day - 1].categories[cat] ?? 0), 0);
function dash() {
  if (!players.length) { $('#view').innerHTML = `<div class="blank"><h2>Nikt jeszcze nie wpisał zasobów</h2><p>W poniedziałek po resecie gry wszyscy zaczynają od zera. Swoje liczby wpiszesz w Activity „Moje dane”.</p></div><div class="dash">${missingPanel()}</div>`; return; }
  const total = day => players.reduce((s, p) => s + p.d[day - 1], 0), totals = days.map((_, i) => total(i + 1)), top = Math.max(1, ...totals), D = state.day || focusDay;
  const best = [...players].sort((a, b) => b.d[D - 1] - a.d[D - 1]).slice(0, 10), fresh = players.filter(p => p.fresh).length;
  const label = key => { const [, m, d] = key.split('-'); return `${Number(d)}.${m}`; }, tuesday = cycle => new Date(Date.parse(`${cycle}T12:00:00Z`) + 1728e5).toISOString().slice(0, 10);
  const weeks = [...data.weeks.map(w => [label(tuesday(w.cycle)), Math.max(...w.days)]), [label(data.week.from), top]], peak = Math.max(...weeks.map(([, v]) => v)), unit = 10 ** Math.floor(Math.log10(peak)), hi = [1, 2, 5, 10].map(n => n * unit).find(n => n >= peak), X = i => weeks.length === 1 ? 260 : 74 + i * 386 / (weeks.length - 1), Y = v => 150 - v / hi * 130;
  $('#view').innerHTML = `<div class="dash"><div class="facts num">
   <div><b>${short(totals[focusDay - 1])}</b><span class="muted">punktów możliwych ${today === focusDay ? 'dziś' : `w dniu ${focusDay}`}</span></div><div><b>${players.length}${members == null ? '' : ` z ${members}`}</b><span class="muted">graczy wpisało zasoby</span></div>
   <div><b>${fresh} z ${players.length}</b><span class="muted">zaktualizowało dziś</span></div><div><b>Dzień ${totals.indexOf(top) + 1}</b><span class="muted">najmocniejszy, ${short(top)}</span></div></div>
  <section class="panel wide"><h2>Punkty klanu na każdy dzień</h2><p class="muted">Dni liczymy osobno z tych samych zasobów. Kliknij dzień, aby zmienić listę obok.</p>
   <div class="columns num">${totals.map((sum, i) => `<button data-day="${i + 1}" aria-pressed="${i + 1 === D}" aria-label="Dzień ${i + 1}: ${fmt(sum)}" data-tip="${esc(`Dzień ${i + 1}, ${days[i]}: ${fmt(sum)}\n` + cats.filter(([c]) => catSum(i + 1, c)).map(([c, l]) => `${l}: ${fmt(catSum(i + 1, c))}`).join('\n'))}"><b>${short(sum)}</b>${cats.map(([c, , color]) => { const v = catSum(i + 1, c); return v ? `<i style="--c:var(--${color});height:${v / top * 190}px"></i>` : ''; }).join('')}</button>`).join('')}</div>
   <div class="axis">${days.map((d, i) => `<span>${d}${i + 1 === today ? ' (dziś)' : ''}</span>`).join('')}</div><div class="legend">${cats.map(([, l, c]) => `<span style="--c:var(--${c})">${l}</span>`).join('')}</div></section>
  <section class="panel side"><h2>Najwięcej punktów, dzień ${D}</h2><p class="muted">Kliknij gracza, aby otworzyć kartę.</p><div class="bars num">${best.map(p => `<button data-player="${p.id}"><span>${esc(p.name)}${mark(p.id)}</span><i style="width:${p.d[D - 1] / Math.max(1, best[0].d[D - 1]) * 100}%"></i><span>${short(p.d[D - 1])}</span></button>`).join('')}</div></section>
  <section class="panel wide"><h2>Najmocniejszy dzień klanu, tydzień po tygodniu</h2><p class="muted">${data.weeks.length ? 'Punkty możliwe, nie wynik z gry.' : 'To pierwszy tydzień z zapisem. Kolejne punkty wykresu dojdą po każdym resecie.'}</p>
   <svg viewBox="0 0 480 178" role="img" aria-label="${weeks.map(([d, v]) => `${d}: ${short(v)}`).join(', ')}">${[0, hi / 2, hi].map(v => `<line x1="62" x2="470" y1="${Y(v)}" y2="${Y(v)}" stroke="#36363b"/><text x="56" y="${Y(v) + 4}" fill="#aaa6a0" font-size="11" text-anchor="end">${short(v)}</text>`).join('')}
   <polyline fill="none" stroke="#338ced" stroke-width="2" stroke-linejoin="round" points="${weeks.map(([, v], i) => `${X(i)},${Y(v)}`).join(' ')}"/>${weeks.map(([d, v], i) => `<g data-tip="Tydzień od ${d}: ${fmt(v)}"><circle cx="${X(i)}" cy="${Y(v)}" r="16" fill="transparent"/><circle cx="${X(i)}" cy="${Y(v)}" r="4.5" fill="#338ced" stroke="#1c1c1f" stroke-width="2"/></g><text x="${X(i)}" y="170" fill="#aaa6a0" font-size="11" text-anchor="middle">${d}</text>`).join('')}</svg></section>
  <section class="panel side"><h2>Czekają na aktualizację</h2><p class="muted">Najdłużej bez nowych danych.</p><div class="bars">${players.filter(p => !p.fresh).sort((a, b) => b.hours - a.hours).slice(0, 7).map(p => `<button data-player="${p.id}" style="grid-template-columns:1fr auto"><span>${esc(p.name)}${mark(p.id)}</span><span class="muted">${ago(p.hours)}</span></button>`).join('') || '<p>Wszyscy podali dziś dane.</p>'}</div></section>${missingPanel()}</div>`;
}
function card(id, other = '') {
  const a = byId(id), b = other === '' ? null : byId(other);
  if (!a) {
    $('#card').innerHTML = `<div class="cardhead"><h2>${esc(nameOf(id))}</h2><button type="button" class="btn" id="close">Zamknij</button></div><p>Bot nie ma zasobów tej osoby z tego tygodnia${id.startsWith('gra:') ? ', bo nazwa z gry nie zgadza się z żadną nazwą na Discordzie' : ''}.</p>${manager ? historyOf(id) : ''}`;
    if (!$('#card').open) $('#card').showModal();
    return;
  }
  const line = (label, get, better = true) => { const x = get(a), y = b && get(b); return `<tr><td>${label}</td><td class="${b && better && x > y ? 'win' : ''}">${fmt(x)}</td>${b ? `<td class="${better && y > x ? 'win' : ''}">${fmt(y)}</td>` : ''}</tr>`; };
  $('#card').innerHTML = `<div class="cardhead"><h2>${esc(a.name)}</h2><select id="other" aria-label="Porównaj z graczem" data-id="${id}"><option value="">Porównaj z…</option>${players.filter(p => p.id !== id).sort((x, y) => x.name.localeCompare(y.name, 'pl')).map(p => `<option value="${p.id}" ${b === p ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select><button class="btn" id="close">Zamknij</button></div>
  <p class="muted">Dane sprzed: ${ago(a.hours).replace(' temu', '')}${a.ascension.length ? ` · wzniesienie: ${asc(a)}` : ''}</p><table class="cmp"><thead><tr><th></th><th>${esc(a.name)}</th>${b ? `<th>${esc(b.name)}</th>` : ''}</tr></thead><tbody>${days.map((d, i) => line(`Dzień ${i + 1}, ${d}${i + 1 === today ? ' (dziś)' : ''}`, p => p.d[i])).join('')}${res.map(c => line(c.label, c.get)).join('')}${Object.entries(ascensionTypes).filter(([t]) => a.asc[t] || b?.asc[t]).map(([t, x]) => line(`Wzniesienie: ${x.label}, punkty`, p => p.asc[t]?.best.total)).join('')}${line('Koszt 5 umiejętności', p => p.skill_cost_x5 ?? 200, false)}${line('Koszt wierzchowca', p => p.mount_cost ?? 50, false)}</tbody></table>${b || !manager ? '' : historyOf(a.id)}`;
  if (!$('#card').open) $('#card').showModal();
}
const render = () => { tabs(); $('#tip').hidden = true; state.tab === 'pulpit' ? dash() : state.tab === 'wojna' ? warView($('#view')) : state.tab === 'podejrzani' ? suspectView($('#view')) : state.tab === 'dodatkowe' && state.extra === 'technologia' ? techView() : tableView(); };
// Repaints after marking somebody, without losing the place in the list.
function refresh(text) {
  const top = $('#view').scrollTop;
  if ($('.sheet')) { tabs(); sheet(); } else { render(); $('#view').scrollTop = top; }
  if (text) toast(text);
}
document.addEventListener('click', async e => {
  if (publishClick(e, source, refresh) || suspectClick(e, refresh)) return;
  if (planClick(e, $('#view'))) return;
  const el = e.target.closest('button,[data-player]'); if (e.target === $('#card')) return $('#card').close(); if (!el) return;
  const d = el.dataset, t = current();
  if (d.tab) { go(d.tab); $(`[data-tab=${d.tab}]`).focus(); }
  else if ('group' in d) { go(lastTable); $('[data-group]').focus(); }
  else if (d.extra) { stopPicking(); state.extra = d.extra; state.filter = 'all'; render(); $(`[data-extra=${d.extra}]`).focus(); }
  else if (d.asc) { stopPicking(); state.asc = d.asc; tableView(); $(`[data-asc=${d.asc}]`).focus(); $(`[data-asc=${d.asc}]`).scrollIntoView({ block: 'nearest', inline: 'center' }); }
  else if (d.day) { state.day = Number(d.day); dash(); }
  else if (d.player) card(d.player);
  else if (d.sort) { t.sort = t.sort[0] === d.sort ? [d.sort, -t.sort[1]] : [d.sort, d.sort === 'name' || d.sort === 'asc' ? 1 : -1]; sheet(); }
  else if (d.filter) { state.filter = d.filter; tableView(); }
  else if (el.id === 'cols') columnMenu(el.getAttribute('aria-expanded') !== 'true');
  else if (el.id === 'allcols') { hideColumns(t, new Set()); columnMenu(true); $('#cols').focus(); }
  else if (el.id === 'close') $('#card').close();
  else if (el.id === 'copy') {
    const cols = t.cols.filter(c => !t.hidden.has(c.key)), list = rows(t);
    const cell = v => typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v ?? '';
    const text = [['Gracz', ...cols.map(c => c.label)], ...list.map(p => [p.name, ...cols.map(c => c.sum || typeof c.get(p) === 'string' ? c.get(p) : c.show(c.get(p)))])].map(r => r.map(cell).join('\t')).join('\n');
    toast(await copy(text) ? `Skopiowano wierszy: ${list.length}` : 'Discord nie pozwolił skopiować. Spróbuj na komputerze w przeglądarce.', false);
  }
});
const menuOpen = () => $('#cols')?.getAttribute('aria-expanded') === 'true';
// Capture: the click may repaint the tools before it gets here.
document.addEventListener('click', e => { if (menuOpen() && !e.target.closest?.('.cols')) columnMenu(false); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && menuOpen()) { columnMenu(false); $('#cols').focus(); } if (e.key === 'Enter' && e.target.matches('td.name')) card(e.target.parentElement.dataset.player); });
document.addEventListener('input', e => { suspectInput(e); if (e.target.id === 'q') { state.q = e.target.value; sheet(); } });
for (const m of [phone, grouped]) m.addEventListener('change', render);
document.addEventListener('change', e => { warChange(e, $('#view')); suspectChange(e, refresh); publishChange(e); if (e.target.id === 'asc') { stopPicking(); state.asc = e.target.value; tabs(); tableView(); $('#asc').focus(); } if (e.target.id === 'table') go(e.target.value); if (e.target.id === 'heat') { state.heat = e.target.checked; sheet(); } if (e.target.id === 'filter') { state.filter = e.target.value; tableView(); } const c = e.target.dataset.col; if (c) { const hidden = new Set(current().hidden); if (e.target.checked) hidden.delete(c); else hidden.add(c); hideColumns(current(), hidden); } if (e.target.id === 'other') card(e.target.dataset.id, e.target.value); });
document.addEventListener('pointermove', e => { const el = e.target.closest?.('[data-tip]'), tip = $('#tip'); tip.hidden = !el; if (!el) return; tip.textContent = el.dataset.tip; tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`; tip.style.top = `${Math.max(8, Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8))}px`; });
initHelp(() => help(state.tab === 'wojna' ? warScreen() : state.tab === 'dodatkowe' ? state.extra : state.tab, manager));

/** Discord may block the clipboard inside an Activity; the older way still works in some of its apps. */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const area = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  return done;
}
let loaded = 0;
function accept(next) {
  load(next);
  loaded = Date.now();
  const date = (key, options) => new Date(`${key}T12:00:00Z`).toLocaleDateString('pl-PL', options);
  $('#week').textContent = `Wojna ${date(data.week.from, { day: 'numeric', month: 'long' })} – ${date(data.week.to, { day: 'numeric', month: 'long' })}`;
}
/** Repaints with the filter, sorting, picked players, scrolling and focus as they were. */
function repaint(changed) {
  const view = $('#view'), active = document.activeElement, scrolls = [...document.querySelectorAll(boxes)].map(el => [el.scrollLeft, el.scrollTop]);
  const attribute = [...active.attributes].find(({ name }) => name.startsWith('data-'));
  const same = active.id ? `#${active.id}` : active.matches('td.name') ? `[data-player="${CSS.escape(active.parentElement.dataset.player)}"] td.name` : attribute && `${active.localName}[${attribute.name}="${CSS.escape(attribute.value)}"]`;
  const inTools = view.contains(active) && active.matches('input,select') || menuOpen(), top = view.scrollTop;
  // The search field and the open column menu stay untouched, only the table below them changes.
  if ($('.sheet') && inTools) { tabs(); sheet(); } else render();
  view.scrollTop = top;
  document.querySelectorAll(boxes).forEach((el, i) => { if (scrolls[i]) [el.scrollLeft, el.scrollTop] = scrolls[i]; });
  if (same && document.activeElement !== active) $(same)?.focus({ preventScroll: true });
  for (const row of document.querySelectorAll('tr[data-player]')) if (changed.has(row.dataset.player)) row.classList.add('justnow');
}
/** New numbers appear by themselves within seconds, but never under a finger, an open window or somebody who is just typing. */
function follow() {
  let busy = false, stale = false, tick = 0, moved = 0, used = Date.now(), held = false;
  const calm = () => { const quiet = Date.now() - Math.max(moved, 0);
    return !held && quiet > 1000 && !document.querySelector('dialog[open]') && (quiet > 15000 || !document.activeElement?.matches('select,input:not(#q):not([type=checkbox])')); };
  for (const type of ['pointerdown', 'keydown', 'input', 'scroll']) addEventListener(type, () => { moved = used = Date.now(); }, true);
  addEventListener('pointerdown', () => { held = true; }, true);
  for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, () => { held = false; }, true);
  const look = async () => {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const every = Date.now() - used > 600000 ? 30 : 5;
      // Names and roles come from Discord and are not part of the version, so everything is read again every three minutes.
      if (!stale && tick++ % every === 0) stale = Date.now() - loaded > 180000 || (await call('version.json')).version !== data.version;
      if (stale && calm()) {
        const before = new Map(players.map(p => [p.id, p.updatedAt]));
        const next = await call('data');
        // Somebody may have opened a window or started typing while the answer was on its way.
        if (calm()) {
          accept(next);
          stale = false;
          const top = moved;
          repaint(new Set(players.filter(p => before.get(p.id) !== p.updatedAt).map(p => p.id)));
          requestAnimationFrame(() => { moved = top; });
        }
      }
    } catch (error) { tick = 1; console.warn('Refresh failed:', explain(error)); }
    busy = false;
  };
  setInterval(look, 1000);
  document.addEventListener('visibilitychange', () => { tick = 0; look(); });
}
start(async () => {
  accept(await call('data'));
  render();
  follow();
});
