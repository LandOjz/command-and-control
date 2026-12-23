/**
 * Enemy behaviour.
 *
 * Four states, escalating: patrol -> suspicious -> searching -> alert. The ladder
 * is the point. A garrison that snaps straight from oblivious to accurate return
 * fire removes any reason to move quietly, and quiet movement is the entire early
 * game. So noticing takes time, and a man who has noticed something but not found
 * it behaves differently from one who is shooting at you.
 */

import { BREAK_THRESHOLD, isMoving, normaliseAngle, PINNED_THRESHOLD } from './combat';
import { clearSteps, setMove } from './orders';
import type { TerrainGrid } from './grid';
import { shotFrom } from './engage';
import { GRADES } from './grades';
import { LEANING, leanTo, lineFrom } from './lean';
import { isClean, trace } from './los';
import { findPath, inView, pathLength, seenMetres } from './path';
import type { Rng } from './rng';
import type { AiState, Standing, Unit, Vec } from './types';
import type { World } from './world';

/**
 * Look for a spot near `pos` that offers cover from `threat` and still has eyes
 * on it. A hole with no view of the enemy is a grave, not a fighting position.
 */
export function findCoverNear(
  grid: TerrainGrid,
  pos: Vec,
  threat: Vec,
  radius = 14,
  requireView = true,
  /** Only places inside this building, for men told to hold it. */
  building = 0,
  /** Everybody else who might shoot at him. Cover from one man is not cover. */
  others: Vec[] = [],
  /** A post he does not stray from. */
  leash: { at: Vec; r: number } | null = null,
): Vec | null {
  const { cx, cy } = grid.toCell(pos);
  const cells = Math.floor(radius / grid.cellSize);
  let best: Vec | null = null;
  // From here he can only hit the car in between, so anywhere decent beats it.
  const useless = requireView && !isClean(trace(grid, pos, threat));
  let bestScore = useless ? 0.3 : grid.coverAgainst(pos, threat) + 0.05;

  for (let dy = -cells; dy <= cells; dy++) {
    for (let dx = -cells; dx <= cells; dx++) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!grid.passable(nx, ny, pos.f)) continue;
      const p = grid.spot(nx, ny, pos.f);
      if (building && grid.buildingAt(p) !== building) continue;
      if (leash && Math.hypot(p.x - leash.at.x, p.y - leash.at.y) > leash.r) continue;
      const cover = grid.coverAgainst(p, threat);
      if (cover <= bestScore) continue;
      if (requireView && !isClean(trace(grid, p, threat))) continue;
      const travel = Math.hypot(dx, dy) * grid.cellSize;
      let score = cover - travel * 0.02;
      if (score <= bestScore) continue;
      for (const o of others) if (grid.coverAgainst(p, o) < 0.4 && !trace(grid, p, o).blocked) score -= 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }
  return best;
}

function scan(unit: Unit, dt: number, rng: Rng, rate = 0.5): void {
  unit.heading += Math.sin(unit.settled * rate + unit.id.length) * dt * 0.6 + rng.range(-0.02, 0.02);
}

/** Where this side believes the other one is. */
export function threats(world: World, unit: Unit): Vec[] {
  const out: Vec[] = [];
  for (const m of world.side(unit.faction)) {
    const p = m.ai && m.ai.lastKnownAge < 25 ? m.ai.lastKnown : null;
    if (p && !out.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 5)) out.push(p);
  }
  return out.slice(0, 4);
}

/** Go there, by whatever way is hidden from the people shooting at him. */
function orderTo(world: World, unit: Unit, dest: Vec, mode: 'sneak' | 'walk' | 'rush'): void {
  const direct = findPath(world.grid, unit.pos, dest);
  const hidden = findPath(world.grid, unit.pos, dest, inView(world.grid, threats(world, unit)));
  // A long way round is more time on his feet, not less.
  const path = hidden && direct && pathLength(hidden) < pathLength(direct) * 1.7 + 4 ? hidden : direct;
  if (path && path.length) {
    setMove(unit, path.slice(1));
    unit.orders.move = mode;
    // The pace belongs to the leg. Set only on the man, it was reset a moment later,
    // and a guard dashing for cover strolled across the open at a crouch.
    unit.orders.steps[0].pace = mode;
  }
}

