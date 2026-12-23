/**
 * Line of sight and line of fire.
 *
 * Both are the same calculation: march a ray through the grid accumulating
 * occlusion. Sight is blocked when the total reaches 1. Crucially, a partial
 * total is not nothing — firing through the thin edge of a treeline is possible
 * but degraded, and that partial value feeds straight into the hit calculation.
 * Hard binary LOS is what makes most tactics games feel gamey.
 */

import { BLUE, EYE, GREEN, SMOKE_OCCLUSION, STOREY, type TerrainGrid } from './grid';
import type { Vec } from './types';

export interface Trace {
  /** Total occlusion along the ray, clamped at 1. */
  occlusion: number;
  blocked: boolean;
  /** Where the ray was stopped, if it was. */
  stop: Vec | null;
  distance: number;
  /** Metres from `a` to the first car or low wall in the way, or -1. */
  blue: number;
  /** Parked cars in the way, not counting the one either man is behind. Infinite for a low wall or a rock. */
  cars: number;
  /** The same cars by what they stop: one that is full of holes counts for less than one. */
  stops: number;
  /** Metres of hedge, trees or bushes in the way. */
  green: number;
  /** The part of the occlusion that is smoke. */
  smoke: number;
}

/** Of the rounds that would have hit, how many still do through a car or low wall. */
export const THROUGH_BLUE = 0.01;
/** Through one that has been shot to pieces. */
export const THROUGH_WRECK = 0.1;
/** What gets through blue cover that is this shot up. */
export const leak = (wear: number): number => THROUGH_BLUE + (THROUGH_WRECK - THROUGH_BLUE) * wear;
/** And through leaves. Structure lets nothing through, except at a window or door. */
export const THROUGH_GREEN = 0.1;

/** How much of a shot gets past what is standing between the two men. */
export function through(t: Trace): number {
  if (t.blocked) return 0;
  if (t.blue >= 0) return t.cars === Infinity || !t.cars ? THROUGH_BLUE : leak((1 - t.stops / t.cars) / HOLED);
  // Clipping the edge of a bush is not the same as firing through it.
  return Math.max(THROUGH_GREEN, 1 - (1 - THROUGH_GREEN) * t.green);
}

/** Nothing worth mentioning between them: a shot worth taking. */
export const isClean = (t: Trace): boolean => through(t) > 0.6;

/** Of the rounds fired to keep heads down, the share that stops in each car on the way. Five cars stop them all. */
export const PER_CAR = 0.2;
export const past = (t: Trace): number => (t.blocked ? 0 : t.blue < 0 ? 1 : Math.max(0, 1 - PER_CAR * t.stops));
/** How much less of it a wreck stops. */
const HOLED = 0.6;

/** One square of blue on the line: from, to, whether it is a car, and how shot up that is. */
type Run = [number, number, boolean, number];

function countCars(runs: Run[], [from, to]: [number, number]): [cars: number, stops: number] {
  let n = 0;
  let stops = 0;
  let worn = 0;
  let last = -Infinity;
  let began = 0;
  for (const [a, b, car, wear] of runs) {
    if (a < from || b > to) continue;
    if (!car) return [Infinity, Infinity];
    // A new car after a gap, or when this one has gone on for longer than any car is.
    if (a - last > 0.2 || b - began > 5.2) { stops += n ? 1 - HOLED * worn : 0; worn = 0; n++; began = a; }
    worn = Math.max(worn, wear);
    last = b;
  }
  return [n, stops + (n ? 1 - HOLED * worn : 0)];
}

/** How near a man has to be to fire over something. As near as it has to be to protect him. */
const REST = 2.6;
/** Beyond this it is not his cover any more: the car he is behind, and the one parked right beside it. */
const OWN = 4.6;
/** The space between two cars parked side by side. */
const GAP = 0.9;

