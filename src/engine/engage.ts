import { overTop } from './combat';
/**
 * Setting up a shot: pick cover, then pick the enemy.
 *
 * The two questions a player has about a piece of cover are 'does it protect me
 * from him' and 'what can I do to him from there'. The second one is the whole
 * game: from the front you can only keep his head down, from the side you kill
 * him. So every spot is labelled with that answer before anybody moves.
 */

import { BLUE, type TerrainGrid } from './grid';
import { LEANING, leanTo, lineFrom } from './lean';
import { isClean, leak, past, through, trace } from './los';
import type { Vec } from './types';

export type ShotKind =
  /** He is behind something from here. You can hold him, not kill him. */
  | 'pin'
  /** Nothing between you and him. */
  | 'kill'
  /** No line at all. */
  | 'none';

/** What a man kneeling at `from` can do to an enemy at `enemy`. */
export function shotFrom(grid: TerrainGrid, from: Vec, enemy: Vec): ShotKind {
  const line = trace(grid, from, enemy);
  if (line.blocked) return 'none';
  // Nor can you kill him through a parked car or a hedge.
  return grid.coverAgainst(enemy, from, 'crouch') >= 0.4 || line.smoke > 0.45 || !isClean(line) ? 'pin' : 'kill';
}

/** The same for a man who will be standing there, who leans round the corner if that is what it takes. */
export function shotWith(grid: TerrainGrid, from: Vec, enemy: Vec): ShotKind {
  return shotFrom(grid, leanTo(grid, from, enemy) ?? from, enemy);
}

/** Nearer than this and the first man to see the other wins, whoever has the better cover. */
export const crowding = (pos: Vec, enemy: Vec, range = 100): number =>
  Math.max(0, (range < 80 ? 11 : 17) - Math.hypot(pos.x - enemy.x, pos.y - enemy.y)) * 0.06;

/** What is keeping a man alive, in the colours of the map. */
export type Shelter = 'blue' | 'green' | 'yellow' | 'none' | 'hidden';

/**
 * How much of what an enemy fires at a man kneeling here never reaches him, as a
 * percentage, counting that he has to come up to shoot back.
 *
 * The same sums the bullets use, so the number on the map is the truth.
 */
export function protection(grid: TerrainGrid, pos: Vec, foe: Vec): { pct: number; by: Shelter; clean: boolean } {
  const t = trace(grid, pos, foe);
  if (t.blocked) {
    const l = leanTo(grid, pos, foe);
    if (!l) return { pct: 100, by: 'hidden', clean: false };
    const line = trace(grid, l, foe);
    const bare = Math.pow(1 - LEANING, 1.3);
    return { pct: Math.round(100 * (1 - (bare + (1 - bare) * leak(grid.wornToward(pos, foe))) * through(line))), by: 'yellow', clean: isClean(line) };
  }
  const cover = grid.coverAgainst(pos, foe, 'crouch');
  const shown = Math.max(grid.coverHeightToward(pos, foe) === 2 ? 0 : overTop(t.distance), Math.pow(1 - cover, 1.3));
  const past = through(t);
  const pct = Math.round(100 * (1 - (shown + (1 - shown) * leak(grid.wornToward(pos, foe))) * past));
  const clean = isClean(t);
  if (!clean) return { pct, by: t.blue >= 0 ? 'blue' : 'green', clean };
  if (cover < 0.3) return { pct, by: 'none', clean };
  const d = Math.hypot(foe.x - pos.x, foe.y - pos.y) || 1;
  return { pct, by: shelterToward(grid, pos, (foe.x - pos.x) / d, (foe.y - pos.y) / d), clean };
}

/** The nearest solid thing beside a man on one side of him. */
export function shelterToward(grid: TerrainGrid, pos: Vec, ux: number, uy: number): Shelter {
  for (const d of [0.9, 1.8, 2.6]) {
    const c = grid.toCell({ x: pos.x + ux * d, y: pos.y + uy * d });
    if (!grid.inBounds(c.cx, c.cy)) continue;
    const i = grid.idx(c.cx, c.cy);
    if (grid.cover[i] < 0.3) continue;
    if (grid.barrier[i] === BLUE) return 'blue';
    return grid.height[i] === 2 && grid.occlusion[i] < 1 ? 'green' : 'yellow';
  }
  return 'none';
}

