/**
 * People who live here.
 *
 * In a built-up place there are a few of them about until the first shot, and then
 * they run for the nearest way out and are gone. Nobody can aim at them and no
 * round hits them. While they are about, a man walking among them is noticed a
 * little later than he would be alone: a little, not much.
 */

import type { TerrainGrid } from './grid';
import { findPath } from './path';
import { Rng } from './rng';
import type { Vec } from './types';
import type { World } from './world';

export interface Civ {
  pos: Vec;
  heading: number;
  path: Vec[];
  /** Seconds he stands about before going on. */
  wait: number;
  running: boolean;
  gone: boolean;
}

const WALK = 1.25;
const RUN = 4.4;
/** Share of the ground with buildings on it that makes a place a town. */
const TOWN = 0.14;

export function isTown(grid: TerrainGrid): boolean {
  let built = 0;
  for (let i = 0; i < grid.inside.length; i++) {
    const k = grid.kindOf(i);
    if (grid.inside[i] || k === 'building' || k === 'shed') built++;
  }
  return built / grid.inside.length >= TOWN;
}

const street = (grid: TerrainGrid, cx: number, cy: number): boolean =>
  grid.canReach(cx, cy) && !grid.inside[grid.idx(cx, cy)];

/** Somewhere to stroll to: a street if one turns up quickly, any open ground if not. */
function somewhere(world: World, dice: Rng, near?: Vec): Vec | null {
  const { grid, objective } = world;
  let spare: Vec | null = null;
  for (let n = 0; n < 40; n++) {
    const p = near
      ? { x: near.x + dice.range(-38, 38), y: near.y + dice.range(-38, 38) }
      : { x: dice.next() * world.ao.spanMetres, y: dice.next() * world.ao.spanMetres };
    const c = grid.toCell(p);
    if (!grid.inBounds(c.cx, c.cy) || !street(grid, c.cx, c.cy)) continue;
    if (Math.hypot(p.x - objective.pos.x, p.y - objective.pos.y) < objective.radius + 8) continue;
    const kind = grid.kindAt(p);
    if (kind === 'road' || kind === 'track' || kind === 'hardstand' || kind === 'industrial') return grid.toMetres(c.cx, c.cy);
    spare ??= grid.toMetres(c.cx, c.cy);
  }
  return spare;
}

export function populate(world: World): void {
  world.civs = [];
  world.panic = false;
  world.civDice = new Rng((world.rng.state ^ 0x5bd1e995) >>> 0);
  if (!isTown(world.grid)) return;
  const dice = world.civDice;
  const n = 7 + dice.int(0, 4);
  for (let i = 0; i < n; i++) {
    const pos = somewhere(world, dice);
    // Not on top of either team as they arrive.
    if (!pos || world.units.some((u) => Math.hypot(u.pos.x - pos.x, u.pos.y - pos.y) < 9)) continue;
    world.civs.push({ pos, heading: dice.range(0, Math.PI * 2), path: [], wait: dice.range(0, 5), running: false, gone: false });
  }
  world.grid.crowd = world.civs.map((c) => c.pos);
}

/** Round the nearest corner into a building, or off the edge of the map. */
function refuge(grid: TerrainGrid, from: Vec): Vec[] {
  const o = grid.toCell(from);
  const edge = (cx: number, cy: number) => cx < 2 || cy < 2 || cx > grid.size - 3 || cy > grid.size - 3;
  for (let r = 3; r < grid.size; r += 2) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const cx = Math.round(o.cx + Math.cos(a) * r);
      const cy = Math.round(o.cy + Math.sin(a) * r);
      if (!grid.inBounds(cx, cy) || !street(grid, cx, cy)) continue;
      const wall = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, y]) => {
        if (!grid.inBounds(cx + x, cy + y)) return false;
        const k = grid.kindOf(grid.idx(cx + x, cy + y));
        return k === 'building' || k === 'shell' || k === 'door' || k === 'shed';
      });
      if (!wall && !edge(cx, cy)) continue;
      const path = findPath(grid, from, grid.toMetres(cx, cy));
      if (path) return path.slice(1);
    }
  }
  return [];
}

export function tickCivs(world: World, dt: number): void {
  const bang = world.bang;
  world.bang = false;
  if (!world.civs.length) return;
  const dice = world.civDice;
  if (!world.panic && (bang || world.units.some((u) => u.firingTimer < 0.2))) {
    world.panic = true;
    for (const c of world.civs) { c.path = []; c.running = true; c.wait = dice.range(0.1, 0.9); }
  }
  for (const c of world.civs) {
    if (c.gone) continue;
    if (c.wait > 0) { c.wait -= dt; continue; }
    if (!c.path.length) {
      if (c.running) c.path = refuge(world.grid, c.pos);
      else {
        const to = somewhere(world, dice, c.pos);
        c.path = (to && findPath(world.grid, c.pos, to)?.slice(1)) || [];
      }
      if (!c.path.length) { if (c.running) c.gone = true; else c.wait = 3; continue; }
    }
    let left = (c.running ? RUN : WALK) * dt;
    while (left > 0 && c.path.length) {
      const to = c.path[0];
      const d = Math.hypot(to.x - c.pos.x, to.y - c.pos.y);
      if (d > 1e-3) c.heading = Math.atan2(to.y - c.pos.y, to.x - c.pos.x);
      if (d <= left) { c.pos = { x: to.x, y: to.y }; c.path.shift(); left -= d; }
      else { c.pos = { x: c.pos.x + ((to.x - c.pos.x) / d) * left, y: c.pos.y + ((to.y - c.pos.y) / d) * left }; left = 0; }
    }
    if (!c.path.length) { if (c.running) c.gone = true; else c.wait = dice.range(1, 7); }
  }
  // Nobody hides behind people who are running for their lives.
  world.grid.crowd = world.panic ? [] : world.civs.filter((c) => !c.gone).map((c) => c.pos);
}
