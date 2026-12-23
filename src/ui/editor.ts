/**
 * Map markup.
 *
 * The person looking at the photo decides what is there. Structure stops
 * everything, cover is something you shoot over, greenery only hides you, and a
 * building opens up the moment somebody gives it a door.
 */

import { sharpen } from '../map/sharpen';
import { DEFAULT_FLOORS, nearestWall, TerrainGrid } from '../engine/grid';
import { LEVEL_ONE, layoutMission, World, type Light } from '../engine/world';
import type { AreaOfOperations } from '../map/geo';
import {
  fromTerrain, isSolid, loadMap, objectiveSpot, OBJECTS, saveMap, toFeature,
  type MapObject, type MissionSetup, type ObjectClass, type ObjectType,
} from '../map/maps';
import { fetchTerrain, type TerrainFeature } from '../map/osm';
import { areaOf, type Mission } from '../map/places';
import { fetchImagery } from '../map/tiles';
import { createFoePlan, type FoeTool } from './foeplan';

type Pt = { x: number; y: number };
type Opening = 'doors' | 'windows' | 'stairs';
type Tool = ObjectType | Opening | FoeTool | 'select' | 'goal' | 'start';

const COLOUR: Record<ObjectClass, string> = { structure: '255,176,80', cover: '70,225,245', soft: '110,230,130', wire: '240,244,236' };
const INSIDE = '255,255,255';
const MISSION = '255,120,120';
const GROUPS: Array<{ title: string; note: string; colour: string; tools: Array<[Tool, string]> }> = [
  { title: 'THE MISSION', note: '', colour: MISSION, tools: [['goal', 'OBJECTIVE'], ['start', 'YOUR START']] },
  { title: 'THE ENEMY', note: '', colour: '255,90,106', tools: [['guard', 'GUARD'], ['base', 'BASE']] },
  { title: 'STRUCTURE', note: 'Blocks walking, sight and bullets', colour: COLOUR.structure, tools: [['building', 'BUILDING'], ['wall', 'HIGH WALL'], ['boulder', 'BIG ROCK']] },
  { title: 'INSIDE A BUILDING', note: 'A door makes it enterable', colour: INSIDE, tools: [['doors', 'DOOR'], ['windows', 'WINDOW'], ['stairs', 'STAIRS']] },
  { title: 'COVER', note: 'Kneel behind it and shoot over it', colour: COLOUR.cover, tools: [['car', 'CAR'], ['lowwall', 'LOW WALL'], ['crate', 'CRATE'], ['rock', 'ROCK'], ['log', 'FALLEN TREE'], ['shape', 'ANY SHAPE']] },
  { title: 'GREENERY', note: 'Hides you, stops nothing', colour: COLOUR.soft, tools: [['hedge', 'HEDGE'], ['tree', 'TREE'], ['woods', 'BUSHES']] },
  { title: 'FENCES', note: 'Seen and shot through. Men can climb it, badly exposed', colour: COLOUR.wire, tools: [['fence', 'FENCE']] },
];
const AREA = 'Click each corner, then the first one again. Or drag along one side, move out to set the depth, and click.';
const HOW: Partial<Record<Tool, string>> & { area: string; line: string; point: string } = {
  area: AREA,
  line: 'Click along it. Enter or double-click to finish.',
  point: 'Click to place one.',
  car: 'Click to drop a car. Drag along it to set the angle; the next cars keep it. Q and E turn it.',
  doors: 'Click a building wall to cut a door. The building can then be entered.',
  windows: 'Click a building wall to cut a window. It goes on every floor.',
  stairs: 'Click inside a building. Stairs join all its floors.',
  goal: 'Click a building to make it the objective, or click open ground to make that spot the objective. Click it again to clear it.',
  start: 'Click where your team begins. Delete puts it back to automatic, which picks the best-hidden side.',
  guard: 'Click to post a guard, and drag to point him the way he looks. Click one to give him a patrol, a weapon and what he does when it starts. They stay hidden from you when you play.',
  base: 'Click where they wait, then click along the way they come. In an attack they are reinforcements. In Defend they are the attack.',
  select: 'Click a shape to pick it. Drag a corner to reshape, a small dot to add a corner, the ring to rotate. Double-click a corner to remove it. With nothing picked, arrow keys slide the whole map.',
};
const LIGHTS: Array<[Light, string]> = [['day', 'DAY'], ['dusk', 'DUSK'], ['night', 'NIGHT']];
const CAR_LENGTH = 4.4;
const OPENINGS: Opening[] = ['doors', 'windows', 'stairs'];

type Grab =
  | { kind: 'body' }
  | { kind: 'corner'; i: number }
  | { kind: 'rotate' }
  | { kind: 'opening'; which: Opening; i: number };

