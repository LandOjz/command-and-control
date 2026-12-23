/**
 * Presentation.
 *
 * The look is a tactical feed, not a map: graded satellite imagery under a vector
 * overlay, with everything the player does not currently observe pushed back into
 * near-darkness. Fog is drawn at grid resolution and scaled up with smoothing, so
 * the edge of what you can see is a soft horizon that moves with your men rather
 * than a hard circle.
 */

import { Ambience, heels } from './ambience';
import type { Briefing } from '../ui/intel';
import { blastRadius, reaches } from '../engine/grenade';
import { CLIMB, climbSeconds } from '../engine/climb';
import type { TerrainFeature } from '../map/osm';
import { currentStep, describeCover, isGlassing, lairAt, precise, ROLE } from '../engine/combat';
import { planEnd, planStops } from '../engine/orders';
import { aimPoints, AREA, protection, type Shelter, shelterToward, shotWith, supportSpot, type CoverSpot, type ShotKind } from '../engine/engage';
import { nearestWall, type SmokePuff, type TerrainGrid } from '../engine/grid';
import { isClean, through, trace } from '../engine/los';
import { inView } from '../engine/path';
import { fightOn, type Frame, type Tracer } from '../engine/sim';
import type { Contact, Hint, MoveMode, Step, Unit, Vec } from '../engine/types';
import type { Way } from '../engine/routes';
import type { ShotNow } from '../engine/tactics';
import { other, type World } from '../engine/world';
import { foeRead, manRead, placeIn, SHORT } from '../engine/reads';
import { lineFrom } from '../engine/lean';
import type { Arrival, Vehicle } from '../ui/arrive';



export interface Camera {
  /** Metres of AO per CSS pixel is 1/scale. */
  scale: number;
  x: number;
  y: number;
}

export interface ViewState {
  camera: Camera;
  selected: Set<string>;
  /** The route being drawn right now. */
  draft: { unit: string; path: Vec[]; pace: MoveMode; onto: Vec | null; /** Only showing where a click would send him. */ hint?: boolean; text?: string } | null;
  /** The circle being drawn: ground to watch, shoot into or smoke. */
  area: { at: Vec; radius: number; from: Vec; kind: 'watch' | 'fire' | 'smoke' | 'frag' | 'flash'; /** As far as it can go from there. */ reach?: number; /** Why this is a bad place, and whether it is no place at all. */ warn?: string; no?: boolean; /** He has to go here first. */ go?: Vec } | null;
  /** The stop whose menu is open. */
  stop: { unit: string; index: number } | null;
  hover: Vec | null;
  /** During playback. */
  frame: Frame | null;
  time: number;
  showTerrain: boolean;
  /** Shade the ground by how much cover it gives against the nearest threat. */
  showCover: boolean;
  /** The plain photo, body heat, or the ground the enemies you know about can see. */
  look: 'photo' | 'heat' | 'sight';
  /** What the open question is about: the enemy, and where the news happened. */
  focus: { foe: Vec | null; at: Vec | null; text: string; tone: 'warn' | 'bad' | 'good' | '' } | null;
  /** Flying in: pictures from higher up, and how much of the planning view shows. */
  sky: { wide: Array<{ canvas: HTMLCanvasElement; span: number }>; reveal: number; low: boolean; /** How much of the ways in and of the intel is drawn so far. */ ways: number; intel: number; alarm: number; /** The guard being talked about. */ target: Vec | null; doors: Vec[]; /** Seen through the drone's camera, 0 to 1. */ drone: number } | null;
  /** What was paid for before the mission. */
  intel: Briefing | null;
  /** A team reaction being considered, drawn before it is chosen. */
  preview: Map<string, Step[]> | null;
  /** What a click on the thing under the mouse would do. */
  tip: { at: Vec; lines: string[]; good: boolean } | null;
  /** The floor clicks inside a building refer to. */
  floor: number;
  /** Cover on offer to the man being planned, and what he can do from each. */
  spots: Array<CoverSpot & { pct: number; by: Shelter; seen: number }>;
  /** What a man could do to the enemy from the place under the cursor. */
  /** For every enemy in sight, which of your men have a shot at him from where they will stand. */
  shots: Array<{ foe: string; pos: Vec; men: Array<{ unit: string; n: number; shot: ShotNow; ordered: boolean }> }>;
  /** Where the man being ordered would shoot from. */
  eye: Vec | null;
  aim: { from: Vec; to: Vec; shot: ShotKind; text: string; tone: 'good' | 'warn' | 'bad'; /** A real enemy, not only where one is likely. */ known: boolean } | null;
  /** The map being studied before anybody moves: open ground and the ways across it. */
  study: { danger: Float32Array; ways: Way[]; on: number | null; theirs: boolean } | null;
  /** Ground the men may still be placed on. */
  zone: { pos: Vec; radius: number } | null;
  /** Teams on their way in. Replaces where the men are drawn. */
  arriving: Array<{ mine: boolean; state: ReturnType<Arrival['at']> }> | null;
  /** The operator currently being planned, highlighted above the others. */
  active: string | null;
}

const COL = {
  blue: '#5ad1ff',
  blueDim: '#2b6f8a',
  red: '#ff4d5e',
  amber: '#ffb648',
  green: '#7dffb0',
  ink: '#07100f',
  // Amber is a known enemy; this paler, colder yellow is 'something is there'.
  hint: '#d9d06a',
};

/** Cover in the colours it has on the map: cars and low walls, leaves, buildings. */
const SHELTER: Record<Shelter, string> = { blue: '#46e1f5', green: '#6ee682', yellow: '#ffb050', none: '#ff5a6a', hidden: '#dff3f1' };

/** One colour a man, so three routes on one map can be told apart. */
/** One soft puff, drawn once and stamped many times. */
let puff: HTMLCanvasElement | null = null;
function dust(): HTMLCanvasElement {
  if (puff) return puff;
  puff = document.createElement('canvas');
  puff.width = puff.height = 64;
  const g = puff.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(226,214,186,0.9)');
  r.addColorStop(0.45, 'rgba(226,214,186,0.38)');
  r.addColorStop(1, 'rgba(226,214,186,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return puff;
}

export const MEN = ['#5ad1ff', '#c4a5ff', '#ff9bd0', '#ffe08a', '#9dffb8', '#ffffff'];
const PACE_DASH: Record<MoveMode, number[]> = { crawl: [2, 5], sneak: [6, 6], walk: [13, 5], rush: [] };
const PACE_WORD: Record<MoveMode, string> = { crawl: 'CRAWL', sneak: 'SNEAK', walk: 'WALK', rush: 'RUSH' };

/** The first part of a line, from nothing at 0 to all of it at 1. */
function along(line: Vec[], k: number): Vec[] {
  if (k >= 1) return line;
  const legs = line.slice(1).map((p, i) => Math.hypot(p.x - line[i].x, p.y - line[i].y));
  let left = k * legs.reduce((a, b) => a + b, 0);
  const out = [line[0]];
  for (let i = 0; i < legs.length && left > 0; i++) {
    const f = Math.min(1, left / (legs[i] || 1));
    out.push({ x: line[i].x + (line[i + 1].x - line[i].x) * f, y: line[i].y + (line[i + 1].y - line[i].y) * f });
    left -= legs[i];
  }
  return out;
}

/**
 * The edge of a wood. A clearing inside one is joined to the outside by a cut half a metre
 * wide, and drawing both sides of that cut put straight lines through the trees.
 */
function edge(g: CanvasRenderingContext2D, pts: Vec[]) {
  const sides = pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, b, l, x: (b.x - a.x) / (l || 1), y: (b.y - a.y) / (l || 1) };
  });
  const cut = (s: (typeof sides)[number]) => {
    const mx = (s.a.x + s.b.x) / 2;
    const my = (s.a.y + s.b.y) / 2;
    return s.l > 2 && sides.some((o) => {
      if (o === s || o.l < 1 || o.x * s.x + o.y * s.y > -0.97) return false;
      const along = (mx - o.a.x) * o.x + (my - o.a.y) * o.y;
      return along > 0 && along < o.l && Math.abs((mx - o.a.x) * o.y - (my - o.a.y) * o.x) < 0.8;
    });
  };
  g.beginPath();
  for (const s of sides) if (s.l && !cut(s)) { g.moveTo(s.a.x, s.a.y); g.lineTo(s.b.x, s.b.y); }
}

