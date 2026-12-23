/**
 * Battlegrounds: plain made-up ground for trying the fighting out.
 *
 * No photo and no real place. Each one is built around a few mechanics, so that
 * something wrong with a corner, a hill or a grenade shows up here before anybody
 * spends an evening drawing a map. They pay nothing and count for nothing.
 */

import { Rng } from '../engine/rng';
import type { DrawnBase, DrawnGuard, Grade, Reaction } from '../engine/types';
import type { Light } from '../engine/world';
import type { MapObject, MarkedMap, ObjectType } from './maps';
import type { TerrainFeature } from './osm';
import type { Mission } from './places';

type Pt = { x: number; y: number };
export interface Yard {
  mission: Mission;
  /** What to try here. */
  tries: string;
  /** Metres of ground at a place. Left out, it is flat. */
  height?: (x: number, y: number) => number;
  /** Watch the team arrive first, like on a real mission. */
  fly?: boolean;
  build(): MarkedMap;
}

class Plot {
  objects: MapObject[] = [];
  ground: TerrainFeature[] = [];
  guards: DrawnGuard[] = [];
  bases: DrawnBase[] = [];
  readonly rng: Rng;
  constructor(readonly key: string, readonly span: number, seed: number) { this.rng = new Rng(seed); }

  line(type: ObjectType, ...pts: Array<[number, number]>): this { this.objects.push({ type, points: pts.map(([x, y]) => ({ x, y })) }); return this; }
  at(type: 'tree' | 'crate' | 'rock', ...pts: Array<[number, number]>): this { for (const [x, y] of pts) this.objects.push({ type, points: [{ x, y }] }); return this; }
  /** Cars side by side, nose to `turn`. */
  cars(x: number, y: number, n: number, dx: number, dy: number, turn = Math.PI / 2): this {
    for (let i = 0; i < n; i++) {
      const [cx, cy] = [x + dx * i, y + dy * i];
      this.line('car', [cx - Math.cos(turn) * 2.2, cy - Math.sin(turn) * 2.2], [cx + Math.cos(turn) * 2.2, cy + Math.sin(turn) * 2.2]);
    }
    return this;
  }
  /** A round-ish patch, for bushes and big rocks. */
  blob(type: 'woods' | 'boulder', x: number, y: number, r: number, squash = 1): this {
    const n = type === 'boulder' ? 8 : 14;
    const points = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      const k = r * this.rng.range(0.78, 1.12);
      return { x: +(x + Math.cos(a) * k).toFixed(2), y: +(y + Math.sin(a) * k * squash).toFixed(2) };
    });
    this.objects.push({ type, points });
    return this;
  }
  /** A fallen tree, lying at an angle. */
  log(x: number, y: number, long: number, turn: number): this {
    return this.line('log', [x - (Math.cos(turn) * long) / 2, y - (Math.sin(turn) * long) / 2], [x + (Math.cos(turn) * long) / 2, y + (Math.sin(turn) * long) / 2]);
  }
  house(x: number, y: number, w: number, h: number, o: { floors?: number; doors?: Pt[]; windows?: Pt[]; stairs?: Pt[]; objective?: boolean } = {}): this {
    this.objects.push({ type: 'building', points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], floors: 2, ...o });
    return this;
  }
  /** Two floors, a room either side of a hall, and stairs in the corner. */
  home(x: number, y: number, w: number, h: number, door: 'n' | 's' | 'e' | 'w' = 's', objective = false): this {
    const mid = { n: { x: x + w / 2, y }, s: { x: x + w / 2, y: y + h }, w: { x, y: y + h / 2 }, e: { x: x + w, y: y + h / 2 } };
    const back = { n: 's', s: 'n', e: 'w', w: 'e' }[door] as 'n' | 's' | 'e' | 'w';
    const windows: Pt[] = [];
    for (const k of [0.22, 0.78]) windows.push({ x: x + w * k, y }, { x: x + w * k, y: y + h }, { x, y: y + h * k }, { x: x + w, y: y + h * k });
    this.house(x, y, w, h, { doors: [mid[door], ...(w > 10 ? [mid[back]] : [])], windows, stairs: [{ x: x + w - 2.6, y: y + 2.6 }], objective });
    // One inner wall, with a gap to go through.
    if (w > 10) this.line('wall', [x + w * 0.38, y + 1], [x + w * 0.38, y + h * 0.42]).line('wall', [x + w * 0.38, y + h * 0.72], [x + w * 0.38, y + h - 1]);
    return this;
  }
  road(width: number, ...pts: Array<[number, number]>): this { this.ground.push({ kind: 'road', points: pts.map(([x, y]) => ({ x, y })), closed: false, width }); return this; }
  field(...pts: Array<[number, number]>): this { this.ground.push({ kind: 'field', points: pts.map(([x, y]) => ({ x, y })), closed: true, width: 0 }); return this; }
  guard(x: number, y: number, o: Partial<DrawnGuard> & { f?: number } = {}): this {
    const { f, ...rest } = o;
    this.guards.push({ at: { x, y, ...(f ? { f } : {}) }, weapon: 'ak_worn', does: 'hold' as Reaction, ...rest });
    return this;
  }
  base(x: number, y: number, men: number, route: Array<[number, number]>, o: Partial<DrawnBase> = {}): this {
    this.bases.push({ at: { x, y }, men, route: route.map(([a, b]) => ({ x: a, y: b })), when: 'alarm', delay: 10, ...o });
    return this;
  }
  done(start: Pt, objective?: Pt, light: Light = 'day'): MarkedMap {
    return { version: 1, key: this.key, span: this.span, objects: this.objects, ground: this.ground, setup: { light, start, objective, enemy: { guards: this.guards, bases: this.bases } } };
  }
}

