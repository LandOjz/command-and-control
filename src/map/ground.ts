/** From a place on the globe to ground a mission can be fought on. */

import { TerrainGrid } from '../engine/grid';
import { LEVEL_ONE, layoutMission, World, type MissionConfig } from '../engine/world';
import { yardHeights, yardOf } from './battlegrounds';
import type { AreaOfOperations } from './geo';
import { loadHeights } from './heights';
import { isSolid, loadMap, objectiveSpot, settle, toFeature, type MarkedMap } from './maps';
import { fetchTerrain, type TerrainFeature } from './osm';
import { areaOf, type Mission } from './places';

export interface Ground {
  mission: Mission;
  ao: AreaOfOperations;
  grid: TerrainGrid;
  features: TerrainFeature[];
  marked: MarkedMap | null;
  seed: number;
}

export async function loadGround(mission: Mission, note: (text: string) => void = () => {}): Promise<Ground> {
  const ao = areaOf(mission);
  // A map that carries its own ground needs nobody's server to be awake.
  const yard = yardOf(mission.key);
  const marked = yard ? settle(yard.build()) : await loadMap(mission.key);
  const ground = marked?.ground ?? (await fetchTerrain(ao, note, mission.key)).features;
  // Nothing here is invented. A marked map is exactly what somebody drew; an
  // unmarked one is only the buildings, walls and hedges that are really mapped.
  const solid = marked ? marked.objects.map(toFeature) : ground.filter(isSolid);
  const features = [...ground.filter((f) => !isSolid(f)), ...solid];
  const grid = new TerrainGrid(ao.spanMetres);
  grid.rasterise(features);
  if (yard) { grid.raise(yardHeights(yard)); return { mission, ao, grid, features, marked, seed: 7919 }; }
  // Roofs fill the survey in a town, so there only the lie of the land is kept.
  let roofs = 0;
  for (let i = 0; i < grid.kinds.length; i++) if (grid.inside[i] || grid.kindOf(i) === 'building') roofs++;
  grid.raise(await loadHeights(mission.key, ao, roofs > grid.kinds.length * 0.06));
  return { mission, ao, grid, features, marked, seed: Math.floor(Math.abs(mission.lat * 73856093 + mission.lon * 19349663)) >>> 0 };
}

/** A fresh mission on that ground, the same every time for the same settings. */
export function buildWorld(g: Ground, config: Partial<MissionConfig>, seed = g.seed, me: World['me'] = 'blue'): World {
  g.grid.smoke = [];
  const w = new World(g.ao, g.grid, g.features, seed);
  w.me = me;
  layoutMission(w, {
    ...LEVEL_ONE,
    light: g.marked?.setup?.light ?? LEVEL_ONE.light,
    start: g.marked?.setup?.start,
    objective: g.marked ? objectiveSpot(g.marked) : undefined,
    enemy: g.marked?.setup?.enemy,
    ...config,
  });
  return w;
}

/** Changes whenever the drawing does, so old answers about it are not reused. */
export function fingerprint(marked: MarkedMap | null, grid?: TerrainGrid): string {
  const rise = grid?.ground ? Math.max(...grid.ground) : 0;
  if (!marked) return rise > 0 ? `plain-h${Math.round(rise)}` : 'plain';
  // The notes are for people. Changing them does not change the mission.
  const { enemy, ...setup } = marked.setup ?? {} as NonNullable<MarkedMap['setup']>;
  const men = enemy && (enemy.guards.length || enemy.bases.length) ? { enemy: { guards: enemy.guards, bases: enemy.bases } } : {};
  const t = JSON.stringify([marked.span, { ...setup, ...men }, marked.objects]);
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + (rise > 0 ? `h${Math.round(rise)}` : '');
}
