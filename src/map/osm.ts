/**
 * OpenStreetMap terrain extraction.
 *
 * Satellite imagery tells you what a place looks like; it does not tell you that
 * the dark mass at the treeline will stop a bullet. OSM vector data does. This
 * module pulls the geometry that matters tactically out of Overpass and converts
 * it into AO-local polygons and lines the grid can rasterise.
 */

import { AreaOfOperations } from './geo';

/**
 * Tactical terrain classes.
 *
 * The important split here is HEIGHT, not material. A parked car and a farmhouse
 * wall both stop a bullet, but you can shoot over the car and you cannot shoot
 * through the wall — and until the game knew that difference, taking cover behind
 * anything meant losing the ability to fight, which made cover useless.
 *
 * So: `vehicle`, `lowwall` and `debris` are waist-high things you fight FROM.
 * `building`, `wall`, `shed` and `tree` are full-height things you fight AROUND.
 */
export type FeatureKind =
  | 'building'
  | 'shed'
  | 'wall'
  | 'lowwall'
  | 'fence'
  | 'hedge'
  | 'woods'
  | 'tree'
  | 'scrub'
  | 'water'
  | 'road'
  | 'track'
  | 'field'
  | 'industrial'
  | 'hardstand'
  | 'vehicle'
  | 'floor'
  | 'shell'
  | 'window'
  | 'door'
  | 'stairs'
  | 'debris'
  | 'log'
  | 'rock'
  | 'boulder';

export interface Interior {
  doors: Array<{ x: number; y: number }>;
  windows: Array<{ x: number; y: number }>;
  stairs: Array<{ x: number; y: number }>;
  /** The building the mission is about. */
  objective?: boolean;
}

export interface TerrainFeature {
  kind: FeatureKind;
  /** AO-local metres. */
  points: Array<{ x: number; y: number }>;
  closed: boolean;
  /** Stroke width in metres, for linear features. */
  width: number;
  /** Storeys, for buildings. Decides what can be seen over the roof. */
  floors?: number;
  /** What is inside. A building with at least one door can be entered. */
  inside?: Interior;
  name?: string;
}

interface OverpassElement {
  type: string;
  tags?: Record<string, string>;
  /** Nodes carry their position directly rather than a geometry list. */
  lat?: number;
  lon?: number;
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{ role: string; geometry?: Array<{ lat: number; lon: number }> }>;
}

/**
 * Overpass mirrors, raced in parallel.
 *
 * These are shared public instances with three distinct failure modes, all of
 * which have been seen on this query:
 *
 *   - queueing (the main instance took 30 s, and 502s outright when busy)
 *   - an HTML error page served under a 200
 *   - a regional mirror answering instantly with an empty element list
 *
 * The last one is the dangerous one: it looks like success and wins the race, and
 * the map silently comes back featureless. So a response only counts once it has
 * parsed as JSON AND contains at least one element. An area that is genuinely
 * empty is distinguished from a bad mirror by requiring every endpoint to agree.
 */
const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const CACHE_PREFIX = 'oa.terrain.';
const CACHE_VERSION = 2;

function cacheKey(bbox: [number, number, number, number]): string {
  return CACHE_PREFIX + CACHE_VERSION + '.' + bbox.map((v) => v.toFixed(5)).join(',');
}

function readCache(key: string): OverpassElement[] | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as OverpassElement[]) : null;
  } catch {
    return null;
  }
}

function writeCache(key: string, elements: OverpassElement[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(elements));
  } catch {
    // Quota exceeded: drop the oldest terrain entries and give up quietly.
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
      }
      localStorage.setItem(key, JSON.stringify(elements));
    } catch {
      /* not worth failing the mission over */
    }
  }
}

function buildQuery(bbox: [number, number, number, number]): string {
  const b = bbox.join(',');
  return `[out:json][timeout:50];
(
  way["building"](${b});
  relation["building"](${b});
  way["building:part"](${b});
  way["man_made"~"^(storage_tank|silo|water_tower|tower|works)$"](${b});
  way["barrier"](${b});
  node["barrier"~"^(bollard|block|gate)$"](${b});
  way["natural"~"^(wood|scrub|water|wetland|tree_row|heath|hedge|scree|rock)$"](${b});
  relation["natural"~"^(wood|scrub|water|wetland)$"](${b});
  node["natural"="tree"](${b});
  way["landuse"](${b});
  relation["landuse"~"^(forest|industrial|residential)$"](${b});
  way["amenity"~"^(parking|fuel|shelter)$"](${b});
  way["leisure"~"^(garden|pitch|park|playground)$"](${b});
  way["highway"](${b});
  way["waterway"~"^(river|stream|canal|ditch)$"](${b});
  way["railway"~"^(rail|tram|disused)$"](${b});
);
out body geom;`;
}

