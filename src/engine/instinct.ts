/**
 * What a man does without being told.
 *
 * Until now the enemy AI took cover, went prone and repositioned, and the
 * player's own operators did none of it: they stood exactly where they were put
 * and were shot standing up. That is the single biggest reason the firefights
 * did not read as real. A trained man under fire does not wait for permission to
 * get down.
 *
 * Three instincts, in priority order, each of which can override the plan:
 *
 *   1. TAKE COVER    — rounds arriving and nothing solid between him and them.
 *   2. BREAK OFF     — do not keep walking into fire that is about to pin him.
 *   3. SLIDE         — no shot from here, but there is one two steps along the car.
 *
 * Instinct never invents a new objective, and it never takes a man out of cover the
 * player chose. It changes posture, nudges a man a step or two, or stops him — and it always yields the moment the player gives a
 * fresh order, because this is still a planning game and the plan is his.
 */

import { BREAK_THRESHOLD, isMoving } from './combat';
import type { TerrainGrid } from './grid';
import { isClean, trace } from './los';
import { lineFrom } from './lean';
import { shotWith } from './engage';
import { findPath, pathLength } from './path';
import type { Step, Unit, Vec } from './types';

/** How far a man will move on his own initiative, in metres. */
const INSTINCT_RADIUS = 9;
/** How far he may slide along the cover he was put behind. */
const ALONG = 3.2;
/** Below this much cover, with rounds coming in, he is not staying put. */
const UNSAFE = 0.35;

export interface InstinctResult {
  acted: boolean;
  /** Short radio line, when it is worth telling the player. */
  text?: string;
  /** He has stopped following the plan and needs a decision. */
  stalled?: boolean;
}

/**
 * The best place within a few metres to fight `threat` from.
 *
 * Scored on cover first and a firing line second, because a position with no
 * view is a hole to die in and a position with no cover is a place to die
 * standing. Distance is a mild penalty: he will not sprint across a street on
 * instinct, only duck behind the nearest solid thing.
 */
export function bestNearbyPosition(
  grid: TerrainGrid,
  from: Vec,
  threat: Vec,
  stance: string,
  radius = INSTINCT_RADIUS,
  requireLine = true,
): { pos: Vec; cover: number; line: boolean } | null {
  const origin = grid.toCell(from);
  const span = Math.ceil(radius / grid.cellSize);

  const hereCover = grid.coverAgainst(from, threat, stance);
  const hereLine = isClean(lineFrom(grid, from, threat));
  let best: { pos: Vec; cover: number; line: boolean } | null = null;
  let bestScore = hereCover * 3 + (hereLine ? 1.2 : 0) + 0.25;

  for (let dy = -span; dy <= span; dy++) {
    for (let dx = -span; dx <= span; dx++) {
      const cx = origin.cx + dx;
      const cy = origin.cy + dy;
      if (!grid.passable(cx, cy, from.f)) continue;

      const pos = grid.spot(cx, cy, from.f);
      const d = Math.hypot(pos.x - from.x, pos.y - from.y);
      if (d > radius) continue;

      const line = isClean(lineFrom(grid, pos, threat));
      if (requireLine && !line) continue;

      const cover = grid.coverAgainst(pos, threat, stance);
      const score = cover * 3 + (line ? 1.2 : 0) - d * 0.11;
      if (score > bestScore) {
        bestScore = score;
        best = { pos, cover, line };
      }
    }
  }
  return best;
}

/** Push a short dash onto the front of his plan, keeping the rest of it. */
export function duckTo(grid: TerrainGrid, u: Unit, dest: Vec, then: Step[] = []): boolean {
  const path = findPath(grid, u.pos, dest);
  if (!path || path.length < 2) return false;
  const now = u.orders.steps[u.orders.cursor];
  if (now) now.broken = true;
  u.orders.steps.splice(u.orders.cursor, 0, { kind: 'move', path: path.slice(1), at: { ...dest }, pace: 'rush', react: true }, ...then);
  u.orders.elapsed = 0;
  return true;
}

/**
 * A step or two along the cover he is already behind, to where he has a shot.
 *
 * The player chose this car. He may use all of it, and he may not leave it.
 */
