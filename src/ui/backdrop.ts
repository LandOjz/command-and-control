/**
 * What fills the dark around the Earth: photos of the real mission areas drifting
 * up like frames off a satellite pass, being read one at a time, over the game's
 * own code going by.
 *
 * Nothing in it is made up. The photos, coordinates and outlines are the missions',
 * and the code is the code that decides who can see whom. It stays faint, because
 * the Earth is what the page is about.
 */

import combat from '../engine/combat.ts?raw';
import los from '../engine/los.ts?raw';
import path from '../engine/path.ts?raw';
import { AreaOfOperations } from '../map/geo';
import { loadMap, type MapObject } from '../map/maps';
import { type Mission, spanOf } from '../map/places';
import { fetchImagery } from '../map/tiles';
import { dms } from './words';

interface Shot { m: Mission; photo: HTMLCanvasElement; objects: MapObject[] }
interface Frame { shot: Shot; lane: number; y: number; size: number; speed: number; age: number }

const INK: Partial<Record<MapObject['type'], string>> & { other: string } = { building: '#ffb050', other: '#46e1f5' };
const PHOTO = 300;
/** Frames a second. It drifts; it does not need more. */
const RATE = 30;

const code = [los, path, combat].map((t) => t.split('\n').map((l) => l.replace(/\t/g, '  ').slice(0, 58)).filter((l) => l.trim() && !/^\s*(\*|\/\*|\/\/|import)/.test(l)));

/** The photo in the colours of a feed, so ten different places look like one system. */
async function shoot(m: Mission): Promise<Shot | null> {
  const span = spanOf(m);
  const r = await fetchImagery(new AreaOfOperations(m, span, PHOTO, undefined, m.turn ?? 0));
  if (r.coverage < 0.98) return null;
  const photo = document.createElement('canvas');
  photo.width = photo.height = PHOTO;
  const ctx = photo.getContext('2d')!;
  ctx.filter = 'grayscale(0.85) contrast(1.15) brightness(0.85)';
  ctx.drawImage(r.canvas, 0, 0, PHOTO, PHOTO);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = '#7fd6dc';
  ctx.fillRect(0, 0, PHOTO, PHOTO);
  return { m, photo, objects: (await loadMap(m.key))?.objects ?? [] };
}

