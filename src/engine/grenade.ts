/**
 * Frags and flashbangs.
 *
 * Both are thrown over things, never through them. Into a building they go by a
 * window or a door he can see, and up or down a staircase he is standing near. A
 * frag kills and wounds whoever it can reach, friends included, and anybody who
 * sees it land may run, which is half of what it is for. A flash hurts nobody, but
 * nobody in the room can do anything for a few seconds.
 */

import { setMove } from './orders';
import { alert } from './ai';
import { isMoving, PINNED_THRESHOLD, unaware } from './combat';
import type { TerrainGrid } from './grid';
import { duckTo } from './instinct';
import { trace } from './los';
import { besides } from './lean';
import { findPath, pathLength } from './path';
import type { Nade, SimEvent, Unit, Vec } from './types';
import { other, type World } from './world';

/** As far as a man can throw, in metres. */
export const THROW_RANGE = 28;
/**
 * As far as he can throw it that way. Downhill it carries, uphill it drops short:
 * about a metre for every metre of height.
 */
export function throwReach(grid: TerrainGrid, from: Vec, to: Vec): number {
  if (!grid.ground) return THROW_RANGE;
  const d = Math.max(1, dist(from, to));
  const k = Math.min(1, THROW_RANGE / d);
  const at = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
  return Math.max(16, Math.min(38, THROW_RANGE + grid.groundAt(from) - grid.groundAt(at)));
}

/** Steeper than this and it does not stay where it lands. */
const ROLLS = 0.22;

/** Where it comes to rest. On a slope that is some way further down. */
export function roll(grid: TerrainGrid, at: Vec): Vec {
  if (!grid.ground || at.f || grid.buildingAt(at)) return at;
  let p = { ...at };
  for (let i = 0; i < 6; i++) {
    const c = grid.toCell(p);
    const here = grid.groundAt(p);
    let best: Vec | null = null;
    let drop = ROLLS;
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      if (!grid.canReach(c.cx + x, c.cy + y)) continue;
      const q = grid.spot(c.cx + x, c.cy + y);
      const i2 = grid.idx(c.cx + x, c.cy + y);
      // A log, a rock or a wall stops it.
      if (grid.height[i2] || grid.inside[i2]) continue;
      const s = (here - grid.groundAt(q)) / (Math.hypot(x, y) * grid.cellSize);
      if (s > drop) { drop = s; best = q; }
    }
    if (!best) break;
    p = best;
  }
  return p;
}

/** Further than this nobody gets one through a window. */
const INTO = 16;
/** Metres a frag reaches in the open, and in a room, where the walls keep it in. */
export const FRAG = { open: 6, room: 7.5 } as const;
export const FLASH = { open: 6, room: 11 } as const;

/** One in the air, or lying there about to go off. */
export interface LiveNade {
  kind: Exclude<Nade, 'smoke'>;
  from: Vec;
  pos: Vec;
  /** The corner it went round, or the wall it came off. */
  via?: Vec;
  /** Seconds still in the air, out of how many, and then until it goes off. */
  air: number;
  flight: number;
  left: number;
  by: string;
}

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const level = (p: Vec) => p.f ?? 0;

