import { ScoringService } from '../../src/domain/ScoringService.js';
import { DonationReport } from '../../src/discord/DonationReport.js';
import { escapeHtml, fmt } from '../shared/format.js';

export { fmt, escapeHtml as esc };
export { dayNames as days } from '../shared/format.js';
export const scoring = new ScoringService();
export const cats = [['skillSummon', 'Umiejętności', 'skill'], ['mountSummon', 'Wierzchowce: przyzwanie', 'mountSummon'], ['mountMerge', 'Wierzchowce: łączenie', 'mountMerge'],
  ['forge', 'Kucie', 'forge'], ['petMerge', 'Zwierzaki i jajka', 'petMerge'], ['dungeon', 'Lochy', 'dungeon']];
const amount = (value, digits) => value.toLocaleString('pl-PL', { maximumFractionDigits: digits });
export const short = n => n == null ? '–' : n >= 1e12 ? `${amount(n / 1e12, 2)} bln` : n >= 1e9 ? `${amount(n / 1e9, 2)} mld` : n >= 1e6 ? `${amount(n / 1e6, 2)} mln` : n >= 1e4 ? `${Math.round(n / 1000)} tys.` : fmt(n);
export const ascensionTypes = {
  forge: { label: 'Kuźnia', color: 'forge', cats: ['forge'], days: [1, 3, 5], res: [['hammers', 'Młotki', 'forge']] },
  pets: { label: 'Zwierzaki', color: 'petMerge', cats: ['petMerge'], days: [3, 5], res: [['pets', 'Zwierzaki', 'petMerge']] },
  mounts: { label: 'Wierzchowce', color: 'mountSummon', cats: ['mountSummon', 'mountMerge'], days: [2, 4], res: [['mount_keys', 'Klucze', 'mountSummon'], ['mounts', 'Wierzchowce', 'mountMerge']] },
  skills: { label: 'Umiejętności', color: 'skill', cats: ['skillSummon'], days: [1, 3], res: [['skill_tickets', 'Bilety', 'skill']] },
};

// Live bindings: every module sees the newest answer of the server after load().
export let data, players = [], ranking = [], chat = [], manager = false, today = 0, tech = {}, members = null, staff = null;
/** The scoring day that "today" views talk about; Monday looks ahead and Sunday looks back. */
export let focusDay = 1;
let people = new Map(), byName = new Map();
const key = name => String(name).normalize('NFKC').toLocaleLowerCase('pl').replace(/[^\p{L}\p{N}]/gu, '');
/** Names from the game are joined with Discord only when exactly one member has that name. */
export const identify = name => byName.get(key(name)) ?? `gra:${name}`;
export const byId = id => players.find(player => player.id === id);
export const nameOf = id => people.get(id) ?? (id.startsWith('gra:') ? id.slice(4) : staff?.flags.find(flag => flag.id === id)?.name ?? 'Gracz');

function build(player) {
  const p = { ...player, hours: (Date.now() - Date.parse(player.updatedAt)) / 36e5 };
  p.days = scoring.player(p, tech).slice(0, 5);
  p.d = p.days.map(day => day.total);
  p.best = Math.max(...p.d);
  p.vialPoints = p.green_vials == null ? null : DonationReport.points(p.green_vials, 2, tech.raceDonations);
  p.gemPoints = p.gems == null ? null : DonationReport.points(p.gems, 1, tech.raceDonations);
  p.race = p.vialPoints == null && p.gemPoints == null ? null : (p.vialPoints ?? 0) + (p.gemPoints ?? 0);
  // Same rule as the bot: every ascension is scored on its own best war day.
  p.asc = Object.fromEntries(p.ascension.map(type => {
    const list = p.days.map(day => ({ day: day.day, parts: ascensionTypes[type].cats.map(cat => day.categories[cat] ?? 0) })).map(day => ({ ...day, total: day.parts.reduce((a, b) => a + b, 0) }));
    return [type, { byDay: list.map(day => day.total), best: list.reduce((a, b) => b.total > a.total ? b : a) }];
  }));
  return p;
}

export function load(next) {
  data = next;
  ({ today, tech, members } = next);
  manager = next.manager;
  focusDay = today >= 1 && today <= 5 ? today : today === 6 ? 5 : 1;
  players = next.players.map(build);
  chat = (next.chat?.rows ?? []).map(row => ({ ...row, ascension: [] }));
  people = new Map([...(next.staff?.changes ?? []).filter(change => change.name), ...chat, ...players].map(person => [person.id, person.name]));
  byName = new Map();
  for (const [id, name] of people) byName.set(key(name), byName.has(key(name)) || !key(name) ? null : id);
  ranking = (next.ranking?.rows ?? []).map(row => ({ ...row, id: identify(row.name), ascension: [] }));
  setStaff(next.staff);
}
export function setStaff(next) { staff = next ?? null; }
/** Discord id of the bot's reply, used so that a repeated click cannot post twice. */
export const newId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 20);
