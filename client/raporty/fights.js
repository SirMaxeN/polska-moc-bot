import { WarReport } from '../../src/discord/WarReport.js';
import { warDaySixCeiling } from '../../src/domain/WarDaySix.js';
import { noEdits, solveWar, unpackFights, warOutcome } from '../../src/domain/WarEdits.js';
import { call, copy, explain, toast } from '../shared/discord.js';
import { when } from '../shared/format.js';
import { data, esc, fmt, identify, manager } from './store.js';
import { flagTool, mark } from './suspects.js';

const $ = selector => document.querySelector(selector);
const pct = x => x > 0 && x < .01 ? '<1%' : x > .99 && x < 1 ? '>99%' : `${Math.round(x * 100)}%`;
const narrow = matchMedia('(max-width:760px)'), firstRows = 12;
const wars = new Map(), failed = new Set();
let chosen = null, side = 'ours', risky = false, every = false, weeks = null, picked = false;
// Manual choices live on this device until management publishes them.
let edits = noEdits(), history = [], draft = null, note = '';

const dayName = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
/** This week's list, or its preview. Older wars open only when somebody picks them. */
const currentWar = () => data.wars.find(item => item.id === 'now') ?? data.wars.find(item => item.id === 'preview');
const editable = () => manager && chosen === 'now';
const keyOf = e => JSON.stringify([[...e.pins].sort(), [...e.out].sort(), [...e.skip].sort()]);
const count = () => edits.pins.length + edits.out.length + edits.skip.length;
const changed = () => { const w = wars.get('now'); return !w.published?.current || keyOf(edits) !== keyOf(w.edits); };
const memory = { key: w => `raporty-szkic-${w.base}`,
  read(w) { try { return JSON.parse(localStorage.getItem(this.key(w))); } catch { return null; } },
  write(w, value) { try { if (value) localStorage.setItem(this.key(w), JSON.stringify(value)); else localStorage.removeItem(this.key(w)); } catch { /* a private window keeps the draft only on screen */ } } };

/** The same solver as the bot's list in Discord, so both always show the same pairs. */
function solve(w, choices) {
  const solved = solveWar(w.model, choices), names = new Map(solved.enemies.map(enemy => [enemy.name, enemy]));
  const power = new Map(w.ours.map(player => [player.name, player.power]));
  const rows = solved.plan.assignments.map(item => {
    const reserve = solved.reserve(item), main = reserve ? null : item.main;
    return { ...item, main, reserve, id: identify(item.name), power: power.get(item.name), fight: item.matchups.find(fight => fight.name === main) };
  });
  // Everybody on the same rival is marked.
  const groups = new Map();
  for (const row of rows) if (row.main) groups.set(row.main, [...groups.get(row.main) ?? [], row]);
  for (const row of rows) row.clash = (groups.get(row.main) ?? []).filter(other => other !== row).map(other => other.name);
  const best = solved.enemies.map(enemy => ({ ...names.get(enemy.name), hunters: rows.map(row => ({ ...row.matchups.find(fight => fight.name === enemy.name), name: row.name })).filter(fight => fight.trials).sort((x, y) => y.probability - x.probability) }));
  return { ...w, rows, best, rivals: solved.enemies, left: solved.tooStrong.map(enemy => enemy.name), ...warOutcome(solved), ceiling: warDaySixCeiling(w.ours.length, w.enemies.length),
    clashes: [...groups].filter(([, group]) => group.length > 1).map(([name, group]) => ({ name, who: group.map(row => row.name) })) };
}
function accept(w) {
  w.model = { ours: w.ours, enemies: w.enemies, own_bonus: w.own_bonus, enemy_bonus: w.enemy_bonus, plan: { type: 'simulation', assignments: unpackFights(w.fights, w.enemies) } };
  w.auto = solve(w, noEdits());
  w.shown = solve(w, w.edits);
  wars.set(w.id, w);
  if (w.id === 'now' && manager) { edits = memory.read(w) ?? w.edits; history = []; draft = keyOf(edits) === keyOf(w.edits) ? w.shown : solve(w, edits); }
}
async function fetchWar(id) { accept(await call(`war/${id}`)); }