/** Nothing taller than he can throw over, all the way there. */
function lobs(grid: TerrainGrid, a: Vec, b: Vec): boolean {
  const n = Math.max(1, Math.ceil(dist(a, b) * 2));
  for (let i = 1; i < n; i++) {
    const c = grid.toCell({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
    if (!grid.inBounds(c.cx, c.cy)) return false;
    const at = grid.idx(c.cx, c.cy);
    if (grid.occlusion[at] >= 1 && grid.top[at] > 3.2) return false;
    if (grid.inside[at]) return false;
  }
  return true;
}

/** Windows and doors of one building, on one floor. */
function openings(grid: TerrainGrid, id: number, f: number, near: Vec, within: number): Vec[] {
  const out: Vec[] = [];
  const o = grid.toCell(near);
  const r = Math.ceil(within / grid.cellSize);
  for (let cy = o.cy - r; cy <= o.cy + r; cy++) {
    for (let cx = o.cx - r; cx <= o.cx + r; cx++) {
      if (!grid.inBounds(cx, cy) || grid.inside[grid.idx(cx, cy)] !== id) continue;
      const k = grid.kindOf(grid.idx(cx, cy));
      if (k === 'window' || (k === 'door' && !f)) out.push(grid.spot(cx, cy, f));
    }
  }
  return out.sort((a, b) => dist(a, near) - dist(b, near) || a.x - b.x || a.y - b.y);
}

/**
 * Where a throw from here to there comes down, or null if there is no way to get
 * it there. Further than he can throw comes down short.
 */
export const throwTo = (grid: TerrainGrid, from: Vec, to: Vec): Vec | null => lob(grid, from, to)?.at ?? null;

/** Metres it still travels after coming off a wall. */
const BOUNCE = 4.5;

/**
 * The way a throw gets there without the man showing more than an arm: straight, or
 * round the corner he is behind, or off the wall further along.
 */
export function lob(grid: TerrainGrid, from: Vec, to: Vec, /** Cheaper: only what he can reach round the corner. */ quick = false): { at: Vec; via?: Vec } | null {
  const d = dist(from, to);
  const far = throwReach(grid, from, to);
  const aim: Vec = d > far ? { ...to, x: from.x + ((to.x - from.x) / d) * far, y: from.y + ((to.y - from.y) / d) * far } : { ...to };
  const here = straight(grid, from, aim);
  if (here) return { at: here };
  const arms = besides(grid, from);
  for (const h of arms) {
    const at = straight(grid, h, aim);
    if (at) return { at, via: h };
  }
  if (quick) return null;
  const c = grid.toCell(aim);
  if (!grid.passable(c.cx, c.cy, aim.f)) return null;
  if (!grid.buildingAt(aim)) delete aim.f;
  const walls: Vec[] = [];
  const r = Math.ceil(BOUNCE / grid.cellSize);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (!grid.inBounds(c.cx + dx, c.cy + dy) || !grid.passable(c.cx + dx, c.cy + dy, aim.f)) continue;
      const k = grid.spot(c.cx + dx, c.cy + dy, aim.f);
      if (dist(k, aim) <= BOUNCE && dist(k, aim) > 0.5 && dist(from, k) + dist(k, aim) <= THROW_RANGE && !trace(grid, k, aim).blocked) walls.push(k);
    }
  }
  walls.sort((a, b) => dist(a, aim) - dist(b, aim) || a.x - b.x || a.y - b.y);
  for (const k of walls) for (const h of [from, ...arms]) if (straight(grid, h, k)) return { at: aim, via: k };
  return null;
}

/**
 * The nearest place he could throw it from, for when he cannot from here. Out of
 * sight of where it lands if there is one, and never so near that it gets him too.
 */
export function throwSpot(grid: TerrainGrid, from: Vec, to: Vec, kind: Nade, foes: Vec[] = [], reach = 18): Vec | null {
  const o = grid.toCell(from);
  const safe = (kind === 'frag' ? blastRadius(grid, kind, to) : 4) + 1.5;
  const spots: Array<{ p: Vec; cost: number }> = [];
  const watched = [to, ...foes.slice(0, 4)];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, from.f)) continue;
      const p = grid.spot(o.cx + dx, o.cy + dy, from.f);
      const d = dist(p, from);
      if (d > reach || dist(p, to) < safe || dist(p, to) > throwReach(grid, p, to)) continue;
      spots.push({ p, cost: d + watched.filter((w) => !trace(grid, p, w).blocked).length * 7 });
    }
  }
  spots.sort((a, b) => a.cost - b.cost || a.p.x - b.p.x || a.p.y - b.p.y);
  let tried = 0;
  for (const { p } of spots) {
    if (!lob(grid, p, to, true)) continue;
    const path = findPath(grid, from, p);
    if (path && pathLength(path) < reach * 1.8) return p;
    if (++tried > 5) break;
  }
  return null;
}