/** How far a click may be pulled to reach the good side of what is next to it, in metres. */
export const SNAP = 3;

/**
 * The spot a player means when he clicks beside a car: the side of it that keeps
 * his man alive, close to where he pointed, with a shot if there is one.
 *
 * Returns nothing out in the open, or when where he pointed is already as good.
 */
export function snapToCover(grid: TerrainGrid, p: Vec, foe: Vec, others: Vec[] = [], reach = SNAP): Vec | null {
  const o = grid.toCell(p);
  const r = Math.ceil(reach / grid.cellSize);
  const room = grid.buildingAt(p);
  const worth = (pos: Vec, away: number): number => {
    const got = protection(grid, pos, foe);
    // Out of his sight altogether is safe, but it is not a place to fight from.
    // Nor is standing in the open with somebody else's car in the way: he cannot
    // shoot, and two steps by the enemy undo it.
    const beside = grid.coverAgainst(pos, foe, 'crouch') >= 0.5;
    const safe = got.by === 'hidden' ? 0.75 : got.clean ? got.pct / 100 : beside ? 0.6 : 0.4;
    const bare = others.filter((e) => protection(grid, pos, e).pct < 45).length;
    return safe + (got.clean ? 0.45 : 0) - bare * 0.2 - away * 0.13 - (grid.skyline(pos, foe) ? 0.2 : 0);
  };
  let best: Vec | null = null;
  let most = grid.canReach(o.cx, o.cy, p.f) ? worth(p, 0) + 0.12 : -Infinity;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const cx = o.cx + dx;
      const cy = o.cy + dy;
      if (!grid.canReach(cx, cy, p.f)) continue;
      const pos = grid.spot(cx, cy, p.f);
      const away = Math.hypot(pos.x - p.x, pos.y - p.y);
      if (away > reach || grid.buildingAt(pos) !== room) continue;
      // Only ever onto cover. Never from one patch of open ground to another.
      if (grid.coverAgainst(pos, foe, 'crouch') < 0.5) continue;
      const score = worth(pos, away);
      if (score > most) { most = score; best = pos; }
    }
  }
  return best;
}

/** The nearest place a few steps away with a shot at him, best covered first. */
export function stepForShot(grid: TerrainGrid, from: Vec, enemy: Vec, reach = 4): { pos: Vec; shot: ShotKind } | null {
  const o = grid.toCell(from);
  const room = grid.buildingAt(from);
  const r = Math.ceil(reach / grid.cellSize);
  let best: { pos: Vec; shot: ShotKind } | null = null;
  let most = -Infinity;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (!grid.canReach(o.cx + dx, o.cy + dy, from.f)) continue;
      const pos = grid.spot(o.cx + dx, o.cy + dy, from.f);
      const d = Math.hypot(pos.x - from.x, pos.y - from.y);
      if (d > reach || grid.buildingAt(pos) !== room) continue;
      const shot = shotWith(grid, pos, enemy);
      if (shot === 'none') continue;
      const score = grid.coverAgainst(pos, enemy, 'crouch') * 3 + (shot === 'kill' ? 1 : 0) + (isClean(lineFrom(grid, pos, enemy)) ? 1.5 : 0) - d * 0.5;
      if (score > most) { most = score; best = { pos, shot }; }
    }
  }
  return best;
}

/**
 * Where to come at a man who is holding a building.
 *
 * His window protects him from the street and from nobody in the room with him.
 * The best place is on his floor with a clear line, far enough back to shoot.
 */
