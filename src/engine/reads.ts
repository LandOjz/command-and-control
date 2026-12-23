/**
 * What is going on with a man, in words.
 *
 * Who is behind what, from whom, and why he is not shooting. It asks exactly the
 * questions the bullets ask, so what the map says and what happens are the same.
 */

import { noticed } from './ai';
import { hiding, isMoving, PINNED_THRESHOLD, precise, sighting, STEADY, unaware } from './combat';
import { FLOOR_NAME, GREEN, type TerrainGrid } from './grid';
import { eyeOf } from './lean';
import { isClean, trace } from './los';
import type { Unit, Vec } from './types';
import type { World } from './world';

export interface Read {
  /** What he is behind. */
  cover: string;
  /** Why he is not shooting, or what else is worth knowing. */
  note: string;
  tone: 'good' | 'warn' | 'bad';
  /** An enemy in sight who has not got eyes on any of yours. */
  blind?: boolean;
}

/** The same in one word, for everybody who is not the one being dealt with. */
export const SHORT: Record<string, string> = {
  'IN THE OPEN': 'OPEN', 'BEHIND LEAVES': 'LEAVES', 'IN SMOKE': 'SMOKE', 'SOMETHING IN THE WAY': 'BLOCKED', 'AT A WINDOW': 'WINDOW', 'BEHIND A WALL': 'WALL',
  'BEHIND A CAR': 'CAR', 'BEHIND A LOW WALL': 'LOW WALL', 'BEHIND A FALLEN TREE': 'LOG', 'BEHIND A ROCK': 'ROCK', 'AT A CORNER': 'CORNER', 'BEHIND COVER': 'COVER', 'BEHIND A RISE': 'RISE', 'UP ON TOP OF IT': 'CLIMBING', 'OUT OF HIS SIGHT': '', HIDDEN: 'HIDDEN',
};

/** Below this he is as good as in the open. The same line the shot is judged by. */
const COVERED = 0.4;

/** The thing between a man and somebody shooting at him, by name. */
export function shelterName(grid: TerrainGrid, pos: Vec, foe: Vec): string {
  const d = Math.hypot(foe.x - pos.x, foe.y - pos.y) || 1;
  const ux = (foe.x - pos.x) / d;
  const uy = (foe.y - pos.y) / d;
  if (grid.buildingAt(pos)) return grid.atWindow(pos, ux, uy) ? 'AT A WINDOW' : 'BEHIND A WALL';
  for (const m of [0.9, 1.8, 2.6]) {
    const c = grid.toCell({ x: pos.x + ux * m, y: pos.y + uy * m });
    if (!grid.inBounds(c.cx, c.cy)) continue;
    const i = grid.idx(c.cx, c.cy);
    if (grid.cover[i] < 0.3 || grid.barrier[i] === GREEN) continue;
    const kind = grid.kindOf(i);
    if (kind === 'vehicle') return grid.wearAt(i) > 0.5 ? 'BEHIND A SHOT-UP CAR' : 'BEHIND A CAR';
    if (kind === 'lowwall') return 'BEHIND A LOW WALL';
    if (kind === 'log') return 'BEHIND A FALLEN TREE';
    if (kind === 'rock' || kind === 'boulder') return 'BEHIND A ROCK';
    return grid.height[i] === 2 ? 'AT A CORNER' : 'BEHIND COVER';
  }
  return 'BEHIND A RISE';
}

/** Where he is in a building, in words. Null outside. */
export function placeIn(grid: TerrainGrid, p: Vec): { floor: string; spot: string } | null {
  const id = grid.buildingAt(p);
  if (!id) return null;
  const { cx, cy } = grid.toCell(p);
  const w = grid.windowBy(p);
  let spot = w ? `${w.side} WINDOW` : 'NOT AT A WINDOW';
  if (grid.kindAt(p) === 'stairs') spot = 'ON THE STAIRS';
  else if (!w && !p.f) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (grid.inBounds(cx + dx, cy + dy) && grid.kindOf(grid.idx(cx + dx, cy + dy)) === 'door') spot = 'AT THE DOOR';
  }
  return { floor: grid.buildings[id].floors > 1 ? FLOOR_NAME[p.f ?? 0] : 'INSIDE', spot };
}

const up = (u: Unit): boolean => u.condition === 'ok' || u.condition === 'wounded';

/** Has he got eyes on this man? A guard remembers. For somebody else's operator it is what he could not miss from there. */
export const sees = (world: World, foe: Unit, man: Unit): boolean => {
  if (trace(world.grid, foe.pos, man.pos).blocked && trace(world.grid, foe.pos, eyeOf(man)).blocked) return false;
  return foe.ai ? noticed(world, foe, man) : sighting(foe, man, world.grid, man.firingTimer < 0.6, world.spotRange).certain;
};

