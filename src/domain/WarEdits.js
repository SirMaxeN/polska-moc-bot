import { rebalanceWarAlternatives } from './WarAlternatives.js';
import { planHybridWar, wilson } from './WarSimulation.js';

export const noEdits = () => ({ pins: [], out: [], skip: [] });

/** Manual choices of management: pins [[player, rival]], players left out, and rivals left out. */
export function validateEdits(war, edits) {
  const ours = new Set(war.ours.map(player => player.name)), enemies = new Set(war.enemies.map(player => player.name));
  const names = (list, known) => Array.isArray(list) && new Set(list).size === list.length && list.every(name => known.has(name));
  if (!edits || !Array.isArray(edits.pins) || !names(edits.out, ours) || !names(edits.skip, enemies) || !names(edits.pins.map(pin => pin?.[0]), ours)
    || edits.pins.some(([player, rival]) => !enemies.has(rival) || edits.out.includes(player) || edits.skip.includes(rival))) throw new Error('Nieprawidłowe zmiany na liście. Odśwież raporty.');
  if (edits.out.length >= ours.size || edits.skip.length >= enemies.size) throw new Error('Na liście musi zostać ktoś do walki.');
  return { pins: edits.pins.map(([player, rival]) => [player, rival]), out: [...edits.out], skip: [...edits.skip] };
}

/**
 * The pairs everybody sees, in Discord and in the reports: manual choices are fixed first, the planner pairs the rest.
 * Up to five rivals nobody can realistically beat are left out when the clan does not need them for the reset.
 */
export function solveWar(war, edits = noEdits()) {
  const pins = new Map(edits.pins), out = new Set(edits.out), left = new Set(edits.skip);
  const ours = war.ours.filter(player => !out.has(player.name)), enemies = war.enemies.filter(enemy => !left.has(enemy.name));
  const allowed = new Set(enemies.map(enemy => enemy.name));
  // Lists made without a simulation have no fights: every pair is then judged by power.
  const source = { ...war.plan, type: 'simulation', assignments: war.plan.assignments.filter(item => !out.has(item.name)).map(item => ({ ...item,
    matchups: item.matchups ? item.matchups.filter(fight => allowed.has(fight.name)) : enemies.map(enemy => ({ name: enemy.name, error: 'Brak symulacji' })) })) };
  const best = new Map(enemies.map(enemy => [enemy.name, { best: 0, known: 0 }]));
  for (const item of source.assignments) for (const fight of item.matchups) {
    if (fight.error || !Number.isFinite(fight.probability)) continue;
    const entry = best.get(fight.name);
    entry.best = Math.max(entry.best, fight.probability);
    entry.known++;
  }
  const spare = Math.min(5, Math.max(0, enemies.length - 45)), pinned = new Set(pins.values());
  const tooStrong = spare ? enemies.map(({ name }) => ({ name, ...best.get(name) })).filter(enemy => enemy.known === ours.length && enemy.best < .25 && !pinned.has(enemy.name))
    .sort((x, y) => x.best - y.best).slice(0, spare) : [];
  const skip = new Set(tooStrong.map(enemy => enemy.name)), targets = enemies.filter(enemy => !skip.has(enemy.name));
  const run = (players, rivals) => {
    const names = new Set(players.map(player => player.name));
    return planHybridWar({ ...source, assignments: source.assignments.filter(item => names.has(item.name)) }, players, rivals, war.own_bonus, war.enemy_bonus);
  };
  let plan = run(ours, targets);
  if (pins.size) {
    const others = ours.filter(player => !pins.has(player.name));
    const rest = new Map((others.length ? run(others, targets.filter(enemy => !pinned.has(enemy.name))).assignments : []).map(item => [item.name, item]));
    plan = rebalanceWarAlternatives({ ...plan, assignments: plan.assignments.map(item => {
      const { main, shared, mainSource } = rest.get(item.name) ?? {};
      return pins.has(item.name) ? { ...item, main: pins.get(item.name), shared: false, manual: true } : { ...item, main, shared, mainSource };
    }) }, ours, targets, war.own_bonus, war.enemy_bonus);
  }
  const reserve = item => !item.manual && skip.size > 0 && (!item.main || item.shared);
  return { ours, enemies, plan, tooStrong, skip, reserve, bestByEnemy: best };
}

/** Fights as [wins, trials] (0 = no result), so a whole war stays small on a phone connection. */
export function packFights(plan, enemies) {
  return plan.assignments.map(item => {
    const fights = new Map((item.matchups ?? []).map(fight => [fight.name, fight]));
    return { name: item.name, ranged: item.ranged ?? null, fights: enemies.map(enemy => { const fight = fights.get(enemy.name); return fight && !fight.error ? [fight.wins, fight.trials] : 0; }) };
  });
}
export function unpackFights(assignments, enemies) {
  return assignments.map(({ name, ranged, fights }) => ({ name, ranged: ranged ?? undefined, matchups: enemies.map((enemy, index) => {
    const base = { name: enemy.name, ranged: enemy.ranged ?? undefined }, fight = fights[index];
    return fight ? { ...base, wins: fight[0], trials: fight[1], probability: fight[0] / fight[1], interval: wilson(fight[0], fight[1]) } : { ...base, error: 'Brak pełnego profilu' };
  }) }));
}

/** What a solved list is worth: a rival attacked by several of ours counts once, with the best chance. */
export function warOutcome({ plan, reserve }) {
  const best = new Map();
  for (const item of plan.assignments) {
    if (!item.main || reserve(item)) continue;
    const fight = item.matchups?.find(entry => entry.name === item.main);
    best.set(item.main, Math.max(best.get(item.main) ?? 0, fight && !fight.error ? fight.probability : 0));
  }
  const chances = [...best.values()];
  return { good: chances.filter(chance => chance >= .5).length, wins: chances.reduce((sum, chance) => sum + chance, 0) };
}
