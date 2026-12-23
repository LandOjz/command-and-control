/**
 * How a team gets there, which depends on the place.
 *
 * Beside a river or the sea they come by boat. Out in the country a helicopter comes
 * in low, one for each fire team, and they go down the ropes and spread out. In a town a vehicle drives in, if one can really reach the start, and drives
 * off again once they are out of it. Where neither fits they walk out of the
 * nearest door, or in from the edge of the map. It is only a picture: nothing is
 * left behind that was not in the photo.
 */

import { isTown } from '../engine/civs';
import type { TerrainGrid } from '../engine/grid';
import { findPath, pathLength, walkable } from '../engine/path';
import type { Vec } from '../engine/types';

export interface Arrival {
  how: 'helicopter' | 'boat' | 'vehicle' | 'door' | 'foot';
  seconds: number;
  /** Where everybody is at a moment, and whatever brought them. `lift` is how far up a rope he still is. */
  at(t: number): { men: Array<{ pos: Vec; heading: number; hidden: boolean; lift?: number }>; vehicles: Vehicle[] };
  /** What the camera follows on the way in, and how close. Without it, it waits where they land. */
  track?(t: number): { x: number; y: number; zoom: number };
}

export interface Vehicle {
  pos: Vec;
  heading: number;
  kind: 'car' | 'helicopter' | 'boat';
  /** 0 on the ground, 1 well up. */
  height: number;
  /** Metres a second. */
  speed: number;
  /** Men still in it. */
  aboard: number;
  ropes: boolean;
}

const along = (path: Vec[], metres: number): { pos: Vec; heading: number } => {
  let left = metres;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= d || i === path.length - 1) {
      const k = d ? Math.max(0, Math.min(1, left / d)) : 1;
      return { pos: { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }, heading: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    left -= d;
  }
  return { pos: path[0], heading: 0 };
};

/** Shortest way off the map with room for something two metres wide. */
function driveIn(grid: TerrainGrid, to: Vec): Vec[] | null {
  const n = grid.size;
  const room = (cx: number, cy: number) => {
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      if (grid.inBounds(cx + x, cy + y) && (!grid.passable(cx + x, cy + y) || grid.inside[grid.idx(cx + x, cy + y)])) return false;
    }
    return grid.inBounds(cx, cy);
  };
  const c = grid.toCell(to);
  let start = -1;
  for (let r = 0; r < 7 && start < 0; r++) {
    for (let y = -r; y <= r && start < 0; y++) for (let x = -r; x <= r; x++) {
      if (Math.max(Math.abs(x), Math.abs(y)) === r && room(c.cx + x, c.cy + y)) { start = grid.idx(c.cx + x, c.cy + y); break; }
    }
  }
  if (start < 0) return null;
  const prev = new Int32Array(n * n).fill(-2);
  prev[start] = -1;
  const queue = [start];
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h];
    const cx = i % n;
    const cy = (i / n) | 0;
    if (!cx || !cy || cx === n - 1 || cy === n - 1) {
      const raw: Vec[] = [];
      for (let k = i; k >= 0; k = prev[k]) raw.push(grid.toMetres(k % n, (k / n) | 0));
      const out = [raw[0]];
      let a = 0;
      for (let k = 2; k < raw.length; k++) if (!walkable(grid, raw[a], raw[k])) { out.push(raw[k - 1]); a = k - 1; }
      if (raw.length > 1) out.push(raw[raw.length - 1]);
      return out;
    }
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!room(cx + x, cy + y)) continue;
      const j = grid.idx(cx + x, cy + y);
      if (prev[j] === -2) { prev[j] = i; queue.push(j); }
    }
  }
  return null;
}

/** Somewhere to hold a helicopter over. Ropes need no landing ground, only nothing tall in the way of them. */
function landing(grid: TerrainGrid, near: Vec): Vec | null {
  const c = grid.toCell(near);
  const clear = (cx: number, cy: number) => {
    if (!grid.canReach(cx, cy) || grid.inside[grid.idx(cx, cy)]) return false;
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      if (x * x + y * y > 17 || !grid.inBounds(cx + x, cy + y)) continue;
      const i = grid.idx(cx + x, cy + y);
      if (grid.top[i] > 2 || grid.inside[i]) return false;
    }
    return true;
  };
  for (let r = 0; r < 18; r++) {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      if (Math.max(Math.abs(x), Math.abs(y)) === r && clear(c.cx + x, c.cy + y)) return grid.toMetres(c.cx + x, c.cy + y);
    }
  }
  return null;
}