/** The nearest place he can get to that a sniper at `from` cannot see. */
function outOfSight(grid: TerrainGrid, pos: Vec, from: Vec, inside: number): Vec | null {
  let best: Vec | null = null;
  let near = Infinity;
  for (let r = 2; r <= 14; r += 2) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const c = grid.toCell({ x: pos.x + Math.cos(a) * r, y: pos.y + Math.sin(a) * r });
      if (!grid.inBounds(c.cx, c.cy) || !grid.canReach(c.cx, c.cy, pos.f ?? 0)) continue;
      const p: Vec = { ...grid.toMetres(c.cx, c.cy), ...(pos.f ? { f: pos.f } : {}) };
      if (inside && grid.buildingAt(p) !== inside) continue;
      if (!trace(grid, from, p).blocked) continue;
      const path = findPath(grid, pos, p);
      if (path && path.length < near) { near = path.length; best = p; }
    }
    if (best) return best;
  }
  return best;
}

/** Round the side of a man who cannot lift his head: the nearest place with a clear shot at him. */
function roundHim(grid: TerrainGrid, pos: Vec, at: Vec, others: Vec[], far = 22, walk = 28, seen = 5): Vec | null {
  const spots: Array<{ p: Vec; d: number }> = [];
  for (let r = 4; r <= 13; r += 3) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const c = grid.toCell({ x: at.x + Math.cos(a) * r, y: at.y + Math.sin(a) * r });
      if (!grid.canReach(c.cx, c.cy, at.f ?? 0)) continue;
      const p = grid.spot(c.cx, c.cy, at.f);
      if (shotFrom(grid, p, at) === 'kill') spots.push({ p, d: Math.hypot(p.x - pos.x, p.y - pos.y) });
    }
  }
  spots.sort((a, b) => a.d - b.d);
  // Not if it means running past the rest of them.
  return spots.filter((s) => s.d < far).slice(0, 6).find((s) => {
    const path = findPath(grid, pos, s.p);
    return !!path && pathLength(path) < walk && seenMetres(grid, pos, path.slice(1), others) < seen;
  })?.p ?? null;
}

/** Looking for somewhere better takes a moment. Once a second is plenty. */
function look(ai: AiState): boolean {
  if ((ai.seek ?? 0) > 0) return false;
  ai.seek = 1;
  return true;
}

/** Off to better cover, and then he stays there a while instead of hopping about. */
function dashTo(world: World, unit: Unit, spot: Vec): void {
  orderTo(world, unit, spot, 'rush');
  unit.ai!.seek = 7;
}

/** The AI plans one thing at a time, so 'is he busy' is just 'is he walking'. */
function idle(unit: Unit): boolean {
  return !isMoving(unit);
}

const gap = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Seconds a guard keeps a man in mind after losing sight of him. */
const MEMORY = 5;
/** Has this guard seen that man himself, just now? */
export const noticed = (world: World, guard: Unit, man: Unit): boolean => (guard.ai?.noticed?.[man.id] ?? -99) > world.time - MEMORY;

/** Eyes on the way he is walking. */
function faceAlong(unit: Unit): void {
  const next = unit.orders.steps.find((s) => s.kind === 'move')?.path?.[0];
  if (next) unit.heading = Math.atan2(next.y - unit.pos.y, next.x - unit.pos.x);
}

/**
 * What somebody drew for this man, before his own judgement.
 *
 * True means he is busy doing it. Anything else is left to him: he still finds
 * cover, shoots and keeps his head down like everybody else.
 */