/** An enemy in sight, as the man who has to shoot him sees him. */
export function foeRead(world: World, foe: Unit, men: Unit[], team = men): Read | null {
  const { grid } = world;
  let by: Unit | null = null;
  let near = Infinity;
  for (const m of men) {
    if (!up(m) || trace(grid, eyeOf(m), foe.pos).blocked) continue;
    const d = Math.hypot(m.pos.x - foe.pos.x, m.pos.y - foe.pos.y);
    if (d < near) { near = d; by = m; }
  }
  if (!by || !up(foe)) return null;
  const eye = eyeOf(by);
  const t = trace(grid, eye, foe.pos);
  const blind = !team.some((m) => up(m) && sees(world, foe, m));
  const note = unaware(foe) ? "HASN'T SEEN YOU" : foe.suppression > PINNED_THRESHOLD ? 'PINNED' : blind ? "CAN'T SEE YOU" : '';
  if (!isClean(t)) return { cover: t.blue >= 0 ? 'SOMETHING IN THE WAY' : t.smoke > 0.3 ? 'IN SMOKE' : 'BEHIND LEAVES', note, tone: 'warn', blind };
  if (!foe.vault && grid.coverAgainst(foe.pos, eye, foe.stance) >= COVERED) return { cover: shelterName(grid, foe.pos, eye), note, tone: 'warn', blind };
  return { cover: 'IN THE OPEN', note, tone: 'good', blind };
}

/** One of ours: how safe he is where he is, and what is keeping him from shooting. */
export function manRead(world: World, u: Unit, started: boolean): Read | null {
  const { grid } = world;
  if (!up(u)) return null;
  const foes = [...world.intel[u.faction].contacts.values()]
    .filter((c) => c.live && world.knows(u, c))
    .map((c) => world.unit(c.unitId)).filter((e): e is Unit => !!e && up(e));
  const lines = foes.map((e) => ({ e, t: trace(grid, eyeOf(u), e.pos) })).filter((l) => !l.t.blocked).sort((a, b) => a.t.distance - b.t.distance);
  if (u.tucked && started) return { cover: 'AT A CORNER', note: u.drawn ? 'USING HIS PISTOL' : u.reloadTimer > 0 ? 'RELOADING' : '', tone: 'good' };
  // His hands are busy running. The magazine waits until he is behind something.
  const dry = isMoving(u) && (u.reloadTimer > 0 || u.ammo <= 0);
  if (!lines.length) return foes.length && started && !isMoving(u) ? { cover: 'OUT OF HIS SIGHT', note: 'NO SHOT FROM HERE', tone: 'warn' } : null;

  // Judged against whoever he is worst placed for.
  const bare = lines.find((l) => !u.lean && isClean(l.t) && grid.coverAgainst(u.pos, l.e.pos, u.stance) < COVERED);
  const cover = u.vault ? 'UP ON TOP OF IT' : bare ? 'IN THE OPEN' : u.lean ? 'AT A CORNER' : isClean(lines[0].t) ? shelterName(grid, u.pos, lines[0].e.pos) : lines[0].t.blue >= 0 ? 'SOMETHING IN THE WAY' : 'BEHIND LEAVES';
  const tone: Read['tone'] = bare || u.vault ? 'bad' : isClean(lines[0].t) ? 'good' : 'warn';

  const clean = lines.filter((l) => isClean(l.t));
  let note = '';
  const sky = !started && u.stance !== 'prone' && lines.some((l) => grid.skyline(u.pos, l.e.pos));
  // He has them in view, they have no idea, and what he is lying in is the reason.
  const watching = !lines.some((l) => sees(world, l.e, u)) && lines.every((l) => hiding(u, grid, l.e.pos));
  if (u.drawn) note = 'USING HIS PISTOL';
  else if (u.suppression > PINNED_THRESHOLD) note = u.cornered ? 'FIGHTING FOR HIS LIFE' : 'PINNED';
  else if (watching) return { cover: 'HIDDEN', note: u.orders.quiet ? 'HOLDING FIRE' : 'SEES HIM, NOT SEEN', tone: 'good' };
  else if (u.orders.quiet) note = 'HOLDING FIRE';
  else if (dry) note = 'EMPTY, RUNNING FOR COVER';
  else if (u.reloadTimer > 0) note = 'RELOADING';
  else if (u.firingTimer < 1.5) note = '';
  else if (sky) note = 'ON THE SKYLINE';
  else if (!started) note = 'WAITING FOR YOUR WORD';
  else if ((u.blown ?? 0) > 0.6) note = 'OUT OF BREATH';
  else if (isMoving(u)) note = '';
  else if (!clean.length) note = lines.some((l) => l.t.blue < 0) ? 'POOR SHOT' : 'NO SHOT FROM HERE';
  else if (u.stance === 'prone' && clean.every((l) => grid.coverHeightToward(u.pos, l.e.pos) === 1 && !grid.lowEnough(u.pos, l.e.pos))) note = "CAN'T SHOOT OVER IT LYING DOWN";
  else if (precise(u) && clean.every((l) => grid.coverAgainst(l.e.pos, u.pos, l.e.stance) > 0.45)) note = 'WAITING FOR HIM TO COME UP';
  else if (u.lined < STEADY && precise(u)) note = 'TAKING AIM';
  return { cover, note, tone };
}
