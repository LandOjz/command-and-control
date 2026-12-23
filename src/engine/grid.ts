/**
 * The tactical grid.
 *
 * Terrain carries four separate numbers, and keeping them separate is what makes
 * different ground feel different:
 *
 *   cover       - stops rounds. Only counts when it is BETWEEN you and the shooter.
 *   concealment - stops eyes. Counts where you are standing.
 *   occlusion   - blocks sight through the cell, accumulated along a ray.
 *   moveCost    - time penalty to cross.
 *
 * A stone wall is cover without concealment: it will stop a bullet but anyone can
 * see you edge around it. A wheatfield is concealment without cover: nobody can
 * find you and nothing will save you. Woods are some of both. Confusing the two
 * is the single most common mistake in tactics games.
 */

import type { FeatureKind, TerrainFeature } from '../map/osm';
import type { Vec } from './types';

export type CellKind = FeatureKind | 'open';

/**
 * How tall a piece of cover is, which turns out to matter more than what it is
 * made of.
 *
 *   0  nothing — open ground, a road, a field
 *   1  LOW  — waist high. You crouch behind it and shoot OVER it. Cars, low
 *            walls, rubble, bins. This is the good stuff: it protects you
 *            without taking you out of the fight.
 *   2  HIGH — full height. You cannot see or shoot through it at all, so you
 *            fight from its EDGE and expose yourself to do it. Buildings,
 *            stone walls, hedgerows, tree trunks.
 *
 * Before this existed every piece of cover behaved like the second kind, so
 * taking cover always meant losing the ability to shoot back — which made cover
 * worthless and the whole firefight feel broken.
 */
export type CoverHeight = 0 | 1 | 2;

export interface TerrainProfile {
  cover: number;
  concealment: number;
  /** Sight blocked per cell of travel through this terrain. >=1 is opaque. */
  occlusion: number;
  /** Multiplier on traversal time. Infinity is impassable. */
  moveCost: number;
  height: CoverHeight;
}

export const TERRAIN: Record<CellKind, TerrainProfile> = {
  open:       { cover: 0.00, concealment: 0.03, occlusion: 0.00, moveCost: 1.00, height: 0 },
  field:      { cover: 0.04, concealment: 0.18, occlusion: 0.02, moveCost: 1.10, height: 0 },
  road:       { cover: 0.00, concealment: 0.00, occlusion: 0.00, moveCost: 0.85, height: 0 },
  track:      { cover: 0.00, concealment: 0.02, occlusion: 0.00, moveCost: 0.92, height: 0 },
  hardstand:  { cover: 0.00, concealment: 0.02, occlusion: 0.00, moveCost: 0.88, height: 0 },
  industrial: { cover: 0.12, concealment: 0.10, occlusion: 0.05, moveCost: 1.05, height: 0 },

  // --- low cover: things you fight FROM ------------------------------------
  // No occlusion at all: everybody sees over these. A bullet is another matter,
  // see `through` in los.ts: only the one you rest your weapon on, or the one he
  // is peeking over, can be shot past.
  vehicle:    { cover: 0.80, concealment: 0.30, occlusion: 0.00, moveCost: Infinity, height: 1 },
  lowwall:    { cover: 0.84, concealment: 0.22, occlusion: 0.00, moveCost: Infinity, height: 1 },
  debris:     { cover: 0.70, concealment: 0.25, occlusion: 0.00, moveCost: Infinity, height: 1 },
  // Wire: it stops nobody's eyes and nobody's bullets, only his feet.
  fence:      { cover: 0.00, concealment: 0.00, occlusion: 0.00, moveCost: Infinity, height: 0 },
  scrub:      { cover: 0.00, concealment: 0.12, occlusion: 0.01, moveCost: 1.15, height: 0 },

  // --- high cover: things you fight AROUND ---------------------------------
  // Trunks and undergrowth: hides a man well, and you can see a little way in.
  woods:      { cover: 0.15, concealment: 0.55, occlusion: 0.08, moveCost: 1.4, height: 2 },
  hedge:      { cover: 0.12, concealment: 0.72, occlusion: 0.60, moveCost: Infinity, height: 2 },
  tree:       { cover: 0.62, concealment: 0.30, occlusion: 0.45, moveCost: 2.20, height: 2 },
  // Structure: nobody walks through it, sees through it or shoots through it.
  wall:       { cover: 0.95, concealment: 0.60, occlusion: 1.00, moveCost: Infinity, height: 2 },
  shed:       { cover: 0.90, concealment: 0.80, occlusion: 1.00, moveCost: Infinity, height: 2 },
  building:   { cover: 0.95, concealment: 0.90, occlusion: 1.00, moveCost: Infinity, height: 2 },

  // --- buildings you can go into --------------------------------------------
  // Same rules as outside. The walls are structure, and a window is cover: you
  // kneel behind the sill and shoot over it.
  floor:      { cover: 0.00, concealment: 0.25, occlusion: 0.00, moveCost: 1.00, height: 0 },
  shell:      { cover: 0.95, concealment: 0.90, occlusion: 1.00, moveCost: Infinity, height: 2 },
  window:     { cover: 0.84, concealment: 0.40, occlusion: 0.00, moveCost: Infinity, height: 1 },
  door:       { cover: 0.00, concealment: 0.20, occlusion: 0.00, moveCost: 1.00, height: 0 },
  stairs:     { cover: 0.00, concealment: 0.25, occlusion: 0.00, moveCost: 1.20, height: 0 },
  water:      { cover: 0.00, concealment: 0.00, occlusion: 0.00, moveCost: Infinity, height: 0 },

  // --- out in the wild ------------------------------------------------------
  // A fallen tree is only knee high. Flat on his stomach a man has nearly all of
  // himself behind it and still shoots over the top.
  log:        { cover: 0.86, concealment: 0.30, occlusion: 0.00, moveCost: Infinity, height: 1 },
  rock:       { cover: 0.88, concealment: 0.30, occlusion: 0.00, moveCost: Infinity, height: 1 },
  // Taller than he is. Fought around, like the corner of a house.
  boulder:    { cover: 0.95, concealment: 0.60, occlusion: 1.00, moveCost: Infinity, height: 2 },
};

