/**
 * What to do about a surprise.
 *
 * When the plan meets the enemy the player gets a few whole-team answers, each
 * one a real set of orders worked out from where everybody is standing. He picks
 * the idea; the men work out who does what. Whatever was left of the plan stays
 * behind it, so the team can pick it up again afterwards.
 */

import { assessShot, MOVEMENT, precise, paceOf } from './combat';
import { aimPoints, AREA, coverSpots, crowding, protection, type CoverSpot, shotWith, snapToCover, stepForShot, supportSpot } from './engage';
import type { TerrainGrid } from './grid';
import { bestNearbyPosition } from './instinct';
import { lineFrom } from './lean';
import { isClean, trace } from './los';
import { posts } from './routes';
import { findPath, findPaths, inView, pathLength, seenMetres } from './path';
import { fightOn } from './sim';
import type { Step, Unit, Vec } from './types';
import type { World } from './world';

export interface Option {
  id: 'pin' | 'round' | 'bound' | 'shot' | 'return' | 'cover' | 'back' | 'freeze' | 'hold' | 'in';
  label: string;
  /** Who does what, in one line. */
  blurb: string;
  plan: Map<string, Step[]>;
}

type Foe = { id: string; pos: Vec };

const up = (u: Unit) => u.condition === 'ok' || u.condition === 'wounded';

export function knownFoes(world: World): Array<Foe & { live: boolean }> {
  return [...world.contacts.values()]
    .filter((c) => c.condition !== 'dead' && c.condition !== 'downed' && !c.gone)
    .map((c) => ({ id: c.unitId, pos: c.pos, live: c.live }));
}

/** The enemy that matters most: in sight before out of it, then nearest. */
export function mainFoe(world: World): Foe | null {
  const men = world.mine.filter(up);
  let best: Foe | null = null;
  let d = Infinity;
  for (const f of knownFoes(world)) {
    const q = Math.min(...men.map((u) => Math.hypot(f.pos.x - u.pos.x, f.pos.y - u.pos.y))) + (f.live ? 0 : 60);
    if (q < d) { d = q; best = f; }
  }
  return best;
}

const walk = (path: Vec[] | null, pace: Step['pace']): Step | null =>
  path && path.length > 1 ? { kind: 'move', path: path.slice(1), at: { ...path[path.length - 1] }, pace } : null;
const go = (grid: TerrainGrid, from: Vec, to: Vec, pace: Step['pace'], avoid: Float32Array | null = null): Step | null =>
  walk(findPath(grid, from, to, avoid), pace);
const shoot = (foe: Foe): Step => ({ kind: 'fire', targetId: foe.id, at: { ...foe.pos }, mode: 'kill' });

const seenLength = (grid: TerrainGrid, from: Vec, path: Vec[], foes: Foe[]): number => seenMetres(grid, from, path, foes.map((f) => f.pos));

/** Holding a place, not taking one: nobody leaves it to chase anybody. */
const defending = (world: World): boolean => world.zone?.side === world.me;
const atHome = (world: World, p: Vec): boolean =>
  !defending(world) || Math.hypot(p.x - world.zone!.pos.x, p.y - world.zone!.pos.y) <= world.zone!.radius + 2;

/** Everything the known enemies can see, as ground to keep off. */
const watchedBy = (world: World, foes: Foe[]): Float32Array | null => inView(world.grid, foes.slice(0, 6).map((f) => f.pos));

