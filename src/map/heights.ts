/**
 * The real shape of the ground.
 *
 * Heights come from the public "terrarium" elevation tiles, which cover the whole
 * planet at roughly 10 to 30 metres of real detail. That is enough for hills,
 * valleys and terraces, and not enough for a ditch, so nothing here pretends to
 * know about ditches. In towns the survey also saw the roofs, so a town keeps its
 * overall slope and loses the bumps.
 *
 * Once worked out, a map's heights are kept beside it as a small file. Both sides
 * of a match, and every replay, then stand on exactly the same ground.
 */

import { latToPixelY, lonToPixelX, TILE_SIZE, type AreaOfOperations } from './geo';
import { loadJson, post } from './maps';

const Z = 14;
/** Metres between samples in a saved file. */
const STEP = 4;
/** A place that rises less than this from one side to the other is played flat. */
const WORTH = 8;

export interface Heights {
  /** Which piece of the planet this is. If the map is moved, it no longer fits. */
  at: string;
  span: number;
  /** Samples along one side, and their heights in tenths of a metre above the lowest. Empty where flat. */
  n: number;
  dm: number[];
  /** Metres from the lowest point to the highest, as surveyed. */
  rise: number;
}

const place = (ao: AreaOfOperations) => [ao.centre.lat.toFixed(5), ao.centre.lon.toFixed(5), ao.spanMetres, ao.turn.toFixed(3)].join(',');
const fileFor = (key: string) => `heights-${key}`.slice(0, 60);

/** One tile as metres above the sea. */
async function tile(x: number, y: number): Promise<Float32Array> {
  const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`);
  if (!res.ok) throw new Error('no heights');
  // The colours are numbers, so nothing may correct them on the way in.
  const img = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = c.height = TILE_SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
  const out = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return out;
}

/** How much wider than the map to look in a town, so one big roof is not taken for a hill. */
const WIDE = 4;

/** The best smooth surface through the samples: a slope with one bend in each direction. Returns the middle of it. */
function surface(h: Float64Array, n: number): Float64Array {
  const row = (i: number) => {
    const x = ((i % n) / (n - 1)) * 2 - 1;
    const y = (((i / n) | 0) / (n - 1)) * 2 - 1;
    return [1, x, y, x * x, x * y, y * y];
  };
  const a = Array.from({ length: 6 }, () => new Array<number>(7).fill(0));
  for (let i = 0; i < h.length; i++) {
    const r = row(i);
    for (let j = 0; j < 6; j++) { for (let k = 0; k < 6; k++) a[j][k] += r[j] * r[k]; a[j][6] += r[j] * h[i]; }
  }
  for (let j = 0; j < 6; j++) {
    let p = j;
    for (let k = j + 1; k < 6; k++) if (Math.abs(a[k][j]) > Math.abs(a[p][j])) p = k;
    [a[j], a[p]] = [a[p], a[j]];
    for (let k = 0; k < 6; k++) {
      if (k === j) continue;
      const f = a[k][j] / a[j][j];
      for (let m = j; m < 7; m++) a[k][m] -= f * a[j][m];
    }
  }
  return h.map((_, i) => {
    const x = (((i % n) / (n - 1)) * 2 - 1) / WIDE;
    const y = ((((i / n) | 0) / (n - 1)) * 2 - 1) / WIDE;
    return [1, x, y, x * x, x * y, y * y].reduce((s, v, j) => s + (v * a[j][6]) / a[j][j], 0);
  });
}

async function survey(ao: AreaOfOperations, builtUp: boolean): Promise<Heights> {
  const n = Math.round(ao.spanMetres / STEP) + 1;
  const at: Array<{ x: number; y: number }> = [];
  const wide = builtUp ? WIDE : 1;
  const metres = (i: number) => ((i / (n - 1) - 0.5) * wide + 0.5) * ao.spanMetres;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = ao.toLatLon(metres(i), metres(j));
      at.push({ x: lonToPixelX(p.lon, Z) - 0.5, y: latToPixelY(p.lat, Z) - 0.5 });
    }
  }
  const tiles = new Map<string, Promise<Float32Array>>();
  const read = async (x: number, y: number) => {
    const [tx, ty] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
    const k = `${tx}/${ty}`;
    if (!tiles.has(k)) tiles.set(k, tile(tx, ty));
    return (await tiles.get(k)!)[(y - ty * TILE_SIZE) * TILE_SIZE + (x - tx * TILE_SIZE)];
  };
  let h = new Float64Array(n * n);
  for (let i = 0; i < at.length; i++) {
    const [x0, y0] = [Math.floor(at[i].x), Math.floor(at[i].y)];
    const [u, v] = [at[i].x - x0, at[i].y - y0];
    // Smooth weights, or every sample line of the survey shows up as a crease.
    const [su, sv] = [u * u * (3 - 2 * u), v * v * (3 - 2 * v)];
    const [a, b, c, d] = await Promise.all([read(x0, y0), read(x0 + 1, y0), read(x0, y0 + 1), read(x0 + 1, y0 + 1)]);
    h[i] = (a * (1 - su) + b * su) * (1 - sv) + (c * (1 - su) + d * su) * sv;
  }
  if (builtUp) h = surface(h, n) as Float64Array<ArrayBuffer>;
  const low = Math.min(...h);
  const rise = Math.max(...h) - low;
  return {
    at: place(ao), span: ao.spanMetres, n, rise: +rise.toFixed(1),
    dm: rise < WORTH ? [] : Array.from(h, (v) => Math.round((v - low) * 10)),
  };
}

/** One height for every square metre of the map, or null for a flat one. */
function spread(s: Heights, size: number): Float32Array | null {
  if (!s.dm.length) return null;
  const out = new Float32Array(size * size);
  const k = (s.n - 1) / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [fx, fy] = [(x + 0.5) * k, (y + 0.5) * k];
      const [i, j] = [Math.min(s.n - 2, Math.floor(fx)), Math.min(s.n - 2, Math.floor(fy))];
      const [u, v] = [fx - i, fy - j];
      const q = (a: number, b: number) => s.dm[(j + b) * s.n + i + a];
      out[y * size + x] = ((q(0, 0) * (1 - u) + q(1, 0) * u) * (1 - v) + (q(0, 1) * (1 - u) + q(1, 1) * u) * v) / 10;
    }
  }
  return out;
}

/** Heights for a map, from its file or else from the survey. Null means flat, or that nobody could be asked. */
export async function loadHeights(key: string, ao: AreaOfOperations, builtUp: boolean): Promise<Float32Array | null> {
  let s = await loadJson<Heights>(fileFor(key));
  if (!s || s.at !== place(ao)) {
    try { s = await survey(ao, builtUp); } catch { return null; }
    void post(fileFor(key), s);
  }
  return spread(s, ao.spanMetres);
}