function stormSpot(grid: TerrainGrid, enemy: Vec): CoverSpot | null {
  const id = grid.buildingAt(enemy);
  if (!id) return null;
  const f = enemy.f ?? 0;
  const e = grid.toCell(enemy);
  let best: CoverSpot | null = null;
  let most = -Infinity;
  for (let dy = -12; dy <= 12; dy++) {
    for (let dx = -12; dx <= 12; dx++) {
      const cx = e.cx + dx;
      const cy = e.cy + dy;
      if (!grid.canReach(cx, cy, f)) continue;
      const pos = grid.spot(cx, cy, f);
      const d = Math.hypot(pos.x - enemy.x, pos.y - enemy.y);
      if (d < 3 || grid.buildingAt(pos) !== id || shotFrom(grid, pos, enemy) !== 'kill') continue;
      // By the stairs or the door is better: he is there the moment he arrives.
      let entry = 0;
      for (const [ox, oy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        if (!grid.inBounds(cx + ox, cy + oy)) continue;
        const k = grid.kindOf(grid.idx(cx + ox, cy + oy));
        if (k === 'stairs' || (k === 'door' && !f)) entry = 1;
      }
      const score = entry - Math.abs(d - 6) * 0.06;
      if (score > most) { most = score; best = { pos, cover: 0, shot: 'kill', storm: true }; }
    }
  }
  return best;
}

export interface CoverSpot {
  /** Includes the floor, for windows upstairs. */
  pos: Vec;
  /** Protection against the enemy being engaged, 0..1. */
  cover: number;
  shot: ShotKind;
  /** Inside the enemy's own building, behind his window. No cover, but he is not looking. */
  storm?: boolean;
}

/**
 * The pieces of cover worth offering near a man: solid, reachable, and with a
 * line to the enemy. These are suggestions drawn on the map, never a snap; the
 * player can still click any ground he likes.
 */
export function coverSpots(
  grid: TerrainGrid,
  from: Vec,
  enemy: Vec,
  others: Vec[] = [],
  radius = 34,
  limit = 9,
): CoverSpot[] {
  const o = grid.toCell(from);
  const r = Math.ceil(radius / grid.cellSize);
  const found: Array<CoverSpot & { score: number }> = [];

  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const cx = o.cx + dx;
      const cy = o.cy + dy;
      for (let f = 0; f < grid.maxFloors; f++) {
        if (!grid.canReach(cx, cy, f)) continue;
        const pos = grid.spot(cx, cy, f);
        const away = Math.hypot(pos.x - from.x, pos.y - from.y) + Math.abs(f - (from.f ?? 0)) * 6;
        if (away > radius) continue;
        if (Math.hypot(pos.x - enemy.x, pos.y - enemy.y) < 7) continue;
        const cover = grid.coverAgainst(pos, enemy, 'crouch');
        if (cover < 0.5) continue;
        const shot = shotWith(grid, pos, enemy);
        if (shot === 'none') continue;
        // Cover from this man that leaves you open to his friend is not cover.
        let open = 0;
        for (const e of others) {
          if (!trace(grid, pos, e).blocked && grid.coverAgainst(pos, e, 'crouch') < 0.4) open++;
        }
        const perch = grid.isPerch(pos) ? 0.35 : 0;
        found.push({ pos, cover, shot, score: cover + perch + (shot === 'kill' ? 0.7 : isClean(lineFrom(grid, pos, enemy)) ? 0 : -0.6) - away * 0.018 - open * 0.5 - crowding(pos, enemy) });
      }
    }
  }

  found.sort((a, b) => b.score - a.score);
  const picked: CoverSpot[] = [];
  const inside = stormSpot(grid, enemy);
  if (inside) picked.push(inside);
  let pins = 0;
  for (const f of found) {
    if (picked.length >= limit) break;
    if (picked.some((p) => Math.hypot(p.pos.x - f.pos.x, p.pos.y - f.pos.y) < 4.5)) continue;
    if (f.shot === 'pin') {
      if (pins >= limit - 3) continue;
      pins++;
    }
    picked.push({ pos: f.pos, cover: f.cover, shot: f.shot });
  }
  return picked;
}

/** Default size of an area to watch or shoot into, in metres. */
export const AREA = 8;

/**
 * The parts of an area this man can really put rounds into from where he is.
 *
 * Windows come first: that is where somebody shooting back will be, and a round
 * into the wall beside one bothers nobody.
 */