export function alongCover(grid: TerrainGrid, u: Unit, foe: Vec, others: Vec[], taken: Vec[]): Vec | null {
  const o = grid.toCell(u.pos);
  const room = grid.buildingAt(u.pos);
  const r = Math.ceil(ALONG / grid.cellSize);
  const bare = (p: Vec) => others.filter((e) => !trace(grid, p, e).blocked && grid.coverAgainst(p, e, 'crouch') < 0.4).length;
  const now = bare(u.pos);
  let best: Vec | null = null;
  let most = -Infinity;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, u.pos.f)) continue;
      const pos = grid.spot(o.cx + dx, o.cy + dy, u.pos.f);
      const d = Math.hypot(pos.x - u.pos.x, pos.y - u.pos.y);
      if (d > ALONG || d < 0.5 || grid.buildingAt(pos) !== room) continue;
      const cover = grid.coverAgainst(pos, foe, 'crouch');
      if (cover < 0.45 || !isClean(lineFrom(grid, pos, foe))) continue;
      if (taken.some((t) => Math.hypot(t.x - pos.x, t.y - pos.y) < 1.2) || bare(pos) > now) continue;
      const score = cover + (shotWith(grid, pos, foe) === 'kill' ? 0.4 : 0) - d * 0.12 - (grid.skyline(pos, foe) ? 0.25 : 0);
      if (score > most) { most = score; best = pos; }
    }
  }
  if (!best) return null;
  // Three metres away through the car is not three metres away.
  const path = findPath(grid, u.pos, best);
  return path && pathLength(path) <= ALONG + 2.5 ? best : null;
}

/** Clear of the bush in front of him: a few steps, for somebody with no cover to give up. */
export function sidestep(grid: TerrainGrid, u: Unit, foe: Vec, others: Vec[], taken: Vec[]): Vec | null {
  const o = grid.toCell(u.pos);
  const room = grid.buildingAt(u.pos);
  let best: Vec | null = null;
  let most = -Infinity;
  for (let dy = -5; dy <= 5; dy++) {
    for (let dx = -5; dx <= 5; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, u.pos.f)) continue;
      const pos = grid.spot(o.cx + dx, o.cy + dy, u.pos.f);
      const d = Math.hypot(pos.x - u.pos.x, pos.y - u.pos.y);
      if (d > 5 || d < 0.5 || grid.buildingAt(pos) !== room || !isClean(lineFrom(grid, pos, foe))) continue;
      if (taken.some((t) => Math.hypot(t.x - pos.x, t.y - pos.y) < 1.2)) continue;
      const bare = others.filter((e) => !trace(grid, pos, e).blocked && grid.coverAgainst(pos, e, 'crouch') < 0.4).length;
      const score = grid.coverAgainst(pos, foe, 'crouch') * 1.5 + grid.concealmentAt(pos) * 0.4 - d * 0.15 - bare * 0.4 - (grid.skyline(pos, foe) ? 0.25 : 0);
      if (score > most) { most = score; best = pos; }
    }
  }
  if (!best) return null;
  const path = findPath(grid, u.pos, best);
  return path && pathLength(path) <= 8 ? best : null;
}

/**
 * Run a man's instincts for this tick.
 *
 * `threat` is where he believes the danger is — the enemy he can see, or the
 * last place rounds came from. With no threat at all there is nothing to react
 * to and the plan simply runs.
 */
export function runInstinct(
  grid: TerrainGrid,
  u: Unit,
  threat: Vec | null,
  /** Facing somebody in cover who knows he is there. No need to wait for the first round. */
  exposed = false,
): InstinctResult {
  if (u.condition === 'dead' || u.condition === 'downed') return { acted: false };
  if (u.instinctLock > 0) return { acted: false };

  const underFire = u.tookFire < 1.5;
  const cover = threat ? grid.coverAgainst(u.pos, threat, u.stance) : 1;

  const dash = (spot: { pos: Vec }, then?: Step[]): boolean => {
    if (!duckTo(grid, u, spot.pos, then)) return false;
    u.instinctLock = 2.2;
    return true;
  };

  // 1. Exposed with rounds landing, and not already on his way somewhere: get to
  //    the nearest solid thing. A position he can shoot from if there is one.
  if ((underFire || exposed) && threat && cover < UNSAFE && !isMoving(u)) {
    const spot =
      bestNearbyPosition(grid, u.pos, threat, 'crouch', INSTINCT_RADIUS, true) ??
      bestNearbyPosition(grid, u.pos, threat, 'crouch', INSTINCT_RADIUS, false);
    if (spot && spot.cover > cover + 0.2 && dash(spot)) {
      return { acted: true, text: `${u.callsign}: MOVING TO COVER` };
    }
  }

  // 2. Do not keep strolling into fire. If he is taking it in the open he breaks
  //    for cover, and only gives up the route if there is none.
  if (underFire && threat && isMoving(u) && cover < UNSAFE && u.suppression > BREAK_THRESHOLD) {
    // The route stays on the plan. He gets behind something and waits to be told
    // whether to try it again.
    const spot = bestNearbyPosition(grid, u.pos, threat, 'crouch', INSTINCT_RADIUS, false);
    const stop: Step = { kind: 'hold', go: true, react: true };
    if (spot && dash(spot, [stop])) return { acted: true, stalled: true, text: `${u.callsign}: BREAKING FOR COVER` };
    u.instinctLock = 2.2;
    return { acted: true, stalled: true, text: `${u.callsign}: TAKING FIRE IN THE OPEN` };
  }

  return { acted: false };
}