export function createEditor(root: HTMLElement, hooks: { play(m: Mission): void; back(m: Mission | null): void }) {
  root.innerHTML = `
    <aside class="ed-side">
      <button class="ed-back">← ALL MAPS</button>
      <h2 class="ed-name"></h2>
      <button data-tool="select" class="ed-tool wide"><kbd>S</kbd>SELECT AND RESHAPE</button>
      ${GROUPS.map((g) => `<div class="${g.title === 'THE ENEMY' || g.tools[0][0] === 'goal' ? '' : 'ed-build'}"><h3 style="color:rgb(${g.colour})">${g.title}</h3><div class="ed-tools">` +
        g.tools.map(([t, label]) => `<button data-tool="${t}" class="ed-tool" style="--c:rgb(${g.colour})"><kbd></kbd>${label}<em></em></button>`).join('') + '</div>' + (g.tools[0][0] === 'goal' ? `<div class="ed-light">${LIGHTS.map(([l, t]) => `<button data-light="${l}">${t}</button>`).join('')}</div>` : '') + '</div>').join('')}
      <div class="ed-foe" hidden>
        <span class="ed-foe-n"></span>
        <button class="ed-foe-fill">START FROM THE GAME'S GUARDS</button>
        <div class="ed-card foe" hidden></div>
        <textarea class="ed-notes" rows="4" placeholder="Your ideas for this enemy, in your own words. Saved with the map."></textarea>
        <button class="ed-foe-out">BACK TO WALLS AND CARS</button>
      </div>
      <div class="ed-how"></div>
      <div class="ed-row even ed-build"><button class="ed-mapped">GET BUILDINGS</button><button class="ed-clear">CLEAR BUILDINGS</button></div>
      <div class="ed-row"><button class="ed-undo">UNDO</button><button class="ed-hide">HIDE OUTLINES</button></div>
      <button class="ed-save">SAVE MAP</button>
      <button class="ed-play">SAVE AND PLAY</button>
      <div class="ed-status"></div>
    </aside>
    <div class="ed-stage"><canvas></canvas><div class="ed-card" hidden></div><div class="ed-load"></div></div>`;

  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const canvas = $<HTMLCanvasElement>('canvas');
  const ctx = canvas.getContext('2d')!;
  const card = $('.ed-card:not(.foe)');
  const toolButtons = [...root.querySelectorAll<HTMLButtonElement>('.ed-tool')];
  const order = GROUPS.slice(2).flatMap((g) => g.tools.map(([t]) => t));
  for (const b of toolButtons) {
    const i = order.indexOf(b.dataset.tool as Tool);
    if (b.dataset.tool === 'goal') b.querySelector('kbd')!.textContent = 'O';
    else if (b.dataset.tool === 'start') b.querySelector('kbd')!.textContent = 'T';
    else if (b.dataset.tool === 'guard') b.querySelector('kbd')!.textContent = 'G';
    else if (b.dataset.tool === 'base') b.querySelector('kbd')!.textContent = 'B';
    else if (i >= 0 && i < 9) b.querySelector('kbd')!.textContent = String(i + 1);
    else if (i >= 9) b.querySelector('kbd')!.remove();
    b.onclick = () => setTool(b.dataset.tool as Tool);
  }

  let mission: Mission | null = null;
  let ao: AreaOfOperations;
  let photo: HTMLCanvasElement | null = null;
  let objects: MapObject[] = [];
  let setup: MissionSetup = { light: 'day' };
  let ground: TerrainFeature[] | undefined;
  let history: string[] = [];
  let dirty = false;
  let tool: Tool = 'car';
  let draft: Pt[] = [];
  /** First side of a box, waiting for its depth. */
  let side: [Pt, Pt] | null = null;
  let angle = 0;
  let mouse: Pt | null = null;
  let picked = -1;
  let pickedOpening: { which: Opening; i: number } | null = null;
  let hidden = false;
  let cam = { x: 60, y: 60, scale: 6 };
  let press: { at: Pt; sx: number; sy: number; pan: boolean; grab: Grab | null; from: MapObject | null; moved: boolean; saved: boolean } | null = null;
  let isOpen = false;

  const isOpening = (t: Tool): t is Opening => (OPENINGS as string[]).includes(t);
  const isFoe = (t: Tool): t is FoeTool => t === 'guard' || t === 'base';
  const drawTool = (): ObjectType | null => (tool === 'select' || tool === 'goal' || tool === 'start' || isFoe(tool) || isOpening(tool) ? null : tool);
  const isArea = (): boolean => { const t = drawTool(); return !!t && OBJECTS[t].shape === 'area'; };
  const status = (t: string) => { $('.ed-status').textContent = t; };
  const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
  const remember = () => { history.push(JSON.stringify({ objects, setup })); if (history.length > 200) history.shift(); };
  const foes = createFoePlan({
    ctx, card: $('.ed-card.foe'), toScreen: (p) => toScreen(p), scale: () => cam.scale, span: () => ao.spanMetres,
    plan: () => setup.enemy, edit: () => (setup.enemy ??= { guards: [], bases: [] }),
    remember: () => remember(), changed: () => changed(), status: (t) => status(t),
    house: (p) => objects.find((o) => o.type === 'building' && inside(p, o.points)),
  });
  const notes = $<HTMLTextAreaElement>('.ed-notes');
  notes.oninput = () => { (setup.enemy ??= { guards: [], bases: [] }).notes = notes.value; dirty = true; status('Unsaved changes'); };
  const changed = () => { dirty = true; status('Unsaved changes'); counts(); lights(); inspector(); draw(); };

  function lights(): void {
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-light]')) b.classList.toggle('on', b.dataset.light === setup.light);
  }

  function counts(): void {
    for (const b of toolButtons) {
      const em = b.querySelector('em');
      const t = b.dataset.tool as Tool;
      if (!em) continue;
      if (isFoe(t)) { em.textContent = String(foes.count(t) || ''); continue; }
      if (t === 'goal' || t === 'start') {
        em.textContent = (t === 'start' ? setup.start : setup.objective ?? objects.some((o) => o.objective)) ? '✓' : '';
        continue;
      }
      const n = isOpening(t) ? objects.reduce((s, o) => s + (o[t]?.length ?? 0), 0) : objects.filter((o) => o.type === t).length;
      em.textContent = String(n || '');
    }
  }

  function setTool(t: Tool): void {
    finish();
    side = null;
    tool = t;
    foes.drop();
    picked = -1;
    pickedOpening = null;
    for (const b of toolButtons) b.classList.toggle('on', b.dataset.tool === t);
    const d = drawTool();
    const about = GROUPS.find((g) => g.tools.some(([x]) => x === t))?.note;
    $('.ed-foe').hidden = !isFoe(t);
    root.classList.toggle('foes', isFoe(t));
    if (isFoe(t)) requestAnimationFrame(walk);
    $('.ed-how').textContent = [about && `${about}.`, HOW[t] ?? HOW[OBJECTS[d!]?.shape]].filter(Boolean).join(' ');
    inspector();
    draw();
  }

  // ------------------------------------------------------------ geometry
  const toMap = (e: MouseEvent): Pt => {
    const r = canvas.getBoundingClientRect();
    return { x: cam.x + (e.clientX - r.left - r.width / 2) / cam.scale, y: cam.y + (e.clientY - r.top - r.height / 2) / cam.scale };
  };
  const toScreen = (p: Pt): Pt => ({
    x: (p.x - cam.x) * cam.scale + canvas.clientWidth / 2,
    y: (p.y - cam.y) * cam.scale + canvas.clientHeight / 2,
  });
  const round = (p: Pt): Pt => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) });
  const near = (a: Pt, b: Pt, px: number) => Math.hypot(a.x - b.x, a.y - b.y) < px / cam.scale;
  const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const middle = (o: MapObject): Pt => {
    const xs = o.points.map((p) => p.x);
    const ys = o.points.map((p) => p.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  };
  /** Move every part of a thing together, doors and stairs included. */
  const mapAll = (o: MapObject, fn: (p: Pt) => Pt): MapObject => {
    const out: MapObject = { ...o, points: o.points.map((p) => round(fn(p))) };
    for (const k of OPENINGS) if (o[k]) out[k] = o[k]!.map((p) => round(fn(p)));
    return out;
  };
  const spin = (o: MapObject, by: number): MapObject => {
    const c = middle(o);
    const cos = Math.cos(by);
    const sin = Math.sin(by);
    return mapAll(o, (p) => ({ x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin, y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos }));
  };
  /** After a wall moves, keep doors and windows on it. */
  const reseat = (o: MapObject): MapObject => {
    const out = { ...o };
    for (const k of ['doors', 'windows'] as const) if (o[k]) out[k] = o[k]!.map((p) => round(nearestWall(o.points, p)));
    return out;
  };
  const carAt = (p: Pt, a: number): MapObject => ({
    type: 'car',
    points: [
      round({ x: p.x - (Math.cos(a) * CAR_LENGTH) / 2, y: p.y - (Math.sin(a) * CAR_LENGTH) / 2 }),
      round({ x: p.x + (Math.cos(a) * CAR_LENGTH) / 2, y: p.y + (Math.sin(a) * CAR_LENGTH) / 2 }),
    ],
  });
  /** A box from one side and how far out the mouse is, at whatever angle the side has. */
  const boxFrom = ([a, b]: [Pt, Pt], to: Pt): Pt[] => {
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / l;
    const ny = (b.x - a.x) / l;
    const d = (to.x - a.x) * nx + (to.y - a.y) * ny;
    return [a, b, { x: b.x + nx * d, y: b.y + ny * d }, { x: a.x + nx * d, y: a.y + ny * d }];
  };
  const segDist = (p: Pt, a: Pt, b: Pt): number => {
    const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l)) : 0;
    return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
  };
  const inside = (p: Pt, poly: Pt[]): boolean => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if (poly[i].y > p.y !== poly[j].y > p.y &&
        p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
    }
    return c;
  };

  function hit(p: Pt): number {
    const slack = 5 / cam.scale;
    // Small things sit on top of big ones, so look at areas last.
    const ids = objects.map((_, i) => i).sort((a, b) => Number(OBJECTS[objects[a].type].shape === 'area') - Number(OBJECTS[objects[b].type].shape === 'area') || b - a);
    for (const i of ids) {
      const o = objects[i];
      const def = OBJECTS[o.type];
      if (def.shape === 'area' && inside(p, o.points)) return i;
      const reach = def.width / 2 + slack;
      if (def.shape === 'point' && Math.hypot(p.x - o.points[0].x, p.y - o.points[0].y) < reach) return i;
      if (def.shape === 'line') for (let k = 1; k < o.points.length; k++) if (segDist(p, o.points[k - 1], o.points[k]) < reach) return i;
    }
    return -1;
  }

  const edges = (o: MapObject): Array<[Pt, Pt, number]> => {
    const n = o.points.length;
    const last = OBJECTS[o.type].shape === 'area' ? n : n - 1;
    return Array.from({ length: last }, (_, i) => [o.points[i], o.points[(i + 1) % n], i + 1]);
  };
  const reshapes = (o: MapObject) => o.type !== 'car' && OBJECTS[o.type].shape !== 'point';
  const rotateAt = (o: MapObject): Pt => {
    const c = middle(o);
    return { x: c.x, y: Math.min(...o.points.map((p) => p.y)) - 26 / cam.scale };
  };

  /** Which handle of the picked thing is under the mouse. */
  function handleAt(p: Pt): Grab | null {
    const o = objects[picked];
    if (!o) return null;
    if (OBJECTS[o.type].shape !== 'point' && near(p, rotateAt(o), 12)) return { kind: 'rotate' };
    for (const which of OPENINGS) {
      const i = (o[which] ?? []).findIndex((q) => near(p, q, 10));
      if (i >= 0) return { kind: 'opening', which, i };
    }
    if (o.type === 'car' || reshapes(o)) {
      const i = o.points.findIndex((q) => near(p, q, 10));
      if (i >= 0) return { kind: 'corner', i };
    }
    if (reshapes(o)) {
      for (const [a, b, at] of edges(o)) {
        if (near(p, mid(a, b), 8)) {
          remember();
          o.points.splice(at, 0, round(mid(a, b)));
          return { kind: 'corner', i: at };
        }
      }
    }
    return null;
  }

  /** The building a door, window or staircase here would belong to, and exactly where it goes. */
  function openingAt(which: Opening, p: Pt): { b: number; at: Pt; nx: number; ny: number } | null {
    let best: { b: number; at: Pt; nx: number; ny: number; d: number } | null = null;
    objects.forEach((o, b) => {
      if (o.type !== 'building') return;
      if (which === 'stairs') {
        const w = nearestWall(o.points, p);
        if (inside(p, o.points) && w.d > 1.5 && (!best || w.d < best.d)) best = { b, at: p, nx: 0, ny: 1, d: w.d };
        return;
      }
      const w = nearestWall(o.points, p);
      // Terraced houses share walls; go with the house the mouse is in.
      const d = w.d - (inside(p, o.points) ? 0.5 : 0);
      if (w.d < 2.5 && (!best || d < best.d)) best = { b, at: { x: w.x, y: w.y }, nx: w.nx, ny: w.ny, d };
    });
    return best;
  }

  // ------------------------------------------------------------ edits
  function add(points: Pt[]): void {
    remember();
    objects.push({ type: drawTool()!, points: points.map(round) });
    changed();
  }

  function finish(): void {
    const t = drawTool();
    if (!t || !draft.length) { draft = []; return; }
    const need = OBJECTS[t].shape === 'area' ? 3 : 2;
    const pts = draft.filter((p, i) => !i || Math.hypot(p.x - draft[i - 1].x, p.y - draft[i - 1].y) > 0.15);
    draft = [];
    if (pts.length < need) { draw(); return; }
    add(pts);
  }

  let turned = 0;
  function turn(by: number): void {
    if (tool === 'select' && picked >= 0) {
      if (performance.now() - turned > 900) remember();
      turned = performance.now();
      objects[picked] = spin(objects[picked], by);
      changed();
    } else {
      angle += by;
      draw();
    }
  }

  /** Arrow keys move the picked thing, or everything when nothing is picked. */
  let nudged = 0;
  function nudge(k: string): void {
    const by = { arrowleft: [-0.25, 0], arrowright: [0.25, 0], arrowup: [0, -0.25], arrowdown: [0, 0.25] }[k];
    if (!by) return;
    // One undo step for a run of taps, not one per tap.
    if (performance.now() - nudged > 900) remember();
    nudged = performance.now();
    const move = (o: MapObject) => mapAll(o, (p) => ({ x: p.x + by[0], y: p.y + by[1] }));
    if (picked >= 0) objects[picked] = move(objects[picked]);
    else objects = objects.map(move);
    changed();
  }

  function undo(): void {
    if (side) { side = null; draw(); return; }
    if (draft.length) { draft.pop(); draw(); return; }
    const prev = history.pop();
    if (!prev) return;
    ({ objects, setup } = JSON.parse(prev) as { objects: MapObject[]; setup: MissionSetup });
    // Undo is for the drawing. Nobody wants a paragraph taken back with it.
    if (notes.value) (setup.enemy ??= { guards: [], bases: [] }).notes = notes.value;
    picked = -1;
    pickedOpening = null;
    changed();
  }

  function remove(): void {
    if (tool === 'start' || tool === 'goal') {
      remember();
      if (tool === 'start') delete setup.start;
      else { delete setup.objective; for (const o of objects) delete o.objective; }
      changed();
      return;
    }
    if (picked < 0) return;
    remember();
    if (pickedOpening) {
      objects[picked][pickedOpening.which]!.splice(pickedOpening.i, 1);
      pickedOpening = null;
    } else {
      objects.splice(picked, 1);
      picked = -1;
    }
    changed();
  }

  async function save(): Promise<boolean> {
    finish();
    if (!mission) return false;
    const ok = await saveMap({ version: 1, key: mission.key, span: ao.spanMetres, objects, setup, ground });
    if (ok) dirty = false;
    status(ok ? `Saved. ${trouble() ?? `${objects.length} objects`}` : 'Not saved. Is the dev server running?');
    return ok;
  }

  /** The first thing about this map that would spoil the mission, in plain words. */
  function trouble(): string | null {
    const spot = objectiveSpot({ version: 1, key: '', span: ao.spanMetres, objects, setup });
    const goal = objects.find((o) => o.objective);
    const close = setup.start ? (setup.enemy?.guards ?? []).findIndex((g) => Math.hypot(g.at.x - setup.start!.x, g.at.y - setup.start!.y) < 28) : -1;
    if (close >= 0) return `Guard ${close + 1} is right next to your start.`;
    const lost = (setup.enemy?.guards ?? []).findIndex((g) => g.does === 'back' && !g.back);
    if (lost >= 0) return `Guard ${lost + 1} falls back but has no second spot yet.`;
    if (!spot && !goal) return 'No objective picked, so the game will choose one.';
    const at = spot ?? middle(goal!);
    if (setup.start && Math.hypot(setup.start.x - at.x, setup.start.y - at.y) < 45) return 'Your start is very close to the objective.';
    const grid = new TerrainGrid(ao.spanMetres);
    grid.rasterise([...(ground ?? []).filter((f) => !isSolid(f)), ...objects.map(toFeature)]);
    if (goal && !spot) {
      let open = false;
      for (let i = 0; i < grid.inside.length && !open; i++) {
        const id = grid.inside[i];
        open = id > 0 && grid.buildings[id].objective && grid.canReach(i % grid.size, Math.floor(i / grid.size));
      }
      if (!open) return 'Nobody can get into the objective. Is something blocking the door?';
    }
    return goal && spot ? 'The objective has no door, so it is won from outside it.' : null;
  }

  /** Is this side of a building up against another one? */
  const shared = (a: Pt, b: Pt): boolean => {
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const m = mid(a, b);
    return [1, -1].some((s) => {
      const q = { x: m.x - ((b.y - a.y) / l) * 0.9 * s, y: m.y + ((b.x - a.x) / l) * 0.9 * s };
      return objects.some((o, i) => i !== picked && o.type === 'building' && inside(q, o.points));
    });
  };

  function windowsFor(o: MapObject): Pt[] {
    const out: Pt[] = [];
    for (const [a, b] of edges(o)) {
      if (shared(a, b)) continue;
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.floor((l - 1) / 3.2);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const p = round({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        if (!(o.doors ?? []).some((d) => Math.hypot(d.x - p.x, d.y - p.y) < 1.8)) out.push(p);
      }
    }
    return out;
  }

  /** A door on the longest free side, stairs in the deepest part, windows all round. */
  function quickFit(): void {
    const o = objects[picked];
    const free = edges(o).filter(([a, b]) => !shared(a, b));
    const len = ([a, b]: [Pt, Pt, number]) => Math.hypot(b.x - a.x, b.y - a.y);
    const best = [...(free.length ? free : edges(o))].sort((a, b) => len(b) - len(a))[0];
    remember();
    if (!o.doors?.length) o.doors = [round(mid(best[0], best[1]))];
    if ((o.floors ?? DEFAULT_FLOORS) > 1 && !o.stairs?.length) {
      const xs = o.points.map((p) => p.x);
      const ys = o.points.map((p) => p.y);
      let deep: Pt | null = null;
      let d = 1.5;
      for (let y = Math.min(...ys); y < Math.max(...ys); y += 0.5) {
        for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.5) {
          if (!inside({ x, y }, o.points)) continue;
          const w = nearestWall(o.points, { x, y }).d;
          if (w > d) { d = w; deep = { x, y }; }
        }
      }
      if (deep) o.stairs = [round(deep)];
    }
    o.windows = windowsFor(o);
    changed();
  }

  /** Bring in the really-mapped buildings that are not drawn yet. */
  function addMapped(features: TerrainFeature[], keep: (o: MapObject) => boolean = () => true): number {
    const now = objects.filter((o) => o.type === 'building');
    const extra = fromTerrain(features, ao.spanMetres).filter((o) => {
      const c = middle(o);
      return keep(o) && !now.some((b) => inside(c, b.points)) && (o.type === 'building' || !objects.some((b) => b.type === o.type && near(middle(b), c, 12)));
    });
    objects.push(...extra);
    return extra.length;
  }

  /** The little card for the picked building: floors, and windows in one go. */
  function inspector(): void {
    foeNote();
    foes.card();
    if (isFoe(tool)) { card.hidden = true; return; }
    const o = objects[picked];
    card.hidden = !o || o.type !== 'building';
    if (card.hidden || !o) return;
    const floors = o.floors ?? DEFAULT_FLOORS;
    const missing = !o.doors?.length ? 'Solid. Add a door to open it up.'
      : floors > 1 && !o.stairs?.length ? 'Add stairs to reach the upper floors.'
      : 'Can be entered.';
    card.innerHTML = `<b>BUILDING</b><span>${missing}</span>
      <div class="ed-floors">FLOORS ${[1, 2, 3, 4].map((n) => `<button data-f="${n}" class="${n === floors ? 'on' : ''}">${n}</button>`).join('')}</div>
      <button data-a="fit">QUICK FIT: DOOR, STAIRS, WINDOWS</button>
      <button data-a="windows">WINDOWS ALL ROUND</button>
      <button data-a="goal" class="${o.objective ? 'on' : ''}">${o.objective ? '✓ THE OBJECTIVE' : 'MAKE THIS THE OBJECTIVE'}</button>
      <button data-a="clear">REMOVE DOORS, WINDOWS, STAIRS</button>`;
    for (const b of card.querySelectorAll<HTMLButtonElement>('[data-f]')) {
      b.onclick = () => { remember(); objects[picked].floors = +b.dataset.f!; changed(); };
    }
    card.querySelector<HTMLElement>('[data-a=fit]')!.onclick = quickFit;
    card.querySelector<HTMLElement>('[data-a=windows]')!.onclick = () => {
      remember();
      objects[picked].windows = windowsFor(o);
      changed();
    };
    card.querySelector<HTMLElement>('[data-a=goal]')!.onclick = () => {
      remember();
      const on = !objects[picked].objective;
      for (const b of objects) delete b.objective;
      delete setup.objective;
      if (on) objects[picked].objective = true;
      changed();
    };
    card.querySelector<HTMLElement>('[data-a=clear]')!.onclick = () => {
      remember();
      for (const k of OPENINGS) delete objects[picked][k];
      pickedOpening = null;
      changed();
    };
  }

  // ------------------------------------------------------------ input
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    const at = toMap(e);
    const pan = e.button !== 0 || e.altKey;
    press = { at, sx: e.clientX, sy: e.clientY, pan, grab: null, from: null, moved: false, saved: false };
    if (!pan && isFoe(tool)) { foes.down(tool, at); return; }
    if (pan || tool !== 'select') return;
    const before = history.length;
    press.grab = handleAt(at);
    press.saved = history.length > before;
    if (!press.grab) {
      picked = hit(at);
      if (picked >= 0) press.grab = { kind: 'body' };
    }
    pickedOpening = press.grab?.kind === 'opening' ? { which: press.grab.which, i: press.grab.i } : null;
    if (picked >= 0) press.from = copy(objects[picked]);
    inspector();
    draw();
  });
  window.addEventListener('mousemove', (e) => {
    if (!isOpen) return;
    mouse = toMap(e);
    if (press) {
      if (Math.hypot(e.clientX - press.sx, e.clientY - press.sy) > 4) press.moved = true;
      if (press.pan) {
        cam.x -= e.movementX / cam.scale;
        cam.y -= e.movementY / cam.scale;
      } else if (isFoe(tool)) {
        if (press.moved) foes.move(mouse);
      } else if (press.moved && tool === 'car') {
        angle = Math.atan2(mouse.y - press.at.y, mouse.x - press.at.x);
      } else if (press.moved && press.grab && press.from && picked >= 0) {
        if (!press.saved) { remember(); press.saved = true; }
        const g = press.grab;
        const o = press.from;
        const to = mouse;
        const start = press.at;
        if (g.kind === 'body') {
          objects[picked] = mapAll(o, (p) => ({ x: p.x + to.x - start.x, y: p.y + to.y - start.y }));
        } else if (g.kind === 'rotate') {
          const c = middle(o);
          objects[picked] = spin(o, Math.atan2(to.y - c.y, to.x - c.x) - Math.atan2(start.y - c.y, start.x - c.x));
        } else if (g.kind === 'corner') {
          objects[picked] = reseat({ ...copy(o), points: o.points.map((p, i) => (i === g.i ? round(to) : p)) });
        } else {
          const n = copy(o);
          if (g.which !== 'stairs') n[g.which]![g.i] = round(nearestWall(o.points, to));
          else if (inside(to, o.points)) n.stairs![g.i] = round(to);
          objects[picked] = n;
        }
        dirty = true;
        status('Unsaved changes');
      }
    }
    draw();
  });
  window.addEventListener('mouseup', (e) => {
    if (!isOpen || !press) return;
    const p = press;
    press = null;
    foes.up();
    if (p.pan || tool === 'select' || isFoe(tool)) return;
    const at = toMap(e);
    if (tool === 'goal' || tool === 'start') {
      const on = (q: Pt) => q.x > 0 && q.y > 0 && q.x < ao.spanMetres && q.y < ao.spanMetres;
      if (!on(at)) { status('Click inside the photo'); return; }
      remember();
      if (tool === 'start') setup.start = round(at);
      else {
        const b = objects.find((o) => o.type === 'building' && inside(at, o.points));
        const clear = b ? b.objective : setup.objective && near(setup.objective, at, 16);
        delete setup.objective;
        for (const o of objects) delete o.objective;
        if (b && !clear) b.objective = true;
        else if (!clear) setup.objective = round(at);
      }
      changed();
      return;
    }
    if (isOpening(tool)) {
      const o = openingAt(tool, at);
      if (!o) { status(tool === 'stairs' ? 'Click inside a building, away from the walls' : 'Click on a building wall'); return; }
      remember();
      (objects[o.b][tool] ??= []).push(round(o.at));
      changed();
      return;
    }
    if (tool === 'car') {
      remember();
      objects.push(carAt(p.moved ? mid(p.at, at) : at, angle));
      changed();
      return;
    }
    const t = drawTool()!;
    if (OBJECTS[t].shape === 'point') { add([at]); return; }
    if (side) {
      const pts = boxFrom(side, at);
      if (Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y) > 0.5) { side = null; add(pts); }
      return;
    }
    if (isArea() && !draft.length && p.moved && Math.hypot(at.x - p.at.x, at.y - p.at.y) > 1) {
      side = [p.at, at];
      draw();
      return;
    }
    if (isArea() && draft.length >= 3 && near(draft[0], at, 10)) { finish(); return; }
    draft.push(at);
    draw();
  });
  canvas.addEventListener('dblclick', (e) => {
    if (isFoe(tool)) return;
    if (tool !== 'select') { finish(); return; }
    const o = objects[picked];
    if (!o || !reshapes(o)) return;
    const i = o.points.findIndex((q) => near(toMap(e), q, 10));
    if (i < 0 || o.points.length <= (OBJECTS[o.type].shape === 'area' ? 3 : 2)) return;
    remember();
    objects[picked] = reseat({ ...o, points: o.points.filter((_, k) => k !== i) });
    changed();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const before = toMap(e);
    cam.scale = Math.max(3, Math.min(60, cam.scale * Math.exp(-e.deltaY * 0.0016)));
    const after = toMap(e);
    cam.x += before.x - after.x;
    cam.y += before.y - after.y;
    draw();
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    if (e.target instanceof HTMLTextAreaElement) { if (e.key === 'Escape') e.target.blur(); return; }
    const k = e.key.toLowerCase();
    const cmd = e.metaKey || e.ctrlKey;
    if (cmd && k === 'z') undo();
    else if (cmd && k === 's') void save();
    else if (cmd) return;
    else if (k.length === 1 && k >= '1' && k <= '9') setTool(order[+k - 1]);
    else if (k === 's') setTool('select');
    else if (k === 'o') setTool('goal');
    else if (k === 'g') setTool('guard');
    else if (k === 'b') setTool('base');
    else if (isFoe(tool) && foes.key(k)) draw();
    else if (k === 't') setTool('start');
    else if (k === 'enter') finish();
    else if (k === 'escape') { draft = []; side = null; picked = -1; pickedOpening = null; inspector(); draw(); }
    else if (k === 'delete' || k === 'backspace') { if (draft.length || side) undo(); else remove(); }
    else if (k === 'q') turn(-Math.PI / 36);
    else if (k === 'e') turn(Math.PI / 36);
    else if (k.startsWith('arrow')) nudge(k);
    else if (k === 'h') toggleHide();
    else return;
    e.preventDefault();
  });

  /** Keeps the walkers walking while the enemy is being drawn. */
  let ticking = false;
  function walk(): void {
    if (ticking) return;
    ticking = true;
    const step = () => {
      if (!isOpen || !isFoe(tool)) { ticking = false; return; }
      draw();
      requestAnimationFrame(step);
    };
    step();
  }

  function foeNote(): void {
    const e = setup.enemy;
    const g = e?.guards.length ?? 0;
    const b = e?.bases.reduce((n, q) => n + q.men, 0) ?? 0;
    $('.ed-foe-n').textContent = g || b
      ? `${g ? `${g} guard${g > 1 ? 's' : ''}` : 'The game places the guards'}${b ? `, ${b} more in ${e!.bases.length > 1 ? `${e!.bases.length} bases` : 'a base'}` : ''}.`
      : 'Nobody drawn yet, so the game places four guards by itself.';
    $('.ed-foe-fill').hidden = g > 0;
  }

  /** Whatever the game would have done here by itself, as something to change. */
  $('.ed-foe-fill').onclick = () => {
    const grid = new TerrainGrid(ao.spanMetres);
    const features = [...(ground ?? []).filter((f) => !isSolid(f)), ...objects.map(toFeature)];
    grid.rasterise(features);
    const seed = Math.floor(Math.abs(mission!.lat * 73856093 + mission!.lon * 19349663)) >>> 0;
    const w = new World(ao, grid, features, seed);
    layoutMission(w, { ...LEVEL_ONE, light: setup.light, start: setup.start, objective: objectiveSpot({ version: 1, key: '', span: ao.spanMetres, objects, setup }) });
    remember();
    const plan = (setup.enemy ??= { guards: [], bases: [] });
    const at = (p: Pt & { f?: number }) => ({ ...round(p), ...(p.f ? { f: p.f } : {}) });
    plan.guards = w.side('red').map((u) => ({
      at: at(u.pos), look: +u.heading.toFixed(3), weapon: u.weapon.id === 'lmg' ? 'lmg' as const : 'ak_worn' as const, does: 'hold' as const,
      ...(u.ai?.route.length ? { patrol: u.ai.route.map(at) } : {}),
    }));
    changed();
    status('These are the guards you have been playing against. Move them, or click one to change what he does.');
  };

  function toggleHide(): void {
    hidden = !hidden;
    $('.ed-hide').textContent = hidden ? 'SHOW OUTLINES' : 'HIDE OUTLINES';
    draw();
  }
  $('.ed-foe-out').onclick = () => setTool('select');
  $('.ed-undo').onclick = undo;
  $('.ed-hide').onclick = toggleHide;
  $('.ed-save').onclick = () => void save();
  $('.ed-play').onclick = async () => { if (await save()) hooks.play(mission!); };
  $('.ed-back').onclick = async () => { if (dirty && !(await save())) return; hooks.back(mission); };
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-light]')) {
    b.onclick = () => { remember(); setup.light = b.dataset.light as Light; changed(); };
  }
  $('.ed-clear').onclick = () => {
    remember();
    objects = objects.filter((o) => o.type !== 'building');
    picked = -1;
    changed();
    status('Buildings cleared. Undo brings them back.');
  };
  $('.ed-mapped').onclick = async () => {
    const m = mission;
    status('Getting the mapped buildings. This can take a minute.');
    const got = await fetchTerrain(ao, undefined, m?.key);
    if (mission !== m) return;
    if (got.source === 'unavailable') { status('The building map is busy. Try again in a minute, or draw them.'); return; }
    remember();
    ground ??= got.features.filter((f) => !isSolid(f));
    const n = addMapped(got.features);
    changed();
    status(n ? `Added ${n}` : 'Nothing new to add');
  };

  // ------------------------------------------------------------ drawing
  function path(pts: Pt[], close: boolean): void {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (close) ctx.closePath();
  }

  function opening(which: Opening, at: Pt, nx: number, ny: number, on: boolean): void {
    const p = toScreen(at);
    if (which === 'stairs') {
      const r = 1.1 * cam.scale;
      ctx.fillStyle = on ? '#fff' : 'rgba(10,24,28,0.85)';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(p.x - r, p.y - r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = on ? '#0a181c' : '#fff';
      for (const k of [-0.5, 0, 0.5]) path([{ x: p.x - r, y: p.y + r * k }, { x: p.x + r, y: p.y + r * k }], false), ctx.stroke();
      return;
    }
    const half = (which === 'doors' ? 0.75 : 0.65) * cam.scale;
    path([{ x: p.x - ny * -half, y: p.y - nx * half }, { x: p.x + ny * -half, y: p.y + nx * half }], false);
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(5,16,18,0.95)';
    ctx.lineWidth = Math.max(7, 0.9 * cam.scale);
    ctx.stroke();
    ctx.strokeStyle = on ? '#ff5a6a' : which === 'doors' ? '#fff' : `rgb(${COLOUR.cover})`;
    ctx.lineWidth = Math.max(4, 0.5 * cam.scale);
    ctx.stroke();
  }

  function shape(o: MapObject, on: boolean): void {
    const def = OBJECTS[o.type];
    const c = COLOUR[def.cls];
    const pts = o.points.map(toScreen);
    if (def.shape === 'point') {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, (def.width / 2) * cam.scale, 0, Math.PI * 2);
    } else if (def.shape === 'area') {
      path(pts, true);
    } else if (o.type === 'car') {
      const [a, b] = pts;
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = (-(b.y - a.y) / l) * (def.width / 2) * cam.scale;
      const ny = ((b.x - a.x) / l) * (def.width / 2) * cam.scale;
      path([{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }], true);
    } else {
      path(pts, false);
      ctx.strokeStyle = on ? '#fff' : `rgba(${c},0.95)`;
      ctx.lineWidth = Math.max(3, def.width * cam.scale);
      ctx.lineCap = 'round';
      ctx.stroke();
      return;
    }
    const enterable = !!o.doors?.length;
    ctx.fillStyle = enterable ? 'rgba(12,28,32,0.62)' : `rgba(${c},${on ? 0.3 : 0.22})`;
    ctx.fill();
    ctx.strokeStyle = on ? '#fff' : `rgba(${c},1)`;
    ctx.lineWidth = on ? 2.5 : enterable ? 2.6 : 1.8;
    ctx.stroke();
    if (o.objective) {
      const at = toScreen(middle(o));
      ctx.font = '800 12px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = `rgb(${COLOUR.structure})`;
      ctx.fillText('OBJECTIVE', at.x, at.y - 4);
    }
    for (const which of OPENINGS) {
      (o[which] ?? []).forEach((p, i) => {
        const w = which === 'stairs' ? { nx: 0, ny: 1 } : nearestWall(o.points, p);
        opening(which, p, w.nx, w.ny, on && pickedOpening?.which === which && pickedOpening.i === i);
      });
    }
  }

  /** The mission markers: where you start, and an objective that is not a building. */
  function flag(at: Pt, label: string, colour: string, ring: number): void {
    const p = toScreen(at);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(9, ring * cam.scale), 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${colour},0.22)`;
    ctx.fill();
    ctx.strokeStyle = `rgb(${colour})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.font = '800 12px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#02090b';
    ctx.lineJoin = 'round';
    ctx.strokeText(label, p.x, p.y + 4);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, p.x, p.y + 4);
  }

  function handles(o: MapObject): void {
    if (OBJECTS[o.type].shape === 'point') return;
    const dot = (p: Pt, r: number, fill: string) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = '#04181c';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    const rot = toScreen(rotateAt(o));
    const top = toScreen(middle(o));
    path([rot, { x: rot.x, y: Math.min(top.y, rot.y + 26) }], false);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(rot.x, rot.y, 8, 0.6, Math.PI * 2 - 0.3);
    ctx.strokeStyle = '#04181c';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = '#5ad1ff';
    ctx.lineWidth = 3;
    ctx.stroke();
    if (reshapes(o)) for (const [a, b] of edges(o)) dot(toScreen(mid(a, b)), 3.5, 'rgba(255,255,255,0.65)');
    for (const p of o.points) dot(toScreen(p), 5.5, '#fff');
  }

  function draw(): void {
    if (!isOpen) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05100f';
    ctx.fillRect(0, 0, w, h);
    if (!photo) return;
    const o = toScreen({ x: 0, y: 0 });
    const size = ao.spanMetres * cam.scale;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(photo, o.x, o.y, size, size);
    if (!hidden) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(o.x, o.y, size, size);
      ctx.clip();
      objects.forEach((ob, i) => { if (i !== picked) shape(ob, false); });
      ctx.restore();
      if (setup.objective) flag(setup.objective, 'OBJECTIVE', COLOUR.structure, 8);
      if (setup.start) flag(setup.start, 'START', '90,209,255', 5);
      if (objects[picked]) { shape(objects[picked], true); handles(objects[picked]); }
      foes.draw(isFoe(tool), mouse, performance.now());
    }

    if (mouse && !press?.pan && tool !== 'select' && !isFoe(tool)) {
      ctx.globalAlpha = 0.75;
      if (tool === 'start') flag(mouse, 'START', '90,209,255', 5);
      else if (tool === 'goal') {
        const m = mouse;
        const b = objects.find((q) => q.type === 'building' && inside(m, q.points));
        if (b) shape(b, true);
        else flag(mouse, 'OBJECTIVE', COLOUR.structure, 8);
      } else if (isOpening(tool)) {
        const at = openingAt(tool, mouse);
        if (at) opening(tool, at.at, at.nx, at.ny, false);
      } else if (tool === 'car') {
        shape(carAt(press?.moved ? mid(press.at, mouse) : mouse, angle), true);
      } else if (OBJECTS[tool].shape === 'point') {
        shape({ type: tool, points: [mouse] }, true);
      } else if (side) {
        shape({ type: tool, points: boxFrom(side, mouse) }, true);
      } else if (isArea() && press?.moved && !draft.length) {
        path([press.at, mouse].map(toScreen), false);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    if (draft.length) {
      path([...draft, ...(mouse ? [mouse] : [])].map(toScreen), false);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
      for (const p of draft.map(toScreen)) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
      }
    }
  }
  new ResizeObserver(() => draw()).observe(canvas);

  return {
    /** `was` is the frame before it was moved, so newly uncovered ground can be filled in. */
    async show(m: Mission, was?: Mission): Promise<void> {
      root.hidden = false;
      isOpen = true;
      mission = m;
      photo = null;
      objects = [];
      setup = { light: 'day' };
      ground = undefined;
      history = [];
      draft = [];
      side = null;
      dirty = false;
      picked = -1;
      $('.ed-name').textContent = m.name;
      const load = $('.ed-load');
      load.hidden = false;
      load.textContent = 'LOADING PHOTO';
      status('');
      const area = areaOf(m);
      ao = area;
      const saved = await loadMap(m.key);
      const terrain = saved?.ground ? null : fetchTerrain(area, undefined, m.key);
      const img = await fetchImagery(area, 'esri', (d, t) => { load.textContent = `LOADING PHOTO ${d}/${t}`; });
      if (mission !== m || !isOpen) return;
      photo = sharpen(img.canvas);
      load.hidden = true;
      const c = area.spanMetres / 2;
      cam = { x: c, y: c, scale: (Math.min(canvas.clientWidth, canvas.clientHeight) / area.spanMetres) * 0.98 };
      if (saved) {
        objects = saved.objects;
        setup = saved.setup ?? { light: 'day' };
        ground = saved.ground;
        status(`Loaded your map · ${objects.length} objects`);
      }
      notes.value = setup.enemy?.notes ?? '';
      counts();
      lights();
      setTool('select');
      if (!terrain) return;

      // The building map comes from volunteer servers that can take a minute. The
      // photo is up already, so there is no reason to sit behind a loading screen.
      if (!saved) status('Getting the mapped buildings. You can start now.');
      const got = await terrain;
      if (mission !== m || !isOpen) return;
      if (got.source === 'unavailable') {
        if (!saved || was) status('Building outlines are not available right now. Press GET BUILDINGS to try again, or draw them.');
        return;
      }
      ground = got.features.filter((f) => !isSolid(f));
      if (!saved) {
        const n = addMapped(got.features);
        dirty = n > 0;
        status(n ? `${n} mapped objects loaded. Pick the objective, then add what you can see.` : 'Nothing is mapped here, so draw the buildings yourself.');
      } else if (was) {
        const before = areaOf(was);
        const uncovered = (o: MapObject) => {
          const p = middle(o);
          const q = before.toLocalMetres(area.toLatLon(p.x, p.y));
          return q.x < 0 || q.y < 0 || q.x > before.spanMetres || q.y > before.spanMetres;
        };
        const n = addMapped(got.features, uncovered);
        dirty = true;
        status(n ? `Moved. ${n} more buildings came into the frame.` : 'Moved.');
      }
      counts();
      draw();
    },
    hide(): void {
      root.hidden = true;
      isOpen = false;
      mission = null;
    },
  };
}