/** The first stretch of blue that is neither man's own cover, in metres from `a`. */
function inTheWay(runs: Run[], distance: number): [number, number] | null {
  let i = 0;
  let edge = REST;
  while (i < runs.length && runs[i][0] <= edge && runs[i][0] < OWN) { edge = Math.max(edge, runs[i][1] + GAP); i++; }
  let j = runs.length - 1;
  edge = distance - REST;
  while (j >= i && runs[j][1] >= edge && runs[j][1] > distance - OWN) { edge = Math.min(edge, runs[j][0] - GAP); j--; }
  return j >= i ? [runs[i][0], runs[j][1]] : null;
}

/**
 * Line of sight, and it must be SYMMETRIC.
 *
 * It was not. The ray skips a sample at each end so a man is not blinded by the
 * cell he occupies, and when one of the two is tucked against a wall those skips
 * do not land on the same cells in both directions. The result was that A could
 * see and shoot B while B's view of A came back fully blocked — measured at
 * seventeen metres with a clear street between them. Two alerted elements then
 * stood looking at each other indefinitely, which is precisely what 'they don't
 * engage how it would be in real life' looks like from the outside.
 *
 * So the ray is now cast along a canonical ordering of the two points. Whoever
 * asks, the same cells are sampled and the same answer comes back.
 */
export function trace(grid: TerrainGrid, a: Vec, b: Vec, /** Through a heat sight: leaves hardly count. For looking, never for shooting. */ heat = false): Trace {
  // Canonical direction: whichever endpoint sorts first is the origin.
  const swap = a.x !== b.x ? a.x > b.x : a.y > b.y;
  if (swap) {
    const t = traceDirected(grid, b, a, true, heat);
    // `stop` is reported from the caller's end, so mirror it back.
    if (t.stop) {
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const used = Math.hypot(t.stop.x - b.x, t.stop.y - b.y);
      const f = Math.max(0, Math.min(1, (d - used) / d));
      return { ...t, stop: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f } };
    }
    return t;
  }
  return traceDirected(grid, a, b, false, heat);
}

/** The openings of a window, in metres above its own floor. */
const SILL = 0.4;
const LINTEL = 2.8;
/** What is left of leaves to somebody looking for body heat. */
const WARM = 0.15;
/** How much of his own wall a man leaning at a window looks past, in metres. */
const LEAN = 2.6;

/**
 * Walk the line cell by cell, at the height it is actually at.
 *
 * Every cell the line touches is visited, so a one-metre wall cannot be slipped
 * through at an angle. Height is what makes upstairs worth having: from a second
 * floor the line starts four metres up and clears the garden walls and hedges
 * that stop a man on the street.
 */
