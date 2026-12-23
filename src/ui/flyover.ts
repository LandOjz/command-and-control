/**
 * The way in: from the edge of space down onto the objective, up a little to see the
 * ways to it and whatever intel was paid for, across to your men, and back up to the
 * height you plan from.
 *
 * Every picture is the same real satellite photo at a different height, one inside
 * the next, so the ground you land on is the ground you were falling towards.
 */

import { AreaOfOperations } from '../map/geo';
import { fetchImagery } from '../map/tiles';
import type { Vec } from '../engine/types';

export interface Wide { canvas: HTMLCanvasElement; span: number }
export interface Cam { x: number; y: number; scale: number }

/** Each picture covers this many times the ground of the one inside it. */
const STEP = 4;
const HEIGHTS = 4;

/** Soft edges, or every picture shows up as a square inside the next one. */
function feather(c: HTMLCanvasElement): void {
  const ctx = c.getContext('2d')!;
  const n = c.width;
  // A turned map leaves its turn behind on the canvas.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  for (const [x, y] of [[n, 0], [0, n]]) {
    const g = ctx.createLinearGradient(0, 0, x, y);
    g.addColorStop(0, 'transparent');
    g.addColorStop(0.14, '#000');
    g.addColorStop(0.86, '#000');
    g.addColorStop(1, 'transparent');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, n, n);
  }
  ctx.globalCompositeOperation = 'source-over';
}

/** Start fetching the views from higher up. Whatever arrives in time gets used. */
export function wideViews(ao: AreaOfOperations): { ready: Promise<void>; usable(): Wide[] } {
  const got: Array<Wide | undefined> = [];
  const jobs = Array.from({ length: HEIGHTS }, async (_, i) => {
    const span = ao.spanMetres * STEP ** (i + 1);
    const r = await fetchImagery(new AreaOfOperations(ao.centre, span, 720, undefined, ao.turn));
    if (r.coverage < 0.98) return;
    feather(r.canvas);
    got[i] = { canvas: r.canvas, span };
  });
  return {
    ready: Promise.allSettled(jobs).then(() => undefined),
    // Only as high as there are pictures all the way down.
    usable: () => {
      const gap = Array.from({ length: HEIGHTS }, (_, i) => got[i]).findIndex((w) => !w);
      return (gap < 0 ? got : got.slice(0, gap)).filter((w): w is Wide => !!w).reverse();
    },
  };
}

/** The real ground around the map. Three times as wide, so the screen is never empty. */
const AROUND = 3;
export async function surroundings(ao: AreaOfOperations): Promise<Wide | null> {
  const span = ao.spanMetres * AROUND;
  const r = await fetchImagery(new AreaOfOperations(ao.centre, span, 2400, undefined, ao.turn));
  if (r.coverage < 0.9) return null;
  feather(r.canvas);
  return { canvas: r.canvas, span };
}

export interface Caption { title: string; text: string }

interface Key { at: number; cam: Cam; caption?: Caption }

export interface Flight {
  wide: Wide[];
  /** Move the camera. Returns false once it has landed. */
  step(seconds: number, cam: Cam): boolean;
  caption(seconds: number): Caption | null;
  /** 0 while it is only a photo, 1 once the planning view has faded in. */
  reveal(seconds: number): number;
  /** Are the men and the objective worth drawing yet? */
  low(seconds: number): boolean;
  /** How much of each look round the map has been drawn: 0 not yet, 1 all of it. */
  shown(seconds: number, look: number): number;
  /** The doors are pointed out while he is still over the objective. */
  over(seconds: number): boolean;
  /** How far the picture has gone over to the drone's camera, which it is for the looks at the enemy. */
  drone(seconds: number): number;
  /** When the next part of the briefing starts, or null after the last one. */
  next(seconds: number): number | null;
  /** Which part is on now, counted from 1, and how many there are. */
  part(seconds: number): [number, number];
  /** Seconds since the camera reached each stop, negative while it is on its way. */
  since(seconds: number, stop: number): number;
}