export class Renderer {
  canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private imagery: HTMLCanvasElement | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private fog: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;
  private coverLayer: HTMLCanvasElement;
  private coverCtx: CanvasRenderingContext2D;
  private dpr = 1;
  private flashes: Array<{ pos: Vec; t: number }> = [];
  private impacts: Array<{ pos: Vec; t: number; hit: boolean }> = [];
  private tracers: Array<{ tracer: Tracer; t: number }> = [];
  private blasts: Array<{ pos: Vec; flash: boolean; t: number }> = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.fog = document.createElement('canvas');
    this.fogCtx = this.fog.getContext('2d')!;
    this.coverLayer = document.createElement('canvas');
    this.coverCtx = this.coverLayer.getContext('2d')!;
  }

  setImagery(imagery: HTMLCanvasElement): void {
    this.imagery = imagery;
    this.around = null;
    this.relief = null;
  }

  /** Height lines and shade, on maps that are not flat. */
  setRelief(layer: HTMLCanvasElement | null): void { this.relief = layer; }
  private relief: HTMLCanvasElement | null = null;

  /** The ground outside the map. Only for looking at: nobody can go there. */
  setAround(around: { canvas: HTMLCanvasElement; span: number } | null): void {
    this.around = around && { ...around, since: performance.now() };
  }
  private around: { canvas: HTMLCanvasElement; span: number; since: number } | null = null;
  /** Metres of picture there are to look at, along one side. */
  aroundSpan(): number { return this.around?.span ?? 0; }

  /**
   * Bake the vector overlay once. Drawing the real geometry rather than tinting
   * cells is what sells the idea that the game understands the actual place.
   */
  buildOverlay(features: TerrainFeature[], ao: { spanMetres: number }, pxPerMetre: number): void {
    const size = Math.ceil(ao.spanMetres * pxPerMetre);
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    g.scale(pxPerMetre, pxPerMetre);

    const trace = (f: TerrainFeature) => {
      g.beginPath();
      f.points.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
      if (f.closed) g.closePath();
    };

    /**
     * The whole overlay is colour-coded by what the thing DOES, not what it is.
     *
     *   CYAN   cover — kneel behind it and shoot over it
     *   AMBER  structure — blocks walking, sight and bullets
     *   GREEN  concealment — hides you, will not save you
     *
     * The complaint was 'I can't see whether or not they are covered'. Two
     * colours and a consistent rule answer that at a glance, without a legend.
     */
    const LOW = 'rgba(70,225,245,';
    const HIGH = 'rgba(255,176,80,';
    const SOFT = 'rgba(110,230,130,';

    for (const f of features) {
      g.lineCap = 'round';
      g.lineJoin = 'round';
      switch (f.kind) {
        case 'water':
          trace(f);
          g.fillStyle = 'rgba(40,110,160,0.42)';
          g.strokeStyle = 'rgba(90,180,230,0.5)';
          g.lineWidth = Math.max(0.6, f.width || 1);
          f.closed ? g.fill() : g.stroke();
          break;

        // --- concealment ------------------------------------------------
        case 'woods':
          trace(f);
          g.fillStyle = SOFT + '0.16)';
          g.strokeStyle = SOFT + '0.28)';
          g.lineWidth = Math.max(1.2, f.width || 1.2);
          if (f.closed) { g.fill(); edge(g, f.points); }
          g.stroke();
          break;
        case 'scrub':
          trace(f);
          g.fillStyle = SOFT + '0.10)';
          if (f.closed) g.fill();
          break;
        case 'hedge':
          trace(f);
          g.strokeStyle = SOFT + '0.72)';
          g.lineWidth = Math.max(1.4, f.width);
          g.stroke();
          break;

        // --- low cover: the stuff you fight FROM -------------------------
        case 'wall':
          trace(f);
          g.strokeStyle = HIGH + '1)';
          g.lineWidth = Math.max(1.0, f.width);
          g.stroke();
          break;
        case 'lowwall':
          trace(f);
          g.strokeStyle = LOW + '0.95)';
          g.lineWidth = Math.max(1.0, f.width);
          g.stroke();
          break;
        case 'vehicle': {
          // An outline, so the actual car in the photo stays visible inside it.
          const [a, b] = f.points;
          const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const nx = (-(b.y - a.y) / l) * (f.width / 2);
          const ny = ((b.x - a.x) / l) * (f.width / 2);
          g.beginPath();
          g.moveTo(a.x + nx, a.y + ny);
          g.lineTo(b.x + nx, b.y + ny);
          g.lineTo(b.x - nx, b.y - ny);
          g.lineTo(a.x - nx, a.y - ny);
          g.closePath();
          g.fillStyle = LOW + '0.18)';
          g.fill();
          g.strokeStyle = LOW + '1)';
          g.lineWidth = 0.3;
          g.stroke();
          break;
        }
        case 'log':
          trace(f);
          for (const [style, width] of [[LOW + '0.95)', f.width + 0.5], ['#7c5b3c', f.width]] as const) { g.strokeStyle = style; g.lineWidth = width; g.stroke(); }
          break;
        case 'boulder':
          trace(f);
          g.fillStyle = HIGH + '0.16)';
          g.strokeStyle = HIGH + '0.95)';
          g.lineWidth = 0.4;
          g.fill();
          g.stroke();
          break;
        case 'rock': {
          const [a, b] = f.points;
          g.beginPath();
          g.arc((a.x + b.x) / 2, (a.y + b.y) / 2, f.width / 2, 0, Math.PI * 2);
          g.fillStyle = LOW + '0.22)';
          g.strokeStyle = LOW + '1)';
          g.lineWidth = 0.3;
          g.fill();
          g.stroke();
          break;
        }
        case 'debris':
          trace(f);
          g.strokeStyle = LOW + '0.65)';
          g.lineWidth = f.width;
          g.stroke();
          break;
        case 'fence':
          trace(f);
          // Posts along a wire: thin, so it does not read as a wall.
          g.lineCap = 'butt';
          g.strokeStyle = 'rgba(245,248,240,0.9)';
          g.lineWidth = 0.16;
          g.stroke();
          g.lineWidth = 0.7;
          g.setLineDash([0.18, 1.32]);
          g.stroke();
          g.setLineDash([]);
          break;

        // --- surfaces ----------------------------------------------------
        case 'road':
        case 'track':
        case 'hardstand':
          // The photograph already shows these.
          break;

        // --- high cover: the stuff you fight AROUND ----------------------
        case 'tree':
          trace(f);
          g.strokeStyle = SOFT + '0.6)';
          g.lineWidth = f.width;
          g.stroke();
          break;
        case 'shed':
          trace(f);
          g.fillStyle = HIGH + '0.14)';
          g.strokeStyle = HIGH + '0.7)';
          g.lineWidth = 0.7;
          if (f.closed) { g.fill(); g.stroke(); } else g.stroke();
          break;
        case 'building':
          trace(f);
          if (f.inside) {
            // A building you can go into is drawn as its floor plan. The roof in the
            // photo would only hide the thing you need to see.
            g.fillStyle = 'rgba(13,27,31,0.82)';
            g.fill();
            g.lineJoin = 'miter';
            g.strokeStyle = HIGH + '1)';
            g.lineWidth = 0.7;
            g.stroke();
            for (const [list, colour, half] of [
              [f.inside.windows, LOW + '1)', 0.65], [f.inside.doors, '#ffffff', 0.8],
            ] as const) {
              for (const p of list) {
                const w = nearestWall(f.points, p);
                g.lineCap = 'butt';
                for (const [style, width, long] of [['#0d1b1f', 1.0, half + 0.12], [colour, 0.42, half]] as const) {
                  g.beginPath();
                  g.moveTo(w.x + w.ny * long, w.y - w.nx * long);
                  g.lineTo(w.x - w.ny * long, w.y + w.nx * long);
                  g.strokeStyle = style;
                  g.lineWidth = width;
                  g.stroke();
                }
              }
            }
            for (const p of f.inside.stairs) {
              g.strokeStyle = 'rgba(255,255,255,0.9)';
              g.lineWidth = 0.14;
              g.strokeRect(p.x - 1, p.y - 1, 2, 2);
              for (const k of [-0.5, 0, 0.5]) {
                g.beginPath();
                g.moveTo(p.x - 1, p.y + k);
                g.lineTo(p.x + 1, p.y + k);
                g.stroke();
              }
            }
            break;
          }
          g.fillStyle = HIGH + '0.12)';
          g.strokeStyle = HIGH + '0.95)';
          g.lineWidth = 0.45;
          g.fill();
          g.stroke();
          break;
        default:
          break;

      }
    }
    this.overlay = c;
  }

  resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
  }

  get viewWidth(): number {
    return this.canvas.width / this.dpr;
  }

  get viewHeight(): number {
    return this.canvas.height / this.dpr;
  }

  /** Metres -> screen pixels. */
  project(p: Vec, cam: Camera): Vec {
    return {
      x: (p.x - cam.x) * cam.scale + this.viewWidth / 2,
      y: (p.y - cam.y) * cam.scale + this.viewHeight / 2,
    };
  }

  /** Screen pixels -> metres. */
  unproject(sx: number, sy: number, cam: Camera): Vec {
    return {
      x: (sx - this.viewWidth / 2) / cam.scale + cam.x,
      y: (sy - this.viewHeight / 2) / cam.scale + cam.y,
    };
  }

  /** Where each number was drawn, so it can be clicked. */
  chips: Array<{ x: number; y: number; unit: string; foe: string }> = [];
  private kills: Array<{ from: Vec; to: Vec; t: number }> = [];

  noteKill(from: Vec, to: Vec, now: number): void {
    this.kills.push({ from: { ...from }, to: { ...to }, t: now });
  }

  /** The shot that did it, held on screen a moment longer than the rest. */
  private drawKills(ctx: CanvasRenderingContext2D, cam: Camera, now: number): void {
    this.kills = this.kills.filter((k) => now - k.t < 1500);
    for (const k of this.kills) {
      const age = (now - k.t) / 1500;
      const a = this.project(k.from, cam);
      const b = this.project(k.to, cam);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - age * 1.6);
      for (const [style, width] of [['rgba(125,255,176,0.35)', 7], ['#eafff3', 2]] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = '#7dffb0';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 10 + (1 - (1 - age) ** 3) * 26, 0, Math.PI * 2);
      ctx.stroke();
      this.tag(ctx, 'TARGET DOWN', b.x, b.y - 30, '#7dffb0');
      ctx.restore();
    }
  }

  /**
   * Sight lines from the man being ordered to every enemy in view.
   *
   * Solid green is a clean shot. Dashed amber means the enemy is in cover. A line
   * that stops short ends at whatever is in the way, so nobody has to guess why.
   */
  private drawLines(ctx: CanvasRenderingContext2D, world: World, view: ViewState): void {
    const from = view.aim?.from ?? view.eye;
    if (!from || view.frame) return;
    const a = this.project(from, view.camera);
    ctx.save();
    ctx.lineCap = 'butt';
    for (const s of view.shots) {
      const t = lineFrom(world.grid, from, s.pos);
      const clean = isClean(t);
      const kill = clean && shotWith(world.grid, from, s.pos) === 'kill';
      // The one being dealt with, and whoever he can kill from here. The rest is noise.
      const asked = !!view.focus?.foe && Math.hypot(view.focus.foe.x - s.pos.x, view.focus.foe.y - s.pos.y) < 1.5;
      if (!asked && !kill) continue;
      ctx.globalAlpha = asked || !view.focus?.foe ? 1 : 0.4;
      const d = Math.hypot(s.pos.x - from.x, s.pos.y - from.y) || 1;
      const k = clean ? 1 : t.blue >= 0 ? t.blue / d : t.stop ? Math.hypot(t.stop.x - from.x, t.stop.y - from.y) / d : 1;
      const end = this.project({ x: from.x + (s.pos.x - from.x) * k, y: from.y + (s.pos.y - from.y) * k }, view.camera);
      const colour = kill ? '#7dffb0' : clean ? '#ffb648' : '#ff8a96';
      for (const [style, width] of [['rgba(3,12,14,0.65)', kill ? 4.5 : 3.5], [colour, kill ? 2 : 1.4]] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.setLineDash(kill ? [] : clean ? [7, 5] : [2, 5]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (!clean) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(end.x - 4, end.y - 4);
        ctx.lineTo(end.x + 4, end.y + 4);
        ctx.moveTo(end.x + 4, end.y - 4);
        ctx.lineTo(end.x - 4, end.y + 4);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Beside every enemy, the numbers of the men who can shoot him. Click one and he does. */
  private drawChips(ctx: CanvasRenderingContext2D, view: ViewState): void {
    this.chips = [];
    if (view.frame) return;
    const S = 18;
    ctx.save();
    for (const s of view.shots) {
      if (!s.men.length) continue;
      const p = this.project(s.pos, view.camera);
      const x0 = p.x - ((s.men.length - 1) * (S + 3)) / 2;
      let y = p.y - 27;
      while (this.chips.some((c) => Math.abs(c.y - y) < S + 2 && s.men.some((_, i) => Math.abs(c.x - (x0 + i * (S + 3))) < S + 2))) y -= S + 3;
      s.men.forEach((m, i) => {
        const x = x0 + i * (S + 3);
        this.chips.push({ x, y, unit: m.unit, foe: s.foe });
        const c = m.shot === 'clean' ? '#7dffb0' : m.shot === 'waits' ? '#ffb648' : '#8fa3a5';
        ctx.fillStyle = m.shot === 'clean' ? c : 'rgba(4,18,20,0.92)';
        ctx.strokeStyle = m.ordered ? '#ffffff' : c;
        ctx.lineWidth = m.ordered ? 3 : 1.8;
        ctx.beginPath();
        ctx.rect(x - S / 2, y - S / 2, S, S);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = m.shot === 'clean' ? '#04181c' : c;
        ctx.font = '800 12px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(m.n), x, y + 4.5);
      });
    }
    ctx.restore();
  }

  noteTracer(tracer: Tracer, now: number): void {
    this.life.shot(tracer.from, tracer.to, tracer.hit, tracer.friendly, now);
    this.tracers.push({ tracer, t: now });
    this.flashes.push({ pos: tracer.from, t: now });
    this.impacts.push({ pos: tracer.to, t: now, hit: tracer.hit });
  }

  /**
   * Shade the ground by how much protection it offers against the nearest known
   * enemy.
   *
   * 'I can't see whether they are covered' is a fair complaint about a game
   * whose whole subject is cover: the information was in the simulation and
   * nowhere on the screen. Green is ground you can fight from, red is ground
   * that will get a man killed, and it is computed against the real threat axis
   * rather than being a generic prettiness pass.
   */
  private buildCover(world: World, threat: Vec | null): void {
    const n = world.grid.size;
    if (this.coverLayer.width !== n) {
      this.coverLayer.width = n;
      this.coverLayer.height = n;
    }
    const img = this.coverCtx.createImageData(n, n);
    const g = world.grid;

    for (let cy = 0; cy < n; cy++) {
      for (let cx = 0; cx < n; cx++) {
        const i = cy * n + cx;
        const o = i * 4;
        if (!Number.isFinite(g.moveCost[i])) continue;
        if (world.explored[i] < 0.05) continue;

        const p = g.toMetres(cx, cy);
        let c: number;
        if (threat) {
          c = Math.max(1 - through(trace(g, p, threat)), g.coverAgainst(p, threat, 'crouch'));
        } else {
          // With no threat known, show what the ground itself offers.
          c = Math.max(g.cover[i], g.concealment[i] * 0.7);
        }

        if (c >= 0.6) { img.data[o] = 60; img.data[o + 1] = 230; img.data[o + 2] = 140; img.data[o + 3] = 70; }
        else if (c >= 0.3) { img.data[o] = 220; img.data[o + 1] = 200; img.data[o + 2] = 80; img.data[o + 3] = 48; }
        else { img.data[o] = 255; img.data[o + 1] = 70; img.data[o + 2] = 80; img.data[o + 3] = 34; }
      }
    }
    this.coverCtx.putImageData(img, 0, 0);
  }

  private buildFog(world: World): void {
    const n = world.grid.size;
    if (this.fog.width !== n) {
      this.fog.width = n;
      this.fog.height = n;
    }
    const img = this.fogCtx.createImageData(n, n);
    for (let i = 0; i < n * n; i++) {
      const v = world.visible[i];
      const e = world.explored[i];
      // Three tiers: live sight is clear, remembered ground is dim and cold,
      // ground never seen is all but black.
      // Unseen ground still has to be readable enough to plan a route across.
      // You should not know what is THERE; you should always be able to see
      // where you are sending a man.
      let alpha: number;
      if (v > 0.05) alpha = 0;
      else if (e > 0.05) alpha = 0.2;
      else alpha = 0.36;
      img.data[i * 4] = 4;
      img.data[i * 4 + 1] = 12;
      img.data[i * 4 + 2] = 16;
      img.data[i * 4 + 3] = Math.round(alpha * 255);
    }
    this.fogCtx.putImageData(img, 0, 0);
  }

  draw(world: World, view: ViewState, now: number): void {
    const ctx = this.ctx;
    const cam = view.camera;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.fillStyle = COL.ink;
    ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);

    const topLeft = this.project({ x: 0, y: 0 }, cam);
    const px = world.ao.spanMetres * cam.scale;

    // Imagery, graded to the light level. Night is not just darker: colour drains
    // out of it and contrast collapses, which is most of why night feels like night.
    const reveal = view.sky ? view.sky.reveal : 1;
    for (const w of view.sky?.wide ?? []) {
      const off = (world.ao.spanMetres - w.span) / 2;
      const p = this.project({ x: off, y: off }, cam);
      ctx.globalAlpha = 1 - reveal;
      ctx.drawImage(w.canvas, p.x, p.y, w.span * cam.scale, w.span * cam.scale);
    }
    ctx.globalAlpha = 1;
    if (this.around) {
      const { canvas, span, since } = this.around;
      const p = this.project({ x: (world.ao.spanMetres - span) / 2, y: (world.ao.spanMetres - span) / 2 }, cam);
      ctx.globalAlpha = Math.min(1, (now - since) / 500);
      ctx.drawImage(canvas, p.x, p.y, span * cam.scale, span * cam.scale);
      ctx.globalAlpha *= reveal;
      // Darker and colder than the map, so nobody takes it for ground they can use.
      ctx.fillStyle = 'rgba(3,14,17,0.48)';
      ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);
      ctx.globalAlpha = 1;
    }
    if (this.imagery) {
      // Night is not 'the screen is dark'. It is an image-intensified feed:
      // bright, cold, desaturated and grainy. Grading it down to 0.42 and then
      // laying 90%-opaque fog over it produced a black rectangle you could not
      // plan a route across, which is exactly the complaint.
      const grade =
        world.light === 'night' ? 'saturate(0.3) brightness(0.78) contrast(1.12)'
        : world.light === 'dusk' ? 'saturate(0.5) brightness(0.86) contrast(1.1)'
        : 'none';
      ctx.save();
      ctx.filter = grade;
      ctx.drawImage(this.imagery, topLeft.x, topLeft.y, px, px);
      if (world.light === 'night') {
        // A cold cast over everything, as though the feed is gained up.
        ctx.filter = 'none';
        ctx.globalCompositeOperation = 'overlay';
        ctx.fillStyle = 'rgba(30,70,110,0.28)';
        ctx.fillRect(topLeft.x, topLeft.y, px, px);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.restore();
    }

    const heat = !view.sky && view.look === 'heat';
    const drone = heat ? 1 : view.sky?.drone ?? 0;
    if (drone > 0) {
      // Heat, not light: the ground goes grey and dark and whatever is warm stands out.
      ctx.save();
      ctx.globalAlpha = drone;
      ctx.globalCompositeOperation = 'saturation';
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#75837f';
      ctx.fillRect(0, 0, this.viewWidth, this.viewHeight);
      ctx.restore();
    }

    if (this.relief && reveal > 0) {
      ctx.globalAlpha = reveal;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.relief, topLeft.x, topLeft.y, px, px);
      ctx.globalAlpha = 1;
    }
    if (this.overlay && view.showTerrain && reveal > 0) {
      ctx.globalAlpha = (heat ? 0.4 : 0.95) * reveal;
      ctx.drawImage(this.overlay, topLeft.x, topLeft.y, px, px);
      ctx.globalAlpha = 1;
    }

    if (reveal === 1) { this.drawGraticule(ctx, world, cam); this.drawEdge(ctx, topLeft, px); }

    // Fog last among the world layers, so it hides terrain too.
    this.buildFog(world);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.save();
    ctx.beginPath();
    ctx.rect(topLeft.x, topLeft.y, px, px);
    ctx.clip();
    // Soften the one-metre steps so the edge of sight does not look like a staircase.
    ctx.filter = `blur(${Math.max(1, cam.scale * 0.6).toFixed(1)}px)`;
    ctx.globalAlpha = reveal;
    if (reveal > 0) ctx.drawImage(this.fog, topLeft.x, topLeft.y, px, px);
    ctx.restore();

    if (!view.sky) this.life.ground(ctx, (p) => this.project(p, cam), cam.scale, world, now);
    this.drawWrecks(ctx, world, cam, now, heat);

    // Smoke sits on top of terrain and fog because that is what it is doing:
    // obscuring the ground. Friendly markers still draw over it, because the
    // player always knows where his own men are even when nobody can see them.
    this.drawSmoke(ctx, world, view, now);

    if (view.look === 'sight' && !view.sky) this.drawSight(ctx, world, view, topLeft, px, now);
    if (view.showCover) {
      let threat: Vec | null = null;
      let best = Infinity;
      const ref = world.mine.find((u) => u.condition !== 'dead')?.pos;
      for (const c of world.contacts.values()) {
        if (c.condition === 'dead') continue;
        const d = ref ? Math.hypot(c.pos.x - ref.x, c.pos.y - ref.y) : 0;
        if (d < best) { best = d; threat = c.pos; }
      }
      this.buildCover(world, threat);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.coverLayer, topLeft.x, topLeft.y, px, px);
    }

    if (view.sky && !view.sky.low) { ctx.restore(); return; }
    this.drawStudy(ctx, world, view);
    this.goal = world.objective.pos;
    this.drawIntel(ctx, view, now);
    this.drawZone(ctx, view, now);
    this.drawObjective(ctx, world, cam, now);
    if (view.arriving) { this.drawCivs(ctx, world, view, now); this.drawArrivals(ctx, world, view, now); ctx.restore(); return; }
    this.drawCivs(ctx, world, view, now);
    this.drawSectors(ctx, world, view);
    this.drawPlans(ctx, world, view, now);
    this.drawDraft(ctx, world, view);
    if (!view.frame) this.drawEngage(ctx, world, view, now);
    this.drawHints(ctx, world, view, now);
    this.drawLines(ctx, world, view);
    this.drawContacts(ctx, world, view, now);
    if (view.frame) {
      const { grid } = world;
      heels(ctx, (p) => this.project(p, cam), cam.scale, view.frame.units.filter((f) => {
        const u = f.moving && f.stance === 'stand' ? world.mine.find((m) => m.id === f.id) : null;
        return !!u && f.condition !== 'dead' && u.orders.steps.some((s) => s.pace === 'rush') && !grid.buildingAt(f.pos);
      }), now);
    }
    this.drawOperators(ctx, world, view, now);
    this.drawStoreys(ctx, world, view);
    this.drawChips(ctx, view);
    this.drawNades(ctx, view, now);
    this.drawEffects(ctx, cam, now);
    this.life.sky(ctx, (p) => this.project(p, cam), cam.scale, now);
    this.drawKills(ctx, cam, now);
    this.drawFocus(ctx, view, now);
    this.drawFrame(ctx);

    ctx.restore();
  }

  /** Smoke, drawn as a few offset blooms per puff so it is not a flat disc. */
  /**
   * Cars that have been shot at. Holes first, then the outline goes from blue to
   * amber as it stops being worth hiding behind, and a wreck smokes.
   */
  private drawWrecks(ctx: CanvasRenderingContext2D, world: World, cam: Camera, now: number, hot = false): void {
    const cars = world.grid.cars;
    for (let n = 1; n < cars.length; n++) {
      const { a, b, width, wear } = cars[n];
      if (wear < 0.06) continue;
      const m = this.project({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, cam);
      const s = cam.scale;
      const l = Math.hypot(b.x - a.x, b.y - a.y) * s;
      const w = width * s;
      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
      // Steel that has just been shot at is hot.
      ctx.fillStyle = hot ? `rgba(255,255,255,${(wear * 0.75).toFixed(2)})` : `rgba(24,18,14,${(wear * 0.5).toFixed(2)})`;
      ctx.fillRect(-l / 2, -w / 2, l, w);
      const hue = 205 - 175 * Math.min(1, wear * 1.15);
      ctx.strokeStyle = `hsla(${hue},90%,60%,${(0.35 + wear * 0.6).toFixed(2)})`;
      ctx.lineWidth = Math.max(1, 0.32 * s);
      if (wear > 0.6) ctx.setLineDash([0.9 * s, 0.35 * s]);
      ctx.strokeRect(-l / 2, -w / 2, l, w);
      ctx.setLineDash([]);
      // The same holes in the same places every time.
      const holes = Math.round(wear * 22);
      for (let k = 0; k < holes; k++) {
        const u = Math.sin(n * 91.7 + k * 12.9898) * 43758.5453;
        const v = Math.sin(n * 37.3 + k * 78.233) * 24634.6345;
        const x = (u - Math.floor(u) - 0.5) * l * 0.88;
        const y = (v - Math.floor(v) - 0.5) * w * 0.8;
        ctx.fillStyle = 'rgba(8,8,8,0.9)';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, 0.09 * s), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (wear < 0.75) continue;
      for (let k = 0; k < 4; k++) {
        const t = (now / 2600 + k / 4 + n * 0.37) % 1;
        ctx.fillStyle = `rgba(60,60,60,${(0.3 * (1 - t) * Math.min(1, t * 5)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x + t * 2.6 * s + Math.sin(k * 5 + t * 4) * 0.3 * s, m.y - t * 3.4 * s, (0.4 + t * 1.5) * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawSmoke(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    const cam = view.camera;
    const puffs: SmokePuff[] = view.frame ? view.frame.smoke : world.grid.smoke;
    if (!puffs.length) return;

    ctx.save();
    for (const puff of puffs) {
      if (puff.density <= 0.01) continue;
      const c = this.project(puff.pos, cam);
      const r = puff.radius * cam.scale;
      const drift = now / 2600;

      for (let i = 0; i < 3; i++) {
        const a = drift + (i * Math.PI * 2) / 3;
        const ox = Math.cos(a) * r * 0.22;
        const oy = Math.sin(a) * r * 0.18;
        const g = ctx.createRadialGradient(c.x + ox, c.y + oy, 0, c.x + ox, c.y + oy, r * 0.95);
        g.addColorStop(0, `rgba(214,222,226,${0.5 * puff.density})`);
        g.addColorStop(0.55, `rgba(188,198,204,${0.34 * puff.density})`);
        g.addColorStop(1, 'rgba(170,182,190,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(c.x + ox, c.y + oy, r * 0.95, 0, Math.PI * 2);
        ctx.fill();
      }

      // A thin edge, so the player can see where the screen actually ends.
      ctx.strokeStyle = `rgba(226,232,236,${0.18 * puff.density})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /**
   * The arc a man is glassing.
   *
   * This is the one piece of UI that makes the scout worth having: it shows, as a
   * wedge on the ground, exactly how far into which sector he can see. Pointing
   * that wedge at the right hedgerow is the decision the order exists for.
   */
  private drawSectors(ctx: CanvasRenderingContext2D, world: World, view: ViewState): void {
    const cam = view.camera;
    for (const u of world.mine) {
      if (u.condition === 'dead' || u.condition === 'downed') continue;
      const step = currentStep(u);
      if (!isGlassing(u) || !step) continue;
      const watch = step.at ? Math.atan2(step.at.y - u.pos.y, step.at.x - u.pos.x) : step.facing ?? u.heading;

      const selected = view.selected.has(u.id);
      const reachMetres = world.spotRange * ROLE[u.role].optics;
      const reach = reachMetres * cam.scale;
      const p = this.project(u.pos, cam);
      const half = 0.5;

      // Cast the sector rather than drawing a clean wedge. A wedge that runs
      // straight through a terrace of houses is a lie, and it is exactly the lie
      // that made terrain feel irrelevant: the player has to be able to SEE that
      // his observer is looking at a wall.
      const rays = 30;
      const edge: Vec[] = [];
      for (let i = 0; i <= rays; i++) {
        const a = watch - half + (i / rays) * half * 2;
        const far = { x: u.pos.x + Math.cos(a) * reachMetres, y: u.pos.y + Math.sin(a) * reachMetres };
        const t = trace(world.grid, u.pos, far);
        edge.push(t.blocked && t.stop ? t.stop : far);
      }

      ctx.save();
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, Math.max(1, reach));
      g.addColorStop(0, `rgba(90,209,255,${selected ? 0.20 : 0.09})`);
      g.addColorStop(0.75, `rgba(90,209,255,${selected ? 0.07 : 0.03})`);
      g.addColorStop(1, 'rgba(90,209,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      for (const e of edge) {
        const sp = this.project(e, cam);
        ctx.lineTo(sp.x, sp.y);
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = `rgba(90,209,255,${selected ? 0.4 : 0.16})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  /**
   * Hints: something is there, and this circle is how well you know where.
   *
   * Deliberately drawn as an area rather than a point. The player should feel the
   * difference between 'a man, exactly there' and 'movement, somewhere in this
   * forty metres', because closing that gap is what a turn spent observing buys.
   */
  private drawHints(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    const cam = view.camera;
    const hints: Hint[] = view.frame ? view.frame.hints : [...world.hints.values()];

    for (const h of hints) {
      const p = this.project(h.pos, cam);
      const r = h.radius * cam.scale;
      const fade = Math.max(0.1, 1 - h.age / 45);
      const pulse = 0.6 + 0.4 * Math.sin(now / 500);

      ctx.save();
      ctx.globalAlpha = fade;
      ctx.strokeStyle = COL.hint;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 7]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = `rgba(217,208,106,${0.07 * pulse})`;
      ctx.fill();

      const mark = h.kind === 'flash' ? '✶' : h.kind === 'sound' ? '♪' : '?';
      ctx.fillStyle = COL.hint;
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(mark, p.x, p.y + 4);
      ctx.font = '600 8px ui-monospace, monospace';
      ctx.fillText(
        h.kind === 'sound' ? 'FIRE HEARD' : h.kind === 'flash' ? 'FLASH' : 'MOVEMENT',
        p.x, p.y - r - 4,
      );
      ctx.restore();
    }
  }

  /** Where the map stops: a thin line and heavier corners. */
  private drawEdge(ctx: CanvasRenderingContext2D, at: Vec, px: number): void {
    ctx.strokeStyle = 'rgba(125,255,212,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(at.x, at.y, px, px);
    ctx.strokeStyle = 'rgba(125,255,212,0.75)';
    ctx.lineWidth = 2;
    const len = 16;
    ctx.beginPath();
    for (const [x, y, sx, sy] of [[at.x, at.y, 1, 1], [at.x + px, at.y, -1, 1], [at.x, at.y + px, 1, -1], [at.x + px, at.y + px, -1, -1]]) {
      ctx.moveTo(x + sx * len, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + sy * len);
    }
    ctx.stroke();
  }

  private drawGraticule(ctx: CanvasRenderingContext2D, world: World, cam: Camera): void {
    const stepMetres = cam.scale > 4 ? 10 : cam.scale > 1.6 ? 25 : 50;
    ctx.strokeStyle = 'rgba(120,220,200,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let m = 0; m <= world.ao.spanMetres; m += stepMetres) {
      const a = this.project({ x: m, y: 0 }, cam);
      const b = this.project({ x: m, y: world.ao.spanMetres }, cam);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      const c = this.project({ x: 0, y: m }, cam);
      const d = this.project({ x: world.ao.spanMetres, y: m }, cam);
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
    }
    ctx.stroke();
  }

  /** Point at what the question on screen is about. */
  noteBlast(pos: Vec, flash: boolean, now: number): void {
    this.life.blast(pos, flash, now);
    this.blasts.push({ pos, flash, t: now });
  }

  /** Grenades on their way, and going off. */
  private drawNades(ctx: CanvasRenderingContext2D, view: ViewState, now: number): void {
    const cam = view.camera;
    ctx.save();
    for (const n of view.frame?.nades ?? []) {
      const p = this.project(n.pos, cam);
      const y = p.y - n.up * 26;
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 4, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = n.kind === 'frag' ? '#ff5a6a' : '#ffffff';
      ctx.strokeStyle = '#07100f';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, y, 4 + n.up * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (!n.up || n.up < 0.05) {
        ctx.strokeStyle = n.kind === 'frag' ? '#ff5a6a' : '#ffffff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 + ((now / 25) % 14), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    this.blasts = this.blasts.filter((b) => now - b.t < 900);
    for (const b of this.blasts) {
      const k = (now - b.t) / 900;
      const p = this.project(b.pos, cam);
      const r = (b.flash ? 9 : 6.5) * cam.scale * (0.35 + 0.65 * Math.min(1, k * 4));
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      const fade = (1 - k) ** 2;
      if (b.flash) {
        g.addColorStop(0, `rgba(255,255,255,${fade})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
      } else {
        g.addColorStop(0, `rgba(255,244,200,${fade})`);
        g.addColorStop(0.35, `rgba(255,160,60,${fade * 0.85})`);
        g.addColorStop(0.75, `rgba(70,60,54,${fade * 0.7})`);
        g.addColorStop(1, 'rgba(60,54,50,0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFocus(ctx: CanvasRenderingContext2D, view: ViewState, now: number): void {
    const f = view.focus;
    if (!f) return;
    const tone = f.tone === 'bad' ? '#ff5a6a' : f.tone === 'good' ? '#7dffb0' : COL.amber;
    ctx.save();
    if (f.foe) {
      const p = this.project(f.foe, view.camera);
      const beat = (now / 900) % 1;
      ctx.strokeStyle = tone;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1 - beat;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18 + beat * 20, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // With an enemy ringed, the words are already along the bottom.
    if (f.at && !f.foe) {
      const p = this.project(f.at, view.camera);
      this.tag(ctx, f.text, p.x, p.y - 34, tone);
    }
    ctx.restore();
  }

  private dangerLayer: { from: Float32Array; canvas: HTMLCanvasElement } | null = null;

  /** Red ground is ground the objective can shoot at. The lines are the ways across it. */
  private drawStudy(ctx: CanvasRenderingContext2D, world: World, view: ViewState): void {
    const s = view.study;
    const part = view.sky ? view.sky.ways : 1;
    if (!s || part <= 0) return;
    const cam = view.camera;
    const n = world.grid.size;
    if (this.dangerLayer?.from !== s.danger) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = n;
      const g = canvas.getContext('2d')!;
      const img = g.createImageData(n, n);
      for (let i = 0; i < n * n; i++) {
        const d = world.grid.inside[i] === world.objective.building && world.objective.building ? 0 : s.danger[i];
        img.data.set([255, 62, 78, d > 0.02 ? Math.round(22 + Math.min(1, d) * 74) : 0], i * 4);
      }
      g.putImageData(img, 0, 0);
      this.dangerLayer = { from: s.danger, canvas };
    }
    const at = this.project({ x: 0, y: 0 }, cam);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = part;
    ctx.drawImage(this.dangerLayer.canvas, at.x, at.y, n * world.grid.cellSize * cam.scale, n * world.grid.cellSize * cam.scale);
    const colour = s.theirs ? '#ff8d6b' : '#ffffff';
    s.ways.forEach((w, i) => {
      ctx.globalAlpha = s.on === null ? 0.8 : s.on === i ? 1 : 0.25;
      this.route(ctx, part < 1 ? w.path.slice(0, Math.max(2, Math.ceil(w.path.length * part))) : w.path, colour, s.on === i ? 'rush' : 'walk', cam);
    });
    s.ways.forEach((w, i) => {
      ctx.globalAlpha = part < 0.45 ? 0 : s.on === null || s.on === i ? 1 : 0.35;
      const p = this.project(w.path[Math.floor(w.path.length * 0.4)], cam);
      ctx.fillStyle = 'rgba(4,16,16,0.92)';
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colour;
      ctx.font = '800 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(w.name, p.x, p.y + 0.5);
      ctx.textBaseline = 'alphabetic';
      if (s.on === i && !s.theirs) {
        const g = this.project(w.staging, cam);
        this.tag(ctx, 'LAST COVER', g.x, g.y - 14, '#ffffff');
      }
    });
    ctx.restore();
  }

  /** Paid for, not seen: hollow, so it is never taken for a man somebody has eyes on. */
  private readonly life = new Ambience();
  private locked: { x: number; y: number; since: number } | null = null;
  private goal: Vec | null = null;
  /** A man as a heat camera sees him from straight above: a hot white shape with a cooler edge. */
  private drawHeat(ctx: CanvasRenderingContext2D, p: Vec, look: number, k: number, now: number, on: number): void {
    ctx.save();
    ctx.translate(p.x, p.y);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1.9 * k);
    glow.addColorStop(0, `rgba(255,255,255,${0.55 + 0.1 * Math.sin(now / 240)})`);
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalAlpha = on;
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0, 0, 1.9 * k, 0, Math.PI * 2); ctx.fill();
    // Shifting his weight from foot to foot.
    ctx.rotate(look + Math.sin(now / 900 + p.x) * 0.12);
    ctx.fillStyle = '#d8dedc';
    ctx.beginPath(); ctx.ellipse(0, 0, 0.42 * k, 0.72 * k, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#8f9895';
    ctx.fillRect(0.1 * k, 0.16 * k, 1.05 * k, 0.13 * k);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(0.08 * k, 0, 0.3 * k, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  private sight = { key: '', at: 0, canvas: document.createElement('canvas') };
  /** Red is ground they can see. The bright spots are where you could lie and watch them without being seen. */
  private drawSight(ctx: CanvasRenderingContext2D, world: World, view: ViewState, at: Vec, px: number, now: number): void {
    const known = (view.frame ? view.frame.contacts : [...world.contacts.values()]).filter((c) => c.condition !== 'dead' && c.condition !== 'downed' && !c.gone && c.age < 60).slice(0, 5);
    if (!known.length) return;
    const g = world.grid;
    const key = known.map((c) => `${Math.round(c.pos.x)},${Math.round(c.pos.y)},${c.pos.f ?? 0}`).join(' ') + world.seed + g.smoke.length;
    // Worth working out again when somebody has moved, and no more than twice a second.
    if (key !== this.sight.key && now - this.sight.at > 500) {
      this.sight.key = key;
      this.sight.at = now;
      const n = g.size;
      const c = this.sight.canvas;
      c.width = c.height = n;
      const o = c.getContext('2d')!;
      const img = o.createImageData(n, n);
      const eyes = known.map((k) => k.pos);
      const mask = inView(g, eyes, world.spotRange);
      for (let cy = 0; cy < n; cy++) for (let cx = 0; cx < n; cx++) {
        const i = cy * n + cx;
        if (!mask || mask[i] < 0.08 || !Number.isFinite(g.moveCost[i])) continue;
        const p = g.toMetres(cx, cy);
        let hid = false;
        // Every one of them who has a line to it would have to miss him.
        if (g.canReach(cx, cy)) for (const e of eyes) {
          const d = Math.hypot(e.x - p.x, e.y - p.y) || 1;
          if (d >= 8 && trace(g, p, e).blocked) continue;
          hid = d >= 8 && !!lairAt(g, p, (e.x - p.x) / d, (e.y - p.y) / d);
          if (!hid) break;
        }
        const [r, gr, b, a] = hid ? [120, 255, 225, 120] : [255, 60, 78, 58];
        img.data.set([r, gr, b, a], i * 4);
      }
      o.putImageData(img, 0, 0);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.save();
    ctx.filter = `blur(${Math.max(1, view.camera.scale * 0.5).toFixed(1)}px)`;
    ctx.drawImage(this.sight.canvas, at.x, at.y, px, px);
    ctx.restore();
  }

  /** A crossed-out eye beside an enemy who has not got eyes on anybody of yours. */
  private blindEye(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(4,18,20,0.9)';
    ctx.beginPath(); ctx.arc(0, 0, 9, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#78ffe1';
    ctx.fillStyle = '#78ffe1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-6, 0); ctx.quadraticCurveTo(0, -6, 6, 0); ctx.quadraticCurveTo(0, 6, -6, 0);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, 1.7, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-5.5, 5.5); ctx.lineTo(5.5, -5.5); ctx.stroke();
    ctx.restore();
  }

  private drawIntel(ctx: CanvasRenderingContext2D, view: ViewState, now: number): void {
    const cam = view.camera;
    ctx.save();
    for (const d of view.sky?.doors ?? []) {
      const p = this.project(d, cam);
      this.tag(ctx, 'DOOR', p.x, p.y - 14, '#ffffff');
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
    const show = view.sky ? view.sky.intel : 1;
    const b = view.intel;
    const alarm = view.sky ? view.sky.alarm : 1;
    if (!b || (show <= 0 && alarm <= 0)) { ctx.restore(); return; }
    const red = '#ff8a96';
    ctx.lineWidth = 2;
    ctx.strokeStyle = red;
    const men = b.men.filter((m) => !m.seen);
    men.forEach((m, i) => {
      // One after another on the way in.
      const k = Math.max(0, Math.min(1, show * men.length - i));
      if (!k) return;
      const p = this.project(m.pos, cam);
      ctx.globalAlpha = 0.9 * k;
      if (m.patrol.length) {
        ctx.setLineDash([2, 5]);
        ctx.beginPath();
        [m.pos, ...m.patrol].forEach((q, n) => { const s = this.project(q, cam); n ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (view.sky && m.look !== undefined && !m.patrol.length) {
        // The ground in front of him, which is the ground to stay off.
        const far = 26 * cam.scale * k;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, far);
        g.addColorStop(0, 'rgba(255,90,106,0.42)');
        g.addColorStop(1, 'rgba(255,90,106,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.arc(p.x, p.y, far, m.look - 0.62, m.look + 0.62);
        ctx.fill();
      }
      if (view.sky && view.sky.drone > 0.5) {
        this.drawHeat(ctx, p, m.look ?? 0, cam.scale, now, k);
        const words = [m.pos.f ? `▲${m.pos.f + 1}F` : '', m.label, m.patrol.length ? 'WALKS' : ''].filter(Boolean).join(' ');
        if (words) this.tag(ctx, words, p.x, p.y + 2.4 * cam.scale + 12, red);
        ctx.strokeStyle = red;
        ctx.lineWidth = 2;
        return;
      }
      const r = 8 + (1 - k) * 22;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - r, p.y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(40,8,14,0.75)';
      ctx.fill();
      ctx.stroke();
      const words = [m.pos.f ? `▲${m.pos.f + 1}F` : '', m.label, m.patrol.length ? 'WALKS' : ''].filter(Boolean).join(' ');
      if (words) this.tag(ctx, words, p.x, p.y + 24, red);
    });
    const aim = view.sky?.target;
    if (aim && alarm <= 0) {
      const p = this.project(aim, cam);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      // It hunts for a moment, then closes on him.
      if (this.locked?.x !== aim.x || this.locked?.y !== aim.y) this.locked = { x: aim.x, y: aim.y, since: now };
      const k = 1 - Math.min(1, (now - this.locked.since) / 650);
      const r = 30 + 90 * k ** 3;
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        ctx.moveTo(p.x + sx * r, p.y + sy * r * 0.55);
        ctx.lineTo(p.x + sx * r, p.y + sy * r);
        ctx.lineTo(p.x + sx * r * 0.55, p.y + sy * r);
      }
      ctx.stroke();
      if (!k) {
        const goal = this.project(this.goal ?? aim, cam);
        const far = Math.round(Math.hypot(goal.x - p.x, goal.y - p.y) / cam.scale);
        ctx.font = '700 13px ui-monospace, monospace';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#ffffff';
        ctx.fillText('LOCKED', p.x + r + 12, p.y - 6);
        ctx.fillText(far > 2 ? `${far} M FROM OBJECTIVE` : 'ON THE OBJECTIVE', p.x + r + 12, p.y + 12);
      }
      ctx.strokeStyle = red;
      ctx.lineWidth = 2;
    }
    ctx.globalAlpha = 0.9 * Math.min(1, alarm * 3);
    for (const g of alarm > 0 ? b.bases : []) {
      // On the way in the line grows along the road they take.
      const pts = along([g.pos, ...g.route], alarm).map((q) => this.project(q, cam));
      ctx.setLineDash([9, 7]);
      ctx.beginPath();
      pts.forEach((s, n) => (n ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y)));
      ctx.stroke();
      ctx.setLineDash([]);
      if (pts.length > 1) {
        const [a, z] = pts.slice(-2);
        const t = Math.atan2(z.y - a.y, z.x - a.x);
        ctx.beginPath();
        ctx.moveTo(z.x, z.y);
        ctx.lineTo(z.x - Math.cos(t - 0.45) * 13, z.y - Math.sin(t - 0.45) * 13);
        ctx.moveTo(z.x, z.y);
        ctx.lineTo(z.x - Math.cos(t + 0.45) * 13, z.y - Math.sin(t + 0.45) * 13);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, 13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(40,8,14,0.8)';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(g.men), pts[0].x, pts[0].y + 4.5);
      this.tag(ctx, `${g.late ? 'COME ONCE YOU ARE IN' : 'COME AT THE ALARM'}${g.gun ? ' · MACHINE GUN' : ''}`, pts[0].x, pts[0].y + 30, red);
    }
    ctx.restore();
  }

  private drawZone(ctx: CanvasRenderingContext2D, view: ViewState, now: number): void {
    if (!view.zone || view.sky) return;
    const p = this.project(view.zone.pos, view.camera);
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, view.zone.radius * view.camera.scale, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(125,255,212,0.07)';
    ctx.fill();
    ctx.strokeStyle = '#7dffd4';
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 7]);
    ctx.lineDashOffset = -now / 60;
    ctx.stroke();
    ctx.restore();
  }

  private drawArrivals(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    const cam = view.camera;
    for (const team of view.arriving!) {
      const colour = team.mine ? null : COL.red;
      const { vehicles, men } = team.state;
      for (const boat of vehicles) if (boat.kind === 'boat') this.drawBoat(ctx, boat, colour ?? COL.blue, cam, now);
      const vehicle = vehicles.find((v) => v.kind === 'car');
      if (vehicle) {
        const p = this.project(vehicle.pos, cam);
        const k = cam.scale;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(vehicle.heading);
        const beam = ctx.createLinearGradient(2.4 * k, 0, 11 * k, 0);
        beam.addColorStop(0, `rgba(255,244,205,${world.light === 'day' ? 0.16 : 0.5})`);
        beam.addColorStop(1, 'rgba(255,244,205,0)');
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(2.3 * k, -0.8 * k); ctx.lineTo(11 * k, -3.6 * k); ctx.lineTo(11 * k, 3.6 * k); ctx.lineTo(2.3 * k, 0.8 * k);
        ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.fillRect(-2.4 * k + 4, -1.05 * k + 5, 4.8 * k, 2.1 * k);
        ctx.fillStyle = '#232b2a';
        ctx.fillRect(-2.4 * k, -1.05 * k, 4.8 * k, 2.1 * k);
        ctx.strokeStyle = colour ?? COL.blue;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(-2.4 * k, -1.05 * k, 4.8 * k, 2.1 * k);
        ctx.fillStyle = '#0c1213';
        ctx.fillRect(0.55 * k, -0.85 * k, 0.7 * k, 1.7 * k);
        ctx.fillRect(-2.1 * k, -0.8 * k, 0.4 * k, 1.6 * k);
        ctx.fillStyle = '#343f3d';
        ctx.fillRect(-1.5 * k, -0.8 * k, 1.9 * k, 1.6 * k);
        ctx.restore();
      }
      men.forEach((m, i) => {
        if (m.hidden) return;
        const p = this.project(m.pos, cam);
        // On the rope he is nearer the camera, and his shadow is somewhere else.
        const up = m.lift ?? 0;
        ctx.save();
        ctx.fillStyle = `rgba(0,0,0,${0.4 - up * 0.2})`;
        ctx.beginPath();
        ctx.ellipse(p.x + 2 + up * 26, p.y + 4 + up * 34, 8, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(p.x, p.y);
        ctx.rotate(m.heading + up * 2.4);
        ctx.scale(1 + up * 0.45, 1 + up * 0.45);
        ctx.strokeStyle = '#0a1414';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(2, 3);
        ctx.lineTo(15, 2);
        ctx.stroke();
        ctx.fillStyle = colour ?? MEN[i % MEN.length];
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, 5.5, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#0f1c1c';
        ctx.beginPath();
        ctx.arc(1, 0, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
      for (const bird of vehicles) if (bird.kind === 'helicopter') this.drawHelicopter(ctx, bird, colour ?? COL.blue, cam, now, world.light !== 'day');
    }
  }

  /**
   * A Black Hawk from straight above. Its shadow says how high it is and the dust how
   * low, and under seventeen metres of blades nothing on the ground keeps still.
   */
  private drawHelicopter(ctx: CanvasRenderingContext2D, v: Vehicle, colour: string, cam: Camera, now: number, dark: boolean): void {
    const p = this.project(v.pos, cam);
    const m = cam.scale;
    const k = m * (1 + v.height * 0.28);
    const low = Math.max(0, 1 - v.height * 1.35);
    const rnd = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
    const hull = () => {
      ctx.beginPath();
      ctx.moveTo(5.3 * k, 0);
      ctx.bezierCurveTo(5.2 * k, -0.75 * k, 4.4 * k, -1.12 * k, 3.2 * k, -1.18 * k);
      ctx.lineTo(-1.6 * k, -1.18 * k);
      ctx.bezierCurveTo(-3 * k, -1.1 * k, -3.6 * k, -0.52 * k, -4.6 * k, -0.42 * k);
      ctx.lineTo(-9.3 * k, -0.2 * k);
      ctx.lineTo(-9.3 * k, 0.2 * k);
      ctx.lineTo(-4.6 * k, 0.42 * k);
      ctx.bezierCurveTo(-3.6 * k, 0.52 * k, -3 * k, 1.1 * k, -1.6 * k, 1.18 * k);
      ctx.lineTo(3.2 * k, 1.18 * k);
      ctx.bezierCurveTo(4.4 * k, 1.12 * k, 5.2 * k, 0.75 * k, 5.3 * k, 0);
      ctx.closePath();
      // The tailplane, and the wheels on their stubs.
      ctx.rect(-9 * k, -2.15 * k, 0.95 * k, 4.3 * k);
      ctx.rect(1.9 * k, -1.65 * k, 0.45 * k, 3.3 * k);
    };
    ctx.save();
    if (low > 0) {
      // Pressed flat right under it, and thrown outwards round the edge.
      const flat = ctx.createRadialGradient(p.x, p.y, 2 * m, p.x, p.y, 15 * m);
      flat.addColorStop(0, `rgba(230,220,195,${0.05 * low})`);
      flat.addColorStop(0.6, `rgba(230,220,195,${0.26 * low})`);
      flat.addColorStop(1, 'rgba(230,220,195,0)');
      ctx.fillStyle = flat;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 15 * m, 0, Math.PI * 2);
      ctx.fill();
      for (let i = 0; i < 64; i++) {
        const t = (now / (620 + rnd(i) * 520) + rnd(i + 9)) % 1;
        const a = rnd(i + 40) * Math.PI * 2 + t * 0.7;
        const d = (4 + t * (10 + rnd(i + 70) * 8)) * m;
        const [x, y] = [p.x + Math.cos(a) * d, p.y + Math.sin(a) * d];
        const on = (1 - t) * Math.min(1, t * 6) * low;
        if (i % 5) {
          const r = (1.6 + t * 4.2) * m;
          ctx.globalAlpha = on * 0.42;
          ctx.drawImage(dust(), x - r, y - r, r * 2, r * 2);
          ctx.globalAlpha = 1;
          continue;
        }
        // Bits of grass and leaf going past.
        ctx.fillStyle = `rgba(88,84,58,${(on * 0.8).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, 0.13 * m, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // The shadow, sharper the lower it gets.
    ctx.save();
    ctx.translate(p.x + v.height * 10 * m + 3, p.y + v.height * 14 * m + 4);
    ctx.rotate(v.heading);
    ctx.filter = `blur(${(1 + v.height * 5).toFixed(1)}px)`;
    ctx.fillStyle = `rgba(0,0,0,${0.5 - v.height * 0.2})`;
    hull();
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.1)';
    ctx.beginPath();
    ctx.arc(0.5 * k, 0, 8.1 * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.translate(p.x, p.y);
    ctx.rotate(v.heading);
    if (dark && v.speed > 4) {
      const beam = ctx.createLinearGradient(5 * k, 0, 34 * k, 0);
      beam.addColorStop(0, 'rgba(255,250,225,0.3)');
      beam.addColorStop(1, 'rgba(255,250,225,0)');
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(5 * k, -0.2 * k); ctx.lineTo(34 * k, -7 * k); ctx.lineTo(34 * k, 7 * k); ctx.lineTo(5 * k, 0.2 * k);
      ctx.fill();
    }
    if (v.ropes) {
      ctx.lineCap = 'round';
      for (const d of [-1, 1]) {
        const sway = Math.sin(now / 260 + d) * 0.16 * k;
        for (const [style, w] of [['rgba(0,0,0,0.55)', 0.24], ['#b9a26c', 0.13]] as const) {
          ctx.strokeStyle = style;
          ctx.lineWidth = Math.max(1, w * k);
          ctx.beginPath();
          ctx.moveTo(0.4 * k, d * 1.15 * k);
          ctx.quadraticCurveTo(0.4 * k + sway, d * 1.6 * k, sway * 1.6, d * 1.95 * k);
          ctx.stroke();
        }
      }
    }
    const paint = ctx.createLinearGradient(0, -1.3 * k, 0, 1.3 * k);
    paint.addColorStop(0, '#39433c');
    paint.addColorStop(0.45, '#2a322d');
    paint.addColorStop(1, '#171d1a');
    ctx.fillStyle = paint;
    ctx.strokeStyle = 'rgba(5,9,8,0.95)';
    ctx.lineWidth = Math.max(1, 0.1 * k);
    hull();
    ctx.fill();
    ctx.stroke();
    // Open doors, and whoever is still sitting in them.
    ctx.fillStyle = '#070b0a';
    for (const d of [-1, 1]) ctx.fillRect(-0.7 * k, d > 0 ? 0.62 * k : -1.16 * k, 1.9 * k, 0.54 * k);
    for (let i = 0; i < v.aboard; i++) {
      const [x, y] = [(-0.35 + Math.floor(i / 2) * 0.72) * k, (i % 2 ? 0.92 : -0.92) * k];
      ctx.fillStyle = '#4b5a4c';
      ctx.beginPath(); ctx.ellipse(x, y, 0.3 * k, 0.42 * k, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#101715';
      ctx.beginPath(); ctx.arc(x, y, 0.2 * k, 0, Math.PI * 2); ctx.fill();
    }
    // Door guns, engines, exhausts, the glass.
    ctx.strokeStyle = '#0a0e0d';
    ctx.lineWidth = Math.max(1, 0.14 * k);
    ctx.beginPath();
    for (const d of [-1, 1]) { ctx.moveTo(2 * k, d * 1.1 * k); ctx.lineTo(2.5 * k, d * 1.95 * k); }
    ctx.stroke();
    ctx.fillStyle = '#1d2421';
    for (const d of [-1, 1]) {
      ctx.beginPath(); ctx.ellipse(-0.9 * k, d * 0.42 * k, 1.7 * k, 0.32 * k, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,150,70,0.24)';
      ctx.beginPath(); ctx.ellipse(-2.8 * k, d * 0.5 * k, 0.5 * k, 0.16 * k, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1d2421';
    }
    for (const d of [-1, 1]) {
      const glass = ctx.createLinearGradient(3.4 * k, 0, 4.9 * k, 0);
      glass.addColorStop(0, '#0b1719');
      glass.addColorStop(1, '#3f6167');
      ctx.fillStyle = glass;
      ctx.beginPath();
      ctx.moveTo(3.4 * k, d * 0.1 * k); ctx.lineTo(4.85 * k, d * 0.1 * k); ctx.lineTo(4.5 * k, d * 0.72 * k); ctx.lineTo(3.4 * k, d * 0.95 * k);
      ctx.closePath();
      ctx.fill();
    }
    // A thin edge in the team's colour, so nobody wonders whose it is.
    ctx.strokeStyle = colour;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(1, 0.07 * k);
    hull();
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Tail rotor on its canted fin, then the big one: each blade smeared by its own speed.
    ctx.fillStyle = 'rgba(210,225,222,0.2)';
    ctx.beginPath(); ctx.ellipse(-9.2 * k, 0.55 * k, 1.65 * k, 0.3 * k, 0, 0, Math.PI * 2); ctx.fill();
    const R = 8.15 * k;
    ctx.fillStyle = 'rgba(205,225,222,0.07)';
    ctx.beginPath(); ctx.arc(0.5 * k, 0, R, 0, Math.PI * 2); ctx.fill();
    const spin = now / 41;
    for (let b = 0; b < 4; b++) {
      for (let g = 0; g < 7; g++) {
        const a = spin + (b * Math.PI) / 2 - g * 0.065;
        ctx.strokeStyle = `rgba(18,24,23,${(0.62 * (1 - g / 7)).toFixed(3)})`;
        ctx.lineWidth = 0.5 * k;
        ctx.beginPath();
        ctx.moveTo(0.5 * k + Math.cos(a) * 0.5 * k, Math.sin(a) * 0.5 * k);
        ctx.lineTo(0.5 * k + Math.cos(a) * R, Math.sin(a) * R);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = 'rgba(225,240,236,0.16)';
    ctx.lineWidth = 0.16 * k;
    ctx.beginPath(); ctx.arc(0.5 * k, 0, R, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#0c1110';
    ctx.beginPath(); ctx.arc(0.5 * k, 0, 0.52 * k, 0, Math.PI * 2); ctx.fill();
    // Red to port, green to starboard, and a white wink at the tail.
    const lamp = (x: number, y: number, c: string, on: number) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, 1.1 * k);
      g.addColorStop(0, c);
      g.addColorStop(1, 'transparent');
      ctx.globalAlpha = on;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, 1.1 * k, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    };
    lamp(2.1 * k, -1.6 * k, 'rgba(255,60,60,0.95)', 0.85);
    lamp(2.1 * k, 1.6 * k, 'rgba(70,255,130,0.95)', 0.85);
    if (now % 1100 < 90) lamp(-9.3 * k, 0, 'rgba(255,255,255,1)', 1);
    ctx.restore();
  }

  /** A rubber assault boat: black tubes, an engine, and the water it has pushed aside. */
  private drawBoat(ctx: CanvasRenderingContext2D, v: Vehicle, colour: string, cam: Camera, now: number): void {
    const p = this.project(v.pos, cam);
    // Eight metres long, so that six men and their kit fit in it.
    const k = cam.scale * 1.35;
    const fast = Math.min(1, Math.abs(v.speed) / 16);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(v.heading);
    if (v.speed > 0.5) {
      // Two arms of the wake, and the white water the engine leaves between them.
      for (const d of [-1, 1]) {
        const arm = ctx.createLinearGradient(0, 0, -24 * k, 0);
        arm.addColorStop(0, `rgba(240,252,255,${0.55 * fast})`);
        arm.addColorStop(1, 'rgba(240,252,255,0)');
        ctx.fillStyle = arm;
        ctx.beginPath();
        ctx.moveTo(2.2 * k, d * 0.7 * k);
        ctx.quadraticCurveTo(-8 * k, d * 1.6 * k, -24 * k, d * 6.4 * k);
        ctx.lineTo(-22 * k, d * 4.9 * k);
        ctx.quadraticCurveTo(-8 * k, d * 1.05 * k, -1.5 * k, d * 0.8 * k);
        ctx.fill();
      }
      const wash = ctx.createLinearGradient(-2 * k, 0, -20 * k, 0);
      wash.addColorStop(0, `rgba(232,248,252,${0.5 * fast})`);
      wash.addColorStop(1, 'rgba(232,248,252,0)');
      ctx.fillStyle = wash;
      ctx.beginPath();
      ctx.moveTo(-2 * k, -0.35 * k); ctx.lineTo(-20 * k, -1.7 * k); ctx.lineTo(-20 * k, 1.7 * k); ctx.lineTo(-2 * k, 0.35 * k);
      ctx.fill();
    }
    if (fast > 0.03) {
      // Spray: all the way back at speed, only round the engine when it backs off.
      const far = v.speed > 0 ? 13 : 2.4;
      for (let i = 0; i < 34; i++) {
        const t = (now / 800 + i * 0.381) % 1;
        const w = Math.sin(i * 12.9) * (0.35 + t * (v.speed > 0 ? 1.1 : 1.9));
        ctx.fillStyle = `rgba(250,255,255,${(0.75 * fast * (1 - t)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc((-2.7 - t * far) * k, w * k, (0.09 + ((i * 7) % 5) * 0.035) * k, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tube = () => {
      ctx.beginPath();
      ctx.moveTo(-2.7 * k, -1.05 * k);
      ctx.lineTo(1.3 * k, -1.05 * k);
      ctx.quadraticCurveTo(2.9 * k, -0.85 * k, 3.1 * k, 0);
      ctx.quadraticCurveTo(2.9 * k, 0.85 * k, 1.3 * k, 1.05 * k);
      ctx.lineTo(-2.7 * k, 1.05 * k);
      ctx.closePath();
    };
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.save(); ctx.translate(0.25 * k, 0.35 * k); tube(); ctx.fill(); ctx.restore();
    ctx.fillStyle = '#2d3634';
    tube(); ctx.fill();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0c1211';
    ctx.lineWidth = 0.62 * k;
    tube(); ctx.stroke();
    ctx.strokeStyle = 'rgba(150,170,165,0.35)';
    ctx.lineWidth = 0.12 * k;
    tube(); ctx.stroke();
    ctx.strokeStyle = colour;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = Math.max(1, 0.06 * k);
    ctx.save(); ctx.scale(1.11, 1.29); tube(); ctx.stroke(); ctx.restore();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#0a0f0e';
    ctx.fillRect(-3.7 * k, -0.36 * k, 1.1 * k, 0.72 * k);
    ctx.fillStyle = '#59635f';
    ctx.fillRect(-3.4 * k, -0.18 * k, 0.6 * k, 0.36 * k);
    for (let i = 0; i < v.aboard; i++) {
      const [x, y] = [(1.4 - Math.floor(i / 2) * 1.25) * k, (i % 2 ? 0.62 : -0.62) * k];
      ctx.fillStyle = '#4b5a4c';
      ctx.beginPath(); ctx.ellipse(x, y, 0.42 * k, 0.5 * k, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0b1010';
      ctx.lineWidth = 0.14 * k;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.75 * k, y + (i % 2 ? 0.3 : -0.3) * k); ctx.stroke();
      ctx.fillStyle = '#101715';
      ctx.beginPath(); ctx.arc(x, y, 0.27 * k, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /** People who live here. Pale, unarmed, and never mistaken for either side. */
  private drawCivs(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    for (const c of view.frame?.civs ?? world.civs) {
      if (c.gone) continue;
      const p = this.project(c.pos, view.camera);
      if (view.look === 'heat' && !view.sky) { if (world.isVisible(c.pos)) this.drawHeat(ctx, p, c.heading, Math.max(view.camera.scale, 7), now, 0.8); continue; }
      ctx.save();
      ctx.globalAlpha = world.isVisible(c.pos) ? 0.95 : 0.45;
      ctx.translate(p.x, p.y);
      ctx.rotate(c.heading);
      ctx.fillStyle = '#e8e2d2';
      ctx.strokeStyle = 'rgba(20,20,18,0.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(0, 0, 3, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#6d5a45';
      ctx.beginPath();
      ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /** Who holds a neutral objective, as a ring filling up round it. */
  private drawHold(ctx: CanvasRenderingContext2D, world: World, p: Vec, r: number): void {
    if (!world.need) return;
    for (const f of [world.me, other(world.me)]) {
      const k = Math.min(1, world.hold[f] / world.need);
      if (k <= 0) continue;
      ctx.strokeStyle = f === world.me ? '#7dffd4' : COL.red;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + (f === world.me ? 4 : 11), -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawObjective(ctx: CanvasRenderingContext2D, world: World, cam: Camera, now: number): void {
    const p = this.project(world.objective.pos, cam);
    const r = world.objective.radius * cam.scale;
    const pulse = 0.5 + 0.5 * Math.sin(now / 420);

    ctx.save();
    ctx.strokeStyle = `rgba(255,182,72,${0.35 + pulse * 0.3})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = COL.amber;
    ctx.lineWidth = 1.5;
    const s = 9;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(p.x + dx * s, p.y + dy * s - dy * 4);
      ctx.lineTo(p.x + dx * s, p.y + dy * s);
      ctx.lineTo(p.x + dx * s - dx * 4, p.y + dy * s);
      ctx.stroke();
    }
    ctx.fillStyle = COL.amber;
    ctx.font = '600 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(world.objective.label, p.x, p.y + s + 13);
    this.drawHold(ctx, world, p, r);
    ctx.restore();
  }

  /**
   * The whole plan, for every man, all the way to the objective.
   *
   * One colour a man. The line style is the pace: dots crawl, dashes sneak and
   * walk, solid rushes. Every stop says what he does there and how many seconds
   * after GO he reaches it, because arriving together is most of the plan.
   */
  private drawPlans(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    world.mine.forEach((u, i) => {
      if (u.condition === 'dead' || u.condition === 'downed') return;
      const fu = view.frame?.units.find((f) => f.id === u.id);
      const man = fu ? { ...u, pos: fu.pos, vault: null } : u;
      const colour = MEN[i % MEN.length];
      const ghost = view.preview?.get(u.id);
      const replaced = !!ghost || view.draft?.unit === u.id;
      this.drawPlan(ctx, world, view, man, colour, view.frame ? 0.4 : replaced ? 0.22 : view.active === u.id ? 1 : 0.75, !view.frame && !replaced);
      if (ghost) {
        const steps = ghost.map((s) => ({ ...s }));
        this.drawPlan(ctx, world, view, { ...man, orders: { ...u.orders, steps, cursor: 0 } }, '#ffffff', 0.72 + 0.28 * Math.sin(now / 260), true);
      }
    });
  }

  private drawPlan(ctx: CanvasRenderingContext2D, world: World, view: ViewState, u: Unit, colour: string, alpha: number, words: boolean): void {
    const cam = view.camera;
    const stops = planStops(u, world.grid);
    if (stops.length === 1 && !stops[0].acts.length) return;
    ctx.save();
    // With a reaction in front of it the original plan steps back: still there,
    // but quiet, because it is not what happens next.
    const reacting = u.orders.steps.slice(u.orders.cursor).some((s) => s.react);
    const strong = Math.max(0.05, alpha);
    const fade = (s: Step | undefined) => { ctx.globalAlpha = reacting && s && !s.react ? strong * 0.3 : strong; };

    for (let k = 1; k < stops.length; k++) {
      const step = u.orders.steps[stops[k].index];
      const pts = [stops[k - 1].pos, ...(step.path ?? [])];
      fade(step);
      this.route(ctx, pts, colour, step.pace ?? 'walk', cam);
      if (step.into) {
        // Rounds going out the whole way along, drawn as short strokes toward the area.
        this.circle(ctx, world, pts[Math.floor(pts.length / 2)], step.into.at, step.into.radius, 'fire', colour, cam);
        this.strokes(ctx, pts, step.into.at, cam);
      }
      for (let n = 1; n < pts.length; n++) {
        const over = pts[n].over;
        if (over && words && view.active === u.id) {
          const [p0, p1] = [this.project(over, cam), this.project(pts[n], cam)];
          this.tag(ctx, `OVER THE ${CLIMB[over.by].label} · ${climbSeconds(u, over.by).toFixed(0)}s EXPOSED`, (p0.x + p1.x) / 2, Math.min(p0.y, p1.y) - 20, '#ffd24a');
        }
        const was = pts[n - 1].f ?? 0;
        const is = pts[n].f ?? 0;
        if (was === is) continue;
        const sp = this.project(pts[n], cam);
        this.tag(ctx, `${is > was ? '▲' : '▼'} ${is + 1}F`, sp.x, sp.y - 9, '#ffffff');
      }
    }

    stops.forEach((stop, k) => {
      const p = this.project(stop.pos, cam);
      const last = k === stops.length - 1;
      for (const { step } of stop.acts) { fade(step); this.drawAct(ctx, world, u, step, stop.pos, colour, cam, words && view.active === u.id); }
      fade(k > 0 ? u.orders.steps[stop.index] : undefined);

      if (k > 0) {
        const open = view.stop?.unit === u.id && view.stop.index === stop.index;
        ctx.beginPath();
        ctx.arc(p.x, p.y, last ? 8 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = open ? '#ffffff' : 'rgba(4,16,16,0.88)';
        ctx.fill();
        ctx.strokeStyle = colour;
        ctx.lineWidth = last ? 3 : 2.2;
        ctx.stroke();
        if (stop.wait) {
          ctx.fillStyle = open ? '#04181c' : '#ffffff';
          ctx.fillRect(p.x - 2.7, p.y - 3, 2, 6);
          ctx.fillRect(p.x + 0.7, p.y - 3, 2, 6);
        }
      }
      if (!words) return;
      const quiet = (s: Step) => reacting && !s.react;
      if (k > 0 && quiet(u.orders.steps[stop.index])) return;
      const said = stop.acts.filter(({ step }) => !quiet(step)).map(({ step }) =>
        step.kind === 'hold' ? (step.ambush ? 'AMBUSH' : step.at ? 'WATCH' : step.go ? `WAIT ${stop.wait}` : '')
        : step.kind === 'support' ? `SUPPORTS ${world.unit(step.mateId ?? '')?.callsign ?? ''}`
        : step.kind === 'fire' && !step.targetId ? 'COVER FIRE' : '').filter(Boolean);
      const leg = u.orders.steps[stop.index];
      const how = k > 0 ? `${leg.into ? 'WALK + FIRE' : leg.turn !== undefined ? `TURN ${leg.turn + 1}` : PACE_WORD[leg.pace ?? 'walk']} ${Math.max(1, Math.round(stop.eta))}s` : '';
      const text = [how, ...new Set(said)].filter(Boolean).join(' · ');
      // Only the man being planned gets every label, or three plans bury the photo.
      if (text && (view.active === u.id || said.length)) this.tag(ctx, view.active === u.id ? text : said.join(' · '), p.x, p.y + (k ? 21 : 30), colour);
    });
    ctx.restore();
  }

  private strokes(ctx: CanvasRenderingContext2D, pts: Vec[], at: Vec, cam: Camera): void {
    const to = this.project(at, cam);
    ctx.strokeStyle = COL.amber;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let next = 12;
    for (let n = 1; n < pts.length; n++) {
      const a = this.project(pts[n - 1], cam);
      const b = this.project(pts[n], cam);
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      for (; next < l; next += 24) {
        const x = a.x + ((b.x - a.x) * next) / l;
        const y = a.y + ((b.y - a.y) * next) / l;
        const d = Math.hypot(to.x - x, to.y - y) || 1;
        ctx.moveTo(x + ((to.x - x) / d) * 5, y + ((to.y - y) / d) * 5);
        ctx.lineTo(x + ((to.x - x) / d) * 14, y + ((to.y - y) / d) * 14);
      }
      next -= l;
    }
    ctx.stroke();
  }

  /**
   * Which sides of a man are protected, and by what.
   *
   * An arc in the colour of the car, hedge or wall on that side, and a mark for
   * every known enemy: white where the arc is between them, red where nothing is.
   */
  private shield(ctx: CanvasRenderingContext2D, world: World, pos: Vec, foes: Vec[], cam: Camera, r = 19): void {
    const p = this.project(pos, cam);
    const n = 24;
    ctx.save();
    ctx.lineWidth = 4;
    ctx.lineCap = 'butt';
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const by = shelterToward(world.grid, pos, Math.cos(a), Math.sin(a));
      if (by === 'none') continue;
      const half = Math.PI / n + 0.01;
      ctx.strokeStyle = SHELTER[by];
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, a - half, a + half);
      ctx.stroke();
    }
    for (const f of foes) {
      const got = protection(world.grid, pos, f);
      if (got.by === 'hidden') continue;
      const a = Math.atan2(f.y - pos.y, f.x - pos.x);
      ctx.fillStyle = got.pct >= 60 ? '#ffffff' : '#ff5a6a';
      ctx.beginPath();
      ctx.moveTo(p.x + Math.cos(a) * (r + 3), p.y + Math.sin(a) * (r + 3));
      ctx.lineTo(p.x + Math.cos(a - 0.13) * (r + 11), p.y + Math.sin(a - 0.13) * (r + 11));
      ctx.lineTo(p.x + Math.cos(a + 0.13) * (r + 11), p.y + Math.sin(a + 0.13) * (r + 11));
      ctx.fill();
    }
    ctx.restore();
  }

  private route(ctx: CanvasRenderingContext2D, pts: Vec[], colour: string, pace: MoveMode, cam: Camera): void {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [style, width] of [['rgba(3,12,14,0.6)', 6], [colour, pace === 'rush' ? 3.4 : 2.6]] as const) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.setLineDash(style === colour ? PACE_DASH[pace] : []);
      ctx.beginPath();
      pts.forEach((pt, k) => {
        const sp = this.project(pt, cam);
        k ? ctx.lineTo(sp.x, sp.y) : ctx.moveTo(sp.x, sp.y);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    // Anything he climbs is marked where he climbs it, whoever's line it is.
    for (const pt of pts) if (pt.over) this.hazard(ctx, pt, cam);
  }

  /** The sign for a climb: up there he is upright, slow and cannot shoot. */
  private hazard(ctx: CanvasRenderingContext2D, pt: Vec, cam: Camera): void {
    const a = this.project(pt.over!, cam);
    const b = this.project(pt, cam);
    ctx.save();
    ctx.lineCap = 'round';
    for (const [style, width] of [['rgba(3,12,14,0.8)', 9], ['#ff5a6a', 5]] as const) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 12);
    ctx.lineTo(x + 12, y + 9);
    ctx.lineTo(x - 12, y + 9);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#1a1206';
    ctx.stroke();
    ctx.fillStyle = '#ffd24a';
    ctx.fill();
    ctx.fillStyle = '#1a1206';
    ctx.fillRect(x - 1.4, y - 5.5, 2.8, 8);
    ctx.fillRect(x - 1.4, y + 4, 2.8, 2.8);
    ctx.restore();
  }

  /** Where a man who stays with a mate ends up, worked out once for each new plan. */
  private beside = new Map<string, { key: string; spot: Vec | null }>();
  private besideHim(world: World, u: Unit, mate: Unit): Vec | null {
    const end = planEnd(mate);
    if (Math.hypot(end.x - mate.pos.x, end.y - mate.pos.y) < 6) return null;
    const foe = [...world.contacts.values()].filter((c) => c.condition !== 'dead' && !c.gone)
      .sort((p, q) => Math.hypot(p.pos.x - end.x, p.pos.y - end.y) - Math.hypot(q.pos.x - end.x, q.pos.y - end.y))[0];
    const danger = foe?.pos ?? world.objective.pos;
    const key = [end.x, end.y, end.f ?? 0, danger.x, danger.y].map((n) => Math.round(n)).join();
    const was = this.beside.get(u.id);
    if (was?.key === key) return was.spot;
    const spot = supportSpot(world.grid, u.pos, end, danger, [end]);
    this.beside.set(u.id, { key, spot });
    return spot;
  }

  /** What he does at a stop. */
  private drawAct(ctx: CanvasRenderingContext2D, world: World, u: Unit, step: Step, from: Vec, colour: string, cam: Camera, words = true): void {
    if (step.kind === 'support') {
      const mate = world.unit(step.mateId ?? '');
      if (!mate) return;
      const a = this.project(from, cam);
      // Already planned to end up beside him: the link is between those two places.
      const end = planEnd(mate);
      const there = Math.hypot(end.x - from.x, end.y - from.y) <= 14;
      const b = this.project(there ? end : mate.pos, cam);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(b.x, b.y, 19, 0, Math.PI * 2);
      ctx.stroke();
      // His mate is off somewhere: this is where he will close up to.
      const spot = there ? null : this.besideHim(world, u, mate);
      if (!spot) return;
      const c = this.project(spot, cam);
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
      ctx.setLineDash([4, 4]);
      ctx.fillStyle = 'rgba(3,12,14,0.6)';
      ctx.beginPath();
      ctx.arc(c.x, c.y, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = colour;
      ctx.font = '700 12px "Barlow Condensed", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(world.mine.indexOf(u) + 1), c.x, c.y + 0.5);
      return;
    }
    if (step.kind === 'fire' && step.targetId) {
      const at = world.contacts.get(step.targetId)?.pos ?? step.at;
      if (!at) return;
      const a = this.project(from, cam);
      const b = this.project(at, cam);
      const shot = shotWith(world.grid, from, at);
      const pin = step.mode === 'pin';
      const wait = !pin && shot === 'pin' && precise(u) && isClean(lineFrom(world.grid, from, at));
      const clean = !pin && shot === 'kill';
      const tone = clean ? '#4dff9a' : wait ? '#a8ffcd' : COL.amber;
      for (const [style, width] of [['rgba(3,12,14,0.65)', 4.5], [tone, 2]] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.setLineDash(clean ? [] : [7, 6]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (words) this.tag(ctx, clean ? 'CLEAN SHOT' : pin ? 'PINS HIM' : wait || shot === 'pin' ? 'SHOOTS WHEN HE COMES UP' : 'NO SHOT YET', (a.x * 2 + b.x) / 3, (a.y * 2 + b.y) / 3, tone);
      return;
    }
    if (step.at && step.kind !== 'move') {
      const kind = step.kind === 'fire' ? 'fire' : step.kind === 'smoke' ? u.nade : 'watch';
      this.circle(ctx, world, from, step.at, step.kind === 'smoke' ? blastRadius(world.grid, u.nade, step.at) : step.radius ?? AREA, kind, colour, cam);
    }
  }

  /** An area: what he watches, shoots into or smokes, and how much of it he can reach. */
  private circle(ctx: CanvasRenderingContext2D, world: World, from: Vec, at: Vec, radius: number, kind: 'watch' | 'fire' | 'smoke' | 'frag' | 'flash', colour: string, cam: Camera): void {
    const a = this.project(from, cam);
    const c = this.project(at, cam);
    const thrown = kind === 'smoke' || kind === 'frag' || kind === 'flash';
    const tone = kind === 'fire' ? COL.amber : kind === 'frag' ? '#ff5a6a' : kind === 'smoke' ? '#e2e8ec' : kind === 'flash' ? '#ffffff' : colour;
    if (kind === 'frag' || kind === 'flash') { this.blastArea(ctx, world, from, at, radius, tone, cam); return; }
    const reach = thrown ? [at] : aimPoints(world.grid, from, at, radius);
    ctx.fillStyle = tone;
    const was = ctx.globalAlpha;
    ctx.globalAlpha = was * 0.13;
    ctx.beginPath();
    ctx.arc(c.x, c.y, radius * cam.scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = was;
    ctx.strokeStyle = tone;
    ctx.lineWidth = 2;
    ctx.setLineDash(kind === 'fire' ? [] : [5, 5]);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(c.x, c.y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (thrown) return;
    // A dot for every place he can actually hit. An empty circle is an empty order.
    ctx.globalAlpha = was * 0.8;
    for (const p of reach) {
      const q = this.project(p, cam);
      ctx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
    }
    ctx.globalAlpha = was;
    if (!reach.length) this.tag(ctx, "CAN'T SEE THIS FROM THERE", c.x, c.y, '#ff5a6a');
  }

  /** What a grenade can really hit: the floor it lands on, up to the walls and no further. */
  private blastArea(ctx: CanvasRenderingContext2D, world: World, from: Vec, at: Vec, radius: number, tone: string, cam: Camera): void {
    const { grid } = world;
    const a = this.project(from, cam);
    const c = this.project(at, cam);
    const was = ctx.globalAlpha;
    const o = grid.toCell(at);
    const n = Math.ceil(radius / grid.cellSize);
    const size = grid.cellSize * cam.scale;
    ctx.fillStyle = tone;
    ctx.globalAlpha = was * 0.3;
    for (let dy = -n; dy <= n; dy++) {
      for (let dx = -n; dx <= n; dx++) {
        if (Math.hypot(dx, dy) * grid.cellSize > radius || !grid.passable(o.cx + dx, o.cy + dy, at.f)) continue;
        const p = grid.spot(o.cx + dx, o.cy + dy, at.f);
        if (!reaches(grid, at, p)) continue;
        const q = this.project(p, cam);
        ctx.fillRect(q.x - size / 2, q.y - size / 2, size + 0.5, size + 0.5);
      }
    }
    ctx.globalAlpha = was;
    // A curved line, because it goes over things and not through them.
    ctx.strokeStyle = tone;
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + c.x) / 2, (a.y + c.y) / 2 - Math.hypot(c.x - a.x, c.y - a.y) * 0.22, c.x, c.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = tone;
    ctx.fill();
  }

  /** The line under the mouse while a route or an area is being drawn. */
  private drawDraft(ctx: CanvasRenderingContext2D, world: World, view: ViewState): void {
    const d = view.draft;
    const cam = view.camera;
    if (d) {
      const colour = MEN[world.mine.findIndex((u) => u.id === d.unit) % MEN.length];
      ctx.save();
      if (d.hint) ctx.globalAlpha = 0.6;
      this.route(ctx, d.path, colour, d.pace, cam);
      ctx.restore();
      const end = this.project(d.onto ?? d.path[d.path.length - 1], cam);
      ctx.beginPath();
      ctx.arc(end.x, end.y, d.onto ? 18 : d.hint ? 5 : 8, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = d.hint ? 1.6 : 2.5;
      ctx.stroke();
      if (d.text) this.tag(ctx, d.text, end.x, end.y + (view.aim ? 48 : 26), '#ffffff');
    }
    if (view.area?.reach) {
      const from = this.project(view.area.from, cam);
      ctx.strokeStyle = 'rgba(226,232,236,0.75)';
      ctx.fillStyle = 'rgba(226,232,236,0.05)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 7]);
      ctx.beginPath();
      ctx.arc(from.x, from.y, view.area.reach * cam.scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      this.tag(ctx, 'AS FAR AS HE CAN THROW', from.x, from.y - view.area.reach * cam.scale - 8, '#e2e8ec');
    }
    if (view.area) this.circle(ctx, world, view.area.from, view.area.at, view.area.radius, view.area.kind, '#ffffff', cam);
    if (view.area?.warn) {
      const p = this.project(view.area.go ?? view.area.at, cam);
      this.tag(ctx, view.area.warn, p.x, p.y - 22, view.area.go && view.area.warn.startsWith('HE') ? '#7dffb0' : '#ff8a96');
    }
  }

  /**
   * Cover on offer, and the shot from wherever the cursor is.
   *
   * Green is a clean shot, amber pins him. The same two colours are used on the
   * line, the spots and the finished order, so one glance answers 'if I put him
   * there, what happens'.
   */
  private drawEngage(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    const cam = view.camera;
    const tone = { kill: '#4dff9a', pin: '#ffb648', none: '#ff5a6a' } as const;
    ctx.save();
    // The number is how much of their fire this place stops, on a disc the colour of
    // what does the stopping. A bright rim is a clean shot from there.
    for (const s of view.spots) {
      const p = this.project(s.pos, cam);
      const kill = s.shot === 'kill';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
      ctx.fillStyle = SHELTER[s.by];
      ctx.fill();
      ctx.strokeStyle = kill ? '#ffffff' : 'rgba(4,16,16,0.9)';
      ctx.lineWidth = kill ? 2.5 + Math.sin(now / 280) * 0.7 : 1.5;
      ctx.stroke();
      ctx.fillStyle = '#04181c';
      ctx.font = '800 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${s.pct}%`, p.x, p.y + 4);
      if (s.pos.f) this.tag(ctx, `▲${s.pos.f + 1}F`, p.x, p.y - 19, '#ffffff');
      // What it costs to get there, when it costs anything.
      if (s.seen >= 1) this.tag(ctx, `${Math.round(s.seen)}s OPEN`, p.x, p.y + 27, s.seen >= 2.5 ? '#ff8a96' : '#ffb648');
    }
    if (view.aim) {
      ctx.globalAlpha = 1;
      const a = this.project(view.aim.from, cam);
      this.shield(ctx, world, view.aim.from, view.aim.known ? [view.aim.to] : [], cam, 13);
      this.tag(ctx, view.aim.text, a.x, a.y + 30, { good: '#7dffb0', warn: '#ffb648', bad: '#ff8a96' }[view.aim.tone]);
    }
    if (view.tip) {
      const p = this.project(view.tip.at, cam);
      view.tip.lines.forEach((t, i) => this.tag(ctx, t, p.x, p.y - 62 - (view.tip!.lines.length - 1 - i) * 18, i ? '#ffb648' : view.tip!.good ? '#4dff9a' : '#ff8a96'));
    }
    ctx.restore();
  }

  private placed: Array<{ l: number; r: number; y: number }> = [];

  /** A tag that steps down until it is clear of the ones already there. */
  private stateTag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string, step = 18): void {
    ctx.font = '700 11px ui-monospace, monospace';
    const half = ctx.measureText(text).width / 2 + 7;
    for (let i = 0; i < 6 && this.placed.some((q) => Math.abs(q.y - y) < 18 && q.l < x + half && q.r > x - half); i++) y += step;
    this.placed.push({ l: x - half, r: x + half, y });
    this.tag(ctx, text, x, y, colour);
  }

  /** Text that stays readable over a bright photograph. */
  private tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string): void {
    ctx.font = '700 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    const w = ctx.measureText(text).width + 12;
    const left = Math.max(4, Math.min(this.viewWidth - w - 4, x - w / 2));
    ctx.fillStyle = 'rgba(4,16,16,0.86)';
    ctx.fillRect(left, y - 11, w, 17);
    ctx.fillStyle = colour;
    ctx.fillText(text, left + w / 2, y + 1.5);
  }

  private bounds: { grid: unknown; of: Array<{ x0: number; y0: number; x1: number; y1: number }> } = { grid: null, of: [] };

  /**
   * Beside every house with an upstairs and somebody in it: who is on which floor.
   *
   * Two men in the same square on different floors look the same from above, so the
   * house itself says it, the top floor at the top.
   */
  private drawStoreys(ctx: CanvasRenderingContext2D, world: World, view: ViewState): void {
    const { grid } = world;
    if (grid.maxFloors < 2) return;
    if (this.bounds.grid !== grid) {
      const of = grid.buildings.map(() => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }));
      for (let i = 0; i < grid.inside.length; i++) {
        const b = of[grid.inside[i]];
        if (!b || !grid.inside[i]) continue;
        const x = (i % grid.size) * grid.cellSize;
        const y = Math.floor(i / grid.size) * grid.cellSize;
        b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x + grid.cellSize); b.y1 = Math.max(b.y1, y + grid.cellSize);
      }
      this.bounds = { grid, of };
    }
    const who = new Map<number, Array<{ f: number; text: string; colour: string; live: boolean }>>();
    const put = (pos: Vec, text: string, colour: string, live = true) => {
      const id = grid.buildingAt(pos);
      if (!id || grid.buildings[id].floors < 2) return;
      if (!who.has(id)) who.set(id, []);
      who.get(id)!.push({ f: pos.f ?? 0, text, colour, live });
    };
    world.mine.forEach((u, n) => {
      const fu = view.frame?.units.find((f) => f.id === u.id);
      if ((fu ?? u).condition !== 'dead') put((fu ?? u).pos, String(n + 1), MEN[n % MEN.length]);
    });
    for (const c of view.frame ? view.frame.contacts : world.contacts.values()) {
      if (c.condition !== 'dead' && !c.gone) put(c.pos, '◆', COL.red, c.live);
    }
    const mine = world.unit(view.active ?? '');
    const at = mine && (view.frame?.units.find((f) => f.id === mine.id)?.pos ?? mine.pos);
    const his = at ? grid.buildingAt(at) : 0;
    ctx.save();
    ctx.textAlign = 'left';
    for (const [id, men] of who) {
      const n = grid.buildings[id].floors;
      const b = this.bounds.of[id];
      const wide = 26 + 14 * Math.max(1, ...Array.from({ length: n }, (_, f) => men.filter((m) => m.f === f).length)) + 4;
      const row = 18;
      const corner = this.project({ x: b.x1, y: b.y0 }, view.camera);
      let x = corner.x + 7;
      if (x + wide > this.viewWidth - 4) x = this.project({ x: b.x0, y: b.y0 }, view.camera).x - wide - 7;
      const y = Math.max(8, corner.y);
      ctx.fillStyle = 'rgba(4,16,16,0.88)';
      ctx.fillRect(x, y, wide, row * n);
      for (let k = 0; k < n; k++) {
        const f = n - 1 - k;
        const top = y + k * row;
        if (id === his && f === (at!.f ?? 0)) { ctx.fillStyle = 'rgba(90,209,255,0.28)'; ctx.fillRect(x, top, wide, row); }
        if (k) { ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(x, top, wide, 1); }
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillStyle = '#cfeceb';
        ctx.fillText(f ? `${f + 1}F` : 'GF', x + 5, top + 13);
        ctx.font = '800 12px ui-monospace, monospace';
        men.filter((m) => m.f === f).forEach((m, i) => {
          ctx.globalAlpha = m.live ? 1 : 0.5;
          ctx.fillStyle = m.colour;
          ctx.fillText(m.text, x + 26 + i * 14, top + 13);
          ctx.globalAlpha = 1;
        });
      }
    }
    ctx.restore();
  }

  private drawContacts(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    this.placed = [];
    const cam = view.camera;
    const contacts: Contact[] = view.frame ? view.frame.contacts : [...world.contacts.values()];

    for (const c of contacts) {
      const p = this.project(c.pos, cam);
      const stale = Math.min(1, c.age / 40);
      const alpha = c.live ? 1 : c.gone ? 0.18 : 0.65 - stale * 0.45;

      ctx.save();
      ctx.globalAlpha = Math.max(0.12, alpha);

      if (c.condition === 'dead') {
        ctx.strokeStyle = 'rgba(190,190,190,0.5)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p.x - 4, p.y - 4);
        ctx.lineTo(p.x + 4, p.y + 4);
        ctx.moveTo(p.x + 4, p.y - 4);
        ctx.lineTo(p.x - 4, p.y + 4);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (view.look === 'heat' && c.live) {
        const face = view.frame ? view.frame.units.find((f) => f.id === c.unitId)?.heading : world.unit(c.unitId)?.heading;
        this.drawHeat(ctx, p, face ?? 0, Math.max(cam.scale, 7), now, 1);
      }
      const r = view.look === 'heat' ? 5 : 9;
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - r, p.y);
      ctx.closePath();

      if (c.live) {
        ctx.fillStyle = COL.red;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        const pulse = 0.5 + 0.5 * Math.sin(now / 240);
        ctx.strokeStyle = `rgba(255,77,94,${0.35 * pulse})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 5 + pulse * 3, 0, Math.PI * 2);
        ctx.stroke();
        const dazed = view.frame ? view.frame.units.find((f) => f.id === c.unitId)?.stunned : (world.unit(c.unitId)?.stun ?? 0) > 0;
        // Green is a man you can hit. Yellow is a man who is behind something, and what.
        const him = world.unit(c.unitId);
        const mine = world.unit(view.active ?? '');
        const read = view.frame ? (c as Frame['contacts'][number]).read : him ? foeRead(world, him, mine && !trace(world.grid, mine.pos, him.pos).blocked ? [mine] : world.mine, world.mine) : null;
        // Everything about the one in question. A word about the rest.
        const asked = !view.frame && !!view.focus?.foe && Math.hypot(view.focus.foe.x - c.pos.x, view.focus.foe.y - c.pos.y) < 1.5;
        // A green number beside him already says he is out in the open.
        const known = !view.frame && read?.tone === 'good' && view.shots.some((s) => s.foe === c.unitId && s.men.some((m) => m.shot === 'clean'));
        const says = [dazed ? 'STUNNED' : '', read ? (asked ? read.cover : known ? '' : SHORT[read.cover]) : '', asked || read?.note === 'PINNED' ? read?.note ?? '' : ''].filter(Boolean).join(' · ');
        // The prompt sits along the bottom, so a man down there is labelled above.
        const low = p.y > this.viewHeight - 200;
        if (read?.blind) this.blindEye(ctx, p.x + 17, p.y - 9);
        if (says) this.stateTag(ctx, says, p.x, low ? p.y - 48 : p.y + 24, dazed ? '#ffffff' : read?.tone === 'good' ? '#7dffb0' : '#ffd24a', low ? -18 : 18);
      } else {
        // Last known position: hollow, dashed, fading. This marker is the whole
        // tension of a mission without drone cover.
        ctx.strokeStyle = COL.red;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255,77,94,0.75)';
        ctx.font = '600 8px ui-monospace, monospace';
        ctx.textAlign = 'center';
        if (c.age < 15) ctx.fillText('LAST SEEN', p.x, p.y + r + 10);
      }
      ctx.restore();
    }
  }

  /**
   * Draw the operators as men rather than counters.
   *
   * Everything here is readable at a glance and carries no numbers: whether the
   * weapon is in his shoulder or slung, which way he is actually looking, what
   * he is standing or lying as, whether he is reloading, whether he is hurt, and
   * how badly he is coming apart under fire. The feedback was that the element
   * did not feel personal, and a bar labelled 0.42 is the opposite of personal.
   */
  private drawOperators(ctx: CanvasRenderingContext2D, world: World, view: ViewState, now: number): void {
    const tags: Array<Vec & { half: number }> = [];
    const cam = view.camera;
    const fighting = fightOn(world);

    for (const u of world.mine) {
      const fu = view.frame?.units.find((f) => f.id === u.id);
      const pos = fu ? fu.pos : u.pos;
      const heading = fu ? fu.heading : u.heading;
      const condition = fu ? fu.condition : u.condition;
      const suppression = fu ? fu.suppression : u.suppression;
      const stance = fu ? fu.stance : u.stance;
      const weaponUp = fu ? fu.weaponUp : false;
      const reloading = fu ? fu.reloading : u.reloadTimer > 0;
      const glassing = fu ? fu.glassing : isGlassing(u);

      // Suppressed men visibly shake. No number required.
      const shake = suppression > 0.2 ? suppression * 1.8 : 0;
      const p = this.project(pos, cam);
      // Round a corner: his body stays put, his head and rifle are out past the edge.
      const eye = (view.frame ? fu?.lean : u.lean) ?? pos;
      if (eye !== pos && condition !== 'dead') {
        const o = this.project(eye, cam);
        p.x += (o.x - p.x) * 0.45;
        p.y += (o.y - p.y) * 0.45;
      }
      if (shake) {
        p.x += (Math.random() - 0.5) * shake;
        p.y += (Math.random() - 0.5) * shake;
      }

      const selected = view.selected.has(u.id);
      const active = view.active === u.id;
      const up = pos.f ?? 0;
      const perch = up > 0 && condition !== 'dead' && world.grid.isPerch(pos);
      const colour =
        condition === 'dead' ? '#6b7280'
        : condition === 'downed' ? COL.red
        : condition === 'wounded' ? COL.amber
        : MEN[world.mine.indexOf(u) % MEN.length];

      if (view.look === 'heat' && condition !== 'dead') this.drawHeat(ctx, p, heading, Math.max(cam.scale, 7), now, 0.8);
      ctx.save();

      if (condition !== 'dead' && condition !== 'downed') {
        // Where he is actually looking. Narrow and sharp when he is working a
        // sector, wide and soft when he is just carrying the weapon.
        // Cast against the ground, so a wall, a hedge or a rise cuts it off on the map
        // exactly where it cuts it off for him.
        const metres = glassing ? 70 : 42;
        const spread = glassing ? 0.5 : 1.25;
        const reach = metres * cam.scale;
        const strong = active ? 0.24 : 0.1;
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, reach);
        grad.addColorStop(0, `rgba(90,209,255,${strong})`);
        grad.addColorStop(0.6, `rgba(90,209,255,${strong * 0.55})`);
        grad.addColorStop(1, 'rgba(90,209,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        const rays = active ? 48 : 28;
        for (let i = 0; i <= rays; i++) {
          const a = heading - spread + (i / rays) * spread * 2;
          const far = { x: eye.x + Math.cos(a) * metres, y: eye.y + Math.sin(a) * metres };
          const t = trace(world.grid, eye, far);
          const e = this.project(t.blocked && t.stop ? t.stop : far, cam);
          ctx.lineTo(e.x, e.y);
        }
        ctx.closePath();
        ctx.fill();
      }

      // Upstairs. A solid ring lifts him off the ground, and a perch gets a full
      // badge, because a man at a high window is the most important thing on the map.
      if (up && condition !== 'dead') {
        ctx.beginPath();
        ctx.ellipse(p.x + 3, p.y + 5, 12, 9, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11.5, 0, Math.PI * 2);
        ctx.fillStyle = perch ? 'rgba(14,64,86,0.95)' : 'rgba(10,34,42,0.9)';
        ctx.fill();
        ctx.strokeStyle = perch ? '#ffffff' : 'rgba(255,255,255,0.6)';
        ctx.lineWidth = perch ? 2 : 1.2;
        ctx.stroke();
      }

      // The solid side of whatever he is behind, on the man himself. All of them, all the
      // time: whether somebody is tucked in against that car is not a thing to have to ask.
      if (condition !== 'dead' && condition !== 'downed' && !(fu ? fu.moving : false)) {
        this.shield(ctx, world, pos, active && !view.frame ? [...world.contacts.values()].filter((c) => c.condition !== 'dead' && !c.gone).map((c) => c.pos) : [], cam, active ? 19 : 14);
      }

      // The man currently being planned gets a bracket, not just a ring, so you
      // always know whose orders you are writing.
      if (active && condition !== 'dead') {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        const r = 14;
        for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          ctx.beginPath();
          ctx.moveTo(p.x + dx * r, p.y + dy * r - dy * 5);
          ctx.lineTo(p.x + dx * r, p.y + dy * r);
          ctx.lineTo(p.x + dx * r - dx * 5, p.y + dy * r);
          ctx.stroke();
        }
      } else if (selected && condition !== 'dead') {
        ctx.strokeStyle = `rgba(90,209,255,${0.5 + 0.25 * Math.sin(now / 300)})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.translate(p.x, p.y);
      ctx.rotate(heading);
      ctx.fillStyle = colour;
      ctx.strokeStyle = 'rgba(8,20,24,0.9)';
      ctx.lineWidth = 1.2;

      if (condition === 'dead' || condition === 'downed') {
        ctx.beginPath();
        ctx.ellipse(0, 0, 7, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        // Heavies read bigger and snipers carry a longer gun, so the classes can be
        // told apart without reading anything.
        const build = u.role === 'heavy' ? 1.3 : u.role === 'light' ? 0.92 : 1;
        const barrel = u.role === 'recon' ? 3 : 2.1;
        const size = (stance === 'prone' ? 5 : stance === 'crouch' ? 6 : 7) * build * (fu?.over || (!fu && u.vault) ? 1.4 : 1);
        ctx.beginPath();
        ctx.moveTo(size, 0);
        ctx.lineTo(-size * 0.75, size * 0.72);
        ctx.lineTo(-size * 0.35, 0);
        ctx.lineTo(-size * 0.75, -size * 0.72);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // The weapon itself: in the shoulder and pointed, or carried across him.
        ctx.strokeStyle = weaponUp ? '#eaf6ff' : 'rgba(190,215,225,0.55)';
        ctx.lineWidth = weaponUp ? 1.9 : 1.3;
        ctx.beginPath();
        if (weaponUp) {
          ctx.moveTo(size * 0.2, 0);
          ctx.lineTo(size * barrel, 0);
        } else {
          ctx.moveTo(-size * 0.2, -size * 0.7);
          ctx.lineTo(size * 0.6, size * 0.6);
        }
        ctx.stroke();

        if (stance === 'prone') {
          // A low silhouette reads as a line, not a wedge.
          ctx.strokeStyle = 'rgba(190,215,225,0.5)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-size, 0);
          ctx.lineTo(-size * 1.9, 0);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Suppression ring: fills clockwise as he comes apart.
      if (suppression > 0.08 && condition !== 'dead') {
        ctx.save();
        ctx.strokeStyle = suppression > 0.62 ? COL.red : COL.amber;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * suppression);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.textAlign = 'center';

      const read = fu ? fu.read : manRead(world, u, fighting);
      // Which window he has, lit up in the wall. The one in hand says it in words as well.
      const place = condition === 'dead' ? null : placeIn(world.grid, pos);
      const pane = place && !(fu ? fu.moving : false) ? world.grid.windowBy(pos) : null;
      if (pane) {
        const m = this.project(pane.at, cam);
        const half = Math.max(5, 0.9 * cam.scale);
        ctx.strokeStyle = active ? '#ffffff' : colour;
        ctx.lineWidth = active ? 5 : 3.5;
        ctx.beginPath();
        ctx.moveTo(m.x - pane.y * half, m.y + pane.x * half);
        ctx.lineTo(m.x + pane.y * half, m.y - pane.x * half);
        ctx.stroke();
      }
      if (active && place && condition !== 'downed') this.stateTag(ctx, `${place.floor} · ${place.spot}`, p.x, p.y + 34, '#ffffff');
      if (read && condition !== 'dead' && condition !== 'downed') {
        const halted = fu?.paused || fu?.contact;
        // The man in hand says everything. The others speak up when something is wrong.
        const words = active ? [place && (read.cover === 'AT A WINDOW' || read.cover === 'BEHIND A WALL') ? '' : read.cover, halted ? 'J KEEPS HIM MOVING' : read.note] : read.tone === 'bad' && fighting ? [SHORT[read.cover]] : read.note && read.note !== 'WAITING FOR YOUR WORD' && (read.note !== 'NO SHOT FROM HERE' || world.mine.length < 4) ? [read.note] : [];
        const text = words.filter(Boolean).join(' · ');
        if (text) this.stateTag(ctx, text, p.x, p.y + 34, { good: '#7dffb0', warn: '#ffd24a', bad: '#ff8a96' }[read.tone]);
      }
      if ((fu ? fu.stunned : (u.stun ?? 0) > 0) && condition !== 'dead') this.tag(ctx, 'STUNNED', p.x, p.y + 34, '#ffffff');
      if (reloading && condition !== 'dead') {
        ctx.fillStyle = COL.amber;
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 4;
        ctx.fillText('RELOADING', p.x, p.y + 20);
      }
      if (condition === 'wounded') {
        ctx.fillStyle = COL.amber;
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillText('+', p.x + 11, p.y - 7);
      }
      if (condition === 'downed') {
        ctx.fillStyle = COL.red;
        ctx.font = '700 8px ui-monospace, monospace';
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 4;
        ctx.fillText(`DOWN ${Math.ceil(u.bleedOut)}s`, p.x, p.y + 19);
      }

      // Callsign, staggered so three tags never collapse into one smear.
      if (cam.scale > 1.4 || selected || active) {
        // A tag moves up until it is clear of the others, so three men standing
        // together never print over each other.
        let ty = p.y - 16;
        const half = active ? 30 : 6;
        while (tags.some((q) => Math.abs(q.x - p.x) < half + q.half && Math.abs(q.y - ty) < 11)) ty -= 11;
        tags.push({ x: p.x, y: ty, half });
        ctx.font = active ? '700 10px ui-monospace, monospace' : '800 11px ui-monospace, monospace';
        ctx.fillStyle = condition === 'dead' ? 'rgba(140,150,160,0.7)'
          : active ? '#ffffff' : colour;
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 4;
        // The man you are ordering gets his name. The rest get the number you press for them.
        ctx.fillText(`${world.mine.indexOf(u) + 1}${active ? (u.role === 'recon' ? ' SNIPER' : ` ${u.role.toUpperCase()}`) : ''}`, p.x, ty);
      }
      ctx.shadowBlur = 0;
      ctx.restore();
    }
  }

  private drawEffects(ctx: CanvasRenderingContext2D, cam: Camera, now: number): void {
    const TRACER_LIFE = 130;
    const FLASH_LIFE = 90;
    const IMPACT_LIFE = 320;

    this.tracers = this.tracers.filter((x) => now - x.t < TRACER_LIFE);
    this.flashes = this.flashes.filter((x) => now - x.t < FLASH_LIFE);
    this.impacts = this.impacts.filter((x) => now - x.t < IMPACT_LIFE);

    ctx.save();
    ctx.lineCap = 'round';
    for (const { tracer, t } of this.tracers) {
      const age = (now - t) / TRACER_LIFE;
      const a = this.project(tracer.from, cam);
      const b = this.project(tracer.to, cam);
      ctx.globalAlpha = (1 - age) * (tracer.suppressing ? 0.55 : 0.9);
      ctx.strokeStyle = tracer.friendly ? '#bff0ff' : '#ffd0a0';
      ctx.lineWidth = tracer.suppressing ? 0.8 : 1.4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    for (const { pos, t } of this.flashes) {
      const age = (now - t) / FLASH_LIFE;
      const p = this.project(pos, cam);
      ctx.globalAlpha = (1 - age) * 0.9;
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 16);
      grad.addColorStop(0, 'rgba(255,240,200,0.95)');
      grad.addColorStop(1, 'rgba(255,200,120,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const { pos, t, hit } of this.impacts) {
      const age = (now - t) / IMPACT_LIFE;
      const p = this.project(pos, cam);
      ctx.globalAlpha = (1 - age) * (hit ? 0.95 : 0.5);
      ctx.strokeStyle = hit ? COL.red : 'rgba(220,220,200,0.8)';
      ctx.lineWidth = hit ? 1.8 : 1;
      const r = 3 + age * (hit ? 14 : 7);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** A light vignette and corner brackets. Nothing here may hide the photo. */
  private drawFrame(ctx: CanvasRenderingContext2D): void {
    const w = this.viewWidth;
    const h = this.viewHeight;

    const vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.78);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.3)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(120,230,210,0.3)';
    ctx.lineWidth = 1;
    const m = 14;
    const len = 20;
    for (const [cx, cy, sx, sy] of [
      [m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1],
    ] as Array<[number, number, number, number]>) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * len, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * len);
      ctx.stroke();
    }
  }
}

export { COL, describeCover };