function followPlan(world: World, unit: Unit, dt: number): boolean {
  const ai = unit.ai!;
  const d = ai.drawn;
  if (!d) return false;
  const { grid } = world;
  // In it himself, not just told about it over the radio.
  const sees = (within: number) => world.units.some((e) => e.faction !== unit.faction && e.condition !== 'dead' && e.condition !== 'downed' && gap(e.pos, unit.pos) < within && noticed(world, unit, e) && isClean(trace(grid, unit.pos, e.pos)));
  const hot = ai.mode === 'alert' && (unit.tookFire < 3 || (ai.lastKnownAge < 3 && sees(40)));

  // Waiting at the base, then on the road from it.
  if (d.base) {
    const b = d.base;
    if (!b.out) {
      const called = b.when === 'taken' ? world.overrun > 0 : world.redAlarm > 0.3 || world.side(unit.faction).some((m) => m.ai?.mode === 'alert');
      if (called) b.delay -= dt;
      if (!called || b.delay > 0) return false;
      b.out = true;
      ai.postAt = ai.post = undefined;
      clearSteps(unit);
    }
    // Shot at on the road, they fight there. When it goes quiet they come on.
    if (hot) return false;
    // The road was drawn for a reason, so a noise is not enough to leave it. Somebody called in close by is.
    if ([...world.intel[unit.faction].contacts.values()].some((c) => c.shared && !c.gone && c.condition !== 'dead' && c.age < 8 && gap(c.pos, unit.pos) < 30)) b.next = b.route.length;
    while (b.next < b.route.length && gap(unit.pos, b.route[b.next]) < 4) { b.next++; clearSteps(unit); }
    if (b.next < b.route.length) {
      if (idle(unit)) {
        orderTo(world, unit, b.route[b.next], b.when === 'taken' ? 'rush' : 'walk');
        // Nowhere he can walk to. On to the next one.
        if (idle(unit)) b.next++;
      }
      faceAlong(unit);
      return true;
    }
    d.base = undefined;
    d.hunt = { at: null, wait: 0, done: [] };
  }
  if (d.hunt) {
    // He has one of them in front of him: stop and shoot, not run at him.
    if (hot || sees(45)) {
      if (ai.mode !== 'alert') { ai.mode = 'alert'; clearSteps(unit); }
      return false;
    }
    return huntDown(world, unit, dt, d.hunt);
  }

  if (world.overrun > 8 && !hot) return false;
  const at = ai.lastKnown;
  if (d.running) {
    if (isMoving(unit) && (d.does === 'back' || !sees(14))) { faceAlong(unit); return true; }
    d.running = false;
    d.wait = 6;
    clearSteps(unit);
  }
  if (!at || ai.lastKnownAge > 20 || (ai.mode !== 'alert' && ai.mode !== 'searching')) return false;
  const go = (to: Vec): boolean => {
    clearSteps(unit);
    orderTo(world, unit, to, 'rush');
    d.running = isMoving(unit);
    return d.running;
  };

  if (d.does === 'back' && d.back && !d.left) {
    // Too close, hurt, or the man beside him is down.
    const lost = world.units.some((m) => m !== unit && m.faction === unit.faction && (m.condition === 'dead' || m.condition === 'downed') && gap(m.pos, unit.pos) < 16);
    if (gap(at, unit.pos) < 28 || unit.condition === 'wounded' || lost) {
      d.left = true;
      ai.postAt = { ...d.back };
      ai.route = [];
      ai.post = undefined;
      return go(d.back);
    }
    return false;
  }

  if (d.does !== 'flank' && d.does !== 'push') return false;
  d.wait -= dt;
  if (d.wait > 0 || !idle(unit) || shotFrom(grid, unit.pos, at) === 'kill') return false;
  d.wait = 6;
  ai.postAt = ai.post = undefined;
  if (d.does === 'flank') {
    const side = roundHim(grid, unit.pos, at, threats(world, unit).filter((p) => gap(p, at) > 5), 60, 90, 10);
    return !!side && go(side);
  }
  // From one piece of cover to the next, ten metres at a time.
  const far = gap(at, unit.pos);
  if (far < 12) return false;
  const k = Math.min(10, far - 8) / far;
  const ahead = { x: unit.pos.x + (at.x - unit.pos.x) * k, y: unit.pos.y + (at.y - unit.pos.y) * k };
  const spot = findCoverNear(grid, ahead, at, 9, true) ?? findCoverNear(grid, ahead, at, 9, false);
  return !!spot && gap(spot, at) < far - 3 && go(spot);
}