const place = (n: number, key: string, name: string, span: number, why: string): Mission =>
  ({ key: `yard-${key}`, name, where: '', lat: 0, lon: n * 0.01, zoom: 20, why, span, plain: true });
const hill = (x: number, y: number, cx: number, cy: number, high: number, wide: number) => high * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * wide * wide));
const DOWN = Math.PI / 2;
/** Where the river's edge runs. */
const bank = (x: number): number => 112 + Math.sin(x / 21) * 5 + Math.sin(x / 9) * 1.6;

export const YARDS: Yard[] = [
  {
    mission: place(1, 'cover', 'Cover Range', 110, 'One of every kind of cover, in lanes'),
    tries: 'Every kind of cover side by side: cars, low walls, rocks, crates, fallen trees and bushes',
    build() {
      const p = new Plot('yard-cover', 110, 11);
      // A lane for each kind of cover, the same distances in every one.
      for (const [i, y] of [82, 66, 50].entries()) {
        const s = i * 2;
        p.cars(14 + s, y, 2, 6, 0, 0);
        p.line('lowwall', [29 + s, y], [37 + s, y]);
        p.at('rock', [46 + s, y], [49 + s, y + 1.5]);
        p.log(63 + s, y, 8, 0.15);
        p.at('crate', [76 + s, y], [78 + s, y], [80 + s, y + 0.6]);
        p.blob('woods', 94, y, 4, 0.6);
      }
      p.cars(20, 30, 1, 0, 0, 0).line('lowwall', [32, 30], [40, 30]).at('rock', [50, 30], [52.4, 30.4]).log(66, 30, 8, -0.1).blob('boulder', 82, 30, 3);
      p.guard(20, 27.6, { look: DOWN }).guard(36, 28.2, { look: DOWN }).guard(51, 27.6, { look: DOWN, weapon: 'lmg' }).guard(66, 28, { look: DOWN }).guard(86.5, 28.5, { look: DOWN });
      // Somewhere to begin that nobody can see.
      p.line('wall', [6, 96], [26, 96]).line('wall', [32, 96], [52, 96]).line('wall', [58, 96], [78, 96]).line('wall', [84, 96], [104, 96]);
      return p.done({ x: 42, y: 104 }, { x: 55, y: 18 });
    },
  },
  {
    mission: place(2, 'corners', 'Corners', 90, 'Alleys and high walls'),
    tries: 'Holding an alley from the corner, and throwing a grenade round one',
    build() {
      const p = new Plot('yard-corners', 90, 12);
      p.road(5, [0, 72], [90, 72]).road(4, [30, 0], [30, 90]).road(4, [60, 0], [60, 90]).road(4, [0, 42], [90, 42]);
      for (const [x, y, w, h] of [[4, 47, 23, 20], [34, 47, 23, 20], [64, 47, 22, 20], [4, 20, 23, 18], [64, 20, 22, 18], [4, 2, 23, 13], [64, 2, 22, 13]]) p.house(x, y, w, h);
      p.home(36, 18, 19, 15, 's', true);
      p.line('wall', [34, 37], [42, 37]).line('wall', [49, 37], [57, 37]);
      p.at('crate', [32, 52], [58, 60], [33, 30]).cars(62, 45, 1, 0, 0);
      p.guard(45.5, 41, { look: DOWN, does: 'back', back: { x: 45, y: 26 } }).guard(30, 32, { look: DOWN }).guard(60, 25, { look: DOWN, patrol: [{ x: 60, y: 60 }, { x: 45, y: 43 }] })
        .guard(40, 22, { look: DOWN, weapon: 'lmg' }).guard(40, 30.6, { f: 1, look: DOWN });
      return p.done({ x: 45, y: 86 });
    },
  },
  {
    mission: place(3, 'houses', 'House to House', 100, 'Three buildings to clear'),
    tries: 'Doors, windows, stairs, and clearing rooms with frags and flashes',
    build() {
      const p = new Plot('yard-houses', 100, 13);
      p.road(6, [50, 100], [50, 40]).road(6, [0, 40], [100, 40]);
      p.home(12, 48, 18, 14, 'e').home(68, 50, 18, 14, 'w').home(38, 12, 24, 18, 's', true);
      p.line('lowwall', [34, 34], [46, 34]).line('lowwall', [54, 34], [66, 34]);
      p.cars(47, 62, 1, 0, 0).cars(54, 52, 1, 0, 0).cars(24, 40, 1, 0, 0, 0).cars(78, 41, 1, 0, 0, 0);
      p.line('hedge', [8, 70], [34, 70]).line('hedge', [66, 72], [92, 72]).at('tree', [36, 78], [64, 80], [12, 24], [86, 22]);
      p.guard(44, 27.6, { f: 1, look: DOWN, weapon: 'lmg' }).guard(56, 26, { look: DOWN }).guard(58, 16, { look: Math.PI }).guard(28, 59, { f: 1, look: 0 }).guard(72, 53, { look: Math.PI })
        .guard(50, 36, { look: DOWN, patrol: [{ x: 30, y: 37 }, { x: 70, y: 37 }] });
      p.line('wall', [4, 82], [31, 82]).line('wall', [36, 82], [45, 82]);
      return p.done({ x: 13, y: 92 });
    },
  },
  {
    mission: place(4, 'hill', 'The Hill', 130, 'High ground, rocks and slopes'),
    tries: 'Height: shooting down over cover, crests that hide you, and slow steep ground',
    height: (x, y) => hill(x, y, 66, 38, 15, 17) + hill(x, y, 24, 74, 7, 11) + hill(x, y, 108, 82, 5, 12) + hill(x, y, 36, 111, 7, 7) + Math.sin(x / 9) * 0.35 + Math.cos(y / 8) * 0.35,
    build() {
      const p = new Plot('yard-hill', 130, 14);
      p.at('rock', [58, 47], [62, 49], [70, 48], [75, 45], [52, 60], [66, 63], [80, 60], [44, 74], [70, 80], [90, 74], [24, 68], [28, 70], [104, 76], [36, 96], [84, 98]);
      p.blob('boulder', 50, 42, 3.4).blob('boulder', 84, 42, 3).blob('boulder', 60, 72, 3.2).blob('boulder', 92, 62, 2.8).blob('boulder', 34, 58, 3);
      p.log(74, 70, 9, 0.5).log(46, 86, 8, -0.4).log(100, 92, 9, 0.2).log(64, 50.5, 5, 0.05);
      p.blob('woods', 16, 44, 8).blob('woods', 112, 50, 9).blob('woods', 50, 104, 7, 0.6).at('tree', [40, 66], [86, 84], [98, 40], [30, 30], [72, 100], [18, 94]);
      p.guard(62, 45.6, { look: DOWN }).guard(70, 45, { look: DOWN, weapon: 'lmg' }).guard(66, 34, { look: DOWN }).guard(84, 38, { look: 0.8, patrol: [{ x: 96, y: 58 }, { x: 80, y: 56 }] }).guard(47, 38.5, { look: 2.4, does: 'flank' });
      p.blob('woods', 30, 108, 10, 0.7).blob('woods', 62, 112, 8, 0.6).blob('boulder', 44, 112, 3.6).blob('boulder', 14, 106, 3);
      return p.done({ x: 32, y: 123 }, { x: 66, y: 38 });
    },
  },
  {
    mission: place(5, 'forest', 'Fallen Forest', 130, 'Trees, fallen trunks and a gully'),
    tries: 'Lying behind fallen trees, moving through leaves, and using a gully',
    height: (x, y) => 4 + Math.sin(x / 17) * 1.2 + Math.cos(y / 21) * 1.1 - 3.4 * Math.exp(-((y - 66 - Math.sin(x / 14) * 7) ** 2) / 26),
    build() {
      const p = new Plot('yard-forest', 130, 15);
      const { rng } = p;
      p.ground.push({ kind: 'track', points: [{ x: 20, y: 130 }, { x: 34, y: 96 }, { x: 60, y: 76 }, { x: 66, y: 50 }, { x: 72, y: 22 }], closed: false, width: 2.4 });
      for (const [x, y, r] of [[18, 40, 11], [40, 22, 9], [100, 34, 12], [96, 84, 12], [58, 98, 9], [20, 82, 9], [110, 112, 9], [44, 58, 6], [84, 60, 6], [36, 112, 8], [14, 104, 7], [66, 62, 5], [54, 70, 5], [78, 74, 7], [88, 24, 5]]) p.blob('woods', x, y, r);
      const goal = { x: 72, y: 24 };
      const trail = [[34, 96], [60, 76], [66, 50]];
      for (let i = 0; i < 74; i++) {
        const [x, y] = [rng.range(5, 125), rng.range(5, 118)];
        if (Math.hypot(x - goal.x, y - goal.y) > 7 && trail.every(([a, b]) => Math.hypot(a - x, b - y) > 5)) p.at('tree', [+x.toFixed(1), +y.toFixed(1)]);
      }
      for (const [x, y, l, t] of [[66, 35, 9, 0.1], [80, 36, 8, -0.3], [56, 46, 10, 0.5], [74, 56, 9, 0.2], [44, 72, 9, -0.2], [66, 84, 10, 0.4], [30, 60, 8, 0.9], [92, 70, 9, -0.5], [48, 90, 8, 0.1], [78, 100, 10, 0.3], [26, 106, 8, -0.2]]) p.log(x, y, l, t);
      p.at('rock', [72, 34], [60, 60], [36, 84], [88, 48], [52, 32], [70, 70]).blob('boulder', 60, 24, 2.8).blob('boulder', 86, 90, 2.8);
      p.guard(66, 33, { look: DOWN }).guard(80, 33.6, { look: DOWN, weapon: 'lmg' }).guard(56, 43.4, { look: 2, does: 'back', back: { x: 72, y: 31 } }).guard(74, 24, { look: DOWN, patrol: [{ x: 96, y: 48 }, { x: 74, y: 46 }] });
      return p.done({ x: 24, y: 122 }, goal);
    },
  },
  {
    mission: place(6, 'carpark', 'Car Park', 110, 'Rows of cars and fences'),
    tries: 'Moving from car to car, walking cover fire, and climbing fences and cars',
    build() {
      const p = new Plot('yard-carpark', 110, 16);
      p.ground.push({ kind: 'hardstand', points: [{ x: 8, y: 26 }, { x: 102, y: 26 }, { x: 102, y: 90 }, { x: 8, y: 90 }], closed: true, width: 0 });
      for (const y of [40, 54, 68, 82]) {
        p.cars(14 + (y % 4), y, 7, 3.4, 0).cars(46, y, 5, 3.6, 0).cars(74, y, 7, 3.4, 0);
      }
      p.line('fence', [4, 94], [48, 94]).line('fence', [58, 94], [106, 94]).line('fence', [4, 94], [4, 24]).line('fence', [106, 94], [106, 24]);
      p.home(42, 6, 24, 14, 's', true).line('lowwall', [30, 26], [48, 26]).line('lowwall', [60, 26], [78, 26]).cars(20, 16, 2, 5, 0).cars(86, 16, 2, 5, 0);
      p.guard(40, 24, { look: DOWN }).guard(70, 24, { look: DOWN, weapon: 'lmg' }).guard(47, 17.6, { f: 1, look: DOWN }).guard(54, 47, { look: DOWN, patrol: [{ x: 20, y: 47 }, { x: 88, y: 47 }] }).guard(30, 61, { look: DOWN, does: 'back', back: { x: 34, y: 24 } });
      p.line('wall', [34, 98], [50, 98]).line('wall', [55, 98], [72, 98]);
      return p.done({ x: 42, y: 104 });
    },
  },
  {
    mission: place(8, 'river', 'River Landing', 150, 'In by boat, then up a bank to a house'),
    tries: 'Coming in by boat, getting off an open bank, and fighting uphill',
    fly: true,
    height: (x, y) => 3.2 / (1 + Math.exp((y - bank(x)) / 4)) + hill(x, y, 84, 34, 8, 20) + hill(x, y, 26, 52, 4, 14),
    build() {
      const p = new Plot('yard-river', 150, 18);
      const edge: Pt[] = [];
      for (let x = -4; x <= 154; x += 6) edge.push({ x, y: bank(x) + 6 });
      p.ground.push({ kind: 'water', points: [...edge, { x: 154, y: 154 }, { x: -4, y: 154 }], closed: true, width: 0 });
      p.ground.push({ kind: 'track', points: [{ x: 60, y: 116 }, { x: 68, y: 92 }, { x: 92, y: 70 }, { x: 86, y: 46 }], closed: false, width: 2.6 });
      p.home(76, 24, 18, 13, 's', true).house(108, 44, 12, 9);
      p.line('lowwall', [68, 46], [80, 46]).line('lowwall', [90, 46], [102, 46]).cars(104, 62, 2, 5, 0, 0.4);
      p.at('rock', [46, 98], [52, 96], [64, 100], [82, 94], [88, 92], [40, 80], [72, 78], [98, 80], [110, 88], [58, 70], [34, 64]);
      p.blob('boulder', 74, 88, 3).blob('boulder', 48, 82, 2.8).blob('boulder', 104, 72, 2.8);
      p.log(60, 88, 9, 0.2).log(86, 78, 8, -0.3).log(38, 70, 9, 0.9).log(70, 62, 8, 0.1);
      p.blob('woods', 24, 74, 10).blob('woods', 126, 76, 11).blob('woods', 44, 40, 9).blob('woods', 120, 20, 10);
      p.at('tree', [54, 90], [92, 100], [66, 72], [32, 90], [116, 98], [58, 50], [104, 30], [64, 30]).at('crate', [96, 50], [74, 42]);
      p.guard(74, 44, { look: DOWN, grade: 'bad' }).guard(94, 44, { look: DOWN, weapon: 'lmg', grade: 'bad' }).guard(80, 33.6, { f: 1, look: DOWN, grade: 'bad' }).guard(66, 76, { look: DOWN, grade: 'bad', patrol: [{ x: 96, y: 86 }, { x: 60, y: 90 }] }).guard(112, 56, { look: 2.2, grade: 'bad', does: 'back', back: { x: 98, y: 41 } });
      return p.done({ x: 60, y: 108 }, undefined, 'dusk');
    },
  },
  {
    mission: place(7, 'compound', 'The Compound', 300, 'A big walled compound with many guards'),
    fly: true,
    tries: 'Everything at once, at night on a big map: 17 guards, nearly all of them bad, and more on the way',
    height: (x, y) => hill(x, y, 48, 246, 13, 22) + hill(x, y, 262, 250, 8, 20) + hill(x, y, 20, 90, 7, 18),
    build() {
      const p = new Plot('yard-compound', 300, 17);
      const { rng } = p;
      const bad: Grade = 'bad';
      p.road(7, [150, 300], [150, 40]).road(6, [70, 130], [230, 130]).road(5, [230, 130], [300, 130]);
      // The wall, with a gate south and east and a hole in the north-west.
      p.line('wall', [66, 206], [144, 206]).line('wall', [156, 206], [236, 206]).line('wall', [236, 206], [236, 137]).line('wall', [236, 123], [236, 44])
        .line('wall', [236, 44], [88, 44]).line('wall', [66, 66], [66, 206]);
      p.home(136, 60, 28, 20, 's', true).home(84, 70, 20, 15, 'e').home(196, 66, 20, 15, 'w').home(84, 104, 20, 14, 's').home(198, 148, 20, 14, 'w');
      p.house(80, 152, 34, 14).house(176, 100, 14, 18).house(84, 182, 24, 14).house(200, 180, 24, 14);
      p.line('lowwall', [126, 92], [144, 92]).line('lowwall', [156, 92], [176, 92]).line('lowwall', [138, 200], [138, 192]).line('lowwall', [162, 200], [162, 192]);
      p.cars(122, 140, 5, 4, 0).cars(162, 142, 5, 4, 0).cars(143, 172, 1, 0, 0).cars(158, 160, 1, 0, 0).cars(118, 104, 3, 5, 0, 0).cars(176, 176, 3, 0, 5, 0);
      p.at('crate', [116, 120], [118, 121], [184, 124], [186, 126], [130, 186], [168, 184], [110, 90], [190, 90], [74, 128], [226, 118]);
      p.line('fence', [120, 206], [120, 170]).line('fence', [184, 206], [184, 186]).line('hedge', [66, 212], [120, 212]);
      // Outside: hills, rocks, trees and trunks to come in by.
      p.at('rock', [44, 236], [52, 234], [58, 244], [40, 252], [98, 232], [118, 244], [176, 236], [196, 226], [250, 236], [262, 238], [140, 226], [24, 84], [30, 96], [48, 120], [44, 160]);
      p.blob('boulder', 78, 236, 3.6).blob('boulder', 218, 240, 3.4).blob('boulder', 36, 130, 3.4).blob('boulder', 128, 262, 3);
      for (const [x, y, l, t] of [[92, 250, 10, 0.3], [160, 246, 9, -0.2], [204, 254, 10, 0.4], [50, 186, 9, 1.2], [40, 210, 10, 0.2], [112, 226, 8, 0.1], [182, 222, 9, -0.1]]) p.log(x, y, l, t);
      for (const [x, y, r] of [[30, 190, 14], [24, 60, 14], [58, 270, 13], [110, 280, 12], [210, 276, 14], [268, 200, 12], [264, 90, 13], [150, 22, 12]]) p.blob('woods', x, y, r);
      for (let i = 0; i < 60; i++) {
        const [x, y] = [rng.range(6, 294), rng.range(6, 292)];
        if ((x < 60 || x > 242 || y > 214 || y < 38) && Math.abs(x - 150) > 7) p.at('tree', [+x.toFixed(1), +y.toFixed(1)]);
      }
      const B = { grade: bad } as const;
      p.guard(141, 203, { ...B, look: DOWN }).guard(159, 203, { ...B, look: DOWN }).guard(138, 190, { look: DOWN, weapon: 'lmg', grade: 'medium' })
        .guard(100, 200, { ...B, patrol: [{ x: 72, y: 200 }, { x: 72, y: 172 }] }).guard(196, 200, { ...B, patrol: [{ x: 230, y: 200 }, { x: 230, y: 170 }] })
        .guard(232, 140, { ...B, look: 0 }).guard(232, 119, { ...B, look: 0 }).guard(130, 146, { ...B, look: DOWN })
        .guard(120, 128, { ...B, patrol: [{ x: 180, y: 128 }, { x: 150, y: 112 }] }).guard(76, 92, { ...B, patrol: [{ x: 76, y: 140 }] }).guard(101, 82, { ...B, f: 1, look: 0.6 })
        .guard(199, 70, { ...B, f: 1, look: 2.6 }).guard(202, 152, { ...B, look: Math.PI }).guard(130, 89.6, { ...B, look: DOWN })
        .guard(142, 77.6, { f: 1, look: DOWN, weapon: 'lmg', grade: bad }).guard(158, 76, { ...B, look: DOWN }).guard(146, 66, { look: DOWN, grade: 'medium' });
      p.base(284, 130, 3, [[240, 130], [190, 130], [152, 100]], { grade: 'bad', delay: 25, gun: true });
      return p.done({ x: 106, y: 290 }, undefined, 'night');
    },
  },
];

const BY = new Map(YARDS.map((y) => [y.mission.key, y]));
export const yardOf = (key: string): Yard | undefined => BY.get(key);

/** One height for every square metre, from the lowest point up. */
export function yardHeights(y: Yard): Float32Array | null {
  if (!y.height) return null;
  const n = y.mission.span!;
  const out = new Float32Array(n * n);
  let low = Infinity;
  for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) low = Math.min(low, (out[cy * n + cx] = y.height(cx + 0.5, cy + 0.5)));
  for (let i = 0; i < out.length; i++) out[i] -= low;
  return out;
}
