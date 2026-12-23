/**
 * Hand-marked maps.
 *
 * What stops a bullet is decided by a person looking at the photograph, not
 * guessed. A map is a list of things somebody drew: structure you go around,
 * cover you fight from, and greenery that hides you and nothing more. Once a
 * place has a saved map, that list is the only source of solid objects in it.
 */

import type { Light } from '../engine/world';
import type { EnemyPlan } from '../engine/types';
import type { FeatureKind, TerrainFeature } from './osm';

export type ObjectType = 'building' | 'wall' | 'car' | 'lowwall' | 'crate' | 'shape' | 'hedge' | 'tree' | 'woods' | 'fence' | 'log' | 'rock' | 'boulder';

export interface MapObject {
  type: ObjectType;
  /** Metres from the map's top-left corner. */
  points: Array<{ x: number; y: number }>;
  /** Buildings only: storeys, and what somebody cut into the walls. */
  floors?: number;
  doors?: Array<{ x: number; y: number }>;
  windows?: Array<{ x: number; y: number }>;
  stairs?: Array<{ x: number; y: number }>;
  /** The building the mission is about. At most one per map. */
  objective?: boolean;
}

/** What the mission is, as opposed to what the ground is. */
export interface MissionSetup {
  light: Light;
  /** Where the player's team begins. Left out, the game picks the best-hidden side. */
  start?: { x: number; y: number };
  /** An objective that is a place, not a building. */
  objective?: { x: number; y: number };
  /** Where the enemy is and what they do. Left out, the game decides. */
  enemy?: EnemyPlan;
}

export interface MarkedMap {
  version: 1;
  key: string;
  span: number;
  objects: MapObject[];
  setup?: MissionSetup;
  /** Roads, grass and water, kept with the map so playing it never needs the internet for them. */
  ground?: TerrainFeature[];
}

export type ObjectClass = 'structure' | 'cover' | 'soft' | 'wire';

export const OBJECTS: Record<ObjectType, {
  label: string;
  cls: ObjectClass;
  kind: FeatureKind;
  /** How it is drawn: an outline, a line of clicks, or one click. */
  shape: 'area' | 'line' | 'point';
  width: number;
}> = {
  building: { label: 'BUILDING', cls: 'structure', kind: 'building', shape: 'area', width: 0 },
  wall: { label: 'HIGH WALL', cls: 'structure', kind: 'wall', shape: 'line', width: 0.8 },
  car: { label: 'CAR', cls: 'cover', kind: 'vehicle', shape: 'line', width: 1.9 },
  lowwall: { label: 'LOW WALL', cls: 'cover', kind: 'lowwall', shape: 'line', width: 0.8 },
  crate: { label: 'CRATE / BIN', cls: 'cover', kind: 'debris', shape: 'point', width: 1.6 },
  shape: { label: 'ANY SHAPE', cls: 'cover', kind: 'debris', shape: 'area', width: 0 },
  log: { label: 'FALLEN TREE', cls: 'cover', kind: 'log', shape: 'line', width: 1.1 },
  rock: { label: 'ROCK', cls: 'cover', kind: 'rock', shape: 'point', width: 2.2 },
  boulder: { label: 'BIG ROCK', cls: 'structure', kind: 'boulder', shape: 'area', width: 0 },
  hedge: { label: 'HEDGE', cls: 'soft', kind: 'hedge', shape: 'line', width: 1.4 },
  tree: { label: 'TREE', cls: 'soft', kind: 'tree', shape: 'point', width: 2.4 },
  woods: { label: 'TREES / BUSHES', cls: 'soft', kind: 'woods', shape: 'area', width: 0 },
  fence: { label: 'FENCE', cls: 'wire', kind: 'fence', shape: 'line', width: 0.5 },
};

/** Everything that blocks, protects or hides. These come from the marked map, never from a guess. */
const SOLID: FeatureKind[] = ['building', 'shed', 'wall', 'lowwall', 'fence', 'hedge', 'tree', 'vehicle', 'debris', 'woods', 'log', 'rock', 'boulder'];

export const isSolid = (f: TerrainFeature): boolean => SOLID.includes(f.kind);