export class Backdrop {
  /** Every place that could go by. */
  places: () => Mission[] = () => [];
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly ctx: CanvasRenderingContext2D;
  private shots: Shot[] = [];
  private frames: Frame[] = [];
  private asked = new Set<string>();
  private on = false;
  private last = 0;
  private clock = 0;
  private turn = 0;
  private lines: HTMLCanvasElement[] = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    addEventListener('resize', () => { if (this.on && this.calm) this.draw(0); });
  }

  start(): void {
    if (this.on) return;
    this.on = true;
    this.last = 0;
    requestAnimationFrame(this.tick);
  }
  stop(): void { this.on = false; }

  /** A handful of places, one after another, so nothing else on the page waits for them. */
  async load(): Promise<void> {
    const list = this.places().filter((m) => !this.asked.has(m.key)).sort(() => Math.random() - 0.5);
    for (const m of list) {
      if (!this.on || this.shots.length >= 10) return;
      this.asked.add(m.key);
      const s = await shoot(m).catch(() => null);
      if (s) this.shots.push(s);
      if (s && this.calm) this.draw(0);
    }
  }

  private tick = (now: number): void => {
    if (!this.on) return;
    if (!this.last || now - this.last >= 1000 / RATE - 2) {
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
      this.last = now;
      this.draw(dt);
      // Asked for no movement: one still picture is enough.
      if (this.calm) return;
    }
    requestAnimationFrame(this.tick);
  };

  /** Four strips either side of the Earth. The outer ones are nearer: larger and quicker. */
  private lanes(w: number, h: number): Array<{ x: number; size: number; speed: number }> {
    // The Earth sits in the middle; whatever is left over at the sides is theirs.
    const side = Math.max(0, (w - Math.min(w, h - 174) * 1.02) / 2);
    if (side < 90) return [];
    const big = Math.min(210, side * 0.52);
    const small = Math.min(130, side * 0.32);
    return [
      { x: side * 0.32, size: big, speed: 15 }, { x: side * 0.82, size: small, speed: 9 },
      { x: w - side * 0.32, size: big, speed: 13 }, { x: w - side * 0.82, size: small, speed: 8 },
    ];
  }

  private draw(dt: number): void {
    const { canvas, ctx } = this;
    const dpr = Math.min(1.5, devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.clock += dt;
    this.drawGrid(w, h);
    this.drawCode(w, h);

    const lanes = this.lanes(w, h);
    lanes.forEach((lane, i) => {
      const mine = this.frames.filter((f) => f.lane === i);
      const lowest = Math.max(-Infinity, ...mine.map((f) => f.y + f.size));
      if (this.shots.length && lowest < h - lane.size * 0.55 - i * 40) {
        const busy = new Set(this.frames.map((f) => f.shot));
        const free = this.shots.filter((s) => !busy.has(s));
        const shot = free[this.turn++ % Math.max(1, free.length)];
        // The first ones are already on their way up when the page opens.
        const y = mine.length || this.clock > 12 ? h + 10 : h * (0.18 + 0.17 * ((i * 2 + 1) % 4));
        if (shot) this.frames.push({ shot, lane: i, y, size: lane.size, speed: lane.speed, age: 0 });
      }
    });
    this.frames = this.frames.filter((f) => f.y + f.size + 30 > 60 && lanes[f.lane]);
    for (const f of this.frames) {
      f.y -= f.speed * dt;
      f.age += dt;
      this.drawFrame(f, lanes[f.lane].x - f.size / 2, h);
    }
  }

  /** Crosses on a slow grid, numbered down the side like a map sheet. */
  private drawGrid(w: number, h: number): void {
    const { ctx } = this;
    const step = 96;
    const up = (this.clock * 5) % step;
    ctx.strokeStyle = 'rgba(110,210,215,0.17)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = -up; y < h + step; y += step) {
      for (let x = (w / 2) % step; x < w; x += step) {
        ctx.moveTo(x - 4, y + 0.5); ctx.lineTo(x + 4, y + 0.5);
        ctx.moveTo(x + 0.5, y - 4); ctx.lineTo(x + 0.5, y + 4);
      }
    }
    ctx.stroke();
  }

  /** Each column is drawn once and then only moved, which costs next to nothing. */
  private drawCode(w: number, h: number): void {
    const { ctx } = this;
    const LINE = 15;
    if (!this.lines.length) {
      this.lines = code.map((text) => {
        const c = document.createElement('canvas');
        const part = text.slice(0, 150);
        c.width = 420 * 1.5;
        c.height = part.length * LINE * 1.5;
        const t = c.getContext('2d')!;
        t.scale(1.5, 1.5);
        t.font = '500 10.5px ui-monospace, monospace';
        t.fillStyle = '#8fe6e0';
        part.forEach((l, i) => t.fillText(l, 0, (i + 1) * LINE - 4));
        return c;
      });
    }
    const columns = [{ x: 16, s: 7 }, { x: w - 330, s: 9 }];
    ctx.globalAlpha = 0.15;
    columns.forEach(({ x, s }, i) => {
      const c = this.lines[i % this.lines.length];
      const tall = c.height / 1.5;
      for (let y = -((this.clock * s) % tall); y < h; y += tall) ctx.drawImage(c, x, y, c.width / 1.5, tall);
    });
    ctx.globalAlpha = 1;
  }

  private drawFrame(f: Frame, x: number, h: number): void {
    const { ctx } = this;
    const { y, size, shot } = f;
    const mid = y + size / 2;
    // Up out of the dark at the bottom, and gone before the title.
    const seen = Math.max(0, Math.min(1, (h - 70 - mid) / 130, (mid - 60) / 130)) * Math.min(1, f.age / 1.5);
    if (seen <= 0) return;
    ctx.save();
    ctx.globalAlpha = seen * 0.62;
    ctx.drawImage(shot.photo, x, y, size, size);

    // A line goes down the photo, and leaves behind what it found.
    const scan = Math.min(1, Math.max(0, (f.age - 2) / 7));
    if (scan > 0 && shot.objects.length) {
      const k = size / spanOf(shot.m);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, size, size * scan);
      ctx.clip();
      ctx.globalAlpha = seen * 0.85;
      ctx.lineWidth = 1;
      for (const o of shot.objects) {
        ctx.strokeStyle = INK[o.type] ?? INK.other;
        ctx.beginPath();
        o.points.forEach((p, i) => (i ? ctx.lineTo(x + p.x * k, y + p.y * k) : ctx.moveTo(x + p.x * k, y + p.y * k)));
        if (o.points.length > 2) ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    }
    if (scan > 0 && scan < 1) {
      ctx.globalAlpha = seen * 0.9;
      ctx.fillStyle = '#7dffd4';
      ctx.fillRect(x, y + size * scan, size, 1.5);
    }

    ctx.globalAlpha = seen * 0.8;
    ctx.strokeStyle = '#8fe6e0';
    ctx.lineWidth = 1.5;
    const c = 10;
    ctx.beginPath();
    for (const [px, py, sx, sy] of [[x - 4, y - 4, 1, 1], [x + size + 4, y - 4, -1, 1], [x - 4, y + size + 4, 1, -1], [x + size + 4, y + size + 4, -1, -1]]) {
      ctx.moveTo(px + sx * c, py);
      ctx.lineTo(px, py);
      ctx.lineTo(px, py + sy * c);
    }
    ctx.stroke();
    ctx.fillStyle = '#c6f4f0';
    ctx.shadowColor = '#02090b';
    ctx.shadowBlur = 5;
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.fillText(shot.m.name.toUpperCase().slice(0, Math.max(22, Math.floor(size / 6.2))), x - 4, y + size + 19);
    if (size > 125) {
      ctx.globalAlpha = seen * 0.55;
      ctx.fillText(dms(shot.m.lat, shot.m.lon), x - 4, y + size + 32);
    }
    ctx.restore();
  }
}