function traceDirected(grid: TerrainGrid, a: Vec, b: Vec, /** Measure `blue` from b instead. */ fromB = false, heat = false): Trace {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  const fa = a.f ?? 0;
  const fb = b.f ?? 0;
  const ca = grid.toCell(a);
  const cb = grid.toCell(b);

  // Two floors of one building only see each other at the stairs.
  let throughFloors = false;
  if (fa !== fb && grid.inBounds(ca.cx, ca.cy) && grid.inBounds(cb.cx, cb.cy)) {
    const id = grid.inside[grid.idx(ca.cx, ca.cy)];
    if (id && id === grid.inside[grid.idx(cb.cx, cb.cy)]) {
      if (!grid.stairsAt(a) && !grid.stairsAt(b)) return { occlusion: 1, blocked: true, stop: { ...a }, distance, blue: -1, cars: 0, stops: 0, green: 0, smoke: 0 };
      throughFloors = true;
    }
  }
  if (distance < 1e-6) return { occlusion: 0, blocked: false, stop: null, distance: 0, blue: -1, cars: 0, stops: 0, green: 0, smoke: 0 };

  const s = grid.cellSize;
  // Heights are the real ones, so a rise between two men is as solid as a wall.
  const land = grid.ground;
  const za = grid.groundAt(a) + fa * STOREY + EYE;
  const slope = (grid.groundAt(b) + fb * STOREY + EYE - za) / distance;
  const ux = dx / distance;
  const uy = dy / distance;
  const sx = ux > 0 ? 1 : -1;
  const sy = uy > 0 ? 1 : -1;
  const tdx = ux ? Math.abs(s / ux) : Infinity;
  const tdy = uy ? Math.abs(s / uy) : Infinity;
  let cx = ca.cx;
  let cy = ca.cy;
  let tx = ux ? ((cx + (ux > 0 ? 1 : 0)) * s - a.x) / ux : Infinity;
  let ty = uy ? ((cy + (uy > 0 ? 1 : 0)) * s - a.y) / uy : Infinity;
  let t = 0;
  let total = 0;
  let green = 0;
  let smoke = 0;
  let runs: Run[] | null = null;
  // Whichever end is at a window looks past the wall beside it, so the answer is
  // the same from both ends.
  const ia = grid.atWindow(a, ux, uy) ? grid.inside[grid.idx(ca.cx, ca.cy)] : 0;
  const ib = grid.atWindow(b, -ux, -uy) ? grid.inside[grid.idx(cb.cx, cb.cy)] : 0;

  while (t < distance) {
    const end = Math.min(tx, ty, distance);
    const mine = (cx === ca.cx && cy === ca.cy) || (cx === cb.cx && cy === cb.cy);
    if (!mine && grid.inBounds(cx, cy)) {
      const i = grid.idx(cx, cy);
      const base = land ? land[i] : 0;
      const z0 = za + slope * t - base;
      const z1 = za + slope * end - base;
      const low = Math.min(z0, z1);
      const own = grid.inside[i];
      const leaning = own !== 0 && ((own === ia && t < LEAN) || (own === ib && distance - end < LEAN));
      const wall = (land !== null && low < 0) || (!leaning && blocks(grid, i, z0, z1, low, throughFloors));
      if (wall) return { occlusion: 1, blocked: true, stop: { x: a.x + ux * t, y: a.y + uy * t }, distance, blue: -1, cars: 0, stops: 0, green, smoke };

      // Leaves and smoke. The first and last metre do not count, so a man can
      // see out of the edge of what he is hiding in.
      if (grid.barrier[i] === BLUE && low < grid.top[i]) (runs ??= []).push([t, end, grid.kindOf(i) === 'vehicle', grid.wearAt(i)]);
      const from = Math.max(t, 1);
      const to = Math.min(end, distance - 1);
      if (to > from) {
        const o = grid.occlusion[i];
        if (o > 0 && o < 1 && low < grid.top[i]) total += (o * (heat ? WARM : 1) * (to - from)) / s;
        if (grid.barrier[i] === GREEN && low < grid.top[i]) green += to - from;
        if (grid.smoke.length && low < 4) {
          const m = (from + to) / 2;
          const puff = (grid.smokeAt(a.x + ux * m, a.y + uy * m) * SMOKE_OCCLUSION * (to - from)) / s;
          total += puff;
          smoke += puff;
        }
        if (total >= 1) return { occlusion: 1, blocked: true, stop: { x: a.x + ux * t, y: a.y + uy * t }, distance, blue: -1, cars: 0, stops: 0, green, smoke };
      }
    }
    t = end;
    if (tx < ty) { tx += tdx; cx += sx; } else { ty += tdy; cy += sy; }
  }
  const way = runs && inTheWay(runs, distance);
  const [cars, stops] = way ? countCars(runs!, way) : [0, 0];
  const blue = way ? (fromB ? distance - way[1] : way[0]) : -1;
  return { occlusion: Math.min(1, total), blocked: false, stop: null, distance, blue, cars, stops, green, smoke };
}