/**
 * How much of a man's body low cover actually hides, by posture.
 *
 * Crouched behind a car you are almost entirely behind it and can still shoot
 * over the bonnet. Standing behind the same car you are exposed from the waist
 * up. Prone you are completely hidden — and completely unable to shoot over it.
 * This is what makes posture a decision rather than a stat.
 */
export const LOW_COVER_BY_STANCE: Record<string, number> = {
  prone: 1.0,
  crouch: 0.92,
  stand: 0.38,
};
/** The same behind a fallen tree. A man who kneels at one gets himself right down behind it. */
const BEHIND_LOG: Record<string, number> = { prone: 0.97, crouch: 0.78, stand: 0.15 };

/**
 * A transient obscurant — a smoke puff, in practice.
 *
 * Smoke works precisely because the model separates cover from concealment: it
 * gives a great deal of concealment and no cover whatsoever. It will not stop a
 * single round. It only means nobody can pick you out to aim at, and it does
 * that for both sides.
 */
export interface SmokePuff {
  pos: Vec;
  radius: number;
  /** 0..1 build-up and burn-out factor. */
  density: number;
  /** Seconds since it landed. */
  age: number;
  /** Seconds it burns for in total. */
  life: number;
}

/** Sight blocked per cell of travel through fully developed smoke. */
export const SMOKE_OCCLUSION = 0.17;
/** Seconds a puff takes to develop from landing to full screen. */
export const SMOKE_BUILD = 3.5;

/** Draw order and colour key used when rasterising vectors into cells. */
const KIND_ORDER: CellKind[] = [
  'open', 'field', 'industrial', 'hardstand', 'scrub', 'woods', 'water',
  'road', 'track', 'floor', 'hedge', 'fence', 'debris', 'lowwall', 'vehicle',
  'tree', 'wall', 'shed', 'building', 'shell', 'window', 'door', 'stairs',
  // Last, so that grids saved before there were any still read the same.
  'log', 'rock', 'boulder',
];
const LOG = KIND_ORDER.indexOf('log');

/** What the player calls each floor. */
export const FLOOR_NAME = ['GROUND FLOOR', '2ND FLOOR', '3RD FLOOR', '4TH FLOOR'];

/** Metres from one floor to the next. */
export const STOREY = 3;
/** Where a kneeling man's eyes are above the floor he is on. */
export const EYE = 1.2;
/** What a building is assumed to be until somebody says otherwise. */
export const DEFAULT_FLOORS = 2;
/** How tall things are, for looking over them from upstairs. */
const TOP: Partial<Record<CellKind, number>> = { vehicle: 1.5, lowwall: 1.3, debris: 1.3, wall: 2.4, shed: 3, hedge: 1.7, woods: 5, tree: 5, scrub: 0.5, log: 0.6, rock: 1.3, boulder: 2.6 };
/** What a car loses as cover by the time it is a wreck. The engine and the wheels are still there. */
const WRECKED = 0.4;
/** Shot at from above, low cover only does half its job. */
const FROM_ABOVE = 0.52;
/** How steep a shot has to be, as a rise over a run, before it counts as fully from above. */
const STEEP = 0.4;
/** Steeper than this and nobody walks it. */
export const CLIFF = 1.15;
/** How much slower each unit of steepness makes a man. A 30 degree slope doubles the time. */
const CLIMB = 1.75;

/** What a bullet meets in a cell, apart from structure, which stops it dead. */
export const BLUE = 1;
export const GREEN = 2;
const BARRIER: Partial<Record<CellKind, number>> = { vehicle: BLUE, lowwall: BLUE, debris: BLUE, log: BLUE, rock: BLUE, hedge: GREEN, tree: GREEN, woods: GREEN };

/** Kinds that make up something worth assaulting. */
const STRUCTURAL = new Set<CellKind>(['building', 'wall', 'industrial', 'shell', 'floor', 'window', 'door', 'stairs']);

/** The closest point on an outline, with the direction square to the wall there. */
export function nearestWall(
  points: Array<{ x: number; y: number }>,
  p: { x: number; y: number },
): { x: number; y: number; nx: number; ny: number; d: number } {
  let best = { x: p.x, y: p.y, nx: 0, ny: 1, d: Infinity };
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-6) continue;
    const ux = (b.x - a.x) / l;
    const uy = (b.y - a.y) / l;
    const t = Math.max(0, Math.min(l, (p.x - a.x) * ux + (p.y - a.y) * uy));
    const x = a.x + ux * t;
    const y = a.y + uy * t;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < best.d) best = { x, y, nx: -uy, ny: ux, d };
  }
  return best;
}

export class TerrainGrid {
  readonly size: number;
  readonly cellSize: number;
  readonly kinds: Uint8Array;
  readonly cover: Float32Array;
  readonly concealment: Float32Array;
  readonly occlusion: Float32Array;
  readonly moveCost: Float32Array;
  /** 0 nothing, 1 low cover you shoot over, 2 high cover you fight around. */
  readonly height: Uint8Array;
  /** BLUE or GREEN where a bullet has to go through something, else 0. */
  readonly barrier: Uint8Array;
  /**
   * Live obscurants. These sit on the grid rather than on the world because every
   * sight and fire calculation in the game already has the grid in hand, and
   * threading a second argument through all of them to find the smoke would be a
   * far bigger change than this is worth.
   */
  smoke: SmokePuff[] = [];
  /** Where ordinary people are walking about. Empty once there has been a shot. */
  crowd: Vec[] = [];

