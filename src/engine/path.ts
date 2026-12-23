/**
 * A* over the terrain grid, plus path smoothing.
 *
 * Orders are given as clicked destinations; men should walk them like men, not
 * like chess pieces, so the raw cell path is smoothed by pulling the line taut
 * wherever there is a clear walk between two points.
 */

import { climbable, hop, type Climbs } from './climb';
import type { TerrainGrid } from './grid';
import { trace, visibilityMask } from './los';
import type { Over, Vec } from './types';

export class MinHeap {
  private keys: number[] = [];
  private vals: number[] = [];

  get size(): number {
    return this.vals.length;
  }

  push(key: number, val: number): void {
    this.keys.push(key);
    this.vals.push(val);
    let i = this.vals.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      [this.keys[p], this.keys[i]] = [this.keys[i], this.keys[p]];
      [this.vals[p], this.vals[i]] = [this.vals[i], this.vals[p]];
      i = p;
    }
  }

  pop(): number {
    const top = this.vals[0];
    const lastKey = this.keys.pop()!;
    const lastVal = this.vals.pop()!;
    if (this.vals.length) {
      this.keys[0] = lastKey;
      this.vals[0] = lastVal;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.keys.length && this.keys[l] < this.keys[m]) m = l;
        if (r < this.keys.length && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        [this.keys[m], this.keys[i]] = [this.keys[i], this.keys[m]];
        [this.vals[m], this.vals[i]] = [this.vals[i], this.vals[m]];
        i = m;
      }
    }
    return top;
  }
}

const NEIGHBOURS: Array<[number, number, number]> = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/** How much worse a step in full view is than a hidden one. */
const AVOID = 2;
/** What a flight of stairs costs a route, in metres of walking. */
const STAIR_COST = 5;

/**
 * A route a man can walk, across floors if it has to.
 *
 * Every point carries its floor. Two points in the same place on different
 * floors mean 'climb here'.
 */
export function findPath(grid: TerrainGrid, start: Vec, goal: Vec, /** Ground to keep off: 0 is free, 1 costs as much as walking three times as far. */ avoid?: Float32Array | null, /** What he may climb over, and how many metres that is worth. */ can?: Climbs | null): Vec[] | null {
  return findPaths(grid, start, [goal], avoid, can)[0];
}

/** Routes from one place to several, for the price of one search. */
export function findPaths(grid: TerrainGrid, start: Vec, goals: Vec[], avoid?: Float32Array | null, can?: Climbs | null): Array<Vec[] | null> {
  const out = goals.map((): Vec[] | null => null);
  const a = grid.toCell(start);
  const fa = start.f ?? 0;
  if (!grid.inBounds(a.cx, a.cy)) return out;

  const layer = grid.size * grid.size;
  const n = layer * grid.maxFloors;
  const startIdx = fa * layer + grid.idx(a.cx, a.cy);
  /** The squares still to be reached, and who asked for them. */
  const want = new Map<number, Array<{ k: number; exact: Vec }>>();
  let only = { cx: 0, cy: 0, f: 0 };
  goals.forEach((goal, k) => {
    let f = Math.min(goal.f ?? 0, grid.maxFloors - 1);
    let b = grid.toCell(goal);
    // Clicking into something solid should walk to the nearest sane spot rather
    // than silently doing nothing.
    if (!grid.passable(b.cx, b.cy, f)) {
      const near = nearestPassable(grid, b.cx, b.cy, f, f ? 4 : 14) ?? (f ? nearestPassable(grid, b.cx, b.cy, 0, 14) : null);
      if (!near) return;
      b = near;
      f = near.f;
    }
    const at = f * layer + grid.idx(b.cx, b.cy);
    const exact = exactGoal(grid, goal, b, f);
    // Already in that cell: a two-point path to the exact spot, so a short step
    // across a cell is still a real order rather than a refusal.
    if (at === startIdx) { out[k] = [{ ...start }, exact]; return; }
    want.set(at, [...(want.get(at) ?? []), { k, exact }]);
    only = { cx: b.cx, cy: b.cy, f };
  });
  if (!want.size) return out;
  const aimed = want.size === 1;

  const gScore = new Float32Array(n).fill(Infinity);
  const cameFrom = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open = new MinHeap();

  gScore[startIdx] = 0;
  open.push(0, startIdx);

  // With one goal the search leans towards it. With several it spreads evenly.
  const heuristic = (cx: number, cy: number, f: number) => {
    if (!aimed) return 0;
    const dx = Math.abs(cx - only.cx);
    const dy = Math.abs(cy - only.cy);
    return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy) + Math.abs(f - only.f) * STAIR_COST;
  };

  while (open.size) {
    const current = open.pop();
    if (closed[current]) continue;
    const here = want.get(current);
    if (here) {
      for (const { k, exact } of here) out[k] = tidy(grid, cameFrom, current, start, exact, avoid);
      want.delete(current);
      if (!want.size) return out;
    }
    closed[current] = 1;

    const f = (current / layer) | 0;
    const i = current % layer;
    const cx = i % grid.size;
    const cy = (i / grid.size) | 0;
    const relax = (ni: number, cost: number, nx: number, ny: number, nf: number) => {
      if (closed[ni]) return;
      const tentative = gScore[current] + cost;
      if (tentative < gScore[ni]) {
        gScore[ni] = tentative;
        cameFrom[ni] = current;
        open.push(tentative + heuristic(nx, ny, nf) * 1.02, ni);
      }
    };

    for (const [dx, dy, base] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!grid.passable(nx, ny, f)) continue;
      // No squeezing diagonally between two blocked corners.
      if (dx !== 0 && dy !== 0 && (!grid.passable(cx + dx, cy, f) || !grid.passable(cx, cy + dy, f))) continue;
      const cell = grid.idx(nx, ny);
      relax(f * layer + cell, base * (f ? 1 : grid.moveCost[cell]) * (avoid && !f ? 1 + avoid[cell] * AVOID : 1), nx, ny, f);
    }
    if (can && !f && !grid.inside[i]) {
      for (const [dx, dy] of NEIGHBOURS.slice(0, 4)) {
        if (grid.passable(cx + dx, cy + dy)) continue;
        const h = hop(grid, cx, cy, dx, dy, can);
        if (!h) continue;
        const cell = grid.idx(h.cx, h.cy);
        relax(cell, h.cost * (avoid ? 1 + avoid[cell] * AVOID : 1), h.cx, h.cy, 0);
      }
    }
    if (grid.kindOf(i) === 'stairs') {
      for (const nf of [f - 1, f + 1]) {
        if (nf >= 0 && nf < grid.maxFloors && grid.passable(cx, cy, nf)) relax(nf * layer + i, STAIR_COST, cx, cy, nf);
      }
    }
  }
  return out;
}

