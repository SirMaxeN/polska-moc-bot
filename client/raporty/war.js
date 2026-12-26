import { ScoringService } from '../../src/domain/ScoringService.js';
import { cats, days, esc, fmt, focusDay, members, players, short, today } from './store.js';
import { mark } from './suspects.js';
import { fightsChange, fightsClick, fightsView, openFights, publishBar } from './fights.js';
const abbr = ['wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
const spend = cats.filter(([id]) => id !== 'dungeon').map(([id, label, color]) => ({ id, label, color, days: ScoringService.categories[id].days.filter(d => d < 6) }));
// Clan points of one action on one day. Points reserved for an ascension are kept apart, as in the bot.
const sum = (id, day, held = false) => players.reduce((s, p) => { const d = p.days[day - 1]; return s + (d.ascensionCategories.includes(id) === held ? d.categories[id] ?? 0 : 0); }, 0);
const left = r => r.days.filter(d => d >= today);
let plan = {}, planned = null, view = null;
const tone = { mid: 'var(--skill)', dim: '#8a857e', faint: '#55524e' };
const share = (parts, total) => `<div class="share">${parts.map(([l, v, c]) => `<i style="--c:${c};flex:${v}" data-tip="${l}: ${fmt(v)} (${Math.round(v / Math.max(1, total) * 100)}%)"></i>`).join('')}</div><div class="legend num">${parts.map(([l, v, c]) => `<span style="--c:${c}">${l}: ${Math.round(v / Math.max(1, total) * 100)}%</span>`).join('')}</div>`;

function planView() {
  if (today === 6) return '<section class="panel full"><h2>Dni 1–5 już minęły</h2><p>Zasoby znowu dadzą punkty od wtorku. Dziś liczą się walki.</p></section>';
  if (!players.length) return '<section class="panel full"><h2>Nie ma jeszcze danych</h2><p>Nikt nie wpisał zasobów w tym tygodniu.</p></section>';
  if (planned !== today) { planned = today; plan = Object.fromEntries(spend.map(r => [r.id, left(r).at(-1)])); }
  const dungeon = day => ScoringService.categories.dungeon.days.includes(day) ? sum('dungeon', day) : 0;
  const totals = days.map((_, i) => i + 1 < today ? null : dungeon(i + 1) + spend.reduce((s, r) => s + (plan[r.id] === i + 1 ? sum(r.id, i + 1) : 0), 0));
  const lastNow = spend.filter(r => left(r).length === 1 && left(r)[0] === today), atStake = lastNow.reduce((s, r) => s + sum(r.id, today), 0);
  const ownNow = p => lastNow.reduce((s, r) => s + (p.days[focusDay - 1].ascensionCategories.includes(r.id) ? 0 : p.days[focusDay - 1].categories[r.id]), 0);
  const holders = [...players].sort((a, b) => ownNow(b) - ownNow(a)).slice(0, 8);
  const now = [...players].map(p => p.d[focusDay - 1]).sort((a, b) => b - a), all = now.reduce((a, b) => a + b, 0), part = (a, b) => now.slice(a, b).reduce((x, y) => x + y, 0);
  const fresh = players.filter(p => p.fresh).reduce((s, p) => s + p.d[focusDay - 1], 0), absent = Math.max(0, (members ?? 0) - players.length), guess = now[Math.floor(now.length / 2)] * absent;
  const locks = spend.filter(r => left(r).length).map(r => ({ ...r, free: sum(r.id, left(r)[0]), held: sum(r.id, left(r)[0], true) })), top = Math.max(1, ...locks.map(l => l.free + l.held));
  return `<section class="panel full"><h2>Kiedy wydać zasoby?</h2><p class="muted">Każdy zasób da punkty tylko raz. Wybierz dzień, a sumy przeliczą się same. To symulacja, niczego nie zapisuje.</p>
  <div class="plan"><span class="corner"></span>${days.map((d, i) => `<div class="h"><b>${abbr[i]}</b>${i + 1 === today ? 'dziś' : `dzień ${i + 1}`}</div>`).join('')}
  ${spend.map(r => `<div class="l" style="--c:var(--${r.color})">${r.label}</div>${days.map((d, i) => { const day = i + 1; return !r.days.includes(day) ? '<div class="x">–</div>' : day < today ? '<div class="x">minął</div>' : `<button data-plan="${r.id}" data-on="${day}" style="--c:var(--${r.color})" aria-pressed="${plan[r.id] === day}" aria-label="${r.label}, ${d}: ${fmt(sum(r.id, day))}">${short(sum(r.id, day))}</button>`; }).join('')}`).join('')}
  <div class="tl">Razem z lochami</div>${totals.map(t => `<div class="t num">${t == null ? '–' : short(t)}</div>`).join('')}</div></section>
  ${lastNow.length ? `<section class="panel wide"><h2>Dziś ostatni dzień na: ${lastNow.map(r => r.label.toLocaleLowerCase('pl')).join(', ')}</h2><p class="muted">Niewydane dziś nie dadzą już punktów w tej wojnie. Do zdobycia ${short(atStake)}, najwięcej mają:</p>
  <div class="bars num">${holders.map(p => `<button data-player="${p.id}" style="--c:var(--${lastNow[0]?.color ?? 'skill'})"><span>${esc(p.name)}${mark(p.id)}</span><i style="width:${ownNow(p) / Math.max(1, ownNow(holders[0])) * 100}%"></i><span>${short(ownNow(p))}</span></button>`).join('')}</div></section>` : ''}
  <section class="panel side"><h2>Co blokują wzniesienia</h2><p class="muted">Punkty wolne i zarezerwowane (paski) z tego, co zostało.</p><div class="lock num">${locks.map(l => `<span>${l.label.replace('Wierzchowce: ', 'Wierz.: ')}</span><span class="track" style="--c:var(--${l.color})" data-tip="${l.label}\nWolne: ${fmt(l.free)}\nZarezerwowane: ${fmt(l.held)}"><i style="width:${l.free / top * 100}%"></i><i class="held" style="width:${l.held / top * 100}%"></i></span><span>${Math.round(l.held / Math.max(1, l.free + l.held) * 100)}%</span>`).join('')}</div></section>
  <section class="panel wide"><h2>Na ilu graczach stoi wynik ${today ? 'na dziś' : 'dnia 1'}</h2><p class="muted">Im większa część przypada na pierwszą dziesiątkę, tym bardziej boli brak jednej osoby.</p>${share([['Pierwsza 10', part(0, 10), tone.mid], ['Kolejna 10', part(10, 20), tone.dim], ['Reszta', part(20), tone.faint]], all)}</section>
  <section class="panel side"><h2>Na ile pewna jest ta prognoza</h2><p class="muted">${absent ? `Osób bez wpisu: ${absent}. Ich punkty szacujemy medianą klanu.` : 'Wszyscy, o których wie bot, wpisali dane.'}</p>${share([['Dane z dziś', fresh, tone.mid], ['Starsze dane', all - fresh, tone.dim], ['Szacunek', guess, tone.faint]], all + guess)}</section>`;
}

export const warScreen = () => (view ??= today === 6 ? 'day' : 'plan') === 'plan' ? 'plan' : 'walki';
export function warView(root) {
  warScreen();
  if (view === 'day') openFights(() => { if (view === 'day' && root.querySelector('.war')) warView(root); });
  root.innerHTML = `<div class="sub"><button class="btn" data-war="plan" aria-pressed="${view === 'plan'}">Dni 1–5: zasoby</button><button class="btn" data-war="day" aria-pressed="${view === 'day'}">Niedziela: walki</button></div><div class="war">${view === 'plan' ? planView() : fightsView()}</div>${view === 'day' ? publishBar() : ''}`;
}
export function planClick(e, root) {
  const el = e.target.closest?.('[data-plan],[data-war],[data-fighter],[data-rival],[data-act],[data-pick],[data-every],[data-side],[data-risky]'); if (!el) return false;
  const d = el.dataset, top = root.scrollTop;
  if (d.war) { view = d.war; warView(root); root.scrollTop = 0; root.querySelector(`[data-war=${d.war}]`).focus(); return true; }
  if (!d.plan) {
    fightsClick(el, up => { warView(root); root.scrollTop = up ? 0 : top; root.querySelector(d.side ? `[data-side=${d.side}]` : d.risky ? '[data-risky]' : 'every' in d ? '[data-every]' : d.act ? '.pubbar .btn:not(:disabled)' : '#war')?.focus({ preventScroll: true }); });
    return true;
  }
  plan[d.plan] = Number(d.on);
  // Mounts summoned with keys can only be merged on the same day or later.
  if (d.plan === 'mountSummon') plan.mountMerge = Math.max(plan.mountMerge, plan.mountSummon);
  if (d.plan === 'mountMerge') plan.mountSummon = Math.min(plan.mountSummon, plan.mountMerge);
  warView(root); root.scrollTop = top;
  root.querySelector(`[data-plan=${d.plan}][data-on="${d.on}"]`)?.focus({ preventScroll: true });
  return true;
}
export const warChange = (e, root) => fightsChange(e, () => { warView(root); root.scrollTop = 0; root.querySelector('#war').focus(); });