/** Is there something solid in this cell at the height the line crosses it? */
function blocks(grid: TerrainGrid, i: number, z0: number, z1: number, low: number, throughFloors: boolean): boolean {
  const id = grid.inside[i];
  if (!id) return grid.occlusion[i] >= 1 && low < grid.top[i];

  const roof = grid.top[i];
  if (low >= roof) return false;
  if (Math.max(z0, z1) >= roof) return true;
  const kind = grid.kindOf(i);
  if (kind === 'shell' || kind === 'wall') return true;
  const k0 = Math.floor(z0 / STOREY);
  if (!throughFloors && k0 !== Math.floor(z1 / STOREY)) return true;
  const above = (z0 + z1) / 2 - k0 * STOREY;
  if (kind === 'window') return above < SILL || above > LINTEL;
  // Doors are on the ground floor. Upstairs there is wall over them.
  return kind === 'door' && k0 > 0;
}

export function hasLineOfFire(grid: TerrainGrid, a: Vec, b: Vec): boolean {
  return !trace(grid, a, b).blocked;
}

/**
 * Visible-area mask from an observer, for drawing fog of war. Rays are cast at a
 * fixed angular step and each is marched until it is blocked; coarse, but it runs
 * every frame for every operator without trouble.
 */
export function visibilityMask(
  grid: TerrainGrid,
  origin: Vec,
  radius: number,
  mask: Float32Array,
  rays = 420,
): void {
  if (origin.f || grid.ground) {
    // From upstairs or on a hillside you see over things, so what is hidden depends on where you
    // look, not only on which way. Ask about the ground itself, two metres at a time.
    const n = grid.size;
    const o = grid.toCell(origin);
    const r = Math.ceil(radius / grid.cellSize);
    for (let cy = Math.max(0, o.cy - r) & ~1; cy < Math.min(n, o.cy + r); cy += 2) {
      for (let cx = Math.max(0, o.cx - r) & ~1; cx < Math.min(n, o.cx + r); cx += 2) {
        const p = { x: (cx + 1) * grid.cellSize, y: (cy + 1) * grid.cellSize };
        const d = Math.hypot(p.x - origin.x, p.y - origin.y);
        if (d > radius) continue;
        const t = trace(grid, origin, p);
        if (t.blocked) continue;
        const value = (1 - t.occlusion) * (1 - Math.pow(d / radius, 2.2));
        for (const j of [0, 1]) {
          for (const k of [0, 1]) {
            if (!grid.inBounds(cx + k, cy + j)) continue;
            const i = grid.idx(cx + k, cy + j);
            if (value > mask[i]) mask[i] = value;
          }
        }
      }
    }
    // And the room he is standing in.
    const id = grid.buildingAt(origin);
    for (let i = 0; i < mask.length; i++) if (id && grid.inside[i] === id) mask[i] = 1;
    return;
  }

  const step = grid.cellSize * 0.5;
  const perStep = step / grid.cellSize;
  const room = grid.buildingAt(origin);

  for (let r = 0; r < rays; r++) {
    const angle = (r / rays) * Math.PI * 2;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    let total = 0;
    const lean = room !== 0 && grid.atWindow(origin, ux, uy);

    for (let d = 0; d <= radius; d += step) {
      const x = origin.x + ux * d;
      const y = origin.y + uy * d;
      const cx = Math.floor(x / grid.cellSize);
      const cy = Math.floor(y / grid.cellSize);
      if (!grid.inBounds(cx, cy)) break;

      const i = grid.idx(cx, cy);
      // Sight fades with distance as well as obstruction, so the edge of vision
      // is a soft horizon rather than a hard circle.
      const falloff = 1 - Math.pow(d / radius, 2.2);
      const value = Math.max(0, (1 - total) * falloff);
      if (value > mask[i]) mask[i] = value;

      if (lean && d < LEAN && grid.inside[i] === room) continue;
      total += grid.occlusionAtPoint(x, y) * perStep;
      if (total >= 1) break;
    }
  }
}