/** Loads the chosen war when it is not here yet or the server has a newer one. */
export function openFights(done) {
  const list = data.wars;
  if (!picked || !list.some(item => item.id === chosen)) { const id = currentWar()?.id ?? null; if (id !== chosen) { chosen = id; note = ''; } picked = false; }
  if (!weeks) { weeks = []; call('weeks').then(result => { weeks = result.weeks; done(); }).catch(() => { weeks = null; }); }
  const known = wars.get(chosen), entry = list.find(item => item.id === chosen);
  if (!chosen || failed.has(chosen) || known && known.version === entry.version) return;
  if (known) wars.delete(chosen);
  const id = chosen;
  failed.add(id);
  fetchWar(id).then(() => { wars.get(id).version = entry.version; failed.delete(id); }).catch(error => { toast(explain(error), true); setTimeout(() => failed.delete(id), 5000); }).then(done);
}

const colour = v => v >= .5 ? `color-mix(in srgb,#338ced ${(v - .5) * 200}%,#383838)` : `color-mix(in srgb,#eb6263 ${(.5 - v) * 200}%,#383838)`;
const odds = p => `<span class="odds" style="--c:${p >= .5 ? '#338ced' : '#eb6263'}"><span><i style="width:${p * 100}%"></i></span>${pct(p)}</span>`;
const byPower = (w, row, rival) => {
  const boost = b => Math.sqrt((1 + b.damage / 100) * (1 + b.health / 100)), enemy = w.enemies.find(item => item.name === rival);
  const d = row.power * boost(w.own_bonus) / (enemy.power * boost(w.enemy_bonus)) - 1;
  return `<span class="odds bypower">moc ${d >= 0 ? '+' : '−'}${fmt(Math.abs(d * 100))}%</span>`;
};
const button = (label, kind, who = '', to = '', cls = '') => `<button type="button" class="btn ${cls}" data-act="${kind}" data-who="${esc(who)}" data-to="${esc(to)}">${label}</button>`;
const label = item => item.id === 'preview' ? 'PODGLĄD na tę niedzielę' : item.id === 'now' ? `Aktualna: niedziela, ${dayName(item.day)}` : `Archiwum: niedziela, ${dayName(item.day)}`;
const sundays = () => weeks?.length ? `<section class="panel full"><h2>Niedziela po niedzieli</h2><p class="muted">Pary z przewagą według symulacji. Prawdziwych wyników walk bot jeszcze nie zna.</p><div class="bars num">${weeks.map(x => `<button type="button" data-pick="${esc(x.id)}"><span>${dayName(x.day)}</span><i style="width:${x.good / Math.max(1, x.of) * 100}%"></i><span>${x.good} z ${x.of}</span></button>`).join('')}</div></section>` : '';