  /** Every parked car, and how shot up it is: 0 as it was left, 1 a wreck. Index 0 is unused. */
  cars: Array<{ a: Vec; b: Vec; width: number; wear: number }> = [{ a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, width: 0, wear: 0 }];
  /** Which of them each cell belongs to, 0 for none. */
  readonly carAt: Uint16Array;

  /** Cells a man can actually walk to, floor by floor, from the main open ground. */
  reachable: Uint8Array;
  /** Which enterable building a cell belongs to, 0 for none. */
  readonly inside: Uint16Array;
  /** Metres from the ground to the top of whatever is in the cell. */
  readonly top: Float32Array;
  /** Enterable buildings, by the ids in `inside`. Index 0 is unused. */
  buildings: Array<{ floors: number; stairs: boolean; centre: Vec; cells: number; objective: boolean }> = [];
  /** Which way each window faces, as a unit vector pointing out of the building. */
  readonly outX: Float32Array;
  readonly outY: Float32Array;
  /** Metres of real height under each cell, above the lowest one. Null where the place is flat. */
  ground: Float32Array | null = null;
  /** The most floors any enterable building has. 1 means nothing has an upstairs. */
  maxFloors = 1;

  constructor(spanMetres: number, cellSize = 1) {
    this.cellSize = cellSize;
    this.size = Math.round(spanMetres / cellSize);
    const n = this.size * this.size;
    this.kinds = new Uint8Array(n);
    this.cover = new Float32Array(n);
    this.concealment = new Float32Array(n);
    this.occlusion = new Float32Array(n);
    this.barrier = new Uint8Array(n);
    this.moveCost = new Float32Array(n).fill(1);
    this.reachable = new Uint8Array(n).fill(1);
    this.height = new Uint8Array(n);
    this.inside = new Uint16Array(n);
    this.carAt = new Uint16Array(n);
    this.top = new Float32Array(n);
    this.outX = new Float32Array(n);
    this.outY = new Float32Array(n);
  }

  idx(cx: number, cy: number): number {
    return cy * this.size + cx;
  }

  inBounds(cx: number, cy: number): boolean {
    return cx >= 0 && cy >= 0 && cx < this.size && cy < this.size;
  }

  toCell(p: Vec): { cx: number; cy: number } {
    return { cx: Math.floor(p.x / this.cellSize), cy: Math.floor(p.y / this.cellSize) };
  }

  toMetres(cx: number, cy: number): Vec {
    return { x: (cx + 0.5) * this.cellSize, y: (cy + 0.5) * this.cellSize };
  }

  kindAt(p: Vec): CellKind {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return 'open';
    return KIND_ORDER[this.kinds[this.idx(cx, cy)]] ?? 'open';
  }

  kindOf(i: number): CellKind {
    return KIND_ORDER[this.kinds[i]] ?? 'open';
  }

  /** The middle of a cell on a given floor. */
  spot(cx: number, cy: number, f = 0): Vec {
    const p = this.toMetres(cx, cy);
    if (f > 0) p.f = f;
    return p;
  }

  /** Can a man stand here? Upstairs only exists inside a building with that floor. */
  passable(cx: number, cy: number, f = 0): boolean {
    if (!this.inBounds(cx, cy)) return false;
    const i = this.idx(cx, cy);
    if (!f) return Number.isFinite(this.moveCost[i]);
    const b = this.buildings[this.inside[i]];
    if (!b || f >= b.floors) return false;
    const k = this.kindOf(i);
    return k === 'floor' || k === 'stairs';
  }

  stairsAt(p: Vec): boolean {
    return this.kindAt(p) === 'stairs';
  }

  /** The enterable building this place is in, or 0. */
  buildingAt(p: Vec): number {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return 0;
    const i = this.idx(cx, cy);
    const k = this.kindOf(i);
    return k === 'shell' || k === 'window' ? 0 : this.inside[i];
  }

