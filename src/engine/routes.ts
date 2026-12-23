/**
 * Reading the ground before anybody walks on it.
 *
 * Which ground can the objective shoot at, and what are the really different ways
 * to get there? The planning view shows this to the player and the enemy commander
 * plans from it, so both sides study the same map.
 */

import type { TerrainGrid } from './grid';
import { visibilityMask } from './los';
import { MinHeap, pathLength, walkable } from './path';
import type { Vec } from './types';

export interface Goal { pos: Vec; radius: number; building: number }

export interface Way {
  name: string;
  /** What makes it different from the others, in two or three words. */
  why: string;
  path: Vec[];
  metres: number;
  /** Seconds at a walk on ground the objective can shoot at. */
  exposed: number;
  /** The last place before the open: where a team gathers before going in. */
  staging: Vec;
}

const WALK = 2.2;

/** The places somebody holding the objective would shoot from. */
export function posts(grid: TerrainGrid, goal: Goal): Vec[] {
  if (!goal.building) {
    const out: Vec[] = [goal.pos];
    for (let i = 0; i < 6; i++) {
      const c = grid.toCell({ x: goal.pos.x + Math.cos((i / 3) * Math.PI) * goal.radius * 0.6, y: goal.pos.y + Math.sin((i / 3) * Math.PI) * goal.radius * 0.6 });
      if (grid.canReach(c.cx, c.cy)) out.push(grid.toMetres(c.cx, c.cy));
    }
    return out;
  }
  const out: Vec[] = [];
  for (let f = 0; f < grid.buildings[goal.building].floors; f++) {
    for (let i = 0; i < grid.inside.length; i++) {
      if (grid.inside[i] !== goal.building) continue;
      const cx = i % grid.size;
      const cy = (i / grid.size) | 0;
      if (!grid.canReach(cx, cy, f)) continue;
      const by = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, y]) => {
        if (!grid.inBounds(cx + x, cy + y)) return false;
        const k = grid.kindOf(grid.idx(cx + x, cy + y));
        return k === 'window' || (k === 'door' && !f);
      });
      const p = grid.spot(cx, cy, f);
      if (by && !out.some((o) => (o.f ?? 0) === f && Math.hypot(o.x - p.x, o.y - p.y) < 3)) out.push(p);
    }
  }
  return out.length ? out.slice(0, 16) : [goal.pos];
}

/** For every square, how much of the objective can see it: 0 none, 1 plenty. */
export function dangerMap(grid: TerrainGrid, goal: Goal): Float32Array {
  const from = posts(grid, goal);
  const sum = new Float32Array(grid.size * grid.size);
  const one = new Float32Array(sum.length);
  for (const p of from) {
    one.fill(0);
    visibilityMask(grid, p, 150, one, 540);
    for (let i = 0; i < sum.length; i++) if (one[i] > 0.12) sum[i]++;
  }
  const full = Math.max(1, from.length * 0.4);
  for (let i = 0; i < sum.length; i++) {
    if (!sum[i]) continue;
    // Behind a car is a better place to be than beside one, so it is less red.
    const p = grid.toMetres(i % grid.size, (i / grid.size) | 0);
    sum[i] = Math.min(1, sum[i] / full) * (1 - 0.75 * grid.coverAgainst(p, goal.pos, 'crouch'));
  }
  return sum;
}

/** The same map once some of the men are known: what they can see, and the ground right beside them. */
export function knownDanger(grid: TerrainGrid, base: Float32Array, men: Vec[]): Float32Array {
  if (!men.length) return base;
  const out = base.slice();
  const one = new Float32Array(out.length);
  for (const m of men) {
    one.fill(0);
    visibilityMask(grid, m, 110, one, 360);
    for (let i = 0; i < out.length; i++) {
      const p = grid.toMetres(i % grid.size, (i / grid.size) | 0);
      const d = Math.hypot(p.x - m.x, p.y - m.y);
      // Nobody walks past a man he has been told about, whatever is in between.
      const v = d < 14 ? 1 : one[i] > 0.12 ? (d < 45 ? 0.9 : 0.55) * (1 - 0.75 * grid.coverAgainst(p, m, 'crouch')) : 0;
      if (v > out[i]) out[i] = v;
    }
  }
  return out;
}

export interface Field { dist: Float32Array; prev: Int32Array }

/** Cheapest way from everywhere to one place, on the ground floor. */
export function field(grid: TerrainGrid, to: Vec, extra: (i: number) => number = () => 1): Field {
  const n = grid.size;
  const dist = new Float32Array(n * n).fill(Infinity);
  const prev = new Int32Array(n * n).fill(-1);
  const done = new Uint8Array(n * n);
  const heap = new MinHeap();
  const c = grid.toCell(to);
  if (!grid.inBounds(c.cx, c.cy)) return { dist, prev };
  dist[grid.idx(c.cx, c.cy)] = 0;
  heap.push(0, grid.idx(c.cx, c.cy));
  while (heap.size) {
    const i = heap.pop();
    if (done[i]) continue;
    done[i] = 1;
    const cx = i % n;
    const cy = (i / n) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || !grid.passable(cx + dx, cy + dy)) continue;
        if (dx && dy && (!grid.passable(cx + dx, cy) || !grid.passable(cx, cy + dy))) continue;
        const j = grid.idx(cx + dx, cy + dy);
        if (done[j]) continue;
        const d = dist[i] + Math.hypot(dx, dy) * grid.cellSize * grid.moveCost[j] * extra(j);
        if (d < dist[j]) { dist[j] = d; prev[j] = i; heap.push(d, j); }
      }
    }
  }
  return { dist, prev };
}