/** Straight there: over the cars, out of one window and in at another, or up the stairs. */
function straight(grid: TerrainGrid, from: Vec, to: Vec): Vec | null {
  const at: Vec = { ...to };
  const c = grid.toCell(at);
  if (!grid.passable(c.cx, c.cy, at.f)) return null;
  const a = grid.buildingAt(from);
  const b = grid.buildingAt(at);
  if (!b) delete at.f;

  if (a && a === b) {
    if (level(from) === level(at)) return trace(grid, from, at).blocked ? null : at;
    // Up the stairs, or down them.
    if (Math.abs(level(from) - level(at)) > 1) return null;
    const o = grid.toCell(from);
    for (let dy = -8; dy <= 8; dy++) {
      for (let dx = -8; dx <= 8; dx++) {
        const [cx, cy] = [o.cx + dx, o.cy + dy];
        if (!grid.inBounds(cx, cy) || grid.inside[grid.idx(cx, cy)] !== a || grid.kindOf(grid.idx(cx, cy)) !== 'stairs') continue;
        const [low, high] = [grid.spot(cx, cy, from.f), grid.spot(cx, cy, at.f)];
        if (dist(from, low) <= 8 && dist(high, at) <= 9 && !trace(grid, from, low).blocked && !trace(grid, high, at).blocked) return at;
      }
    }
    return null;
  }

  // Out of the window he is at, or the door.
  const outs = a ? openings(grid, a, level(from), from, 3.5).filter((o) => !trace(grid, from, o).blocked) : [from];
  if (!outs.length) return null;
  if (!b) return outs.some((o) => lobs(grid, o, at)) ? roll(grid, at) : null;
  // And in at one of theirs.
  for (const o of openings(grid, b, level(at), at, 9)) {
    if (dist(from, o) <= INTO && !trace(grid, from, o).blocked && !trace(grid, o, at).blocked) return at;
  }
  return null;
}

/** Does it go off in the same place he is in, with nothing solid between them? */
export function reaches(grid: TerrainGrid, at: Vec, p: Vec): boolean {
  return level(at) === level(p) && (dist(at, p) < 0.8 || !trace(grid, at, p).blocked);
}

export const blastRadius = (grid: TerrainGrid, kind: Nade, at: Vec): number =>
  kind === 'smoke' ? 9 : (kind === 'frag' ? FRAG : FLASH)[grid.buildingAt(at) ? 'room' : 'open'];

/** The nearest place out of its way that he could reach before it goes off. */
function clear(grid: TerrainGrid, u: Unit, at: Vec): Vec | null {
  const o = grid.toCell(u.pos);
  const r = blastRadius(grid, 'frag', at) + 1;
  const spots: Array<{ p: Vec; d: number }> = [];
  for (let dy = -9; dy <= 9; dy++) {
    for (let dx = -9; dx <= 9; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, u.pos.f)) continue;
      const p = grid.spot(o.cx + dx, o.cy + dy, u.pos.f);
      const d = dist(p, u.pos);
      if (d < 1 || d > 9 || dist(p, at) < 2.5 || (dist(p, at) < r && reaches(grid, at, p))) continue;
      spots.push({ p, d });
    }
  }
  spots.sort((a, b) => a.d - b.d || a.p.x - b.p.x || a.p.y - b.p.y);
  for (const { p } of spots.slice(0, 6)) {
    const path = findPath(grid, u.pos, p);
    if (path && pathLength(path) < 10) return p;
  }
  return null;
}