export function planFlight(o: {
  span: number; wide: Wide[]; width: number; height: number; land: Cam; goal: Vec;
  intro: Caption; goalText: Caption;
  /** Seconds to stay over the objective. */
  dwell: number;
  /** What to show before anybody lands: the whole map, or one place on it. */
  looks: Array<{ caption: Caption; seconds: number; at?: Vec }>;
  /** The teams, and how long to stay and watch each one arrive. */
  stops: Array<{ pos: Vec; caption: Caption; seconds: number; /** What to follow, from half a second before it gets there. */ track?(t: number): { x: number; y: number; zoom: number } }>;
}): Flight {
  const small = Math.min(o.width, o.height);
  const close = small / 48;
  const high = o.wide.length;
  // Fill the screen with the highest picture, inside its soft edges.
  const top = high ? Math.max(o.width, o.height) / (o.wide[0].span * 0.66) : small / o.span;
  const dive = high ? 1.4 + high * 0.65 : 1.4;
  const at = (p: Vec, scale: number): Cam => ({ x: p.x, y: p.y, scale });
  const keys: Key[] = [
    { at: 0, cam: at({ x: o.span / 2, y: o.span / 2 }, top), caption: o.intro },
    { at: dive, cam: at(o.goal, close), caption: o.goalText },
    { at: dive + o.dwell, cam: at(o.goal, close * 1.1) },
  ];
  const reached: number[] = [];
  const looked: number[] = [];
  let clock = dive + o.dwell;
  // Up far enough to see all of it at once, and hold still while it is explained.
  const whole = Math.min(o.width, o.height * 0.77) / o.span;
  o.looks.forEach((l, i) => {
    clock += i ? 0.2 : 1.3;
    looked.push(clock);
    if (i && (l.at || o.looks[i - 1].at)) clock += 1;
    // One place fills the screen, a little above the middle to leave room for the words.
    const near = small / 62;
    const cam = (k: number) => (l.at ? at({ x: l.at.x, y: l.at.y + (o.height * 0.07) / near }, near * k) : at({ x: o.span / 2, y: o.span / 2 + (o.height * 0.01) / whole }, whole * (k + i * 0.015)));
    looked[i] = clock;
    keys.push({ at: clock, cam: cam(1), caption: l.caption });
    clock += l.seconds;
    keys.push({ at: clock, cam: cam(1.015) });
  });
  const depart = clock;
  const follow = (s: (typeof o.stops)[number], t: number): Cam => {
    const q = s.track!(t);
    return at(q, close * q.zoom);
  };
  for (const s of o.stops) {
    clock += s.track ? 1.8 : 1.5;
    reached.push(clock);
    keys.push({ at: clock, cam: s.track ? follow(s, 0.5) : at(s.pos, close), caption: s.caption });
    clock += s.seconds;
    keys.push({ at: clock, cam: s.track ? follow(s, s.seconds + 0.5) : at(s.pos, close * 1.06) });
  }
  const leave = clock;
  keys.push({ at: clock + 1.3, cam: o.land });
  const end = keys[keys.length - 1].at;
  // Never quite still: the drone is going round in a circle the whole time.
  const drift = (i: number, t: number, cam: Cam) => {
    const l = o.looks.findIndex((x, n) => x.at && t >= looked[n] && t < looked[n] + x.seconds);
    if (l < 0 || !keys[i]) return;
    const s = t - looked[l];
    const soft = Math.min(1, s, Math.max(0, o.looks[l].seconds - s));
    cam.x += Math.sin(t * 0.7) * 1.5 * soft;
    cam.y += Math.cos(t * 0.7) * 1.5 * soft;
    cam.scale *= 1 + 0.05 * (s / o.looks[l].seconds) * soft;
  };
  return {
    wide: o.wide,
    step(t, cam) {
      if (t >= end) { Object.assign(cam, o.land); return false; }
      const on = o.stops.findIndex((s, n) => s.track && t >= reached[n] && t < reached[n] + s.seconds);
      if (on >= 0) { Object.assign(cam, follow(o.stops[on], t - reached[on] + 0.5)); return true; }
      const i = Math.max(0, keys.findIndex((k) => k.at > t) - 1);
      const a = keys[i];
      const b = keys[i + 1];
      const k = (t - a.at) / (b.at - a.at);
      const s = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
      cam.scale = a.cam.scale * (b.cam.scale / a.cam.scale) ** s;
      // On the way down the target has to hold still on the screen, so sideways
      // movement is measured in what is visible, not in metres.
      const far = a.cam.scale === b.cam.scale ? s : (1 / a.cam.scale - 1 / cam.scale) / (1 / a.cam.scale - 1 / b.cam.scale);
      const across = Math.abs(Math.log(b.cam.scale / a.cam.scale)) > 1.5 ? far : s;
      cam.x = a.cam.x + (b.cam.x - a.cam.x) * across;
      cam.y = a.cam.y + (b.cam.y - a.cam.y) * across;
      drift(i, t, cam);
      return true;
    },
    caption: (t) => [...keys].reverse().find((k) => k.caption && t >= k.at - (k.at ? 0.45 : 0))?.caption ?? null,
    reveal: (t) => Math.max(0, Math.min(1, (t - leave - 0.1) / 1.1)),
    low: (t) => t > dive - 0.5,
    // Gone again before the teams arrive, so nothing is drawn on top of them.
    shown: (t, i) => Math.max(0, Math.min(1, (t - (looked[i] ?? Infinity) + 0.35) / 1.5)) * (o.stops.length ? Math.max(0, Math.min(1, 1 - (t - depart - 0.3) / 0.6)) : 1),
    over: (t) => t > dive - 0.2 && t < (looked[0] ?? dive + o.dwell) + 0.3,
    drone: (t) => (looked.length ? Math.max(0, Math.min(1, (t - looked[0] + 0.7) / 0.5)) * Math.max(0, Math.min(1, 1 - (t - depart - 0.1) / 0.5)) : 0),
    next: (t) => {
      const i = keys.findIndex((k) => k.caption && k.at > t + 0.05);
      if (i < 0) return null;
      // On to the start of the move there, or all the way if it is moving already.
      return keys[i - 1].at > t ? keys[i - 1].at : keys[i].at;
    },
    part: (t) => {
      const parts = keys.filter((k) => k.caption);
      return [Math.max(1, parts.filter((k) => t >= k.at - (k.at ? 0.45 : 0)).length), parts.length];
    },
    // It starts a moment early, so nobody arrives at an empty street.
    since: (t, i) => t - (reached[i] ?? Infinity) + 0.5,
  };
}