/** Map raw OSM tags onto a tactical terrain class. Order matters: first match wins. */
function classify(tags: Record<string, string>): { kind: FeatureKind; width: number } | null {
  // A building small enough to be an outhouse still stops rounds, but it is a
  // thing you fight around rather than a thing you assault.
  if (tags.building && tags.building !== 'no') {
    const small = ['shed', 'hut', 'garage', 'garages', 'carport', 'roof', 'kiosk', 'outbuilding'];
    return { kind: small.includes(tags.building) ? 'shed' : 'building', width: 0 };
  }
  if (tags['building:part']) return { kind: 'building', width: 0 };
  if (tags.man_made) return { kind: 'building', width: 0 };

  if (tags.barrier) {
    switch (tags.barrier) {
      case 'wall':
      case 'city_wall':
        return { kind: 'wall', width: 0.6 };
      case 'retaining_wall':
      case 'kerb':
      case 'block':
      case 'jersey_barrier':
        return { kind: 'lowwall', width: 0.7 };
      case 'fence':
      case 'guard_rail':
      case 'handrail':
        return { kind: 'fence', width: 0.4 };
      case 'hedge':
        return { kind: 'hedge', width: 1.4 };
      case 'bollard':
      case 'gate':
      case 'lift_gate':
        return { kind: 'debris', width: 1.0 };
      default:
        return { kind: 'fence', width: 0.5 };
    }
  }

  if (tags.natural === 'tree') return { kind: 'tree', width: 2.2 };

  switch (tags.natural) {
    case 'wood':
    case 'heath':
      return { kind: 'woods', width: 0 };
    case 'hedge':
      return { kind: 'hedge', width: 1.6 };
    case 'scrub':
    case 'wetland':
      return { kind: 'scrub', width: 0 };
    case 'rock':
    case 'scree':
      return { kind: 'lowwall', width: 0 };
    case 'water':
      return { kind: 'water', width: 0 };
    case 'tree_row':
      return { kind: 'woods', width: 6 };
  }

  // Under the street, or a ditch he can step across: nothing to stop a man.
  if (tags.waterway && (/^(yes|culvert|covered|flooded)$/.test(tags.tunnel ?? '') || /^(ditch|drain)$/.test(tags.waterway))) return null;
  if (tags.waterway) return { kind: 'water', width: tags.waterway === 'river' ? 14 : 4 };
  if (tags.railway) return { kind: 'lowwall', width: 3 };

  // Parking and forecourts are where the vehicles are; the clutter pass needs
  // to know about them even though the surface itself is just hardstanding.
  if (tags.amenity === 'parking' || tags.amenity === 'fuel') {
    return { kind: 'hardstand', width: 0 };
  }
  if (tags.amenity === 'shelter') return { kind: 'shed', width: 0 };

  switch (tags.leisure) {
    case 'garden':
    case 'park':
      return { kind: 'scrub', width: 0 };
    case 'pitch':
    case 'playground':
      return { kind: 'field', width: 0 };
  }

  switch (tags.landuse) {
    case 'forest':
      return { kind: 'woods', width: 0 };
    case 'orchard':
    case 'vineyard':
    case 'allotments':
      return { kind: 'scrub', width: 0 };
    case 'industrial':
    case 'quarry':
    case 'retail':
    case 'commercial':
      return { kind: 'industrial', width: 0 };
    case 'farmyard':
      return { kind: 'hardstand', width: 0 };
    case 'farmland':
    case 'meadow':
    case 'grass':
    case 'village_green':
    case 'residential':
    case 'cemetery':
      return { kind: 'field', width: 0 };
  }

  if (tags.highway) {
    const major = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'service', 'living_street'];
    if (major.includes(tags.highway)) {
      const widths: Record<string, number> = {
        motorway: 16, trunk: 13, primary: 11, secondary: 9, tertiary: 8,
        residential: 6.5, unclassified: 6, service: 4.5, living_street: 5,
      };
      return { kind: 'road', width: widths[tags.highway] ?? 6 };
    }
    return { kind: 'track', width: 2.5 };
  }

  return null;
}

/**
 * Fetch and classify terrain for an AO. Returns an empty list rather than throwing
 * when every mirror is unreachable or rate-limited; the caller decides whether to
 * fall back to a synthetic layout. Successful pulls are cached in localStorage, so
 * replaying a mission is instant.
 */