/** The best place to kill him from, if there is a sane way to get there. */
function flankRoute(world: World, u: Unit, from: Vec, foe: Foe, /** Metres in sight he may cross on the way. */ most_seen: number): { step: Step; pos: Vec; seen: number } | null {
  const grid = world.grid;
  const foes = knownFoes(world);
  const others = foes.filter((f) => f.id !== foe.id).map((f) => f.pos);
  const far = u.weapon.effectiveRange < 30 ? 14 : u.weapon.effectiveRange < 100 ? 32 : 60;
  const found = coverSpots(grid, from, foe.pos, others, 48, 16)
    .filter((s) => s.shot === 'kill')
    .map((s) => ({ pos: s.pos, worth: s.cover * 0.8 + (s.storm ? 0.9 : 0) }));

  // Not every flank has something to hide behind. Without it nobody else may be able to see him.
  for (let ring = 7; ring <= Math.min(far, 34); ring += 4) {
    const n = Math.round(ring * 1.2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const c = grid.toCell({ x: foe.pos.x + Math.cos(a) * ring, y: foe.pos.y + Math.sin(a) * ring });
      if (!grid.canReach(c.cx, c.cy)) continue;
      const pos = grid.toMetres(c.cx, c.cy);
      if (Math.hypot(pos.x - from.x, pos.y - from.y) > 75 || shotWith(grid, pos, foe.pos) !== 'kill') continue;
      if (others.some((o) => !trace(grid, pos, o).blocked && grid.coverAgainst(pos, o, 'crouch') < 0.4)) continue;
      found.push({ pos, worth: -0.4 - crowding(pos, foe.pos, u.weapon.effectiveRange) });
    }
  }
  const near = found
    .filter((s) => Math.hypot(s.pos.x - foe.pos.x, s.pos.y - foe.pos.y) <= far && atHome(world, s.pos))
    .map((s) => ({ ...s, quick: s.worth - Math.hypot(s.pos.x - from.x, s.pos.y - from.y) * 0.02 }))
    .sort((a, b) => b.quick - a.quick);

  const avoid = watchedBy(world, foes);
  const tried: Vec[] = [];
  const picks: typeof near = [];
  let best: { step: Step; pos: Vec; seen: number } | null = null;
  let most = -Infinity;
  for (const s of near) {
    if (tried.length >= 14) break;
    if (tried.some((t) => Math.hypot(t.x - s.pos.x, t.y - s.pos.y) < 5)) continue;
    tried.push(s.pos);
    picks.push(s);
  }
  // Every one of them starts from the same place, so one search finds all the ways.
  const ways = findPaths(grid, from, tried, avoid);
  for (let i = 0; i < picks.length; i++) {
    const s = picks[i];
    const step = walk(ways[i], 'rush');
    if (!step) continue;
    const len = pathLength([from, ...step.path!]);
    const seen = seenLength(grid, from, step.path!, foes);
    // Running across the open to kill one man is not a plan.
    if (seen > most_seen) continue;
    const score = s.worth - len * 0.015 - seen * 0.09;
    if (score > most) { most = score; best = { step, pos: s.pos, seen }; }
  }
  return best;
}

/** What one man can do about one enemy without taking a step. */
export type ShotNow =
  /** Nothing between them. */
  | 'clean'
  /** He is behind cover, but he has to come up to shoot, and then he can be hit. */
  | 'waits'
  /** A line good enough to keep his head down. */
  | 'pins'
  | 'none';

export function shotNow(world: World, u: Unit, from: Vec, foe: Foe, mode: 'kill' | 'pin'): ShotNow {
  const line = lineFrom(world.grid, from, foe.pos);
  if (line.blocked) return 'none';
  if (mode === 'pin') return precise(u) ? 'none' : 'pins';
  if (!isClean(line)) return 'none';
  return shotWith(world.grid, from, foe.pos) === 'kill' ? 'clean' : 'waits';
}

export interface Offer extends CoverSpot {
  /** How to get there, keeping out of sight as far as possible. */
  step: Step;
  /** Seconds of that in somebody's sight. */
  seen: number;
  /** Share of incoming fire the spot stops. */
  pct: number;
  by: ReturnType<typeof protection>['by'];
}

/**
 * Cover nearby from which this man could shoot that enemy, for the player to pick from.
 *
 * Every one of them is behind something and can be reached without a long run in
 * the open. If there is no such place the list is empty, and that is the answer.
 */
