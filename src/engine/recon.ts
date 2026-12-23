/**
 * Flying a drone over the place before anybody goes in.
 *
 * It finds nobody by itself. A man is found when the camera has had him in sight
 * long enough, and how long that takes depends on how high it is and what he is
 * standing under. Low is quick and shows what he carries. Low is also loud.
 * Roofs hide everybody except a man at a window, seen from the side.
 */

import { STOREY, type TerrainGrid } from './grid';
import type { Unit, Vec } from './types';
import type { World } from './world';

export interface DroneFit { cells: boolean; rotors: boolean; thermal: boolean }
export interface Stick { x: number; y: number; up: number }

export const LOWEST = 14;
export const HIGHEST = 100;
/** Metres a second. */
const SPEED = 15;
const LIFT = 22;
/** Under this he is close enough to make out a weapon. */
const CLOSE = 48;
/** Nobody hears it from further than this, in a straight line. */
const EARSHOT = 58;

export interface Sight {
  id: string;
  pos: Vec;
  /** Up to 1 is finding him, up to 2 is seeing what he has. */
  look: number;
  /** In the picture right now. */
  now: boolean;
}

export type ReconNews = { kind: 'found' | 'known'; id: string } | { kind: 'wary' | 'heard' | 'flat' };

/** Metres of ground on each side of the middle of the picture. */
export const reach = (high: number): number => 9 + high * 0.42;

export class Recon {
  pos: Vec;
  high = 60;
  v = { x: 0, y: 0, up: 0 };
  readonly full: number;
  left: number;
  /** 0 nobody has noticed, 1 they know. */
  noise = 0;
  heard = false;
  t = 0;
  readonly sights = new Map<string, Sight>();
  private warned = false;

  constructor(readonly world: World, readonly fit: DroneFit, start: Vec) {
    this.pos = { x: start.x, y: start.y };
    this.full = this.left = fit.cells ? 90 : 50;
  }