/** One helicopter for each fire team, in line, the second a little behind. */
function byHelicopter(grid: TerrainGrid, men: Vec[], goal: Vec, first: Vec): Arrival {
  const IN = 4.4;
  const ROPE = 0.95;
  const GAP = 0.55;
  const middle = (l: Vec[]) => ({ x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length });
  // In from behind them, so it is never seen over the objective.
  const away = Math.atan2(first.y - goal.y, first.x - goal.x) + 0.35;
  const side = { x: -Math.sin(away + Math.PI), y: Math.cos(away + Math.PI) };
  // The second bird needs its own ground, clear of the first one's blades.
  const apart = men.length > 3 ? [24, -24].map((d) => landing(grid, { x: first.x + side.x * d, y: first.y + side.y * d })).find((p) => p && Math.hypot(p.x - first.x, p.y - first.y) > 19) ?? null : null;
  const birds = (apart ? [men.slice(0, 3), men.slice(3)] : [men]).map((team, n) => {
    const spot = n ? apart! : first;
    const late = n * 1.1;
    const down = IN + late + 0.35 + (team.length - 1) * GAP + ROPE;
    return { team, spot, late, down, paths: team.map((p) => findPath(grid, spot, p) ?? [spot, p]) };
  });
  const seconds = Math.max(...birds.map((b) => b.down + Math.max(...b.paths.map(pathLength)) / 5)) + 1.1;
  const turn = (a: number, b: number, k: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
  const heading = away + Math.PI;
  const rest = middle([...men, ...birds.map((b) => b.spot)]);
  const fly = (b: (typeof birds)[number], t: number): Vehicle | null => {
    const k = Math.max(0, Math.min(1, (t - b.late * 0.6) / (IN + b.late * 0.4)));
    // Fast and low most of the way, then nose up and stop.
    const off = 230 * (1 - k) ** 1.9;
    const gone = Math.max(0, t - b.down);
    const out = heading + 0.9;
    const run = gone * gone * 14;
    if (run > 210) return null;
    const sway = Math.sin(t * 2.1 + b.late) * 0.3 * k;
    // It comes round the last of a bend rather than down a ruler.
    const bend = Math.sin(k * Math.PI) * 9;
    return {
      kind: 'helicopter',
      pos: { x: b.spot.x + Math.cos(away) * off + Math.cos(out) * run + side.x * (sway + bend), y: b.spot.y + Math.sin(away) * off + Math.sin(out) * run + side.y * (sway + bend) },
      heading: turn(heading + Math.cos(k * Math.PI) * 0.12 * (1 - k), out, Math.min(1, gone * 1.4)),
      height: Math.max(0.3, 1 - 0.7 * k ** 1.5 + gone * 0.7),
      speed: k < 1 ? 230 * 1.9 * (1 - k) ** 0.9 / IN : gone * 28,
      aboard: b.team.filter((_, i) => t < IN + b.late + 0.35 + i * GAP).length,
      ropes: k >= 0.97 && t < b.down + 0.25,
    };
  };
  return {
    how: 'helicopter', seconds,
    track: (t) => {
      const v = fly(birds[0], t);
      const k = Math.max(0, Math.min(1, (t - IN + 0.6) / 1.4));
      const s = k * k * (3 - 2 * k);
      const at = v && t < birds[0].down ? v.pos : rest;
      return { x: at.x + (rest.x - at.x) * s, y: at.y + (rest.y - at.y) * s, zoom: 0.52 + 0.48 * Math.max(0, Math.min(1, t / IN)) ** 2 };
    },
    at: (t) => ({
      vehicles: birds.map((b) => fly(b, t)).filter((v): v is Vehicle => !!v),
      men: birds.flatMap((b) => b.paths.map((path, i) => {
        const s = t - IN - b.late - 0.35 - i * GAP;
        const d = (i % 2 ? 1 : -1) * 1.75;
        const foot = { x: b.spot.x + side.x * d, y: b.spot.y + side.y * d };
        if (s < 0) return { pos: foot, heading, hidden: true };
        // Down the rope on his side, then away from under it.
        if (s < ROPE) return { pos: foot, heading, hidden: false, lift: (1 - s / ROPE) ** 1.3 };
        const m = (s - ROPE) * 5;
        if (m >= pathLength(path)) return { pos: b.team[i], heading: Math.atan2(goal.y - b.team[i].y, goal.x - b.team[i].x), hidden: false };
        const on = along(path, m);
        const off = Math.max(0, 1 - m / 3);
        return { pos: { x: on.pos.x + (foot.x - b.spot.x) * off, y: on.pos.y + (foot.y - b.spot.y) * off }, heading: on.heading, hidden: false };
      })),
    }),
  };
}

/** Along the water to the bank nearest to them, if there is any and it goes somewhere. */
function boatIn(grid: TerrainGrid, to: Vec): { path: Vec[]; bank: Vec } | null {
  const n = grid.size;
  const wet = (cx: number, cy: number) => grid.inBounds(cx, cy) && grid.kindOf(grid.idx(cx, cy)) === 'water';
  const c = grid.toCell(to);
  const REACH = 26;
  let start = -1;
  let bank: Vec | null = null;
  for (let r = 1; r < REACH && start < 0; r++) {
    for (let y = -r; y <= r && start < 0; y++) for (let x = -r; x <= r; x++) {
      if (Math.max(Math.abs(x), Math.abs(y)) !== r || !wet(c.cx + x, c.cy + y)) continue;
      const dry = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => [c.cx + x + a, c.cy + y + b]).find(([a, b]) => grid.canReach(a, b));
      if (dry && findPath(grid, grid.toMetres(dry[0], dry[1]), to)) { start = grid.idx(c.cx + x, c.cy + y); bank = grid.toMetres(dry[0], dry[1]); break; }
    }
  }
  if (start < 0 || !bank) return null;
  const prev = new Int32Array(n * n).fill(-2);
  prev[start] = -1;
  const queue = [start];
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h];
    const cx = i % n;
    const cy = (i / n) | 0;
    if (!cx || !cy || cx === n - 1 || cy === n - 1) {
      const raw: Vec[] = [];
      for (let k = i; k >= 0; k = prev[k]) raw.push(grid.toMetres(k % n, (k / n) | 0));
      if (raw.length < 12) return null;
      // Every seventh square, rounded off, so it steers like a boat and not like a rook.
      let path = raw.filter((_, k) => k % 7 === 0 || k === raw.length - 1);
      for (let pass = 0; pass < 2; pass++) path = path.map((p, k) => (k && k < path.length - 1 ? { x: (path[k - 1].x + p.x * 2 + path[k + 1].x) / 4, y: (path[k - 1].y + p.y * 2 + path[k + 1].y) / 4 } : p));
      return { path, bank };
    }
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = grid.idx(cx + x, cy + y);
      // Two metres of water either side, once it is away from the bank.
      if (wet(cx + x, cy + y) && prev[j] === -2 && (h < 60 || (wet(cx + x + 2 * y, cy + y + 2 * x) && wet(cx + x - 2 * y, cy + y - 2 * x)))) { prev[j] = i; queue.push(j); }
    }
  }
  return null;
}