export function fightsView() {
  if (!data.wars.length) return `<section class="panel full"><h2>Nie ma jeszcze żadnej listy</h2><p>${manager ? 'Zeskanuj oba klany w aplikacji Botysław Skaner. Lista pojawi się tutaj jako szkic, a klan zobaczy ją dopiero po publikacji.' : 'Zarząd opublikuje tu listę na niedzielną wojnę.'}</p></section>`;
  const select = `<select class="btn" id="war" aria-label="Lista wojenna">${currentWar() ? '' : `<option value="" ${chosen ? '' : 'selected'}>Brak aktualnej listy</option>`}${data.wars.map(item => `<option value="${esc(item.id)}" ${item.id === chosen ? 'selected' : ''}>${label(item)}</option>`).join('')}</select>`;
  if (!chosen) return `<div class="full listbar">${select}</div><section class="panel full"><h2>Nie ma jeszcze listy na tę wojnę</h2><p>${manager ? 'Zeskanuj oba klany w aplikacji Botysław Skaner. Podgląd albo szkic pojawi się tutaj.' : 'Pojawi się tutaj, gdy zarząd zrobi podgląd albo opublikuje listę.'}</p><p class="muted">Poprzednie wojny wybierzesz z listy powyżej.</p></section>${sundays()}`;
  const loaded = wars.get(chosen);
  if (!loaded) return `<div class="full listbar">${select}</div><section class="panel full"><p>Wczytuję listę…</p></section>`;
  const edit = editable(), w = edit ? draft : loaded.shown, first = loaded.auto, weak = enemy => (enemy.hunters[0]?.probability ?? 0) < .5;
  const hard = w.best.filter(weak), bots = first.best.filter(weak).length;
  const mine = w.rows.map(r => ({ r, p: r.fight && !r.fight.error ? r.fight.probability : null })).filter(x => !risky || x.r.clash.length || !x.r.main || x.p != null && x.p < .5)
    .sort((a, b) => !!b.r.clash.length - !!a.r.clash.length || a.r.clash.length && a.r.main.localeCompare(b.r.main) || (a.p ?? -1) - (b.p ?? -1));
  const attackers = e => w.rows.filter(r => r.main === e.name).map(r => r.name);
  const theirs = w.best.filter(e => !risky || attackers(e).length > 1 || weak(e));
  const alt = r => r.alternatives.map(name => { const fight = r.matchups.find(m => m.name === name); return fight.error ? name : `${name} ${pct(fight.probability)}`; }).join(', ') || 'brak pewniejszego celu';
  const aim = r => r.main ? esc(r.main) : r.reserve ? 'rezerwa' : 'bez celu';
  const list = side === 'ours' ? mine.map(({ r, p }) => `<button type="button" class="pair${r.clash.length ? ' clash' : ''}" data-fighter="${esc(r.name)}"><b>${esc(r.name)}${mark(r.id)}${r.manual ? ' <span class="tag">Ręcznie</span>' : ''}</b><span class="to">→ ${aim(r)}</span>${p == null ? r.main ? byPower(w, r, r.main) : '<span></span>' : odds(p)}<span class="alt muted">${r.clash.length ? `<strong>⚠ Ten sam cel ma też: ${esc(r.clash.join(', '))}.</strong> ` : ''}Zapas: ${esc(alt(r))}</span></button>`)
    : theirs.map(e => `<button type="button" class="pair${attackers(e).length > 1 ? ' clash' : ''}" data-rival="${esc(e.name)}"><b>${esc(e.name)}</b><span class="to">${attackers(e).length > 1 ? '⚠ atakują' : 'atakuje'}: ${esc(attackers(e).join(', ') || 'nikt')}</span>${e.hunters.length ? odds(e.hunters[0].probability) : '<span></span>'}<span class="alt muted">Najlepsi: ${e.hunters.slice(0, 3).map(h => `${esc(h.name)} ${pct(h.probability)}`).join(', ') || 'brak symulacji'}</span></button>`);
  const delta = (now, then) => edit && now !== then ? ` <em>automat: ${then}</em>` : '';
  const kind = loaded.preview ? w.realTech ? 'Podgląd' : 'Podgląd bez tech' : chosen !== 'now' ? 'Archiwalna' : !manager ? 'Oficjalna' : !loaded.published ? 'Szkic' : changed() ? 'Zmiany nieopublikowane' : 'Opublikowana';
  const press = (k, v, on, text) => `<button type="button" class="btn" data-${k}="${v}" aria-pressed="${on}">${text}</button>`;
  const bonus = (text, a, b) => `<tr><td>${text}</td><td class="${a > b ? 'win' : ''}">+${fmt(a)}%</td><td class="${b > a ? 'win' : ''}">+${fmt(b)}%</td></tr>`;
  const level = (n, plus = '') => n == null ? '–' : `+${n}${plus}`;
  return `<div class="full listbar">${select}
   <div><b>${esc(w.own ?? 'Nasz klan')} i ${esc(w.foe ?? 'rywal')}</b> <span class="tag ${loaded.preview || edit && changed() ? 'draft' : ''}">${kind}</span><p class="muted">Skan: ${when(w.at)}. ${w.simulated ? `Pełne profile: ${w.complete[0]} z ${w.ours.length} naszych, ${w.complete[1]} z ${w.enemies.length} rywali.` : 'Bez symulacji walk, pary dobrane według mocy.'}${w.realTech || loaded.preview ? '' : ' Zakładamy, że rywal ma nasze bonusy.'}</p></div></div>
  ${loaded.preview ? `<div class="full preview"><b>PODGLĄD${w.realTech ? '' : ' · BEZ TECH'}</b><p>${w.realTech ? 'To jeszcze nie jest oficjalna lista. Cele mogą się zmienić.' : 'To jeszcze nie jest oficjalna lista. Nie uwzględnia technologii: obu klanom liczymy takie same bonusy, więc szanse i cele mogą się zmienić.'}</p></div>` : chosen !== 'now' ? `<p class="full warn">To archiwalna lista z ${dayName(w.day)}, nie na tę wojnę.</p>` : ''}
  ${edit && loaded.published && !loaded.published.current ? '<p class="full warn">⚠ Jest nowszy skan niż lista, którą widzi klan. Ręczne zmiany przeniosły się na nowy skan. Sprawdź listę i opublikuj ją jeszcze raz.</p>' : ''}
  <div class="facts full num"><div><b>${w.good} z ${w.ceiling.resetAt}${delta(w.good, first.good)}</b><span class="muted">par z przewagą, tylu trzeba do resetu</span></div><div><b>≈ ${Math.round(w.wins)}${delta(Math.round(w.wins), Math.round(first.wins))}</b><span class="muted">wygranych w pierwszym ataku</span></div><div><b>${hard.length}${delta(hard.length, bots)}</b><span class="muted">rywali bez pewnego pogromcy</span></div><div><b>${w.brawl ? `${pct(Math.min(...w.brawl))}–${pct(Math.max(...w.brawl))}` : '–'}</b><span class="muted">${w.brawl ? `szansa na wygraną bitkę${edit && edits.out.length ? ' w pełnym składzie' : ''}` : 'szansa na bitkę, brakuje profili'}</span></div></div>
  ${edit ? changes() : ''}
  <section class="panel full"><h2>Kto kogo atakuje</h2><p class="muted">${side === 'ours' ? edit ? 'Od najsłabszej szansy. Kliknij gracza, aby zmienić mu cel albo go wykluczyć.' : 'Od najsłabszej szansy. Kliknij gracza, aby zobaczyć jego wszystkie cele.' : 'Od najsilniejszego. Szansa dotyczy naszego najlepszego gracza na tego rywala.'}${w.left.length ? ` Zbyt silni, pomijamy: ${esc(w.left.join(', '))}. Rezerwa dobija rywali po nieudanych atakach.` : ''}</p>${w.clashes.length ? `<p class="warn">⚠ Wspólny cel: ${w.clashes.map(c => `${esc(c.name)} (${esc(c.who.join(', '))})`).join('; ')}</p>` : ''}<div class="listtools">${press('side', 'ours', side === 'ours', 'Nasi')}${press('side', 'theirs', side === 'theirs', 'Rywale')}<span></span>${press('risky', risky ? 0 : 1, risky, 'Tylko ryzykowne')}</div><div class="pairs num">${(narrow.matches && !every ? list.slice(0, firstRows) : list).join('') || '<p>Nie ma tu nic ryzykownego.</p>'}</div>${narrow.matches && list.length > firstRows ? `<button type="button" class="btn more" data-every>${every ? 'Pokaż mniej' : `Pokaż wszystkie (${list.length})`}</button>` : ''}</section>
  ${w.simulated ? `<section class="panel full"><h2>Mapa szans: wszyscy na wszystkich</h2><p class="muted">Wiersz to nasz gracz, kolumna to rywal w kolejności z gry. Biała ramka to przydzielona para, puste pole to brak profilu. Wybierz wiersz, aby zobaczyć liczby.</p><div class="scale">porażka <i></i> wygrana</div>
  <div class="map" tabindex="0" aria-label="Mapa szans"><table><tbody>${w.rows.map(r => `<tr data-fighter="${esc(r.name)}"><td>${esc(r.name)}</td>${r.matchups.map(m => `<td class="${m.name === r.main ? 'main' : ''}" ${m.error ? '' : `style="background:${colour(m.probability)}"`} data-tip="${esc(r.name)} → ${esc(m.name)}: ${m.error ? 'brak profilu' : pct(m.probability)}"></td>`).join('')}</tr>`).join('')}</tbody></table></div></section>` : ''}
  <section class="panel side"><h2>Bonusy wojenne</h2><p class="muted">${loaded.preview && !w.realTech ? 'W podglądzie obie strony mają te same bonusy.' : 'Technologia klanu odczytana ze skanu.'}</p><table class="cmp num"><thead><tr><th></th><th>My</th><th>Rywal</th></tr></thead><tbody>${bonus('Obrażenia', w.own_bonus.damage, w.enemy_bonus.damage)}${bonus('Zdrowie', w.own_bonus.health, w.enemy_bonus.health)}</tbody></table></section>
  ${w.hint.length ? `<section class="panel wide"><h2>Co dałby lepszy tech</h2><p class="muted">Ile poziomów brakuje, aby ktoś z nas miał co najmniej 50% szans.</p><table class="cmp num"><thead><tr><th></th><th>Obrażenia</th><th>Zdrowie</th><th>Po równo</th></tr></thead><tbody>${w.hint.map(({ name, damage, health, both }) => { const least = Math.min(...[damage, health, both && both * 2].filter(Boolean)); return `<tr><td>${esc(name)}<small class="muted">${Number.isFinite(least) ? `od ${fmt(least * WarReport.TECH_GEMS_PER_LEVEL)} diamentów` : 'nawet najwyższy tech nie wystarczy'}</small></td><td>${level(damage, ' poz.')}</td><td>${level(health, ' poz.')}</td><td>${both ? `+${both} i +${both}` : '–'}</td></tr>`; }).join('')}</tbody></table></section>` : ''}
${sundays()}`;
}
function changes() {
  if (!count()) return '';
  const line = (text, action) => `<li><span>${text}</span>${action}</li>`;
  return `<section class="panel full"><h2>Ręczne zmiany</h2><p class="muted">Resztę par bot dobiera sam wokół tych zmian. Do publikacji pamięta je tylko to urządzenie.</p><ul class="edits">${edits.pins.map(([name, rival]) => line(`<b>${esc(name)}</b> → ${esc(rival)}`, button('Zwolnij', 'unpin', name))).join('')}${edits.out.map(name => line(`<b>${esc(name)}</b> nie bierze udziału`, button('Przywróć', 'back', name))).join('')}${edits.skip.map(name => line(`<b>${esc(name)}</b> pominięty jako cel`, button('Przywróć', 'unskip', name))).join('')}</ul>${count() > 1 ? button('Usuń wszystkie ręczne zmiany', 'clear') : ''}</section>`;
}
/** The list may be sent again without changes, for example when it was first published without a message. */
const publishLabel = () => !wars.get('now').published ? 'Opublikuj' : changed() ? 'Opublikuj zmiany' : 'Opublikuj jeszcze raz';
export function publishBar() {
  const w = wars.get('now');
  if (chosen !== 'now' || !w) return '';
  const game = button('Kopiuj do gry', 'game', '', '', 'game');
  if (!editable()) return `<div class="pubbar"><div><b>Lista na czat w grze</b><span class="muted">Krótkie części do wklejenia.</span></div>${game}</div>`;
  const n = count(), at = w.published && when(w.published.at), state = !w.published ? `Szkic${n ? `, ręczne zmiany: ${n}` : ' prosto ze skanu'}` : 'Opublikowana';
  return `<div class="pubbar"><div><b>${state}</b><span class="muted" role="status">${esc(note) || (!w.published ? 'Klan jeszcze jej nie widzi.' : changed() ? 'Twoje zmiany czekają na publikację.' : `Klan widzi tę wersję, ${at}.`)}</span></div>${history.length ? '<button type="button" class="btn" data-act="undo">Cofnij</button>' : ''}${game}<button type="button" class="btn go" data-act="ask">${publishLabel()}</button></div>`;
}

