/**
 * Every place there is to fight: the shortlist that ships with the game, and the
 * ones the player has framed for themselves.
 */

import missionsJson from '../missions.json';
import { AreaOfOperations, type LatLon } from './geo';
import { loadJson, loadMap, post } from './maps';

export interface Mission {
  key: string;
  name: string;
  where: string;
  lat: number;
  lon: number;
  zoom: number;
  why: string;
  /** Metres along one side. */
  span?: number;
  /** How far the frame is turned from north, in radians, clockwise. */
  turn?: number;
  /** Trees and rocks read off the photo rather than drawn by a person. */
  made?: boolean;
  /** Framed by the player, not from the shortlist. */
  own?: boolean;
  /** Made-up ground with no photo, for trying things out. */
  plain?: boolean;
}

export const SHORTLIST = missionsJson as Mission[];
export const SPAN = 120;
/** Past this the photo costs more memory than the extra sharpness is worth. */
const MAX_PHOTO = 2600;

export const spanOf = (m: { span?: number }): number => m.span ?? SPAN;

export function areaOf(m: Mission, maxZoom = 22, maxPx = MAX_PHOTO): AreaOfOperations {
  let zoom = Math.min(maxZoom, m.zoom);
  let ao = new AreaOfOperations(m, spanOf(m), 1100, zoom, m.turn ?? 0);
  while (ao.widthPx > maxPx && zoom > 15) ao = new AreaOfOperations(m, spanOf(m), 1100, --zoom, m.turn ?? 0);
  return ao;
}

export async function loadPlaces(): Promise<Mission[]> {
  const list = await loadJson<Mission[]>('places');
  return Array.isArray(list) ? list : [];
}

/** Add or replace one place. Reads first, so two tabs do not wipe each other out. */
export async function savePlace(m: Mission): Promise<boolean> {
  const list = await loadPlaces();
  const i = list.findIndex((p) => p.key === m.key);
  if (i >= 0) list[i] = m;
  else list.push(m);
  return post('places', list);
}

/** Takes it off the list. The drawing itself stays on disk in case it was a mistake. */
export async function removePlace(key: string): Promise<boolean> {
  return post('places', (await loadPlaces()).filter((p) => p.key !== key));
}

/** A file name nobody is using yet. */
export async function freshKey(name: string): Promise<string> {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'map';
  const taken = new Set([...SHORTLIST, ...(await loadPlaces())].map((m) => m.key).concat('places', 'shortlist'));
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(key) && !(await loadMap(key))) return key;
  }
}

export interface Found extends LatLon { name: string; where: string }

export async function findPlace(query: string): Promise<Found | null> {
  const m = query.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (m) {
    const lat = +m[1];
    const lon = +m[2];
    return Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon, name: '', where: `${lat.toFixed(3)}, ${lon.toFixed(3)}` } : null;
  }
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=en&q=${encodeURIComponent(query)}`,
      { headers: { Accept: 'application/json' } },
    );
    const [hit] = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
    if (!hit) return null;
    const parts = hit.display_name.split(',').map((s) => s.trim());
    return { lat: +hit.lat, lon: +hit.lon, name: parts[0], where: parts[parts.length - 1] };
  } catch {
    return null;
  }
}