/** Fast up the river, nose onto the bank, everybody over the bow. */
function byBoat(grid: TerrainGrid, men: Vec[], goal: Vec, { path, bank }: { path: Vec[]; bank: Vec }): Arrival {
  const paths = men.map((p) => findPath(grid, bank, p) ?? [bank, p]);
  const len = pathLength(path);
  const run = Math.min(len, 90);
  const IN = 4.2;
  const GAP = 0.42;
  const off = IN + 0.4 + (men.length - 1) * GAP + 0.6;
  const seconds = off + Math.max(...paths.map(pathLength)) / 5 + 0.8;
  const stop = path[path.length - 1];
  const nose = Math.atan2(bank.y - stop.y, bank.x - stop.x);
  const rest = { x: (men.reduce((s, p) => s + p.x, 0) / men.length + stop.x) / 2, y: (men.reduce((s, p) => s + p.y, 0) / men.length + stop.y) / 2 };
  const at = (t: number): Vehicle | null => {
    const k = Math.max(0, Math.min(1, t / IN));
    const back = Math.max(0, t - off);
    const m = len - run * (1 - k) ** 1.7 - back * back * 3.2;
    if (m <= 0) return null;
    const v = along(path, m);
    // The last few metres it swings to meet the bank square on.
    const square = Math.max(0, 1 - (len - m) / 9);
    return {
      kind: 'boat', pos: v.pos, height: 0, aboard: men.filter((_, i) => t < IN + 0.4 + i * GAP).length, ropes: false,
      heading: v.heading + Math.atan2(Math.sin(nose - v.heading), Math.cos(nose - v.heading)) * square,
      speed: k < 1 ? (run * 1.7 * (1 - k) ** 0.7) / IN : -back * 6.4,
    };
  };
  return {
    how: 'boat', seconds,
    track: (t) => {
      const v = at(Math.min(t, IN))!;
      const k = Math.max(0, Math.min(1, (t - IN + 0.8) / 1.5));
      const s = k * k * (3 - 2 * k);
      return { x: v.pos.x + (rest.x - v.pos.x) * s, y: v.pos.y + (rest.y - v.pos.y) * s, zoom: 0.7 + 0.3 * Math.max(0, Math.min(1, t / IN)) ** 2 };
    },
    at: (t) => {
      const v = at(t);
      return {
        vehicles: v ? [v] : [],
        men: paths.map((p, i) => {
          const go = t - IN - 0.4 - i * GAP;
          if (go < 0) return { pos: stop, heading: nose, hidden: true };
          const m = go * 5;
          return m >= pathLength(p) ? { pos: men[i], heading: Math.atan2(goal.y - men[i].y, goal.x - men[i].x), hidden: false } : { ...along(p, m), hidden: false };
        }),
      };
    },
  };
}