/** Turn a chain of cells into a walk, straightening each floor on its own. */
function tidy(grid: TerrainGrid, cameFrom: Int32Array, end: number, start: Vec, exact: Vec, avoid?: Float32Array | null): Vec[] {
  const layer = grid.size * grid.size;
  const cells: Vec[] = [];
  for (let c = end; c !== -1; c = cameFrom[c]) {
    const i = c % layer;
    cells.push(grid.spot(i % grid.size, (i / grid.size) | 0, (c / layer) | 0));
  }
  cells.reverse();
  // Two squares that do not touch: he went over whatever is between them.
  for (let k = 1; k < cells.length; k++) {
    const [a, b] = [cells[k - 1], cells[k]];
    if ((a.f ?? 0) !== (b.f ?? 0) || Math.hypot(a.x - b.x, a.y - b.y) < grid.cellSize * 1.6) continue;
    let by: Over = 'fence';
    const n = Math.round(Math.hypot(a.x - b.x, a.y - b.y) / grid.cellSize);
    for (let i = 1; i < n; i++) {
      const c = grid.toCell({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
      const on = climbable(grid, c.cx, c.cy);
      if (on === 'car' || (on === 'wall' && by === 'fence')) by = on;
    }
    b.over = { by, x: a.x, y: a.y };
  }
  // Taking off from where he already stands is taking off from the middle of that square.
  cells[0] = start.f ? { x: start.x, y: start.y, f: start.f } : { x: start.x, y: start.y };

  const out: Vec[] = [];
  let run: Vec[] = [];
  for (const p of cells) {
    if (run.length && (p.over || (run[0].f ?? 0) !== (p.f ?? 0))) {
      out.push(...smooth(grid, run, avoid));
      run = [];
    }
    run.push(p);
  }
  out.push(...smooth(grid, run, avoid));

  // End on the precise point asked for, not the centre of the last cell. Added
  // as a final step inside that cell, so it can never cut a corner.
  const last = out[out.length - 1];
  if (Math.hypot(exact.x - last.x, exact.y - last.y) > 0.05) out.push(exact);
  return out;
}

/** The precise point the player clicked, when a man can actually stand on it. */
function exactGoal(grid: TerrainGrid, goal: Vec, cell: { cx: number; cy: number }, f: number): Vec {
  const centre = grid.spot(cell.cx, cell.cy, f);
  const half = grid.cellSize / 2;
  // Only if the click is genuinely inside the cell we routed to; otherwise the
  // click was on something impassable and the centre is the honest answer.
  if (Math.abs(goal.x - centre.x) <= half && Math.abs(goal.y - centre.y) <= half) {
    return { ...centre, x: goal.x, y: goal.y };
  }
  return centre;
}

/**
 * Route to the goal, or as close to it as the man can actually get.
 *
 * Refusing an order outright is the worst possible answer. This walks him to the
 * reachable ground nearest to where the player pointed and reports whether it had
 * to compromise.
 */
export function findPathOrClosest(
  grid: TerrainGrid,
  start: Vec,
  goal: Vec,
  avoid?: Float32Array | null,
  can?: Climbs | null,
): { path: Vec[]; exact: boolean } | null {
  const direct = findPath(grid, start, goal, avoid, can);
  if (direct && direct.length >= 2) {
    const end = direct[direct.length - 1];
    return {
      path: direct,
      exact: Math.hypot(end.x - goal.x, end.y - goal.y) <= grid.cellSize && (end.f ?? 0) === (goal.f ?? 0),
    };
  }

  // Flood out from the man over everywhere he can walk or climb, and keep the
  // place that gets closest to where the player pointed.
  const a = grid.toCell(start);
  if (!grid.inBounds(a.cx, a.cy)) return null;
  const layer = grid.size * grid.size;
  const seen = new Uint8Array(layer * grid.maxFloors);
  const queue: number[] = [(start.f ?? 0) * layer + grid.idx(a.cx, a.cy)];
  seen[queue[0]] = 1;
  let best = -1;
  let bestDist = Infinity;

  for (let head = 0; head < queue.length; head++) {
    const at = queue[head];
    const f = (at / layer) | 0;
    const i = at % layer;
    const cx = i % grid.size;
    const cy = (i / grid.size) | 0;
    const p = grid.toMetres(cx, cy);
    const d = Math.hypot(p.x - goal.x, p.y - goal.y) + Math.abs(f - (goal.f ?? 0)) * 4;
    if (d < bestDist) { bestDist = d; best = at; }
    const visit = (ni: number) => { if (!seen[ni]) { seen[ni] = 1; queue.push(ni); } };
    for (const [dx, dy] of NEIGHBOURS) {
      if (dx && dy) continue;
      if (grid.passable(cx + dx, cy + dy, f)) visit(f * layer + grid.idx(cx + dx, cy + dy));
    }
    if (grid.kindOf(i) === 'stairs') {
      for (const nf of [f - 1, f + 1]) if (nf >= 0 && nf < grid.maxFloors && grid.passable(cx, cy, nf)) visit(nf * layer + i);
    }
  }

  if (best < 0) return null;
  const i = best % layer;
  const path = findPath(grid, start, grid.spot(i % grid.size, (i / grid.size) | 0, (best / layer) | 0), avoid);
  if (!path || path.length < 2) return null;
  return { path, exact: false };
}

function nearestPassable(grid: TerrainGrid, cx: number, cy: number, f: number, maxRadius: number) {
  for (let r = 1; r <= maxRadius; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (grid.passable(cx + dx, cy + dy, f)) return { cx: cx + dx, cy: cy + dy, f };
      }
    }
  }
  return null;
}