export function toFeature(o: MapObject): TerrainFeature {
  const def = OBJECTS[o.type];
  if (def.shape === 'point') {
    const p = o.points[0];
    return { kind: def.kind, points: [{ x: p.x - 0.05, y: p.y }, { x: p.x + 0.05, y: p.y }], closed: false, width: def.width };
  }
  const f: TerrainFeature = { kind: def.kind, points: o.points, closed: def.shape === 'area', width: def.width };
  if (o.type === 'building') {
    f.floors = o.floors;
    if (o.doors?.length) f.inside = { doors: o.doors, windows: o.windows ?? [], stairs: o.stairs ?? [], objective: o.objective };
  }
  return f;
}

/** A mapped row of trees is a line; markup wants an area, so give it some width. */
function ribbon(line: Array<{ x: number; y: number }>, half: number): Array<{ x: number; y: number }> {
  const side = (s: number) => line.map((p, i) => {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(line.length - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: +(p.x - ((b.y - a.y) / l) * half * s).toFixed(2), y: +(p.y + ((b.x - a.x) / l) * half * s).toFixed(2) };
  });
  return [...side(1), ...side(-1).reverse()];
}

/** Starting point for a place nobody has marked yet: the real mapped buildings and trees. */
export function fromTerrain(features: TerrainFeature[], span: number): MapObject[] {
  const out: MapObject[] = [];
  const near = (p: { x: number; y: number }) => p.x > -5 && p.y > -5 && p.x < span + 5 && p.y < span + 5;
  for (const f of features) {
    if (!f.points.some(near)) continue;
    const points = f.points.map((p) => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) }));
    if ((f.kind === 'building' || f.kind === 'shed') && f.closed) out.push({ type: 'building', points });
    else if (f.kind === 'wall') out.push({ type: 'wall', points });
    else if (f.kind === 'lowwall') out.push({ type: 'lowwall', points });
    else if (f.kind === 'hedge') out.push({ type: 'hedge', points });
    else if (f.kind === 'fence') out.push({ type: 'fence', points });
    else if (f.kind === 'woods' && f.closed) out.push({ type: 'woods', points });
    else if (f.kind === 'woods') out.push({ type: 'woods', points: ribbon(points, 1.8) });
    else if (f.kind === 'tree') out.push({ type: 'tree', points: [points[0]] });
  }
  return out;
}

export async function loadJson<T>(key: string): Promise<T | null> {
  try {
    const res = await fetch(`maps/${key}.json?t=${Date.now()}`);
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    return (await res.json()) as T | null;
  } catch {
    return null;
  }
}

/** Which places somebody has drawn. One small file, however many places there are. */
export async function drawnKeys(): Promise<Set<string>> {
  return new Set((await loadJson<string[]>('index')) ?? []);
}

export async function loadMap(key: string): Promise<MarkedMap | null> {
  const m = await loadJson<MarkedMap>(key);
  return m && Array.isArray(m.objects) ? settle(m) : null;
}

/**
 * An objective dropped first and then built around means the building. Left as a
 * spot, the house would stand empty and could be won from the yard.
 */
export function settle(m: MarkedMap): MarkedMap {
  const at = m.setup?.objective;
  const home = at && m.objects.find((o) => o.type === 'building' && o.doors?.length && within(at, o.points));
  if (!home) return m;
  for (const o of m.objects) delete o.objective;
  home.objective = true;
  delete m.setup!.objective;
  return m;
}

function within(p: { x: number; y: number }, poly: Array<{ x: number; y: number }>): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** The objective as a spot on the ground, when it is not a building you can go into. */
export function objectiveSpot(map: MarkedMap): { x: number; y: number } | undefined {
  if (map.setup?.objective) return map.setup.objective;
  const b = map.objects.find((o) => o.objective && !o.doors?.length);
  if (!b) return undefined;
  const n = b.points.length;
  return { x: b.points.reduce((s, p) => s + p.x, 0) / n, y: b.points.reduce((s, p) => s + p.y, 0) / n };
}

export async function post(key: string, body: unknown): Promise<boolean> {
  try {
    const res = await fetch(`api/maps/${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Overwatch': 'editor' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export const saveMap = (map: MarkedMap): Promise<boolean> => post(map.key, map);

/** Which shortlisted places the owner wants to keep. */
export type Picks = Record<string, 'keep' | 'drop'>;

export async function loadPicks(): Promise<Picks> {
  return (await loadJson<Picks>('shortlist')) ?? {};
}

export const savePicks = (picks: Picks): Promise<boolean> => post('shortlist', picks);