/**
 * The best idea a man has of where the attackers are: somebody seen and called in,
 * or a shot heard. Never where they really are.
 */
function scent(world: World, unit: Unit, done: Array<{ at: Vec; t: number }>, fresh = 90): Vec | null {
  const it = world.intel[unit.faction];
  let best: Vec | null = null;
  let least = Infinity;
  const rate = (pos: Vec, age: number, vague: number) => {
    if (age > fresh || done.some((p) => gap(p.at, pos) < 8 && p.t > world.time - age)) return;
    const q = age * 1.2 + gap(pos, unit.pos) * 0.5 + vague;
    if (q < least) { least = q; best = pos; }
  };
  for (const c of it.contacts.values()) {
    if (c.condition !== 'dead' && !c.gone && (c.shared || c.spotterId === unit.id)) rate(c.pos, c.age, 0);
  }
  for (const h of it.hints.values()) rate(h.pos, h.age, 12);
  // One of them heard it, all of them have it.
  for (const m of world.side(unit.faction)) {
    const h = m.ai?.drawn?.heard;
    if (h) rate(h.at, world.time - h.t, 12);
  }
  return best;
}

/**
 * Reinforcements are not there to stand in the building. They go after the men who
 * raised the alarm: some keep still and watch while the others move up, one goes
 * at him and the rest come round the sides. With nobody to go on they search.
 */
function huntDown(world: World, unit: Unit, dt: number, h: NonNullable<Standing['hunt']>): boolean {
  const ai = unit.ai!;
  const { grid } = world;
  const pack = world.side(unit.faction).filter((m) => m.ai?.drawn?.hunt && m.condition !== 'dead' && m.condition !== 'downed');
  ai.postAt = ai.post = undefined;
  ai.mode = 'searching';
  ai.timer = Math.max(ai.timer, 20);
  h.wait -= dt;

  // Been there, and there is nobody. Everybody hears about it.
  if (h.at && gap(h.at, unit.pos) < 14 && !trace(grid, unit.pos, h.at).blocked) {
    for (const m of pack) {
      const o = m.ai!.drawn!.hunt!;
      o.done = [...o.done.slice(-7), { at: { ...h.at }, t: world.time }];
    }
    h.at = null;
    h.wait = Math.min(h.wait, 1);
    clearSteps(unit);
  }
  if (isMoving(unit)) { faceAlong(unit); return true; }
  if (h.wait > 0) return false;
  const known = scent(world, unit, h.done);
  // Close to him they go half at a time, so there is always somebody watching. Nobody is left behind.
  if (known && gap(known, unit.pos) < 40 && h.wait > -5 && pack.filter((m) => m !== unit && isMoving(m)).length >= Math.ceil(pack.length / 2)) return false;

  const at = known ?? h.at ?? sweep(world, unit, h.done, h.round);
  h.at = { ...at };
  if (known) h.round = { ...known };
  ai.interest = { ...at };
  const far = gap(at, unit.pos);
  // One straight at him, the next round one side, the next round the other.
  const slot = pack.indexOf(unit);
  const turn = slot % 3 === 0 ? 0 : (slot % 3 === 1 ? 1 : -1) * 1.05;
  const dir = Math.atan2(unit.pos.y - at.y, unit.pos.x - at.x) + turn;
  const goal = far > 22 && known ? { x: at.x + Math.cos(dir) * 17, y: at.y + Math.sin(dir) * 17 } : at;
  const left = gap(goal, unit.pos);
  const k = Math.min(1, (known && far < 45 ? 14 : 24) / Math.max(1, left));
  const ahead = { ...unit.pos, x: unit.pos.x + (goal.x - unit.pos.x) * k, y: unit.pos.y + (goal.y - unit.pos.y) * k };
  const c = grid.toCell(ahead);
  const spot = !grid.inBounds(c.cx, c.cy) ? null : findCoverNear(grid, ahead, at, 8, true) ?? findCoverNear(grid, ahead, at, 8, false);
  // Cover on the way if there is any that gets him closer, or else straight there.
  orderTo(world, unit, spot && gap(spot, goal) < left - 4 ? spot : at, known && far < 45 && far > 20 ? 'rush' : 'walk');
  // Close to him, he stops behind something and watches before he goes any nearer.
  h.wait = !known ? 2.5 : far < 35 ? 5 : 1.5;
  // Nowhere to walk to from here. Think of somewhere else.
  if (idle(unit)) { h.done.push({ at: { ...at }, t: world.time }); h.at = null; }
  return true;
}