  /** Where a man is by now. Guards on a round keep walking it while the drone is up. */
  where(u: Unit): Vec {
    const loop = u.ai?.route;
    if (!loop || loop.length < 2 || u.ai?.drawn?.base) return u.pos;
    const legs = loop.map((p, i) => { const q = loop[(i + 1) % loop.length]; return Math.hypot(q.x - p.x, q.y - p.y); });
    const all = legs.reduce((a, b) => a + b, 0);
    if (all < 1) return u.pos;
    let d = (this.t * 1.1 + legs.slice(0, u.ai!.routeIndex).reduce((a, b) => a + b, 0)) % all;
    let i = 0;
    while (d > legs[i]) d -= legs[i++];
    const [p, q] = [loop[i], loop[(i + 1) % loop.length]];
    const k = legs[i] ? d / legs[i] : 0;
    return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, ...(p.f ? { f: p.f } : {}) };
  }

  /** How plainly the camera has this spot: 0 not at all, 1 in the open. */
  clear(p: Vec): number {
    const { grid } = this.world;
    const off = Math.hypot(p.x - this.pos.x, p.y - this.pos.y);
    const far = reach(this.high);
    if (off > far) return 0;
    const eye = grid.groundAt(this.pos) + this.high;
    const his = grid.groundAt(p) + (p.f ?? 0) * STOREY + 1.2;
    const c = grid.toCell(p);
    if (!grid.inBounds(c.cx, c.cy)) return 0;
    const at = grid.idx(c.cx, c.cy);
    let plain = off < far * 0.55 ? 1 : 0.55;
    if (grid.inside[at]) {
      // Under a roof. Only from low down and off to the side, through his window.
      const [ux, uy] = [(this.pos.x - p.x) / (off || 1), (this.pos.y - p.y) / (off || 1)];
      if (off < 6 || (eye - his) / off > 1.3 || !grid.atWindow(p, ux, uy)) return 0;
      plain *= 0.6;
    } else if (blockedAbove(grid, p, his, this.pos, eye, off)) return 0;
    const kind = grid.kindOf(at);
    if (kind === 'woods' || kind === 'tree') plain *= this.fit.thermal ? 0.8 : this.high < 30 ? 0.3 : 0;
    else if (kind === 'hedge' || kind === 'scrub') plain *= this.fit.thermal ? 1 : 0.6;
    if (this.world.light !== 'day' && !this.fit.thermal) plain *= this.world.light === 'night' ? 0.4 : 0.7;
    return plain;
  }

  tick(dt: number, stick: Stick): ReconNews[] {
    const news: ReconNews[] = [];
    if (this.left <= 0) return news;
    this.t += dt;
    this.left = Math.max(0, this.left - dt);
    const span = this.world.ao.spanMetres;
    const n = Math.hypot(stick.x, stick.y) || 1;
    const top = SPEED * (this.fit.rotors ? 0.88 : 1);
    const ease = 1 - Math.exp(-dt * 3.2);
    this.v.x += ((stick.x / Math.max(1, n)) * top - this.v.x) * ease;
    this.v.y += ((stick.y / Math.max(1, n)) * top - this.v.y) * ease;
    this.v.up += (stick.up * LIFT - this.v.up) * ease;
    this.pos.x = Math.max(0, Math.min(span, this.pos.x + this.v.x * dt));
    this.pos.y = Math.max(0, Math.min(span, this.pos.y + this.v.y * dt));
    this.high = Math.max(LOWEST, Math.min(HIGHEST, this.high + this.v.up * dt));

    let loud = 0;
    for (const u of this.world.theirs) {
      const p = this.where(u);
      const { grid } = this.world;
      const d = Math.hypot(p.x - this.pos.x, p.y - this.pos.y, grid.groundAt(this.pos) + this.high - grid.groundAt(p));
      // Walls are thick: a man indoors hears about half.
      loud = Math.max(loud, Math.max(0, 1 - d / EARSHOT) * (grid.buildingAt(p) ? 0.5 : 1));
      const plain = this.clear(p);
      const s = this.sights.get(u.id) ?? { id: u.id, pos: p, look: 0, now: false };
      s.now = plain > 0;
      if (plain > 0) {
        const was = s.look;
        s.pos = { ...p };
        const secs = (0.55 + this.high / 55) * (this.fit.thermal ? 0.5 : 1);
        // From high up he is a dot with legs: found, but not what he carries.
        s.look = Math.min(this.high < CLOSE ? 2 : Math.max(1, was), was + (dt * plain) / secs);
        if (was < 1 && s.look >= 1) news.push({ kind: 'found', id: u.id });
        if (was < 2 && s.look >= 2) news.push({ kind: 'known', id: u.id });
      } else if (s.look < 1) s.look = Math.max(0, s.look - dt * 0.5);
      this.sights.set(u.id, s);
    }
    this.noise = Math.max(0, Math.min(1, this.noise + (loud > 0 ? loud * 0.3 * (this.fit.rotors ? 0.5 : 1) : -0.03) * dt));
    if (!this.warned && this.noise > 0.55) { this.warned = true; news.push({ kind: 'wary' }); }
    if (!this.heard && this.noise >= 1) { this.heard = true; news.push({ kind: 'heard' }); }
    if (this.left <= 0) news.push({ kind: 'flat' });
    return news;
  }

  /** Men found so far, and those seen well enough to say what they carry. */
  get seen(): string[] { return [...this.sights.values()].filter((s) => s.look >= 1).map((s) => s.id); }
  get known(): string[] { return [...this.sights.values()].filter((s) => s.look >= 2).map((s) => s.id); }
}

/** Is a house, a treetop or a hill between the camera and him? */
function blockedAbove(grid: TerrainGrid, p: Vec, his: number, d: Vec, eye: number, off: number): boolean {
  for (let m = 1; m < off; m++) {
    const k = m / off;
    const c = grid.toCell({ x: p.x + (d.x - p.x) * k, y: p.y + (d.y - p.y) * k });
    if (!grid.inBounds(c.cx, c.cy)) continue;
    const i = grid.idx(c.cx, c.cy);
    const land = grid.ground ? grid.ground[i] : 0;
    const z = his + (eye - his) * k;
    if (z < land || (grid.occlusion[i] >= 1 && z < land + grid.top[i])) return true;
  }
  return false;
}