/** Follow a field home. Every point is a square he can stand on. */
export function follow(grid: TerrainGrid, f: Field, from: Vec): Vec[] {
  const c = grid.toCell(from);
  let i = grid.idx(c.cx, c.cy);
  if (!Number.isFinite(f.dist[i])) return [];
  const out: Vec[] = [{ x: from.x, y: from.y }];
  while (f.prev[i] >= 0) { i = f.prev[i]; out.push(grid.toMetres(i % grid.size, (i / grid.size) | 0)); }
  return out;
}

/** Fewer points, but never straightened so far that a careful detour is lost. */
function tidy(grid: TerrainGrid, path: Vec[]): Vec[] {
  const out: Vec[] = [path[0]];
  let a = 0;
  for (let i = 2; i < path.length; i++) {
    if (i - a > 9 || !walkable(grid, path[a], path[i])) { out.push(path[i - 1]); a = i - 1; }
  }
  if (path.length > 1) out.push(path[path.length - 1]);
  return out;
}

/** Up to three ways in that are really different from each other, most hidden first. */
export function waysIn(grid: TerrainGrid, from: Vec, goal: Goal, danger: Float32Array): Way[] {
  const at = (p: Vec) => { const c = grid.toCell(p); return grid.inBounds(c.cx, c.cy) ? danger[grid.idx(c.cx, c.cy)] : 0; };
  const outside = (p: Vec) => !goal.building || grid.buildingAt(p) !== goal.building;
  const raw: Array<{ why: string; path: Vec[] }> = [];
  const near = new Float32Array(danger.length);
  const mark = (path: Vec[]) => {
    const r = 11;
    for (const p of path.slice(14, -9).filter((_, i) => i % 4 === 0)) {
      const c = grid.toCell(p);
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy <= r * r && grid.inBounds(c.cx + dx, c.cy + dy)) near[grid.idx(c.cx + dx, c.cy + dy)] = 1;
      }
    }
  };
  const add = (why: string, cost: (i: number) => number) => {
    const path = follow(grid, field(grid, goal.pos, cost), from);
    if (path.length < 2) return;
    const own = raw.every((r) => {
      const mid = path.slice(10, -7);
      if (mid.length < 6) return false;
      const same = mid.filter((p) => r.path.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 6)).length;
      return same / mid.length < 0.6;
    });
    if (raw.length && !own) return;
    raw.push({ why, path });
    mark(path);
  };
  /**
   * Where to stop and look before the last dash. Out of sight is best; if that
   * would leave him at the start, the last car or wall worth kneeling behind.
   */
  const lastCover = (path: Vec[]): Vec => {
    const left = (p: Vec) => Math.hypot(p.x - goal.pos.x, p.y - goal.pos.y);
    const ok = path.map((p, i) => i > path.length * 0.35 && outside(p) && left(p) > Math.max(11, goal.radius + 4));
    for (const good of [
      (p: Vec) => at(p) <= 0.05,
      (p: Vec) => grid.coverAgainst(p, goal.pos, 'crouch') >= 0.5,
      () => true,
    ]) {
      for (let i = path.length - 1; i > 0; i--) if (ok[i] && good(path[i])) return path[i];
    }
    return path[Math.floor(path.length / 2)];
  };
  const hide = (i: number) => 1 + 8 * Math.min(1, danger[i] * 2.5);
  add('MOST HIDDEN', hide);
  add('OTHER SIDE', (i) => hide(i) * (near[i] ? 5 : 1));
  add('FASTEST', () => 1);
  if (raw.length < 3) add('BETWEEN', (i) => (1 + 3 * Math.min(1, danger[i] * 2.5)) * (near[i] ? 6 : 1));

  return raw.map(({ why, path }) => {
    let exposed = 0;
    for (let i = 1; i < path.length; i++) {
      const d = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      const seen = outside(path[i]) && at(path[i]) > 0.05;
      if (seen) exposed += d / WALK;
    }
    const staging = lastCover(path);
    const line = tidy(grid, path);
    return { name: '', why, path: line, metres: Math.round(pathLength(line)), exposed: Math.round(exposed), staging };
  }).sort((a, b) => a.exposed - b.exposed).map((w, i) => ({ ...w, name: 'ABC'[i], why: i === 0 ? 'MOST HIDDEN' : w.why === 'MOST HIDDEN' ? 'OTHER SIDE' : w.why }));
}