/** It lands. Whoever sees it, and is not flat on his face, gets out. */
function land(world: World, n: LiveNade, t: number, events: SimEvent[]): void {
  if (n.kind !== 'frag') return;
  const side = world.unit(n.by)?.faction;
  const { grid } = world;
  for (const u of world.units) {
    if (u.condition === 'dead' || u.condition === 'downed' || u.vault || u.climb > 0 || (u.stun ?? 0) > 0) continue;
    if (dist(u.pos, n.pos) > blastRadius(grid, 'frag', n.pos) || !reaches(grid, n.pos, u.pos)) continue;
    // His own team are told. The other side has to notice it.
    if (u.faction !== side && !world.rng.chance(unaware(u) ? 0.35 : 0.6)) continue;
    if (u.suppression > PINNED_THRESHOLD) continue;
    const to = clear(grid, u, n.pos);
    if (!to) continue;
    if (u.ai) {
      const path = findPath(grid, u.pos, to);
      if (!path) continue;
      setMove(u, path.slice(1));
      u.orders.move = 'rush';
      u.orders.steps[0].pace = 'rush';
      u.ai.dodge = n.left + 0.5;
    } else if (duckTo(grid, u, to)) u.instinctLock = n.left + 0.5;
    events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: GRENADE` });
  }
}

export type Wounds = (by: Unit, u: Unit, wound: 'kill' | 'wound') => void;

function burst(world: World, n: LiveNade, t: number, events: SimEvent[], wounds: Wounds): void {
  const { grid, rng } = world;
  const by = world.unit(n.by);
  if (!by) return;
  const room = grid.buildingAt(n.pos);
  const r = blastRadius(grid, n.kind, n.pos);
  events.push({ t, kind: 'blast', nade: n.kind, actor: by.id, faction: by.faction, to: { ...n.pos } });
  world.bang = true;

  if (n.kind === 'frag' && !room) {
    // It does a car no good either.
    for (let c = 1; c < grid.cars.length; c++) {
      const car = grid.cars[c];
      const d = Math.hypot((car.a.x + car.b.x) / 2 - n.pos.x, (car.a.y + car.b.y) / 2 - n.pos.y);
      if (d < r) car.wear = Math.min(1, car.wear + 0.5 * (1 - d / r));
    }
  }
  let dazed = 0;
  for (const u of world.units) {
    if (u.condition === 'dead') continue;
    const d = dist(u.pos, n.pos);
    const open = d <= r && reaches(grid, n.pos, u.pos);
    const shield = grid.coverAgainst(u.pos, n.pos, u.stance);
    if (n.kind === 'flash') {
      if (!open) continue;
      u.stun = Math.max(u.stun ?? 0, room ? 5 : 3 * (shield > 0.5 ? 0.5 : 1));
      if (u.faction !== by.faction) dazed++;
      continue;
    }
    if (d < 14 && level(u.pos) === level(n.pos)) {
      u.tookFire = 0;
      u.suppression = Math.min(1, u.suppression + (open ? 0.8 : 0.35) * (1 - d / 14) * (1 - u.nerve * 0.45));
    }
    if (!open) continue;
    const near = Math.max(0, Math.min(1, 1 - (d - 1.5) / (r - 1.5)));
    const flat = room ? 1 : u.stance === 'prone' ? 0.55 : u.stance === 'crouch' && !isMoving(u) ? 0.85 : 1;
    const hurt = Math.min(0.97, Math.sqrt(near) * (room ? 1.1 : 0.95) * flat) * Math.max(0.06, Math.pow(1 - shield, 1.5));
    const roll = rng.next();
    if (roll < hurt * 0.7 * (1 - u.armour * 0.45)) wounds(by, u, 'kill');
    else if (roll < hurt) wounds(by, u, 'wound');
  }
  if (n.kind === 'flash') {
    events.push({ t, kind: 'radio', actor: by.id, faction: by.faction, ear: by.faction, text: dazed ? `${by.callsign}: FLASH IS IN. GO` : `${by.callsign}: FLASH WENT OFF` });
  }
  // The whole street hears it.
  for (const e of world.side(other(by.faction))) {
    if (!e.ai || e.condition === 'dead' || dist(e.pos, n.pos) > 120) continue;
    alert(e, 'searching', dist(e.pos, n.pos) < 25 ? by.pos : n.pos, 30);
  }
  world.redAlarm = Math.min(1, world.redAlarm + 0.4);
}

export function tickNades(world: World, dt: number, t: number, events: SimEvent[], wounds: Wounds): void {
  for (const n of world.nades) {
    if (n.air > 0) {
      n.air -= dt;
      if (n.air <= 0) land(world, n, t, events);
      continue;
    }
    n.left -= dt;
    if (n.left <= 0) burst(world, n, t, events, wounds);
  }
  world.nades = world.nades.filter((n) => n.air > 0 || n.left > 0);
}

export function letGo(world: World, u: Unit, at: Vec, via?: Vec): void {
  const d = via ? dist(u.pos, via) + dist(via, at) : dist(u.pos, at);
  const flight = 0.45 + d * 0.035;
  world.nades.push({ kind: u.nade === 'flash' ? 'flash' : 'frag', from: { ...u.pos }, pos: { ...at }, via: via && dist(u.pos, via) > 1.5 ? { ...via } : undefined, air: flight, flight, left: u.nade === 'flash' ? 0.5 : 1.7, by: u.id });
}
