/**
 * Everything on the ground that does not matter to the fight and makes it look like one.
 *
 * Brass by a man's feet, holes where rounds struck, scorched ground, the light a shot
 * throws at night, the shadow of a cloud, birds going up at the first loud bang. None
 * of it hides anything, none of it is cover, and none of it is known to the rules.
 */

import type { Vec } from '../engine/types';
import type { World } from '../engine/world';

interface Mark { x: number; y: number; a: number; r: number }
interface Bird { x: number; y: number; vx: number; vy: number; at: number; beat: number }
type Project = (p: Vec) => { x: number; y: number };

const MOST = 500;
const FLIGHT = 7000;

let cloud: HTMLCanvasElement | null = null;
/** A soft, uneven patch of shade. */
function shade(): HTMLCanvasElement {
  if (cloud) return cloud;
  cloud = document.createElement('canvas');
  cloud.width = cloud.height = 256;
  const g = cloud.getContext('2d')!;
  for (let i = 0; i < 46; i++) {
    const a = i * 2.399;
    const d = Math.sqrt(i / 46) * 78;
    const [x, y, r] = [128 + Math.cos(a) * d * 1.2, 128 + Math.sin(a) * d * 0.75, 20 + ((i * 37) % 24)];
    const s = g.createRadialGradient(x, y, 0, x, y, r);
    s.addColorStop(0, 'rgba(6,14,26,0.16)');
    s.addColorStop(1, 'rgba(6,14,26,0)');
    g.fillStyle = s;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return cloud;
}

export class Ambience {
  private brass: Mark[] = [];
  private holes: Mark[] = [];
  private burns: Mark[] = [];
  private lights: Array<{ pos: Vec; t: number }> = [];
  private birds: Bird[] = [];
  private world: World | null = null;
  private quiet = true;
  private dice = 1;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  private rnd(): number {
    this.dice = (this.dice * 16807) % 2147483647;
    return this.dice / 2147483647;
  }

  /** A new mission starts on clean ground. */
  private meet(world: World): void {
    if (world === this.world) return;
    this.world = world;
    this.brass = [];
    this.holes = [];
    this.burns = [];
    this.lights = [];
    this.birds = [];
    this.quiet = true;
    this.dice = (world.seed % 2147483646) + 1;
  }

  shot(from: Vec, to: Vec, hit: boolean, ours: boolean, now: number): void {
    const a = Math.atan2(to.y - from.y, to.x - from.x);
    // Out to the right of the rifle, a step or so.
    const out = a + Math.PI / 2 + (this.rnd() - 0.5) * 0.9;
    const d = 0.7 + this.rnd() * 0.9;
    // Theirs would mark the spot of somebody nobody has seen.
    if (ours) this.brass.push({ x: from.x + Math.cos(out) * d, y: from.y + Math.sin(out) * d, a: this.rnd() * 3, r: 0 });
    if (!hit) this.holes.push({ x: to.x + (this.rnd() - 0.5) * 0.5, y: to.y + (this.rnd() - 0.5) * 0.5, a, r: 0.05 + this.rnd() * 0.06 });
    if (this.brass.length > MOST) this.brass.splice(0, 60);
    if (this.holes.length > MOST) this.holes.splice(0, 60);
    this.lights.push({ pos: from, t: now });
    if (this.quiet) this.flush(from, now);
  }

  blast(pos: Vec, flash: boolean, now: number): void {
    if (!flash) this.burns.push({ x: pos.x, y: pos.y, a: this.rnd() * 6, r: 1.5 + this.rnd() * 0.5 });
    this.lights.push({ pos, t: now + 60 });
    if (this.quiet) this.flush(pos, now);
  }

  /** The first loud noise puts up whatever was sitting in the nearest tree. */
  private flush(near: Vec, now: number): void {
    this.quiet = false;
    const grid = this.world?.grid;
    if (!grid || this.still || this.world?.light === 'night') return;
    let tree: Vec | null = null;
    let best = 70;
    for (let i = 0; i < grid.concealment.length; i += 3) {
      if (grid.concealment[i] < 0.5 || grid.inside[i]) continue;
      const p = grid.toMetres(i % grid.size, (i / grid.size) | 0);
      const d = Math.hypot(p.x - near.x, p.y - near.y);
      if (d < best) { best = d; tree = p; }
    }
    if (!tree) return;
    const away = Math.atan2(tree.y - near.y, tree.x - near.x);
    for (let i = 0; i < 13; i++) {
      const a = away + (this.rnd() - 0.5) * 1.1;
      const v = 8 + this.rnd() * 5;
      this.birds.push({ x: tree.x + (this.rnd() - 0.5) * 3, y: tree.y + (this.rnd() - 0.5) * 3, vx: Math.cos(a) * v, vy: Math.sin(a) * v, at: now + this.rnd() * 500, beat: this.rnd() * 6 });
    }
  }

  /** What lies on the ground, under the men. */
  ground(ctx: CanvasRenderingContext2D, project: Project, k: number, world: World, now: number): void {
    this.meet(world);
    ctx.save();
    for (const b of this.burns) {
      const p = project(b);
      const r = b.r * k;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, 'rgba(10,8,6,0.62)');
      g.addColorStop(0.5, 'rgba(18,14,10,0.36)');
      g.addColorStop(1, 'rgba(18,14,10,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(12,9,7,0.3)';
      ctx.lineWidth = 0.12 * k;
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const a = b.a + i * 0.7;
        ctx.moveTo(p.x + Math.cos(a) * r * 0.5, p.y + Math.sin(a) * r * 0.5);
        ctx.lineTo(p.x + Math.cos(a) * r * (0.9 + (i % 3) * 0.22), p.y + Math.sin(a) * r * (0.9 + (i % 3) * 0.22));
      }
      ctx.stroke();
    }
    // Too small to see from high up, so not worth drawing there.
    if (k > 3.5) {
      for (const h of this.holes) {
        const p = project(h);
        ctx.fillStyle = 'rgba(214,202,176,0.4)';
        ctx.beginPath(); ctx.arc(p.x, p.y, h.r * k * 2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(14,11,9,0.85)';
        ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.7, h.r * k), 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = '#d9b154';
      ctx.lineWidth = Math.max(0.8, 0.045 * k);
      ctx.beginPath();
      const l = Math.max(1.1, 0.09 * k);
      for (const b of this.brass) {
        const p = project(b);
        ctx.moveTo(p.x - Math.cos(b.a) * l, p.y - Math.sin(b.a) * l);
        ctx.lineTo(p.x + Math.cos(b.a) * l, p.y + Math.sin(b.a) * l);
      }
      ctx.stroke();
    }
    // Light on the ground from every shot. By day the sun wins.
    this.lights = this.lights.filter((x) => now - x.t < 110);
    if (world.light !== 'day') {
      ctx.globalCompositeOperation = 'lighter';
      for (const { pos, t } of this.lights) {
        const p = project(pos);
        const r = 7.5 * k;
        const on = Math.max(0, 1 - (now - t) / 110) * (world.light === 'night' ? 0.4 : 0.22);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        g.addColorStop(0, `rgba(255,206,128,${on.toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,160,70,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    if (world.light === 'day' && !this.still) {
      const s = world.ao.spanMetres;
      const p0 = project({ x: 0, y: 0 });
      ctx.beginPath(); ctx.rect(p0.x, p0.y, s * k, s * k); ctx.clip();
      for (let i = 0; i < 2; i++) {
        const w = s * (0.75 + i * 0.3);
        const run = s + w * 2;
        const x = ((now / 1000) * 1.7 + i * run * 0.53 + (world.seed % 97)) % run - w;
        const p = project({ x, y: s * (0.02 + i * 0.4) + x * 0.12 });
        ctx.globalAlpha = 0.45;
        ctx.drawImage(shade(), p.x, p.y, w * k, w * 0.7 * k);
      }
    }
    ctx.restore();
  }

  /** What is above the men. */
  sky(ctx: CanvasRenderingContext2D, project: Project, k: number, now: number): void {
    this.birds = this.birds.filter((b) => now - b.at < FLIGHT);
    ctx.save();
    ctx.lineCap = 'round';
    for (const b of this.birds) {
      const s = (now - b.at) / 1000;
      if (s < 0) continue;
      const far = s * (0.5 + Math.min(1, s) * 0.5);
      const p = project({ x: b.x + b.vx * far, y: b.y + b.vy * far });
      const up = 1 + Math.min(1.1, s * 0.35);
      const a = Math.atan2(b.vy, b.vx);
      const wing = (0.42 + 0.3 * Math.sin(now / 46 + b.beat)) * k * up;
      ctx.globalAlpha = Math.min(1, (FLIGHT / 1000 - s) / 1.5) * 0.85;
      ctx.strokeStyle = '#10140f';
      ctx.lineWidth = Math.max(1, 0.16 * k * up);
      ctx.beginPath();
      for (const d of [-1, 1]) {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + Math.cos(a + d * 2) * wing, p.y + Math.sin(a + d * 2) * wing);
      }
      ctx.moveTo(p.x - Math.cos(a) * 0.12 * k, p.y - Math.sin(a) * 0.12 * k);
      ctx.lineTo(p.x + Math.cos(a) * 0.2 * k, p.y + Math.sin(a) * 0.2 * k);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** Dust behind a man who is running, as long as it is dry underfoot and light enough to see. */
export function heels(ctx: CanvasRenderingContext2D, project: Project, k: number, men: Array<{ pos: Vec; heading: number }>, now: number): void {
  ctx.save();
  for (const u of men) {
    for (let i = 0; i < 4; i++) {
      const t = (now / 520 + i / 4) % 1;
      const p = project({ x: u.pos.x - Math.cos(u.heading) * (0.4 + t * 1.6), y: u.pos.y - Math.sin(u.heading) * (0.4 + t * 1.6) });
      ctx.fillStyle = `rgba(206,192,160,${(0.26 * (1 - t)).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(p.x + Math.sin(i * 9 + now / 300) * 0.15 * k, p.y, (0.15 + t * 0.4) * k, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.restore();
}