export function aimPoints(grid: TerrainGrid, from: Vec, at: Vec, radius: number): Vec[] {
  // From round the corner, when from here there is nothing but wall.
  const eye = leanTo(grid, from, at);
  if (eye) from = eye;
  const out: Vec[] = [];
  const c = grid.toCell(at);
  const r = Math.ceil(radius / grid.cellSize);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const cx = c.cx + dx;
      const cy = c.cy + dy;
      if (Math.hypot(dx, dy) * grid.cellSize > radius || !grid.inBounds(cx, cy) || grid.kindOf(grid.idx(cx, cy)) !== 'window') continue;
      for (let f = 0; f < grid.maxFloors; f++) {
        const p = grid.spot(cx, cy, f);
        if (!trace(grid, from, p).blocked) out.push(p);
      }
    }
  }
  const windows = out.length;
  for (let i = 0; i < 24; i++) {
    // A sunflower: even cover of the circle, the same every time.
    const d = radius * Math.sqrt((i + 0.5) / 24);
    const a = i * 2.39996;
    const p: Vec = { x: at.x + Math.cos(a) * d, y: at.y + Math.sin(a) * d };
    if (at.f) p.f = at.f;
    const q = grid.toCell(p);
    if (grid.inBounds(q.cx, q.cy) && grid.passable(q.cx, q.cy, p.f) && !trace(grid, from, p).blocked) out.push(p);
  }
  // With windows to shoot at, spend only every third burst on the ground outside.
  const all = windows ? [...out.slice(0, windows), ...out.slice(windows, windows + Math.ceil(windows / 2) + 1)] : out;
  // Round the cars, not into them, as long as there is any other way in.
  const open = all.filter((p) => isClean(trace(grid, from, p)));
  // Five cars deep nothing gets there, so there is no use trying.
  return open.length ? open : all.filter((p) => past(trace(grid, from, p)) > 0 || trace(grid, from, p).cars === Infinity);
}

/**
 * Somewhere solid near a mate, behind his line of travel, that can see him.
 *
 * In a fight it is the shot that matters: a little to one side of him, so that whoever
 * hides from the one is open to the other.
 */
export function supportSpot(grid: TerrainGrid, me: Vec, mate: Vec, danger: Vec, taken: Vec[], fight = false): Vec | null {
  const o = grid.toCell(mate);
  const dir = Math.atan2(danger.y - mate.y, danger.x - mate.x);
  let best: Vec | null = null;
  let most = -Infinity;
  for (let dy = -12; dy <= 12; dy++) {
    for (let dx = -12; dx <= 12; dx++) {
      const cx = o.cx + dx;
      const cy = o.cy + dy;
      if (!grid.canReach(cx, cy, mate.f)) continue;
      const pos = grid.spot(cx, cy, mate.f);
      const d = Math.hypot(pos.x - mate.x, pos.y - mate.y);
      if (d < 3 || d > 12 || taken.some((t) => Math.hypot(t.x - pos.x, t.y - pos.y) < 2.5)) continue;
      const ahead = Math.cos(Math.atan2(pos.y - mate.y, pos.x - mate.x) - dir);
      const cover = grid.coverAgainst(pos, danger, 'crouch');
      const quick = cover * 2 - Math.abs(d - 6) * 0.05 - Math.max(0, ahead) * 0.7 - Math.hypot(pos.x - me.x, pos.y - me.y) * 0.03;
      if (quick + (fight ? 1.9 : 0.6) <= most || trace(grid, pos, mate).blocked) continue;
      const shot = isClean(lineFrom(grid, pos, danger));
      if (fight && !shot && past(trace(grid, pos, danger)) <= 0) continue;
      const side = fight ? Math.min(1, Math.abs(Math.sin(Math.atan2(pos.y - mate.y, pos.x - mate.x) - dir)) * d / 6) * 0.5 : 0;
      const score = quick + side + (shot ? (fight ? 1.4 : 0.6) : 0);
      if (score > most) { most = score; best = pos; }
    }
  }
  return best;
}
