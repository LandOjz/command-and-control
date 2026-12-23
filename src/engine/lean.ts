/**
 * Leaning round a corner.
 *
 * A man pressed against a wall can see nothing past it, and a step to the side puts
 * all of him in the hallway. So he does what anybody would: his body stays where it
 * is and his head and rifle come round the edge. What he sees, what he can shoot and
 * what can be shot of him are then worked out from the square he leans into, and
 * between bursts he is back behind the wall and there is nothing to hit at all.
 */

import type { TerrainGrid } from './grid';
import { isClean, trace, type Trace } from './los';
import type { Unit, Vec } from './types';

/** How much of him the corner still covers while he leans. */
export const LEANING = 0.8;

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** The squares his arms and his head reach from where he stands: beside him, with nothing between. */
export function besides(grid: TerrainGrid, pos: Vec): Vec[] {
  const o = grid.toCell(pos);
  const out: Vec[] = [];
  for (const [x, y] of SIDES) {
    if (!grid.canReach(o.cx + x, o.cy + y, pos.f)) continue;
    const p = grid.spot(o.cx + x, o.cy + y, pos.f);
    if ((!pos.f || grid.buildingAt(p) === grid.buildingAt(pos)) && !trace(grid, pos, p).blocked) out.push(p);
  }
  return out;
}

/** Where he leans to see `at`, or null when he can see it as he is, or no lean would help. */
export function leanTo(grid: TerrainGrid, pos: Vec, at: Vec): Vec | null {
  if (!trace(grid, pos, at).blocked) return null;
  // Only round something solid that is right beside him.
  if (grid.coverAgainst(pos, at, 'crouch') < 0.5) return null;
  let fair: Vec | null = null;
  for (const p of besides(grid, pos)) {
    const t = trace(grid, p, at);
    if (t.blocked) continue;
    if (isClean(t)) return p;
    fair ??= p;
  }
  return fair;
}

/** The line a man placed here would have, leaning if that is what it takes. */
export function lineFrom(grid: TerrainGrid, pos: Vec, at: Vec): Trace {
  const t = trace(grid, pos, at);
  const l = t.blocked ? leanTo(grid, pos, at) : null;
  return l ? trace(grid, l, at) : t;
}

/** Where his eyes are. */
export const eyeOf = (u: Unit): Vec => u.lean ?? u.pos;

/** What is between a man and somebody shooting at him from there. */
export const coverOf = (grid: TerrainGrid, u: Unit, from: Vec): number =>
  u.vault ? 0 : Math.max(grid.coverAgainst(u.pos, from, u.stance), u.lean ? LEANING : 0);

/**
 * The corner a man told to watch some ground ought to be on: a step or two away at
 * most, solid between him and it, and all of it in view when he leans.
 */
export function cornerFor(grid: TerrainGrid, from: Vec, at: Vec, taken: Vec[], reach = 3): Vec | null {
  const o = grid.toCell(from);
  const room = grid.buildingAt(from);
  let best: Vec | null = null;
  let near = Infinity;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, from.f)) continue;
      const p = grid.spot(o.cx + dx, o.cy + dy, from.f);
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      if (d >= near || d > reach + 0.5 || grid.buildingAt(p) !== room) continue;
      if (taken.some((t) => Math.hypot(t.x - p.x, t.y - p.y) < 1.2) || trace(grid, from, p).blocked) continue;
      const l = leanTo(grid, p, at);
      if (l && isClean(trace(grid, l, at))) { near = d; best = p; }
    }
  }
  return best;
}
