/**
 * Satellite imagery. Esri World Imagery is used because it needs no API key and
 * covers the whole planet, which keeps the prototype free to run. Swapping in
 * Mapbox or Maxar later is a one-line change to `TILE_SOURCES`.
 *
 * The imagery is decoration only: it is never read back for gameplay. All cover
 * and line-of-sight comes from OSM vectors, so a tainted canvas is harmless.
 */

import { AreaOfOperations, latToPixelY, lonToPixelX, TILE_SIZE, type LatLon } from './geo';

export interface TileSource {
  name: string;
  url: (z: number, x: number, y: number) => string;
  attribution: string;
  maxZoom: number;
}

export const TILE_SOURCES: Record<string, TileSource> = {
  esri: {
    name: 'Esri World Imagery',
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
    attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    maxZoom: 19,
  },
};

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      // Retry once without CORS: we only ever draw these, never sample them.
      const plain = new Image();
      plain.onload = () => resolve(plain);
      plain.onerror = () => resolve(null);
      plain.src = url;
    };
    img.src = url;
  });
}

export interface ImageryResult {
  canvas: HTMLCanvasElement;
  /** Fraction of requested tiles that actually came back. */
  coverage: number;
  attribution: string;
}

/**
 * Compose the tiles covering an AO into one bitmap whose top-left pixel is the
 * AO's top-left corner, so `localMetres / mpp` indexes straight into it.
 */
export async function fetchImagery(
  ao: AreaOfOperations,
  sourceKey = 'esri',
  onProgress?: (done: number, total: number) => void,
): Promise<ImageryResult> {
  const source = TILE_SOURCES[sourceKey];
  const size = Math.ceil(ao.widthPx);
  // A turned frame needs the photo out to its corners, then one turn at the end.
  // Turning tile by tile leaves a hairline along every join.
  const reach = ao.turn ? size * (Math.abs(Math.cos(ao.turn)) + Math.abs(Math.sin(ao.turn))) : size;
  const flat = document.createElement('canvas');
  flat.width = Math.ceil(reach);
  flat.height = flat.width;
  const ctx = flat.getContext('2d')!;
  ctx.fillStyle = '#0d1410';
  ctx.fillRect(0, 0, flat.width, flat.height);
  const originX = ao.centrePx - reach / 2;
  const originY = ao.centrePy - reach / 2;

  const jobs: Array<{ x: number; y: number }> = [];
  for (let ty = Math.floor(originY / TILE_SIZE); ty <= Math.floor((originY + reach) / TILE_SIZE); ty++) {
    for (let tx = Math.floor(originX / TILE_SIZE); tx <= Math.floor((originX + reach) / TILE_SIZE); tx++) jobs.push({ x: tx, y: ty });
  }

  let done = 0;
  let loaded = 0;
  const CONCURRENCY = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const img = await loadImage(source.url(ao.zoom, job.x, job.y));
      if (img) {
        // Whole pixels, or a hairline shows between tiles.
        const dx = Math.round(job.x * TILE_SIZE - originX);
        const dy = Math.round(job.y * TILE_SIZE - originY);
        ctx.drawImage(img, dx, dy);
        loaded++;
      }
      done++;
      onProgress?.(done, jobs.length);
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

  let canvas = flat;
  if (ao.turn) {
    canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const out = canvas.getContext('2d')!;
    out.imageSmoothingQuality = 'high';
    out.translate(size / 2, size / 2);
    out.rotate(-ao.turn);
    out.drawImage(flat, -reach / 2, -reach / 2);
  }

  return { canvas, coverage: jobs.length ? loaded / jobs.length : 0, attribution: source.attribution };
}

/**
 * The sharpest zoom this place really has.
 *
 * Coverage varies enormously: some towns stop at 0.6 m a pixel and some go down
 * to 7 cm. Asking for more than exists returns a blank 'no data' tile with a
 * success code, so the only safe way is to ask what is there first.
 */
export async function sharpestZoom(centre: LatLon, max = 21): Promise<number> {
  for (let z = max; z >= 17; z--) {
    const x = Math.floor(lonToPixelX(centre.lon, z) / TILE_SIZE);
    const y = Math.floor(latToPixelY(centre.lat, z) / TILE_SIZE);
    try {
      const res = await fetch(
        `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tilemap/${z}/${y - 1}/${x - 1}/3/3`,
      );
      const json = (await res.json()) as { data?: number[] };
      if (json.data?.length === 9 && json.data.every(Boolean)) return z;
    } catch {
      return 18;
    }
  }
  return 17;
}