/** True when a man can walk straight from a to b, on one floor, without clipping anything. */
export function walkable(grid: TerrainGrid, a: Vec, b: Vec, avoid?: Float32Array | null): boolean {
  const f = a.f ?? 0;
  if (f !== (b.f ?? 0)) return false;
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist < 1e-6) return true;
  const steps = Math.ceil(dist / (grid.cellSize * 0.25));
  // A man has shoulders. Checking only the centre line let a straightened route
  // shave the corners off buildings and cars.
  const nx = (-(b.y - a.y) / dist) * 0.3;
  const ny = ((b.x - a.x) / dist) * 0.3;
  const costAt = (x: number, y: number) => {
    const c = grid.toCell({ x, y });
    if (!grid.passable(c.cx, c.cy, f)) return Infinity;
    const i = grid.idx(c.cx, c.cy);
    return f ? 1 : grid.moveCost[i] * (avoid ? 1 + avoid[i] * AVOID : 1);
  };
  // Straightening may not undo a detour the route made on purpose.
  const limit = Math.max(costAt(a.x, a.y), costAt(b.x, b.y)) * 1.25;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (costAt(x, y) > limit) return false;
    if (costAt(x + nx, y + ny) === Infinity) return false;
    if (costAt(x - nx, y - ny) === Infinity) return false;
  }
  return true;
}

function smooth(grid: TerrainGrid, path: Vec[], avoid?: Float32Array | null): Vec[] {
  if (path.length < 3) return path;
  const out: Vec[] = [path[0]];
  let anchor = 0;
  for (let i = 2; i < path.length; i++) {
    if (!walkable(grid, path[anchor], path[i], avoid)) {
      out.push(path[i - 1]);
      anchor = i - 1;
    }
  }
  out.push(path[path.length - 1]);
  return out;
}

/** Everything a set of eyes can see, as ground to keep off. */
export function inView(grid: TerrainGrid, eyes: Vec[], radius = 90): Float32Array | null {
  if (!eyes.length) return null;
  const mask = new Float32Array(grid.size * grid.size);
  for (const e of eyes) visibilityMask(grid, e, radius, mask, 300);
  for (let i = 0; i < mask.length; i++) mask[i] = Math.min(1, mask[i] * 1.6);
  return mask;
}

/** Metres of a route that somebody at one of these places can see. */
export function seenMetres(grid: TerrainGrid, from: Vec, path: Vec[], eyes: Vec[]): number {
  let seen = 0;
  let a = from;
  for (const b of path) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.round(d / 3));
    for (let i = 1; i <= n; i++) {
      const p = { ...a, x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
      if (eyes.some((e) => !trace(grid, p, e).blocked)) seen += d / n;
    }
    a = b;
  }
  return seen;
}

export function pathLength(path: Vec[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    if ((path[i].f ?? 0) !== (path[i - 1].f ?? 0)) total += STAIR_COST;
  }
  return total;
}