export function planArrival(grid: TerrainGrid, men: Vec[], goal: Vec): Arrival {
  const mid = { x: men.reduce((s, p) => s + p.x, 0) / men.length, y: men.reduce((s, p) => s + p.y, 0) / men.length };
  // Water beside them that leads off the map is the quietest way in there is.
  const wet = boatIn(grid, mid);
  if (wet) return byBoat(grid, men, goal, wet);
  // The country has room for a helicopter. A street does not.
  const open = isTown(grid) ? null : landing(grid, mid);
  if (open) return byHelicopter(grid, men, goal, open);
  const drive = driveIn(grid, mid);
  const len = drive ? pathLength(drive) : 0;
  const spread = (from: Vec) => men.map((p) => findPath(grid, from, p) ?? [from, p]);
  const face = (p: Vec) => Math.atan2(goal.y - p.y, goal.x - p.x);
  const walk = (paths: Vec[][], t: number, starts: number, gap: number, speed: number, hide: boolean) =>
    paths.map((path, i) => {
      const go = t - starts - i * gap;
      const total = pathLength(path);
      const m = Math.max(0, go * speed);
      if (hide && go < 0) return { pos: path[0], heading: face(men[i]), hidden: true };
      return m >= total ? { pos: men[i], heading: face(men[i]), hidden: false } : { ...along(path, m), hidden: false };
    });

  if (drive && len < 90) {
    const stop = drive[drive.length - 1];
    const paths = spread(stop);
    const IN = 1.7;
    const longest = Math.max(...paths.map(pathLength));
    const off = IN + 0.35 + (men.length - 1) * 0.28 + longest / 5;
    return {
      how: 'vehicle', seconds: off + 1.5,
      at: (t) => {
        // Hard on the brakes at the end, and away again the way it came.
        const k = Math.min(1, t / IN);
        const back = Math.max(0, t - off + 0.5);
        const m = t < off - 0.5 ? len * (1 - (1 - k) ** 2) : len - back * back * 9;
        const v = along(drive, Math.max(0, m));
        return { men: walk(paths, t, IN + 0.25, 0.28, 5, true), vehicles: m > 0 ? [{ pos: v.pos, heading: v.heading, kind: 'car', height: 0, speed: 0, aboard: 0, ropes: false }] : [] };
      },
    };
  }

  let from: Vec | null = null;
  let near = 16;
  for (let i = 0; i < grid.inside.length; i++) {
    if (grid.kindOf(i) !== 'door') continue;
    const p = grid.toMetres(i % grid.size, (i / grid.size) | 0);
    const d = Math.hypot(p.x - mid.x, p.y - mid.y);
    if (d < near) { near = d; from = p; }
  }
  const door = !!from;
  if (!from) {
    // In from the nearest edge they can walk from.
    let best = Infinity;
    for (let i = 1; i < grid.size - 1; i += 2) {
      for (const [x, y] of [[i, 1], [i, grid.size - 2], [1, i], [grid.size - 2, i]]) {
        if (!grid.canReach(x, y)) continue;
        const p = grid.toMetres(x, y);
        const d = Math.hypot(p.x - mid.x, p.y - mid.y);
        if (d < best) { best = d; from = p; }
      }
    }
  }
  const paths = spread(from ?? mid);
  const longest = Math.max(...paths.map(pathLength));
  const speed = Math.max(4, longest / 2.6);
  return {
    how: door ? 'door' : 'foot', seconds: 0.3 + men.length * 0.4 + longest / speed,
    at: (t) => ({ men: walk(paths, t, 0.2, 0.4, speed, true), vehicles: [] }),
  };
}