export function offers(world: World, u: Unit, from: Vec, foe: Foe, mode: 'kill' | 'pin', limit = 4, /** Longest run in the open worth suggesting, in seconds. */ bold = 5): Offer[] {
  const { grid } = world;
  const foes = knownFoes(world);
  const avoid = watchedBy(world, foes);
  const pace = fightOn(world) ? 'rush' : 'sneak';
  const out: Array<Offer & { score: number }> = [];
  const spots = coverSpots(grid, from, foe.pos, foes.filter((f) => f.id !== foe.id).map((f) => f.pos), 40, 16);
  for (const s of spots) {
    if (s.storm || !atHome(world, s.pos) || Math.hypot(s.pos.x - from.x, s.pos.y - from.y) < 1.5) continue;
    if (Math.hypot(s.pos.x - foe.pos.x, s.pos.y - foe.pos.y) > u.weapon.effectiveRange * 1.4) continue;
    if (mode === 'kill' && !isClean(lineFrom(grid, s.pos, foe.pos))) continue;
    const step = go(grid, from, s.pos, pace, avoid);
    if (!step) continue;
    const seen = seenLength(grid, from, step.path!, foes) / (MOVEMENT[pace].speed * paceOf(u));
    if (seen > bold) continue;
    // From everybody known about, not only the man he is going to shoot.
    const got = foes.filter((f) => f.live || f.id === foe.id).map((f) => protection(grid, s.pos, f.pos)).sort((p, q) => p.pct - q.pct)[0] ?? protection(grid, s.pos, foe.pos);
    const score = got.pct / 100 + (s.shot === 'kill' ? 0.6 : 0) - seen * 0.2 - pathLength([from, ...step.path!]) * 0.012 - crowding(s.pos, foe.pos, u.weapon.effectiveRange);
    out.push({ ...s, step, seen, pct: got.pct, by: got.by, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Two men go forward by turns: one shoots while the other moves, then they swap.
 *
 * Worked out here from start to finish, so what is drawn on the map is exactly
 * what they will do. Each leg ends behind something whenever there is anything.
 */
export function leapfrog(world: World, a: { u: Unit; from: Vec }, b: { u: Unit; from: Vec }, dest: Vec): Map<string, Step[]> | null {
  const { grid } = world;
  const foes = knownFoes(world);
  const avoid = watchedBy(world, foes) ?? world.danger;
  // The one further back goes first.
  const order = Math.hypot(a.from.x - dest.x, a.from.y - dest.y) >= Math.hypot(b.from.x - dest.x, b.from.y - dest.y) ? [a, b] : [b, a];
  const route = findPath(grid, order[0].from, dest, avoid);
  if (!route || route.length < 2) return null;
  const total = pathLength(route);
  const at = (d: number): Vec => {
    let left = d;
    for (let i = 1; i < route.length; i++) {
      const l = Math.hypot(route[i].x - route[i - 1].x, route[i].y - route[i - 1].y);
      if (left <= l) { const k = l ? left / l : 0; return { ...route[i], x: route[i - 1].x + (route[i].x - route[i - 1].x) * k, y: route[i - 1].y + (route[i].y - route[i - 1].y) * k }; }
      left -= l;
    }
    return route[route.length - 1];
  };
  const pace = fightOn(world) ? 'rush' : 'walk';
  const plan = new Map<string, Step[]>([[a.u.id, []], [b.u.id, []]]);
  const where = order.map((m) => m.from);
  // Short enough that the man in the open is never out there for long.
  const hop = total < 24 ? Math.max(6, total / 2) : 12;
  const n = Math.min(10, Math.max(2, Math.ceil(total / hop) + 1));
  for (let turn = 0; turn < n; turn++) {
    const i = turn % 2;
    const near = at(Math.min(total, (turn + 1) * hop));
    const danger = foes.length ? [...foes].sort((p, q) => Math.hypot(p.pos.x - near.x, p.pos.y - near.y) - Math.hypot(q.pos.x - near.x, q.pos.y - near.y))[0].pos : world.objective.pos;
    let to = snapToCover(grid, near, danger, [], 6) ?? near;
    if (Math.hypot(to.x - where[1 - i].x, to.y - where[1 - i].y) < 2) {
      // Not on top of his mate.
      const c = grid.toCell(to);
      const free = [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]].map(([x, y]) => [c.cx + x, c.cy + y]).filter(([x, y]) => grid.canReach(x, y, to.f)).map(([x, y]) => grid.spot(x, y, to.f));
      to = free.sort((p, q) => grid.coverAgainst(q, danger, 'crouch') - grid.coverAgainst(p, danger, 'crouch'))[0] ?? to;
    }
    const step = go(grid, where[i], to, pace, avoid);
    if (!step) continue;
    plan.get(order[i].u.id)!.push({ ...step, turn, mateId: order[1 - i].u.id });
    where[i] = step.at!;
  }
  return [...plan.values()].every((s) => s.length) ? plan : null;
}

/**
 * Both men go to one new place, each behind something of his own beside it. The
 * first keeps the path he was given; the other ends up looking after him there.
 */
export function together(world: World, from: Vec, lead: Unit, dest: Vec, pace: Step['pace']): Step[] | null {
  const { grid } = world;
  const foes = knownFoes(world);
  const danger = [...foes].sort((p, q) => Math.hypot(p.pos.x - dest.x, p.pos.y - dest.y) - Math.hypot(q.pos.x - dest.x, q.pos.y - dest.y))[0]?.pos ?? world.objective.pos;
  const spot = supportSpot(grid, from, dest, danger, [dest]);
  const step = spot && go(grid, from, spot, pace, watchedBy(world, foes) ?? world.danger);
  return step ? [step, { kind: 'support', mateId: lead.id }] : null;
}

const PIN_POWER: Record<string, number> = { lmg: 3, autorifle: 2.6, carbine: 2, smg: 1.4, battle: 1.4, dmr: 1.2, ak_worn: 1.5, bolt: 0.6, quietbolt: 0.4, shotgun: 0.3 };

/** Get behind something before doing anything clever. Nothing if he already is. */
function tuckIn(world: World, u: Unit, foe: Foe): { steps: Step[]; pos: Vec; seconds: number } {
  const stay = { steps: [], pos: u.pos, seconds: 0 };
  const foes = knownFoes(world).filter((f) => !trace(world.grid, u.pos, f.pos).blocked);
  if (foes.every((f) => world.grid.coverAgainst(u.pos, f.pos, 'crouch') >= 0.45)) return stay;
  const spot = bestNearbyPosition(world.grid, u.pos, foe.pos, 'crouch', 14, false);
  const step = spot && go(world.grid, u.pos, spot.pos, 'rush');
  if (!step) return stay;
  return { steps: [step], pos: step.at!, seconds: pathLength([u.pos, ...step.path!]) / 4 };
}

/** Seconds of fire before anybody steps out behind it. */
const BITE = 3;

function pinAndFlank(world: World, men: Unit[], foe: Foe): Option | null {
  if (men.length < 2) return null;
  const grid = world.grid;
  // Everybody near him has to keep his head down, or the flanker is shot by the next man.
  const pin = (): Step => ({ kind: 'fire', at: { ...foe.pos }, radius: 11 });
  let pinner: { u: Unit; steps: Step[]; wait: number } | null = null;
  let most = -Infinity;
  for (const u of men) {
    let steps: Step[] = [pin()];
    let wait = BITE;
    let score = PIN_POWER[u.weapon.id] ?? 1;
    const bare = grid.coverAgainst(u.pos, foe.pos, 'crouch') < 0.45;
    if (bare || shotWith(grid, u.pos, foe.pos) === 'none') {
      const spot = coverSpots(grid, u.pos, foe.pos, [], 24, 5).find((s) => !s.storm && atHome(world, s.pos))?.pos ?? stepForShot(grid, u.pos, foe.pos, 8)?.pos;
      const step = spot && go(grid, u.pos, spot, 'rush');
      if (!step && !bare) continue;
      if (step) {
        const len = pathLength([u.pos, ...step.path!]);
        wait = len / 4 + BITE;
        score -= 0.8 + len * 0.04;
        steps = [step, pin()];
      } else if (shotWith(grid, u.pos, foe.pos) === 'none') continue;
    }
    if (score > most) { most = score; pinner = { u, steps, wait }; }
  }
  if (!pinner) return null;

  let flank: { u: Unit; step: Step; tuck: ReturnType<typeof tuckIn> } | null = null;
  let shortest = Infinity;
  for (const u of men) {
    if (u === pinner.u) continue;
    const tuck = tuckIn(world, u, foe);
    const r = flankRoute(world, u, tuck.pos, foe, 14);
    if (!r) continue;
    const cost = pathLength([tuck.pos, ...r.step.path!]) + r.seen * 2 + (u.role === 'recon' ? 35 : 0) + (u.role === 'heavy' ? 20 : 0);
    if (cost < shortest) { shortest = cost; flank = { u, step: r.step, tuck }; }
  }
  if (!flank) return null;

  const plan = new Map<string, Step[]>([
    [pinner.u.id, pinner.steps],
    [flank.u.id, [...flank.tuck.steps, { kind: 'hold', seconds: Math.max(1, pinner.wait - flank.tuck.seconds) }, flank.step, shoot(foe)]],
  ]);
  const third = men.find((u) => u !== pinner!.u && u !== flank!.u);
  if (third) plan.set(third.id, (precise(third) ? useful(world, third, foe) : null) ?? [...tuckIn(world, third, foe).steps, { kind: 'support', mateId: flank.u.id }]);
  return {
    id: 'pin', label: 'PIN AND FLANK', plan,
    blurb: `${pinner.u.callsign} keeps their heads down, then ${flank.u.callsign} goes round${third ? `, ${third.callsign} covers ${flank.u.callsign}` : ''}`,
  };
}

/** Shoot him from where he is, or from cover he can get to safely. Null if there is neither. */
function useful(world: World, u: Unit, foe: Foe): Step[] | null {
  if (shotNow(world, u, u.pos, foe, 'kill') !== 'none') return [shoot(foe)];
  // Somebody else is in his sights already, so he is no use moving.
  if (knownFoes(world).some((f) => f.live && shotNow(world, u, u.pos, f, 'kill') !== 'none')) return null;
  const spot = offers(world, u, u.pos, foe, 'kill', 1, 3)[0];
  return spot ? [spot.step, shoot(foe)] : null;
}

/** No safe way round him, so they work their way up to him by turns. */
function closeIn(world: World, men: Unit[], foe: Foe): Option | null {
  if (men.length < 2 || defending(world)) return null;
  // The scoped rifle stays back and does what it is for.
  const pair = [...men].sort((a, b) => Number(precise(a)) - Number(precise(b))).slice(0, 2);
  const { grid } = world;
  // Up to the nearest cover short of him, not into his lap.
  const goal = coverSpots(grid, pair[0].pos, foe.pos, knownFoes(world).filter((f) => f.id !== foe.id).map((f) => f.pos), 60, 16)
    .filter((s) => !s.storm && Math.hypot(s.pos.x - foe.pos.x, s.pos.y - foe.pos.y) < Math.hypot(pair[0].pos.x - foe.pos.x, pair[0].pos.y - foe.pos.y) - 6)
    .map((s) => ({ pos: s.pos, score: s.cover + (s.shot === 'kill' ? 0.8 : 0) - Math.abs(Math.hypot(s.pos.x - foe.pos.x, s.pos.y - foe.pos.y) - 24) * 0.02 }))
    .sort((a, b) => b.score - a.score)[0];
  const plan = goal && leapfrog(world, { u: pair[0], from: pair[0].pos }, { u: pair[1], from: pair[1].pos }, goal.pos);
  if (!plan) return null;
  for (const u of pair) plan.get(u.id)!.push(shoot(foe));
  const third = men.find((u) => !pair.includes(u));
  if (third) plan.set(third.id, useful(world, third, foe) ?? [shoot(foe)]);
  return {
    id: 'bound', label: 'LEAPFROG', plan,
    blurb: `${pair[0].callsign} and ${pair[1].callsign} close in by turns, one shooting while the other moves${third ? `. ${third.callsign} shoots from where he is` : ''}`,
  };
}

/** Nobody to pin for him, so he does it alone. */
function goRound(world: World, men: Unit[], foe: Foe): Option | null {
  if (men.length !== 1) return null;
  const u = men[0];
  if (shotWith(world.grid, u.pos, foe.pos) === 'kill') return null;
  const r = flankRoute(world, u, u.pos, foe, 6);
  // On his own there is nobody to keep their heads down while he crosses the open.
  if (!r) return null;
  return {
    id: 'round', label: 'GO ROUND HIM', plan: new Map([[u.id, [r.step, shoot(foe)]]]),
    blurb: `${u.callsign} breaks away and comes at him from the side`,
  };
}

/** Somebody is shooting and nobody can see him: put rounds where they came from. */
function shootBack(world: World, men: Unit[], from: Foe): Option | null {
  const plan = new Map<string, Step[]>();
  const firing: string[] = [];
  for (const u of men) {
    if (u.role !== 'recon' && aimPoints(world.grid, u.pos, from.pos, AREA).length) {
      plan.set(u.id, [{ kind: 'fire', at: { ...from.pos }, radius: AREA }]);
      firing.push(u.callsign);
      continue;
    }
    const spot = bestNearbyPosition(world.grid, u.pos, from.pos, 'crouch', 14, false);
    const step = spot && go(world.grid, u.pos, spot.pos, 'rush');
    plan.set(u.id, [...(step ? [step] : []), { kind: 'hold', at: { ...from.pos }, radius: AREA, observe: true, go: true }]);
  }
  if (!firing.length) return null;
  return {
    id: 'return', label: 'SHOOT BACK', plan,
    blurb: `${firing.join(' and ')} fire${firing.length > 1 ? '' : 's'} at where it came from${firing.length < men.length ? ', the rest get down and look for him' : ''}`,
  };
}

/** Where the last shots were heard from, when nobody has seen who fired them. */
function unseenShooter(world: World): Foe | null {
  const heard = [...world.hints.values()].filter((h) => h.kind !== 'movement' && h.age < 12).sort((a, b) => a.age - b.age)[0];
  return heard ? { id: '', pos: heard.pos } : null;
}

function takeTheShot(world: World, men: Unit[], foe: Foe): Option | null {
  const target = world.unit(foe.id);
  if (!target) return null;
  let best: { u: Unit; steps: Step[] } | null = null;
  let most = 0.02;
  for (const u of men) {
    if (shotWith(world.grid, u.pos, foe.pos) === 'none') continue;
    const braced = { ...u, settled: 3, stance: 'crouch' as const, orders: { ...u.orders, discipline: 'aimed' as const, steps: [], cursor: 0 } };
    // The first shot has to count. A long shot belongs to the man with the scope.
    const p = assessShot(braced, target, world.grid, false).pHit;
    if (p < 0.3 && shotWith(world.grid, u.pos, foe.pos) !== 'kill') continue;
    if (p * (u.role === 'recon' ? 1.6 : 1) > most) { most = p * (u.role === 'recon' ? 1.6 : 1); best = { u, steps: [shoot(foe)] }; }
  }
  if (!best) {
    const u = men.find((m) => m.role === 'recon') ?? men[0];
    const clean = offers(world, u, u.pos, foe, 'kill', 4, 3).find((s) => s.shot === 'kill' || precise(u));
    if (!clean) return null;
    best = { u, steps: [clean.step, shoot(foe)] };
  }
  const plan = new Map<string, Step[]>([[best.u.id, best.steps]]);
  const watch: Step = { kind: 'hold', at: { ...foe.pos }, radius: 8, observe: true, go: true };
  // Before the first shot nobody else stirs. After it everybody gets into the fight.
  for (const u of men) if (u !== best.u) plan.set(u.id, (fightOn(world) ? useful(world, u, foe) : null) ?? [watch]);
  const walk = best.steps.length > 1;
  return {
    id: 'shot', label: 'TAKE THE SHOT', plan,
    blurb: `${best.u.callsign} ${walk ? 'sneaks to a clear line and fires' : 'fires now'}, the others ${fightOn(world) ? 'join in from cover' : 'stay still and watch him'}`,
  };
}

function toCover(world: World, men: Unit[], foe: Foe): Option {
  const plan = new Map<string, Step[]>();
  for (const u of men) {
    const spot = bestNearbyPosition(world.grid, u.pos, foe.pos, 'crouch', 14, true) ?? bestNearbyPosition(world.grid, u.pos, foe.pos, 'crouch', 14, false);
    const step = spot && go(world.grid, u.pos, spot.pos, 'rush');
    plan.set(u.id, step ? [step] : []);
  }
  return { id: 'cover', label: 'GET TO COVER', plan, blurb: 'Everyone gets behind the nearest solid thing and shoots from there' };
}

function fallBack(world: World, men: Unit[], from: Foe): Option | null {
  const grid = world.grid;
  const known: Foe[] = knownFoes(world);
  const foes = known.length ? known : [from];
  const plan = new Map<string, Step[]>();
  let smoke: Unit | null = null;
  for (const u of men) {
    const o = grid.toCell(u.pos);
    const spots: Array<{ pos: Vec; score: number }> = [];
    for (let dy = -28; dy <= 28; dy += 2) {
      for (let dx = -28; dx <= 28; dx += 2) {
        if (!grid.canReach(o.cx + dx, o.cy + dy)) continue;
        const pos = grid.toMetres(o.cx + dx, o.cy + dy);
        if (foes.some((f) => !trace(grid, pos, f.pos).blocked)) continue;
        const nearest = Math.min(...foes.map((f) => Math.hypot(f.pos.x - pos.x, f.pos.y - pos.y)));
        spots.push({ pos, score: -Math.hypot(pos.x - u.pos.x, pos.y - u.pos.y) * 0.06 + Math.min(nearest, 60) * 0.02 });
      }
    }
    spots.sort((a, b) => b.score - a.score);
    let best: Step | null = null;
    let most = -Infinity;
    for (const s of spots.slice(0, 40).filter((_, i) => i % 8 === 0)) {
      const step = go(grid, u.pos, s.pos, 'rush');
      if (!step) continue;
      const score = s.score - pathLength([u.pos, ...step.path!]) * 0.04 - seenLength(grid, u.pos, step.path!, foes) * 0.05;
      if (score > most) { most = score; best = step; }
    }
    if (!best) continue;
    const steps: Step[] = [best];
    const seen = foes.find((f) => !trace(grid, u.pos, f.pos).blocked);
    if (seen && u.smoke > 0 && u.nade === 'smoke' && !smoke) {
      smoke = u;
      const d = Math.hypot(seen.pos.x - u.pos.x, seen.pos.y - u.pos.y) || 1;
      const k = Math.min(12, d * 0.4) / d;
      steps.unshift({ kind: 'smoke', at: { x: u.pos.x + (seen.pos.x - u.pos.x) * k, y: u.pos.y + (seen.pos.y - u.pos.y) * k } });
    }
    plan.set(u.id, steps);
  }
  if (!plan.size) return null;
  return {
    id: 'back', label: 'PULL BACK', plan,
    blurb: `Everyone drops out of sight${smoke ? `, ${smoke.callsign} throws smoke first` : ''}`,
  };
}

function freeze(world: World, men: Unit[], foe: Foe): Option {
  const plan = new Map<string, Step[]>();
  for (const u of men) {
    const spot = bestNearbyPosition(world.grid, u.pos, foe.pos, 'crouch', 6, false);
    const step = spot && go(world.grid, u.pos, spot.pos, 'sneak');
    plan.set(u.id, [...(step ? [step] : []), { kind: 'hold', at: { ...foe.pos }, radius: 8, observe: true, go: true }]);
  }
  return { id: 'freeze', label: 'STOP AND WATCH', plan, blurb: 'Everyone gets low, stays quiet and watches where he goes' };
}

/** Every man to a different window with somebody to shoot at from it. */
function holdWindows(world: World, men: Unit[], foe: Foe): Option {
  const { grid } = world;
  const foes = knownFoes(world);
  const all = foes.length ? foes : [foe];
  const spots = posts(grid, world.objective);
  const used: Vec[] = [];
  const plan = new Map<string, Step[]>();
  men.forEach((u, n) => {
    // The first man takes the enemy being asked about, the others share out the rest.
    const at = n ? all[n % all.length] : foe;
    let best: Vec | null = null;
    let most = -Infinity;
    for (const p of [u.pos, ...spots]) {
      if (used.some((q) => (q.f ?? 0) === (p.f ?? 0) && Math.hypot(q.x - p.x, q.y - p.y) < 2.5)) continue;
      const score = grid.coverAgainst(p, at.pos, 'crouch') * 2 + (isClean(trace(grid, p, at.pos)) ? 2 : 0)
        - Math.hypot(p.x - u.pos.x, p.y - u.pos.y) * 0.07 - ((p.f ?? 0) === (u.pos.f ?? 0) ? 0 : 0.5);
      if (score > most) { most = score; best = p; }
    }
    const spot = best ?? u.pos;
    used.push(spot);
    const step = spot === u.pos ? null : go(grid, u.pos, spot, 'rush');
    plan.set(u.id, [...(step ? [step] : []), { kind: 'hold', at: { ...at.pos }, radius: AREA, observe: true, go: true }]);
  });
  return { id: 'hold', label: 'HOLD THE WINDOWS', plan, blurb: 'Everyone takes a different window and shoots from behind it' };
}

/** Let them come to the door, and be waiting for them. */
function drawIn(world: World, men: Unit[]): Option | null {
  const { grid, objective } = world;
  if (!objective.building) return null;
  const foes = knownFoes(world);
  const doors: Vec[] = [];
  const room: Vec[] = [];
  for (let i = 0; i < grid.inside.length; i++) {
    if (grid.inside[i] !== objective.building) continue;
    const cx = i % grid.size;
    const cy = (i / grid.size) | 0;
    if (!grid.canReach(cx, cy)) continue;
    if (grid.kindOf(i) === 'door') doors.push(grid.toMetres(cx, cy));
    else room.push(grid.toMetres(cx, cy));
  }
  if (!doors.length) return null;
  const used: Vec[] = [];
  const plan = new Map<string, Step[]>();
  for (const [n, u] of men.entries()) {
    const door = doors[n % doors.length];
    let best: Vec | null = null;
    let most = -Infinity;
    for (const p of room) {
      if (used.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 2.5)) continue;
      const d = Math.hypot(p.x - door.x, p.y - door.y);
      if (d < 3 || trace(grid, p, door).blocked) continue;
      const seen = foes.filter((f) => !trace(grid, p, f.pos).blocked).length;
      const score = -seen * 2 - Math.abs(d - 6) * 0.1 - Math.hypot(p.x - u.pos.x, p.y - u.pos.y) * 0.03;
      if (score > most) { most = score; best = p; }
    }
    if (!best) continue;
    used.push(best);
    const step = go(grid, u.pos, best, 'rush');
    plan.set(u.id, [...(step ? [step] : []), { kind: 'hold', at: { ...door }, radius: 4, observe: true, go: true }]);
  }
  return plan.size ? { id: 'in', label: 'WAIT INSIDE', plan, blurb: 'Everyone leaves the windows and covers the doors from inside' } : null;
}

/** The answers worth offering about this enemy, best first. */
export function optionsFor(world: World, foe: Foe | null): Option[] {
  const men = world.mine.filter(up);
  if (!men.length) return [];
  if (!foe) {
    const heard = fightOn(world) ? unseenShooter(world) : null;
    if (!fightOn(world)) return [];
    // Seen, but not shot at yet: the trouble is most likely where they are guarding.
    const from = heard ?? { id: '', pos: world.objective.pos };
    const list = [heard && shootBack(world, men, heard), toCover(world, men, from), fallBack(world, men, from)];
    return list.filter((o): o is Option => !!o);
  }
  if (defending(world)) {
    const at = foe;
    const last = drawIn(world, men) ?? fallBack(world, men, at);
    return (fightOn(world) ? [holdWindows(world, men, at), pinAndFlank(world, men, at), last] : [takeTheShot(world, men, at), holdWindows(world, men, at), freeze(world, men, at)])
      .filter((o): o is Option => !!o);
  }
  const list = fightOn(world)
    ? [pinAndFlank(world, men, foe) ?? closeIn(world, men, foe) ?? goRound(world, men, foe) ?? takeTheShot(world, men, foe), toCover(world, men, foe), fallBack(world, men, foe)]
    : [takeTheShot(world, men, foe), pinAndFlank(world, men, foe), freeze(world, men, foe)];
  return list.filter((o): o is Option => !!o);
}

/**
 * Put a reaction in front of whatever is left of the plan.
 *
 * Afterwards the men wait for the word, then find their own way back onto the
 * routes that were drawn for them.
 */
export function applyOption(world: World, o: Option): void {
  for (const u of world.mine) {
    const steps = o.plan.get(u.id);
    if (!steps || !up(u)) continue;
    const rest = u.orders.steps.slice(u.orders.cursor).filter((s) => !s.react);
    const leg = rest.find((s) => s.kind === 'move');
    if (leg) leg.broken = true;
    const first = rest[0];
    const stop: Step[] = !rest.length || steps[steps.length - 1]?.go || (first.kind === 'hold' && first.go) ? [] : [{ kind: 'hold', go: true, react: true }];
    u.orders.steps = [...steps.map((s) => ({ ...s, react: true })), ...stop, ...rest];
    u.orders.cursor = 0;
    u.orders.elapsed = 0;
    u.orders.idle = 0;
  }
}