  /**
   * Is this man standing at a window that covers the way he is looking?
   *
   * A window is one square in a wall made of squares, so taken literally it is a
   * slit a few degrees wide. A man at a window leans to use it: he covers sixty
   * degrees either side of straight out, and can be shot from anywhere he covers.
   */
  atWindow(p: Vec, ux: number, uy: number): boolean {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return false;
    const id = this.inside[this.idx(cx, cy)];
    if (!id) return false;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!this.inBounds(cx + dx, cy + dy)) continue;
        const i = this.idx(cx + dx, cy + dy);
        if (this.inside[i] === id && this.kindOf(i) === 'window' && this.outX[i] * ux + this.outY[i] * uy >= 0.5) return true;
      }
    }
    return false;
  }

  /**
   * Tell the cars apart, all as good as new. A line somebody drew down a whole row
   * of parked cars is cut into pieces the length of one.
   */
  parkCars(features: TerrainFeature[]): void {
    this.cars.length = 1;
    this.carAt.fill(0);
    for (const f of features) {
      if (f.kind !== 'vehicle' || f.points.length < 2) continue;
      for (let i = 0; i + 1 < f.points.length; i++) {
        const [p, q] = [f.points[i], f.points[i + 1]];
        const n = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.y - p.y) / 4.8));
        for (let k = 0; k < n; k++) {
          const at = (t: number) => ({ x: p.x + ((q.x - p.x) * t) / n, y: p.y + ((q.y - p.y) * t) / n });
          this.cars.push({ a: at(k), b: at(k + 1), width: f.width || 2, wear: 0 });
        }
      }
    }
    if (this.cars.length === 1) return;
    const vehicle = KIND_ORDER.indexOf('vehicle');
    for (let cy = 0; cy < this.size; cy++) {
      for (let cx = 0; cx < this.size; cx++) {
        const i = this.idx(cx, cy);
        if (this.kinds[i] !== vehicle) continue;
        const p = this.toMetres(cx, cy);
        let near = 3;
        for (let c = 1; c < this.cars.length; c++) {
          const { a, b } = this.cars[c];
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          const d = Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
          if (d < near) { near = d; this.carAt[i] = c; }
        }
      }
    }
  }

  /** How shot up the car in this cell is. */
  wearAt(i: number): number {
    return this.carAt[i] ? this.cars[this.carAt[i]].wear : 0;
  }

  /** The car he is behind, from there: how shot up it is, or 0. */
  wornToward(pos: Vec, from: Vec): number {
    if (this.cars.length === 1 || pos.f) return 0;
    const len = Math.hypot(from.x - pos.x, from.y - pos.y) || 1;
    for (const d of [0.9, 1.8, 2.6]) {
      const { cx, cy } = this.toCell({ x: pos.x + ((from.x - pos.x) * d) / len, y: pos.y + ((from.y - pos.y) * d) / len });
      if (this.inBounds(cx, cy) && this.carAt[this.idx(cx, cy)]) return this.wearAt(this.idx(cx, cy));
    }
    return 0;
  }

  /** A round, or a blast, into whatever car is at that place. */
  hitCar(p: Vec, much: number): void {
    if (this.cars.length === 1 || p.f) return;
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return;
    const c = this.carAt[this.idx(cx, cy)];
    if (c) this.cars[c].wear = Math.min(1, this.cars[c].wear + much);
  }

  /** The window beside him in the same building, and which side of the building it is on. */
  windowBy(p: Vec): { at: Vec; side: string; x: number; y: number } | null {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return null;
    const id = this.inside[this.idx(cx, cy)];
    if (!id) return null;
    let best: { at: Vec; side: string; x: number; y: number } | null = null;
    let d = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!this.inBounds(cx + dx, cy + dy)) continue;
        const i = this.idx(cx + dx, cy + dy);
        if (this.inside[i] !== id || this.kindOf(i) !== 'window') continue;
        const at = this.toMetres(cx + dx, cy + dy);
        const l = Math.hypot(at.x - p.x, at.y - p.y);
        if (l >= d) continue;
        const x = this.outX[i];
        const y = this.outY[i];
        d = l;
        best = { at, x, y, side: Math.abs(x) > Math.abs(y) ? (x > 0 ? 'EAST' : 'WEST') : y > 0 ? 'SOUTH' : 'NORTH' };
      }
    }
    return best;
  }

  /** Upstairs, at a window: the place everybody wants to shoot from. */
  isPerch(p: Vec): boolean {
    if (!p.f) return false;
    const { cx, cy } = this.toCell(p);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (this.inBounds(cx + dx, cy + dy) && this.kindOf(this.idx(cx + dx, cy + dy)) === 'window') return true;
      }
    }
    return false;
  }

  /**
   * Rasterise vector features into the grid by drawing them into an offscreen
   * canvas at cell resolution and reading the result back. Canvas gives us
   * correct polygon fill and stroked line widths for free, which is worth far
   * more than a hand-rolled scanline fill.
   */
  rasterise(features: TerrainFeature[]): void {
    const canvas = document.createElement('canvas');
    canvas.width = this.size;
    canvas.height = this.size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

    // One opaque pass per terrain kind, in draw order.
    //
    // The obvious implementation — paint each kind as its own index colour and
    // read the red channel back — is WRONG, and was wrong here for a long time.
    // Canvas always antialiases paths, so every edge pixel is a blend of two
    // index values, and a blend of vehicle (13) over road (7) reads back as 9 or
    // 10, which decode as hedge and fence. Thin features were silently becoming
    // completely different terrain along both their edges.
    //
    // Drawing one kind at a time in white and thresholding has no such failure:
    // a cell either has enough of that kind in it or it does not, and later
    // kinds overwrite earlier ones exactly as the draw order says.
    const byKind = new Map<CellKind, TerrainFeature[]>();
    const open = features.filter((f) => f.kind === 'building' && f.closed && f.inside && f.inside.doors.length > 0);
    this.inside.fill(0);
    this.top.fill(0);
    this.buildings = [{ floors: 0, stairs: false, centre: { x: 0, y: 0 }, cells: 0, objective: false }];
    for (const f of features) {
      const kind = f.kind as CellKind;
      if (!TERRAIN[kind] || open.includes(f)) continue;
      const list = byKind.get(kind);
      if (list) list.push(f);
      else byKind.set(kind, [f]);
    }

    this.kinds.fill(0);
    const s = this.cellSize;
    /** Roughly a third of a cell covered is enough to count as that terrain. */
    const THRESHOLD = 110;

    /** Draw something and get back the cells it covered. */
    const stamp = (paint: () => void, least = THRESHOLD): number[] => {
      ctx.clearRect(0, 0, this.size, this.size);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#fff';
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      paint();
      const px = ctx.getImageData(0, 0, this.size, this.size).data;
      const out: number[] = [];
      for (let i = 0; i < this.kinds.length; i++) if (px[i * 4 + 3] >= least) out.push(i);
      return out;
    };
    const outline = (f: TerrainFeature) => {
      ctx.beginPath();
      f.points.forEach((p, i) => (i ? ctx.lineTo(p.x / s, p.y / s) : ctx.moveTo(p.x / s, p.y / s)));
      ctx.closePath();
    };
    const K = (k: CellKind) => KIND_ORDER.indexOf(k);

    for (const kind of KIND_ORDER) {
      // Floors go down early, so a crate or an inner wall drawn inside a building
      // lands on top of them like it would anywhere else.
      if (kind === 'floor') {
        open.forEach((f, n) => {
          const id = n + 1;
          const cells = stamp(() => { outline(f); ctx.fill(); });
          for (const i of cells) { this.kinds[i] = K('floor'); this.inside[i] = id; }
        });
        continue;
      }
      if (kind === 'shell') {
        open.forEach((f, n) => this.buildShell(f, n + 1, stamp, outline, ctx, K));
        continue;
      }
      const list = byKind.get(kind);
      if (!list || !list.length) continue;

      ctx.clearRect(0, 0, this.size, this.size);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#fff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const f of list) {
        ctx.beginPath();
        f.points.forEach((p, i) => {
          const x = p.x / s;
          const y = p.y / s;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });

        if (f.closed) {
          ctx.closePath();
          ctx.fill();
          // A thin structure must never vanish between cells — but a full cell
          // of stroke on every building swallows the walls and yards around it.
          if (TERRAIN[kind].height === 2) {
            ctx.lineWidth = 0.6;
            ctx.stroke();
          }
        } else {
          ctx.lineWidth = Math.max(1, (f.width || 1) / s);
          ctx.stroke();
        }
      }

      const data = ctx.getImageData(0, 0, this.size, this.size).data;
      const index = KIND_ORDER.indexOf(kind);
      for (let i = 0; i < this.kinds.length; i++) {
        if (data[i * 4 + 3] >= THRESHOLD) this.kinds[i] = index;
      }
    }

    for (let i = 0; i < this.kinds.length; i++) {
      const kind = KIND_ORDER[this.kinds[i]] ?? 'open';
      const profile = TERRAIN[kind];
      this.cover[i] = profile.cover;
      this.concealment[i] = profile.concealment;
      this.occlusion[i] = profile.occlusion;
      this.moveCost[i] = profile.moveCost;
      this.height[i] = profile.height;
      this.top[i] = TOP[kind] ?? 0;
      this.barrier[i] = BARRIER[kind] ?? 0;
      if (this.inside[i]) this.top[i] = this.buildings[this.inside[i]].floors * STOREY;
    }
    // Rooflines of the solid buildings, by storey.
    for (const storeys of [1, 2, 3, 4]) {
      const list = (byKind.get('building') ?? []).filter((f) => (f.floors ?? DEFAULT_FLOORS) === storeys);
      if (!list.length) continue;
      const cells = stamp(() => { for (const f of list) { outline(f); ctx.fill(); ctx.lineWidth = 1; ctx.stroke(); } }, 60);
      for (const i of cells) if (this.kindOf(i) === 'building') this.top[i] = Math.max(this.top[i], storeys * STOREY);
    }
    for (let i = 0; i < this.kinds.length; i++) {
      if (this.kindOf(i) === 'building' && !this.top[i]) this.top[i] = DEFAULT_FLOORS * STOREY;
    }
    this.findReachable();
  }

  /**
   * Give the map the real shape of its ground.
   *
   * Everything follows from this one field: a hill blocks sight and bullets, steep
   * ground is slow, a cliff cannot be climbed, whoever is higher shoots down over
   * low cover, and a man just behind a crest is protected by it. Call it after
   * `rasterise`.
   */
  raise(heights: Float32Array | null): void {
    this.ground = heights ? Float32Array.from(heights) : null;
    if (!this.ground) return;
    const g = this.ground;
    const n = this.size;
    // A building stands level, whatever it is built on.
    const sum = new Map<number, [number, number]>();
    for (let i = 0; i < g.length; i++) {
      const id = this.inside[i];
      if (!id) continue;
      const s = sum.get(id) ?? [0, 0];
      s[0] += g[i];
      s[1]++;
      sum.set(id, s);
    }
    for (let i = 0; i < g.length; i++) {
      const s = this.inside[i] ? sum.get(this.inside[i]) : null;
      if (s) g[i] = s[0] / s[1];
    }
    for (let cy = 0; cy < n; cy++) {
      for (let cx = 0; cx < n; cx++) {
        const i = this.idx(cx, cy);
        if (this.inside[i] || !Number.isFinite(this.moveCost[i])) continue;
        const s = this.steepness(cx, cy);
        this.moveCost[i] = s > CLIFF ? Infinity : this.moveCost[i] * (1 + CLIMB * s);
      }
    }
    this.findReachable();
  }

  /** Rise over run at a cell. 0.58 is 30 degrees, 1 is 45. */
  steepness(cx: number, cy: number): number {
    const g = this.ground;
    if (!g || !this.inBounds(cx, cy)) return 0;
    const n = this.size;
    const at = (x: number, y: number) => {
      const i = this.idx(Math.max(0, Math.min(n - 1, x)), Math.max(0, Math.min(n - 1, y)));
      // The step up to a doorway is not a hillside.
      return this.inside[i] ? g[this.idx(cx, cy)] : g[i];
    };
    const wide = (a: number, b: number) => Math.max(1, Math.min(n - 1, b) - Math.max(0, a)) * this.cellSize;
    return Math.hypot((at(cx + 1, cy) - at(cx - 1, cy)) / wide(cx - 1, cx + 1), (at(cx, cy + 1) - at(cx, cy - 1)) / wide(cy - 1, cy + 1));
  }

  /** Metres of ground under a point, 0 on a flat map. */
  groundAt(p: { x: number; y: number }): number {
    if (!this.ground) return 0;
    const c = this.toCell(p as Vec);
    const k = this.size - 1;
    return this.ground[this.idx(Math.max(0, Math.min(k, c.cx)), Math.max(0, Math.min(k, c.cy)))];
  }

  /**
   * Does he stand out against the sky for somebody looking up at him from there?
   *
   * The line from the other man's eye past his waist is followed on for sixty metres.
   * If no hillside, tree or house is behind him there is only sky, and a shape on the
   * sky is the first thing anybody sees. A few steps below the crest it goes away.
   */
  skyline(pos: Vec, from: Vec): boolean {
    if (!this.ground || pos.f) return false;
    const here = this.groundAt(pos);
    const eye = this.groundAt(from) + (from.f ?? 0) * STOREY + 1.5;
    if (here - eye < 1.5) return false;
    const len = Math.hypot(pos.x - from.x, pos.y - from.y);
    if (len < 12) return false;
    const rise = (here + 0.9 - eye) / len;
    const ux = (pos.x - from.x) / len;
    const uy = (pos.y - from.y) / len;
    for (let d = 3; d <= 60; d += 3) {
      const { cx, cy } = this.toCell({ x: pos.x + ux * d, y: pos.y + uy * d });
      // Off the map nobody knows what is behind him.
      if (!this.inBounds(cx, cy)) return d > 24;
      const i = this.idx(cx, cy);
      if (this.ground[i] + (this.occlusion[i] > 0.2 ? this.top[i] : 0) > here + 0.9 + rise * d) return false;
    }
    return true;
  }

  /** How far a shot from there comes down on this man: 0 level or from below, 1 right over his cover. */
  private plunge(pos: Vec, from: Vec): number {
    if ((from.f ?? 0) > (pos.f ?? 0)) return 1;
    if (!this.ground) return 0;
    const up = this.groundAt(from) + (from.f ?? 0) * STOREY - this.groundAt(pos) - (pos.f ?? 0) * STOREY;
    return Math.max(0, Math.min(1, up / Math.max(1, Math.hypot(from.x - pos.x, from.y - pos.y)) / STEEP));
  }

  /**
   * Ground as cover: a crest or a dip in front of him, between him and the shooter.
   * Returns how much of him it hides, never as much as a wall would.
   */
  private crest(pos: Vec, from: Vec): number {
    if (!this.ground || pos.f) return 0;
    const len = Math.hypot(from.x - pos.x, from.y - pos.y);
    if (len < 4) return 0;
    const here = this.groundAt(pos);
    const tilt = (this.groundAt(from) + (from.f ?? 0) * STOREY - here) / len;
    let most = 0;
    for (const d of [1.5, 2.6, 3.7]) {
      const at = { x: pos.x + ((from.x - pos.x) * d) / len, y: pos.y + ((from.y - pos.y) * d) / len };
      most = Math.max(most, this.groundAt(at) - here - tilt * d);
    }
    // Under a third of a metre is a bump in the grass.
    return most < 0.35 ? 0 : Math.min(0.78, 0.35 + (most - 0.35) * 0.65);
  }

  /**
   * Walls, windows, doors and stairs of one building you can go into.
   *
   * Openings are cut out of the wall that was just drawn, right through its
   * thickness, so a door on a slanted wall is as usable as one on a straight one.
   */
  private buildShell(
    f: TerrainFeature,
    id: number,
    stamp: (paint: () => void, least?: number) => number[],
    outline: (f: TerrainFeature) => void,
    ctx: CanvasRenderingContext2D,
    K: (k: CellKind) => number,
  ): void {
    const s = this.cellSize;
    const interior = f.inside!;
    for (const i of stamp(() => { outline(f); ctx.lineWidth = 1.1; ctx.stroke(); }, 90)) {
      this.kinds[i] = K('shell');
      this.inside[i] = id;
    }
    // Where each opening sits, square to the wall it is in.
    const across = (p: { x: number; y: number }, reach: number) => {
      const w = nearestWall(f.points, p);
      ctx.beginPath();
      ctx.moveTo((w.x - w.nx * reach) / s, (w.y - w.ny * reach) / s);
      ctx.lineTo((w.x + w.nx * reach) / s, (w.y + w.ny * reach) / s);
    };
    const cut = (list: Array<{ x: number; y: number }>, kind: CellKind, width: number) => {
      for (const p of list) {
        for (const i of stamp(() => { across(p, 1.1); ctx.lineWidth = width; ctx.stroke(); }, 70)) {
          const was = this.kindOf(i);
          if (was === 'shell' || (kind === 'door' && was === 'window')) this.kinds[i] = K(kind);
        }
      }
    };
    cut(interior.windows, 'window', 1.3);
    cut(interior.doors, 'door', 1.6);
    for (let i = 0; i < this.kinds.length; i++) {
      if (this.inside[i] !== id || this.kindOf(i) !== 'window') continue;
      const p = { x: ((i % this.size) + 0.5) * s, y: (((i / this.size) | 0) + 0.5) * s };
      const w = nearestWall(f.points, p);
      const c = this.toCell({ x: w.x + w.nx * 1.8, y: w.y + w.ny * 1.8 });
      const inward = this.inBounds(c.cx, c.cy) && this.inside[this.idx(c.cx, c.cy)] === id;
      this.outX[i] = inward ? -w.nx : w.nx;
      this.outY[i] = inward ? -w.ny : w.ny;
    }
    let stairs = false;
    for (const p of interior.stairs) {
      for (const i of stamp(() => { ctx.beginPath(); ctx.arc(p.x / s, p.y / s, 1.1, 0, Math.PI * 2); ctx.fill(); })) {
        if (this.inside[i] === id && this.kindOf(i) === 'floor') { this.kinds[i] = K('stairs'); stairs = true; }
      }
    }
    let x = 0;
    let y = 0;
    let cells = 0;
    for (let i = 0; i < this.kinds.length; i++) {
      if (this.inside[i] !== id || this.kindOf(i) !== 'floor') continue;
      x += (i % this.size) + 0.5;
      y += ((i / this.size) | 0) + 0.5;
      cells++;
    }
    const floors = Math.max(1, Math.min(4, f.floors ?? DEFAULT_FLOORS));
    this.buildings[id] = { floors, stairs, cells, objective: !!interior.objective, centre: { x: (x / (cells || 1)) * s, y: (y / (cells || 1)) * s } };
  }

  /**
   * Mark everywhere a man can get to from the biggest piece of open ground,
   * through doors and up stairs. A walled yard with no gate, or a floor with no
   * staircase, exists on the map but nobody should ever be sent there.
   */
  private findReachable(): void {
    const n = this.size * this.size;
    this.maxFloors = Math.max(1, ...this.buildings.map((b) => (b.stairs ? b.floors : 1)));
    const label = new Int32Array(n * this.maxFloors);
    let best = 0;
    let bestCount = 0;
    let next = 0;
    for (let start = 0; start < n; start++) {
      if (label[start] || !Number.isFinite(this.moveCost[start])) continue;
      next++;
      let count = 0;
      const stack = [start];
      label[start] = next;
      const visit = (j: number) => { if (!label[j]) { label[j] = next; stack.push(j); } };
      while (stack.length) {
        const at = stack.pop()!;
        count++;
        const f = (at / n) | 0;
        const i = at % n;
        const cx = i % this.size;
        const cy = (i / this.size) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (this.passable(cx + dx, cy + dy, f)) visit(f * n + this.idx(cx + dx, cy + dy));
        }
        if (this.kindOf(i) === 'stairs') {
          for (const g of [f - 1, f + 1]) {
            if (g >= 0 && g < this.maxFloors && this.passable(cx, cy, g)) visit(g * n + i);
          }
        }
      }
      if (count > bestCount) { bestCount = count; best = next; }
    }
    this.reachable = new Uint8Array(n * this.maxFloors);
    for (let i = 0; i < label.length; i++) this.reachable[i] = best && label[i] === best ? 1 : 0;
  }

  /** Can a man get here from the main part of the map? */
  canReach(cx: number, cy: number, f = 0): boolean {
    return this.inBounds(cx, cy) && f < this.maxFloors && this.reachable[f * this.size * this.size + this.idx(cx, cy)] === 1;
  }

  /**
   * How well protected a man at `pos` is against fire arriving from `from`.
   *
   * Cover is directional: it is the hard material between the two of you. We look
   * at the cell immediately toward the shooter, and a little further, so that a
   * man hugging a wall is protected from the far side but exposed to anyone who
   * has flanked around it.
   */
  coverAgainst(pos: Vec, from: Vec, stance: string = 'crouch'): number {
    const dx = from.x - pos.x;
    const dy = from.y - pos.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;

    const down = 1 - (1 - FROM_ABOVE) * this.plunge(pos, from);
    let best = this.crest(pos, from) * (LOW_COVER_BY_STANCE[stance] ?? 0.9);
    const lean = this.atWindow(pos, ux, uy);
    // Sample just in front of the man. Beyond ~2.5 m the material is no longer
    // cover he is using, it is scenery on the way.
    for (const dist of [0.9, 1.8, 2.6]) {
      const { cx, cy } = this.toCell({ x: pos.x + ux * dist, y: pos.y + uy * dist });
      if (!this.inBounds(cx, cy)) continue;
      const i = this.idx(cx, cy);
      // Leaves hide a man and stop nothing. They are counted along the bullet's way instead.
      if (!this.counts(i, pos) || this.barrier[i] === GREEN) continue;
      const sill = lean && this.kindOf(i) === 'shell';
      let c = sill ? TERRAIN.window.cover : this.cover[i] * (1 - WRECKED * this.wearAt(i));
      const low = sill || this.height[i] === 1;
      if (low) c *= down;

      // Low cover only hides as much of you as your posture puts behind it.
      // Standing behind a car protects your legs and nothing that matters.
      if (low) c *= this.hides(i, stance);

      // Material further away shields a little less of the body's profile.
      best = Math.max(best, c * (dist < 1.2 ? 1 : dist < 2.2 ? 0.9 : 0.72));
    }

    // Terrain the man is standing in gives a smaller, omnidirectional benefit.
    const here = this.toCell(pos);
    if (this.inBounds(here.cx, here.cy)) {
      const i = this.idx(here.cx, here.cy);
      let c = pos.f || this.barrier[i] === GREEN ? 0 : this.cover[i] * 0.55;
      if (this.height[i] === 1) c *= this.hides(i, stance);
      best = Math.max(best, c);
    }
    return Math.min(0.95, best);
  }

  /** How much of a man the low thing in this cell hides, by how he holds himself. */
  private hides(i: number, stance: string): number {
    return (this.kinds[i] === LOG ? BEHIND_LOG : LOW_COVER_BY_STANCE)[stance] ?? 0.9;
  }

  /** What is in front of him is low enough to shoot over flat on his stomach: a fallen tree. */
  lowEnough(pos: Vec, from: Vec): boolean {
    const len = Math.hypot(from.x - pos.x, from.y - pos.y) || 1;
    let log = false;
    for (const d of [0.9, 1.8]) {
      const { cx, cy } = this.toCell({ x: pos.x + ((from.x - pos.x) / len) * d, y: pos.y + ((from.y - pos.y) / len) * d });
      if (!this.inBounds(cx, cy)) continue;
      const i = this.idx(cx, cy);
      if (this.kinds[i] === LOG) log = true;
      else if (this.height[i]) return false;
    }
    return log;
  }

  /** Does this cell protect a man on his floor? Upstairs, only his own building does. */
  private counts(i: number, pos: Vec): boolean {
    if (!pos.f) return true;
    const { cx, cy } = this.toCell(pos);
    return this.inside[i] !== 0 && this.inside[i] === this.inside[this.idx(cx, cy)];
  }

  /** The tallest thing immediately in front of this man, looking that way. */
  coverHeightToward(pos: Vec, from: Vec): CoverHeight {
    const dx = from.x - pos.x;
    const dy = from.y - pos.y;
    const len = Math.hypot(dx, dy) || 1;
    let tallest: CoverHeight = this.crest(pos, from) > 0 ? 1 : 0;
    const lean = this.atWindow(pos, dx / len, dy / len);
    for (const dist of [0.9, 1.8]) {
      const { cx, cy } = this.toCell({ x: pos.x + (dx / len) * dist, y: pos.y + (dy / len) * dist });
      if (!this.inBounds(cx, cy) || !this.counts(this.idx(cx, cy), pos)) continue;
      const h = lean && this.kindOf(this.idx(cx, cy)) === 'shell' ? 1 : (this.height[this.idx(cx, cy)] as CoverHeight);
      if (h > tallest) tallest = h;
    }
    return tallest;
  }

  heightAt(p: Vec): CoverHeight {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return 0;
    return this.height[this.idx(cx, cy)] as CoverHeight;
  }

  /**
   * How much waist-high material sits between this man and that one.
   *
   * Separate from `coverAgainst` because low cover does something cover does not:
   * a man lying down behind a car is not merely protected, he is INVISIBLE, while
   * the same car does nothing for him standing up. Perception needs to know about
   * that specifically, and it is the whole reason 'get down' is an order worth
   * having.
   */
  lowCoverAgainst(pos: Vec, from: Vec): number {
    const dx = from.x - pos.x;
    const dy = from.y - pos.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;

    let best = this.crest(pos, from);
    const lean = this.atWindow(pos, ux, uy);
    for (const dist of [0.9, 1.8, 2.6]) {
      const { cx, cy } = this.toCell({ x: pos.x + ux * dist, y: pos.y + uy * dist });
      if (!this.inBounds(cx, cy)) continue;
      const i = this.idx(cx, cy);
      const sill = lean && this.kindOf(i) === 'shell';
      if ((!sill && this.height[i] !== 1) || !this.counts(i, pos)) continue;
      best = Math.max(best, sill ? TERRAIN.window.cover : this.cover[i]);
    }
    // Lying behind a car does not hide you from somebody looking down at you.
    return best * (1 - 0.6 * this.plunge(pos, from));
  }

  /** Hedge, bushes or trees thick enough to lie behind. */
  leavesAt(p: Vec): boolean {
    const { cx, cy } = this.toCell(p);
    if (!this.inBounds(cx, cy)) return false;
    const i = this.idx(cx, cy);
    return this.barrier[i] === GREEN && this.concealment[i] >= 0.3;
  }

  concealmentAt(pos: Vec): number {
    const { cx, cy } = this.toCell(pos);
    const baked = this.inBounds(cx, cy) ? this.concealment[this.idx(cx, cy)] : 0;
    if (!this.smoke.length) return baked;
    // Standing inside your own smoke hides you very well indeed.
    return Math.min(0.95, baked + this.smokeAt(pos.x, pos.y) * 0.85);
  }

  /**
   * Smoke density at a point, 0..1. Flat through the core and falling off at the
   * edge, so the middle of a puff is genuinely opaque and the fringe is only a
   * degradation.
   */
  smokeAt(x: number, y: number): number {
    if (!this.smoke.length) return 0;
    let total = 0;
    for (const s of this.smoke) {
      const d = Math.hypot(s.pos.x - x, s.pos.y - y);
      if (d >= s.radius) continue;
      total += s.density * (1 - Math.pow(d / s.radius, 3));
    }
    return Math.min(1, total);
  }

  /**
   * Sight blocked per cell of travel at a point: baked terrain plus any smoke.
   * This is what line of sight marches through, so smoke screens fire and vision
   * through exactly the same code path as a hedgerow.
   */
  occlusionAtPoint(x: number, y: number): number {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const baked = this.inBounds(cx, cy) ? this.occlusion[this.idx(cx, cy)] : 0;
    if (!this.smoke.length) return baked;
    return baked + this.smokeAt(x, y) * SMOKE_OCCLUSION;
  }

  /**
   * The largest cluster of solid structure in the AO, if there is one worth
   * assaulting. Missions are built around whatever the real place offers, so the
   * objective goes here rather than at a fixed point in the middle.
   */
  findStructure(minAreaSqM = 60): { centre: Vec; areaSqM: number } | null {
    const n = this.size;
    const seen = new Uint8Array(n * n);
    const cellArea = this.cellSize * this.cellSize;
    let best: { centre: Vec; areaSqM: number } | null = null;
    const stack: number[] = [];

    for (let start = 0; start < n * n; start++) {
      if (seen[start]) continue;
      const kind = KIND_ORDER[this.kinds[start]];
      if (!STRUCTURAL.has(kind)) continue;

      // Flood fill the cluster, allowing a small gap so a walled yard and the
      // house inside it count as one objective rather than two.
      let count = 0;
      let sx = 0;
      let sy = 0;
      stack.length = 0;
      stack.push(start);
      seen[start] = 1;

      while (stack.length) {
        const i = stack.pop()!;
        const cx = i % n;
        const cy = (i / n) | 0;
        count++;
        sx += cx;
        sy += cy;

        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!this.inBounds(nx, ny)) continue;
            const ni = this.idx(nx, ny);
            if (seen[ni]) continue;
            const k = KIND_ORDER[this.kinds[ni]];
            if (!STRUCTURAL.has(k)) continue;
            seen[ni] = 1;
            stack.push(ni);
          }
        }
      }

      const areaSqM = count * cellArea;
      if (areaSqM >= minAreaSqM && (!best || areaSqM > best.areaSqM)) {
        best = { centre: this.toMetres(Math.round(sx / count), Math.round(sy / count)), areaSqM };
      }
    }
    return best;
  }

  /** Total ground offering any protection or concealment, in square metres. */
  coverArea(): number {
    let cells = 0;
    for (let i = 0; i < this.kinds.length; i++) {
      const kind = KIND_ORDER[this.kinds[i]];
      if (kind === 'building' || kind === 'wall' || kind === 'woods' || kind === 'hedge' || kind === 'scrub') cells++;
    }
    return cells * this.cellSize * this.cellSize;
  }

  /**
   * True when the real place offers nothing to fight over or fight from, and the
   * mission needs synthetic terrain laid over it. Open desert and mid-ocean hit
   * this; ordinary farmland with a single barn does not.
   */
  isBarren(): boolean {
    return this.findStructure(60) === null || this.coverArea() < 900;
  }
}

export { KIND_ORDER };