/**
 * Nobody seen and nothing new heard: the ground around the last place they were,
 * and only then the objective and the ground around that. The least looked at first.
 */
function sweep(world: World, unit: Unit, done: Array<{ at: Vec; t: number }>, round?: Vec): Vec {
  const { grid, objective } = world;
  const near = round && done.filter((p) => gap(p.at, round) < 34).length < 6 ? round : null;
  if (!near && !done.some((p) => gap(p.at, objective.pos) < 8)) return objective.pos;
  const mid = near ?? objective.pos;
  let best = mid;
  let most = -Infinity;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r = near ? (i % 2 ? 14 : 24) : i % 2 ? 24 : 38;
    const p = { x: mid.x + Math.cos(a) * r, y: mid.y + Math.sin(a) * r };
    const c = grid.toCell(p);
    if (!grid.inBounds(c.cx, c.cy) || !grid.canReach(c.cx, c.cy) || grid.inside[grid.idx(c.cx, c.cy)]) continue;
    const old = Math.min(40, ...done.map((q) => gap(q.at, p)));
    const score = old - gap(p, unit.pos) * 0.4 + world.rng.next() * 4;
    if (score > most) { most = score; best = p; }
  }
  return best;
}

export function updateAi(world: World, unit: Unit, dt: number): void {
  const ai = unit.ai;
  if (!ai) return;
  if (unit.condition === 'dead' || unit.condition === 'downed') {
    clearSteps(unit);
    return;
  }
  if ((unit.stun ?? 0) > 0) return;
  if (ai.dodge && ai.dodge > 0) { ai.dodge -= dt; return; }

  const hold = ai.postAt ? world.grid.buildingAt(ai.postAt) : 0;
  // Told to hold a place, he looks for cover beside it and not three gardens away.
  const mark = ai.drawn;
  const tied = mark && world.overrun <= 8 && (mark.does === 'hold' || mark.does === 'back') ? { at: mark.left && mark.back ? mark.back : mark.post, r: 8 } : null;
  ai.timer = Math.max(0, ai.timer - dt);
  ai.reaction = Math.max(0, ai.reaction - dt);
  ai.seek = Math.max(0, (ai.seek ?? 0) - dt);
  if (ai.lastKnown) ai.lastKnownAge += dt;

  // Suppression overrides intent: a pinned man stops being a soldier.
  if (unit.suppression > PINNED_THRESHOLD) {
    clearSteps(unit);
    unit.orders.move = 'crawl';
    return;
  }
  if (unit.suppression > BREAK_THRESHOLD) {
    unit.orders.move = 'crawl';
    const threat = ai.lastKnown;
    if (threat && idle(unit)) {
      const cover = findCoverNear(world.grid, unit.pos, threat, 10, false, hold, [], tied);
      if (cover && world.grid.coverAgainst(unit.pos, threat) < 0.45) orderTo(world, unit, cover, 'rush');
    }
    return;
  }

  // Somebody right in front of him. Nobody drilled turns his back on that to look for cover.
  if (GRADES[unit.grade ?? 'medium'].drilled && ai.mode === 'alert' && ai.reaction <= 0 && !(mark?.running && mark.does === 'back')) {
    const foe = world.units.find((c) => c.faction !== unit.faction && c.condition !== 'dead' && c.condition !== 'downed'
      && (c.pos.f ?? 0) === (unit.pos.f ?? 0) && gap(c.pos, unit.pos) <= 12 && noticed(world, unit, c) && !trace(world.grid, unit.pos, c.pos).blocked);
    if (foe) {
      clearSteps(unit);
      unit.orders.move = 'sneak';
      unit.heading = Math.atan2(foe.pos.y - unit.pos.y, foe.pos.x - unit.pos.x);
      ai.lastKnown = { ...foe.pos };
      ai.lastKnownAge = 0;
      return;
    }
  }

  if (followPlan(world, unit, dt)) return;

  // Hiding from a sniper stops mattering once they are standing on the objective.
  if (world.overrun > 8) ai.sniper = undefined;

  // A rifle crack, and a mate drops: nobody stays where that man can see him.
  if (ai.sniper) {
    ai.sniper.left -= dt;
    // And nobody goes back to strolling about until it has been quiet for a long time.
    if (ai.mode !== 'alert') { ai.mode = 'searching'; ai.timer = Math.max(ai.timer, 5); }
    if (ai.sniper.left <= 0) ai.sniper = undefined;
    else if (ai.mode === 'searching' && idle(unit)) {
      if (ai.sniper.look > 0) ai.sniper.look -= dt;
      else {
        ai.sniper.look = 1;
        if (!trace(world.grid, ai.sniper.at, unit.pos).blocked) {
          const spot = outOfSight(world.grid, unit.pos, ai.sniper.at, hold);
          if (spot) orderTo(world, unit, spot, 'rush');
        }
      }
      unit.heading = Math.atan2(ai.sniper.at.y - unit.pos.y, ai.sniper.at.x - unit.pos.x);
      if (isMoving(unit) || trace(world.grid, ai.sniper.at, unit.pos).blocked) {
        return;
      }
    }
  }

  // They are standing on what he was guarding. He does not sit it out: he comes back for it.
  if (world.overrun > 8 && ai.mode !== 'alert') {
    const at = world.objective.pos;
    ai.postAt = undefined;
    ai.mode = 'searching';
    ai.timer = Math.max(ai.timer, 5);
    ai.interest = ai.lastKnown = { ...at };
    if (idle(unit) && trace(world.grid, unit.pos, at).blocked) orderTo(world, unit, at, 'sneak');
    if (isMoving(unit)) {
      const next = unit.orders.steps.find((s) => s.kind === 'move')?.path?.[0] ?? at;
      unit.heading = Math.atan2(next.y - unit.pos.y, next.x - unit.pos.x);
      // Stop where he can first see the place, and fight from there.
      if (!trace(world.grid, unit.pos, at).blocked) {
        const spot = world.grid.coverAgainst(unit.pos, at) >= 0.4 ? null : findCoverNear(world.grid, unit.pos, at, 12, true);
        clearSteps(unit);
        if (spot) orderTo(world, unit, spot, 'rush');
      }
      return;
    }
  }

  const danger = ai.lastKnown ?? ai.interest;
  const others = danger ? threats(world, unit).filter((p) => Math.hypot(p.x - danger.x, p.y - danger.y) > 5) : [];

  switch (ai.mode) {
    case 'patrol': {
      unit.orders.move = 'walk';
      if (ai.postAt && idle(unit) && (Math.hypot(ai.postAt.x - unit.pos.x, ai.postAt.y - unit.pos.y) > 1 || (ai.postAt.f ?? 0) !== (unit.pos.f ?? 0))) {
        orderTo(world, unit, ai.postAt, 'walk');
        break;
      }
      if (ai.route.length === 0) {
        if (!idle(unit)) break;
        clearSteps(unit);
        scan(unit, dt, world.rng);
        // Posted at a window: his eyes wander, but not off the street he guards.
        if (ai.post !== undefined) {
          const off = normaliseAngle(unit.heading - ai.post);
          unit.heading = ai.post + Math.max(-0.7, Math.min(0.7, off));
        }
        break;
      }
      if (idle(unit)) {
        ai.routeIndex = (ai.routeIndex + 1) % ai.route.length;
        orderTo(world, unit, ai.route[ai.routeIndex], 'walk');
      }
      break;
    }

    case 'suspicious': {
      unit.orders.move = 'sneak';
      if (ai.interest) {
        unit.heading = Math.atan2(ai.interest.y - unit.pos.y, ai.interest.x - unit.pos.x);
        const dist = Math.hypot(ai.interest.x - unit.pos.x, ai.interest.y - unit.pos.y);
        // A noise on a quiet night is worth a look. Once there has been shooting it
        // is not: he gets behind something and lets whoever it is come to him.
        if (world.redAlarm > 0.3) {
          if (idle(unit) && look(ai)) {
            const spot = world.grid.coverAgainst(unit.pos, ai.interest) >= 0.4 ? null : findCoverNear(world.grid, unit.pos, ai.interest, 18, false, hold, others, tied);
            if (spot) dashTo(world, unit, spot);
          }
        } else if (!hold && dist > 28 && idle(unit)) orderTo(world, unit, ai.interest, 'walk');
      }
      if (ai.timer <= 0) {
        ai.mode = 'patrol';
        ai.interest = null;
      }
      break;
    }

    case 'alert': {
      const threat = ai.lastKnown;
      unit.orders.move = 'sneak';
      if (!threat) {
        ai.mode = 'searching';
        ai.timer = 25;
        break;
      }
      unit.heading = Math.atan2(threat.y - unit.pos.y, threat.x - unit.pos.x);

      // Somebody is pinned and this man cannot finish it from here. One of them
      // goes round while the rest keep firing, the same way the player would.
      const pinned = world.units.find((u) => u.faction !== unit.faction && u.condition !== 'dead' && u.condition !== 'downed'
        && u.suppression > BREAK_THRESHOLD && Math.hypot(u.pos.x - threat.x, u.pos.y - threat.y) < 3);
      const useless = !hold && !!pinned && Math.hypot(threat.x - unit.pos.x, threat.y - unit.pos.y) < 32 && shotFrom(world.grid, unit.pos, pinned.pos) !== 'kill';
      ai.press = useless ? (ai.press ?? 0) + dt : 0;
      if (ai.press > 5 && idle(unit) && !world.side(unit.faction).some((m) => m !== unit && isMoving(m) && (m.ai?.press ?? 0) > 5)) {
        const side = roundHim(world.grid, unit.pos, pinned!.pos, threats(world, unit).filter((p) => Math.hypot(p.x - pinned!.pos.x, p.y - pinned!.pos.y) > 5));
        if (side) { orderTo(world, unit, side, 'rush'); break; }
        ai.press = 0;
      }
      if ((ai.press ?? 0) > 5 && isMoving(unit)) break;

      // Get behind something, then stay there and shoot.
      const round = GRADES[unit.grade ?? 'medium'].drilled ? leanTo(world.grid, unit.pos, threat) : null;
      const currentCover = Math.max(world.grid.coverAgainst(unit.pos, threat), round ? LEANING : 0);
      const clear = isClean(round ? lineFrom(world.grid, unit.pos, threat) : trace(world.grid, unit.pos, threat));
      const stuck = !clear && unit.settled > 2.5 && unit.suppression < BREAK_THRESHOLD;
      if ((currentCover < 0.4 || stuck) && idle(unit) && look(ai)) {
        const cover = findCoverNear(world.grid, unit.pos, threat, 18, true, hold, others, tied) ?? (currentCover < 0.2 ? findCoverNear(world.grid, unit.pos, threat, 18, false, hold, others, tied) : null);
        if (cover) dashTo(world, unit, cover);
        // Nowhere better: look again in a while, not ten times a second.
        else if (stuck) unit.settled = 0.5;
      } else if (currentCover >= 0.4 && clear) {
        clearSteps(unit);
      }

      // Caught with nothing to get behind. Flat on the ground beats standing there.
      if (idle(unit) && currentCover < 0.2) unit.orders.move = 'crawl';

      if (ai.lastKnownAge > 9) {
        ai.mode = 'searching';
        ai.timer = 30;
      }
      break;
    }

    case 'searching': {
      unit.orders.move = 'sneak';
      const goal = ai.lastKnown ?? ai.interest;
      if (goal) {
        unit.heading = Math.atan2(goal.y - unit.pos.y, goal.x - unit.pos.x);
        const dist = Math.hypot(goal.x - unit.pos.x, goal.y - unit.pos.y);
        const lying = !hold && world.grid.coverAgainst(unit.pos, goal) < 0.2;
        // He knows roughly where you are. He gets behind something that looks at
        // it and waits, instead of strolling over until he is standing on you.
        if (idle(unit)) {
          const set = world.grid.coverAgainst(unit.pos, goal) >= 0.4;
          const spot = set || !look(ai) ? null : findCoverNear(world.grid, unit.pos, goal, 18, true, hold, others, tied) ?? findCoverNear(world.grid, unit.pos, goal, 18, false, hold, others, tied);
          if (spot) dashTo(world, unit, spot);
          else { if (lying) unit.orders.move = 'crawl'; scan(unit, dt, world.rng, 0.4); }
        } else if (dist <= 40 && world.grid.coverAgainst(unit.pos, goal) >= 0.4) {
          clearSteps(unit);
        }
      } else {
        scan(unit, dt, world.rng, 1.1);
      }
      // There has been shooting. Nobody goes back to strolling round while it is fresh.
      if (ai.timer <= 0 && world.redAlarm > 0.25) ai.timer = 8;
      else if (ai.timer <= 0) {
        ai.mode = 'patrol';
        ai.lastKnown = null;
        ai.interest = null;
      }
      break;
    }
  }
}

/** Raise a man's alert state from a stimulus, never lowering it. */
export function alert(unit: Unit, mode: 'suspicious' | 'alert' | 'searching', at: Vec | null, duration: number): void {
  const ai = unit.ai;
  if (!ai) return;
  const rank = { patrol: 0, suspicious: 1, searching: 2, alert: 3 } as const;

  // Going from 'nothing is happening' to aimed fire takes a beat: register the
  // shape, decide it is hostile, bring the weapon up. Without this the defender
  // shoots on the same tick he first sees you, and no approach is survivable.
  if (mode === 'alert' && ai.mode !== 'alert') {
    ai.reaction = 1.0 + (1 - unit.skill) * 1.4;
  }

  if (rank[mode] >= rank[ai.mode]) {
    // Whatever he was strolling towards can wait. He used to finish his walk across
    // the open first and only then look for something to get behind.
    if (rank[mode] >= 2 && rank[ai.mode] < 2) { clearSteps(unit); ai.seek = 0; }
    ai.mode = mode;
    ai.timer = Math.max(ai.timer, duration);
  }
  if (at) {
    ai.interest = { ...at };
    if (mode === 'alert') {
      ai.lastKnown = { ...at };
      ai.lastKnownAge = 0;
    }
  }
}
