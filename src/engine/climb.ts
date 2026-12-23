/**
 * Going over things instead of round them.
 *
 * A fence is climbed at a walk. A car or a low wall takes a run at it. Either way
 * he is upright on top of it for a couple of seconds, with both hands busy and
 * nothing in front of him, so it is only ever done where the player drew it, or
 * where there is no other way in.
 *
 * The climb rides on the route itself: the point he lands on says what he came
 * over and where he took off, so everything that already carries a route around
 * carries the climbs in it too.
 */

import { MOVEMENT, paceOf } from './combat';
import type { TerrainGrid } from './grid';
import type { CellKind } from './grid';
import type { MoveMode, Over, Unit, Vec } from './types';

export const CLIMB: Record<Over, { secs: number; label: string; needs: string }> = {
  fence: { secs: 2.4, label: 'FENCE', needs: 'WALK OR RUSH TO CLIMB A FENCE' },
  wall: { secs: 1.6, label: 'WALL', needs: 'RUSH TO GO OVER A LOW WALL' },
  car: { secs: 2, label: 'CAR', needs: 'RUSH TO GO OVER A CAR' },
  log: { secs: 0.9, label: 'FALLEN TREE', needs: 'WALK OR RUSH TO STEP OVER A FALLEN TREE' },
  rock: { secs: 1.8, label: 'ROCK', needs: 'RUSH TO GO OVER A ROCK' },
};
const KIND: Partial<Record<CellKind, Over>> = { fence: 'fence', lowwall: 'wall', vehicle: 'car', debris: 'car', log: 'log', rock: 'rock' };
/** The widest thing he goes over in one go, in squares. */
const REACH = 4;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** What a climb is worth in metres of walking, for each thing this pace can get over. */
export type Climbs = Partial<Record<Over, number>>;

/** What a man at this pace can climb. `shy` is how much further round he would rather go. */
export function climbs(pace: MoveMode, shy: number): Climbs | null {
  if (pace !== 'walk' && pace !== 'rush') return null;
  const m = MOVEMENT[pace].speed * shy;
  const over = (o: Over) => CLIMB[o].secs * m;
  return pace === 'walk' ? { fence: over('fence'), log: over('log') } : { fence: over('fence'), log: over('log'), wall: over('wall'), car: over('car'), rock: over('rock') };
}

export function climbable(grid: TerrainGrid, cx: number, cy: number): Over | null {
  return grid.inBounds(cx, cy) ? KIND[grid.kindOf(grid.idx(cx, cy))] ?? null : null;
}

/** Straight over whatever is next to this square, and where that puts him. */
export function hop(grid: TerrainGrid, cx: number, cy: number, dx: number, dy: number, can: Climbs): { cx: number; cy: number; by: Over; cost: number } | null {
  let by: Over | null = null;
  for (let k = 1; k <= REACH + 1; k++) {
    const x = cx + dx * k;
    const y = cy + dy * k;
    if (grid.passable(x, y)) return by && !grid.inside[grid.idx(x, y)] ? { cx: x, cy: y, by, cost: can[by]! + k } : null;
    const on = climbable(grid, x, y);
    if (!on || can[on] === undefined || k > REACH) return null;
    if (!by || can[on]! > can[by]!) by = on;
  }
  return null;
}

/** The player pulled the route right onto a car: the best way over it at that point. */
export function overHere(grid: TerrainGrid, p: Vec, from: Vec, next: Vec, can: Climbs): { off: Vec; land: Vec } | null {
  const c = grid.toCell(p);
  if (!climbable(grid, c.cx, c.cy)) return null;
  let best: { off: Vec; land: Vec } | null = null;
  let least = Infinity;
  for (const [dx, dy] of SIDES) {
    let k = 1;
    while (k <= REACH && !grid.passable(c.cx - dx * k, c.cy - dy * k)) k++;
    const a = { cx: c.cx - dx * k, cy: c.cy - dy * k };
    if (!grid.passable(a.cx, a.cy)) continue;
    const h = hop(grid, a.cx, a.cy, dx, dy, can);
    if (!h) continue;
    const off = grid.toMetres(a.cx, a.cy);
    const land = grid.toMetres(h.cx, h.cy);
    const d = Math.hypot(off.x - from.x, off.y - from.y) + Math.hypot(land.x - next.x, land.y - next.y) + h.cost * 0.2;
    if (d < least) { least = d; best = { off, land: { ...land, over: { by: h.by, x: off.x, y: off.y } } }; }
  }
  return best;
}

/** Seconds it takes this man, on top of the walking. */
export const climbSeconds = (u: Unit, by: Over): number => (CLIMB[by].secs / Math.min(1.1, paceOf(u))) * (u.condition === 'wounded' ? 1.5 : 1);

/** Where he is as far as orders are concerned: half way over a car, that is the far side. */
export const feet = (u: Unit): Vec => u.vault?.to ?? u.pos;