export async function fetchTerrain(
  ao: AreaOfOperations,
  onStatus?: (text: string) => void,
  bundledKey?: string,
): Promise<{ features: TerrainFeature[]; source: string }> {
  // Shipped areas carry their own geometry. A new player should never be sitting
  // in front of a loading screen because a volunteer-run mirror is busy.
  if (bundledKey) {
    try {
      const res = await fetch(`terrain/${bundledKey}.json`);
      if (res.ok) {
        const elements = (await res.json()) as OverpassElement[];
        if (Array.isArray(elements) && elements.length) {
          return { features: convert(elements, ao), source: 'bundled' };
        }
      }
    } catch {
      // Fall through to the live mirrors.
    }
  }

  const bbox = ao.bbox();
  const key = cacheKey(bbox);

  const cached = readCache(key);
  if (cached) {
    return { features: convert(cached, ao), source: 'cache' };
  }

  const query = buildQuery(bbox);
  const controller = new AbortController();
  let settled = 0;

  const attempt = (endpoint: string): Promise<{ elements: OverpassElement[]; host: string }> =>
    fetch(endpoint, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${new URL(endpoint).host}: HTTP ${res.status}`);
        const text = await res.text();
        // Several mirrors answer with an HTML error page under a 200.
        if (!text.trimStart().startsWith('{')) throw new Error(`${new URL(endpoint).host}: not json`);
        const json = JSON.parse(text) as { elements?: OverpassElement[] };
        if (!Array.isArray(json.elements)) throw new Error(`${new URL(endpoint).host}: no elements`);
        return { elements: json.elements, host: new URL(endpoint).host };
      })
      .finally(() => {
        settled++;
        onStatus?.(`READING TERRAIN ${settled}/${OVERPASS_ENDPOINTS.length}`);
      });

  const attempts = OVERPASS_ENDPOINTS.map(attempt);
  // Swallow rejections so an abandoned request never surfaces as unhandled.
  const quiet = attempts.map((p) => p.catch(() => null));

  const withContent = attempts.map((p) =>
    p.then((r) => {
      if (!r.elements.length) throw new Error(`${r.host}: empty result`);
      return r;
    }),
  );

  const timeout = <T>(ms: number): Promise<T> =>
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

  try {
    const winner = await Promise.race([Promise.any(withContent), timeout<never>(50_000)]);
    controller.abort();
    writeCache(key, winner.elements);
    return { features: convert(winner.elements, ao), source: winner.host };
  } catch (err) {
    // Mirrors fail often enough that this is information, not an incident.
    console.warn('[terrain] no mirror returned content:', (err as AggregateError)?.errors?.map(String) ?? err);
    // Nobody returned content. Either the area really is empty, or every mirror
    // failed; those deserve different messages to the player.
    let answered: { elements: OverpassElement[]; host: string } | null = null;
    try {
      const all = await Promise.race([Promise.all(quiet), timeout<Array<null>>(8_000)]);
      answered = all.find((r): r is { elements: OverpassElement[]; host: string } => r !== null) ?? null;
    } catch {
      /* fall through to unavailable */
    }
    controller.abort();
    if (answered) {
      writeCache(key, answered.elements);
      return { features: [], source: `${answered.host} (no data here)` };
    }
    return { features: [], source: 'unavailable' };
  }
}

function convert(elements: OverpassElement[], ao: AreaOfOperations): TerrainFeature[] {
  const out: TerrainFeature[] = [];

  const push = (geom: Array<{ lat: number; lon: number }>, tags: Record<string, string>) => {
    const cls = classify(tags);
    if (!cls || geom.length < 2) return;
    const points = geom.map((g) => ao.toLocalMetres(g));
    // Drop anything entirely outside the playable square plus a margin.
    const margin = 60;
    const inside = points.some(
      (p) => p.x > -margin && p.y > -margin && p.x < ao.spanMetres + margin && p.y < ao.spanMetres + margin,
    );
    if (!inside) return;

    const first = points[0];
    const last = points[points.length - 1];
    const closed = points.length > 3 && Math.hypot(first.x - last.x, first.y - last.y) < 0.5;

    out.push({ kind: cls.kind, points, closed, width: cls.width, name: tags.name });
  };

  for (const el of elements) {
    const tags = el.tags ?? {};
    // A standalone node — a street tree, a bollard — is a point of cover, drawn
    // as a short stroke of its own width. These are most of the small stuff a
    // player can see in the imagery and could never previously use.
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      push(
        [{ lat: el.lat, lon: el.lon }, { lat: el.lat + 1e-6, lon: el.lon }],
        tags,
      );
      continue;
    }
    if (el.geometry) push(el.geometry, tags);
    if (el.members) {
      for (const m of el.members) {
        if (m.geometry && (m.role === 'outer' || m.role === '')) push(m.geometry, tags);
      }
    }
  }

  // Draw large area features first so buildings and walls rasterise on top of them.
  // Small, hard things must land on top of the big soft areas they sit in, or a
  // car parked on a road gets painted over by the road.
  const priority: Record<FeatureKind, number> = {
    field: 0, industrial: 1, hardstand: 2, scrub: 3, woods: 4, water: 5,
    road: 6, track: 7, hedge: 8, fence: 9,
    log: 0, rock: 0, boulder: 0, debris: 10, lowwall: 11, tree: 12, vehicle: 13,
    floor: 20, shell: 21, window: 22, door: 23, stairs: 24,
    wall: 14, shed: 15, building: 16,
  };
  out.sort((a, b) => priority[a.kind] - priority[b.kind]);
  return out;
}