const dialog = html => { const card = $('#card'); card.innerHTML = html; if (!card.open) card.showModal(); card.scrollTop = 0; };
const head = title => `<div class="cardhead"><h2>${title}</h2><button type="button" class="btn" id="close">Zamknij</button></div>`;
const view = () => editable() ? draft : wars.get(chosen).shown;
// One row per possible opponent; the second line says who has that rival (or which rival that player has) now.
const choice = (name, now, chance, sort, who, to, on, manual) => ({ sort, html: `<tr class="${on ? 'on' : ''}"><td>${esc(name)}<small class="muted">${now}</small></td><td>${chance}</td>${editable() ? `<td>${on && manual ? 'Ręcznie' : button(on ? 'Zostaw' : 'Przypisz', 'pin', who, to)}</td>` : ''}</tr>` });
const table = (title, list) => `<table class="cmp num choose"><thead><tr><th>${title}</th><th>Szansa</th>${editable() ? '<th></th>' : ''}</tr></thead><tbody>${list.sort((a, b) => b.sort - a.sort).map(x => x.html).join('')}</tbody></table>`;
const holder = (w, rival) => { const list = w.rows.filter(r => r.main === rival); return list.length ? `${list.length > 1 ? 'atakują' : 'atakuje'}: ${esc(list.map(r => r.name).join(', '))}` : 'nikt nie atakuje'; };
const chance = (w, r, fight) => fight.error ? byPower(w, r, fight.name) : pct(fight.probability);
function fighter(name) {
  const w = view(), r = w.rows.find(row => row.name === name), edit = editable();
  dialog(`${head(esc(r.name))}<p>${r.main ? `Cel: <b>${esc(r.main)}</b>${r.manual ? ', wybrany ręcznie' : ''}.` : r.reserve ? 'Rezerwa: dobija rywali po nieudanych atakach.' : 'Bez celu.'}${r.fight?.error ? ' Brak pełnego profilu, więc zamiast szans widać różnicę mocy.' : ''}${edit && r.main && !r.manual ? ' „Zostaw” zatrzyma ten cel przy kolejnych zmianach.' : ''}${r.alternatives.length ? ` Zapas: ${esc(r.alternatives.join(', '))}.` : ''}</p>
    <div class="cardtools">${edit && r.manual ? button('Niech wybierze bot', 'unpin', name) : ''}${edit ? button('Wyklucz z bitwy', 'out', name) : ''}${flagTool(r.id)}</div>
    ${table('Rywal', r.matchups.map((fight, j) => choice(fight.name, holder(w, fight.name), chance(w, r, fight), fight.error ? -1 - j : fight.probability, name, fight.name, fight.name === r.main, r.manual)))}`);
}
function rival(name) {
  const w = view();
  dialog(`${head(esc(name))}<p>Teraz ${holder(w, name)}.</p>${editable() ? `<div class="cardtools">${button('Pomiń tego rywala', 'skip', name)}</div>` : ''}
    ${table('Nasz gracz', w.rows.map(r => { const fight = r.matchups.find(m => m.name === name) ?? { name, error: true }; return choice(r.name, r.main ? `cel: ${esc(r.main)}` : r.reserve ? 'rezerwa' : 'bez celu', chance(w, r, fight), fight.error ? -1 : fight.probability, r.name, name, r.main === name, r.manual); }))}`);
}
function ask() {
  const w = draft, weak = w.rows.filter(r => r.fight && !r.fight.error && r.fight.probability < .5).length, idle = w.rows.filter(r => !r.main && !r.reserve).length, published = wars.get('now').published, again = published && !changed();
  dialog(`${head(again ? 'Opublikować listę jeszcze raz?' : published ? 'Opublikować zmiany?' : 'Opublikować listę?')}<ul class="check"><li>Walczy ${w.rows.length} z ${w.ours.length} naszych.${edits.out.length ? ` Poza bitwą: ${esc(edits.out.join(', '))}.` : ''}</li><li>Pary z przewagą: ${w.good}. Poniżej 50% szans: ${weak}.</li>${w.clashes.length ? `<li class="warn">⚠ Wspólny cel: ${w.clashes.map(c => `${esc(c.name)} (${esc(c.who.join(', '))})`).join('; ')}</li>` : ''}${idle ? `<li>Bez celu: ${idle}.</li>` : ''}<li>Pary ustawione ręcznie: ${edits.pins.length}.</li></ul>
    <label class="ping"><input type="checkbox" id="post" checked><span>Wyślij listę na kanał przypomnień</span></label>
    <label class="ping"><input type="checkbox" id="ping" ${again ? '' : 'checked'}><span>Powiadom przy tym @everyone</span></label><p class="muted" id="sendinfo"></p>
    <label class="note">Dodatkowa treść nad listą (niewymagana)<textarea id="intro" rows="3" maxlength="500"></textarea></label>
    <div class="cardtools">${button(publishLabel(), 'publish', '', '', 'go')}</div>`);
  sendInfo();
}
/** Short messages for the in-game chat, as in /copy war-list: always the version the clan sees. */
let parts = [];
function gameCopy() {
  const w = wars.get('now');
  if (manager && !w.published?.current) { dialog(`${head('Kopiuj do gry')}<p>${w.published ? 'Jest nowszy skan niż opublikowana lista.' : 'Ta lista nie jest jeszcze opublikowana.'} Najpierw ją opublikuj, żeby w grze i na Discordzie była ta sama wersja.</p>`); return; }
  parts = WarReport.packPairs(w.shown.rows);
  dialog(`${head('Kopiuj do gry')}<p class="muted">Czat w grze przyjmuje 280 znaków, więc lista ma części: ${parts.length}. Skopiuj część, wklej ją w grze i wróć po następną.</p>${editable() && changed() ? '<p class="warn">⚠ Kopiujesz listę opublikowaną, bez Twoich nowych zmian.</p>' : ''}
    <ol class="gameparts">${parts.map((part, i) => `<li><div><b>Część ${i + 1} z ${parts.length}</b>${button('Kopiuj', 'part', i, '', i ? '' : 'go')}</div><pre>${esc(part)}</pre></li>`).join('')}</ol>`);
}
// Windows stores a line break as CR and LF, and the game starts a new line for each of them. A lone CR is left as it is.
const forGame = text => /Windows/.test(navigator.userAgent) ? text.replaceAll('\n', '\r') : text;
async function copyPart(el) {
  if (!await copy(forGame(parts[Number(el.dataset.who)]))) { toast('Discord nie pozwolił skopiować. Zaznacz tekst i skopiuj go ręcznie.', true); return; }
  // The next part gets the strong colour, so nobody loses the place after coming back from the game.
  el.textContent = '✓ Skopiowano';
  el.classList.remove('go');
  el.dataset.done = '';
  document.querySelectorAll('.gameparts .go').forEach(button => button.classList.remove('go'));
  const all = [...document.querySelectorAll('.gameparts .btn')];
  all.find((button, i) => i > all.indexOf(el) && !('done' in button.dataset))?.classList.add('go');
}
function sendInfo() {
  const post = $('#post').checked, ping = $('#ping');
  ping.disabled = !post;
  $('#intro').disabled = !post;
  if (!post) ping.checked = false;
  $('#sendinfo').textContent = !post ? 'Na kanale nic się nie pojawi. Listę będzie widać tylko w raporcie i w /report war-list.' : ping.checked ? 'Lista pojawi się na kanale i wszyscy dostaną powiadomienie.' : 'Lista pojawi się na kanale po cichu, nikt nie dostanie powiadomienia.';
}
function change(kind, who, to) {
  const w = wars.get('now');
  if (kind === 'undo') {
    if (!history.length) return;
    edits = history.pop();
    note = 'Cofnięto ostatnią zmianę.';
  } else {
    const without = (list, name) => list.filter(item => item !== name), pins = edits.pins.filter(([name, rivalName]) => kind === 'skip' ? rivalName !== who : name !== who);
    const next = { pin: { ...edits, pins: [...pins, [who, to]] }, unpin: { ...edits, pins }, out: { ...edits, pins, out: [...edits.out, who] }, back: { ...edits, out: without(edits.out, who) },
      skip: { ...edits, pins, skip: [...edits.skip, who] }, unskip: { ...edits, skip: without(edits.skip, who) }, clear: noEdits() }[kind];
    if (next.out.length >= w.ours.length || next.skip.length >= w.enemies.length) { toast('Na liście musi zostać ktoś do walki.', true); return; }
    history.push(edits);
    edits = next;
    note = '';
  }
  const before = new Map(draft.rows.map(r => [r.name, r.main]));
  draft = solve(w, edits);
  memory.write(w, keyOf(edits) === keyOf(w.edits) ? null : edits);
  if (note) return;
  const moved = draft.rows.filter(r => r.name !== who && before.has(r.name) && before.get(r.name) !== r.main).length;
  note = moved ? `Cel zmienił się też u innych: ${moved}.` : 'Cele innych bez zmian.';
}
async function publish(el, redraw) {
  const w = wars.get('now'), post = $('#post').checked, ping = $('#ping').checked;
  el.disabled = true;
  try {
    const result = await call('war/publish', { base: w.base, published: w.published?.id ?? null, edits, post, ping, intro: $('#intro').value }, 60000);
    memory.write(w, null);
    accept({ ...result.war, version: `${result.war.base}:${result.war.published.id}` });
    const entry = data.wars.find(item => item.id === 'now');
    Object.assign(entry, { published: true, version: `${result.war.base}:${result.war.published.id}` });
    weeks = null;
    note = !post ? 'Opublikowana w raporcie. Na kanał nic nie wysłano.' : result.notified ? 'Wysłana na kanał, klan dostał powiadomienie.' : result.posted ? 'Wysłana na kanał po cichu.'
      : result.channel ? 'Opublikowana w raporcie, ale wysyłka na kanał się nie udała. Sprawdź, czy bot może tam pisać.' : 'Opublikowana w raporcie, ale nie ma kanału przypomnień. Ustaw go w /setup.';
    $('#card').close();
    redraw(false);
    toast(note, post && !result.posted);
  } catch (error) { el.disabled = false; toast(explain(error), true); }
}
/** Runs a click of this view; `redraw(toTop)` repaints it. */
export function fightsClick(el, redraw) {
  const d = el.dataset;
  if (d.fighter) { fighter(d.fighter); return; }
  if (d.rival) { rival(d.rival); return; }
  if (d.act) {
    if (d.act === 'ask') { ask(); return; }
    if (d.act === 'game') { gameCopy(); return; }
    if (d.act === 'part') { copyPart(el); return; }
    if (d.act === 'publish') { publish(el, redraw); return; }
    change(d.act, d.who, d.to);
    $('#card').close();
    redraw(false);
    return;
  }
  if ('every' in d) every = !every;
  if (d.pick) { chosen = d.pick; picked = true; } else if (d.side) side = d.side; else if (d.risky) risky = d.risky === '1';
  redraw(!!d.pick);
}
export function fightsChange(e, redraw) { if (e.target.id === 'post' || e.target.id === 'ping') sendInfo(); if (e.target.id === 'war') { chosen = e.target.value || null; picked = !!chosen; note = ''; redraw(true); } }
