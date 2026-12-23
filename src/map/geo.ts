/**
 * Web Mercator helpers.
 *
 * Everything in the game is ultimately anchored to real coordinates. The chain is:
 *   lat/lon  ->  mercator pixel (at a chosen zoom)  ->  AO-local metres  ->  grid cell
 * Keeping that chain explicit means OSM geometry and satellite imagery land in the
 * same frame without fudge factors.
 */

export const EARTH_CIRCUMFERENCE = 40075016.686;
export const TILE_SIZE = 256;

export interface LatLon {
  lat: number;
  lon: number;
}

/** Metres covered by one screen pixel at a given zoom and latitude. */
export function metresPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom + 8);
}

/** Fractional mercator pixel X at a zoom level. */
export function lonToPixelX(lon: number, zoom: number): number {
  return ((lon + 180) / 360) * TILE_SIZE * Math.pow(2, zoom);
}

/** Fractional mercator pixel Y at a zoom level. */
export function latToPixelY(lat: number, zoom: number): number {
  const phi = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  const y = Math.log(Math.tan(phi) + 1 / Math.cos(phi));
  return (1 - y / Math.PI) * 0.5 * TILE_SIZE * Math.pow(2, zoom);
}

export function pixelXToLon(px: number, zoom: number): number {
  return (px / (TILE_SIZE * Math.pow(2, zoom))) * 360 - 180;
}

export function pixelYToLat(py: number, zoom: number): number {
  const n = Math.PI - (2 * Math.PI * py) / (TILE_SIZE * Math.pow(2, zoom));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/**
 * Choose the zoom level at which an AO of `spanMetres` renders near `targetPx`
 * pixels wide. Satellite coverage thins out past 19 in a lot of the world, so we
 * clamp there and accept a softer image on very small areas.
 */
export function pickZoom(lat: number, spanMetres: number, targetPx = 1024, maxZoom = 19): number {
  for (let z = maxZoom; z >= 13; z--) {
    const px = spanMetres / metresPerPixel(lat, z);
    if (px <= targetPx * 1.35) return z;
  }
  return 13;
}

/**
 * An area of operations: a square patch of the planet, with the transforms needed
 * to move between real coordinates, local metres and imagery pixels.
 *
 * The square can be turned, so its sides line up with the streets instead of with
 * north. Everything past this class works in local metres and never knows.
 */
export class AreaOfOperations {
  readonly centre: LatLon;
  readonly spanMetres: number;
  readonly zoom: number;
  readonly mpp: number;
  /** Radians, clockwise. */
  readonly turn: number;
  /** Mercator pixel coordinates of the middle of the AO at `zoom`. */
  readonly centrePx: number;
  readonly centrePy: number;
  readonly widthPx: number;

  constructor(centre: LatLon, spanMetres: number, targetPx = 1024, zoom?: number, turn = 0) {
    this.centre = { lat: centre.lat, lon: centre.lon };
    this.spanMetres = spanMetres;
    this.turn = turn;
    this.zoom = zoom ?? pickZoom(centre.lat, spanMetres, targetPx);
    this.mpp = metresPerPixel(centre.lat, this.zoom);
    this.widthPx = spanMetres / this.mpp;
    this.centrePx = lonToPixelX(centre.lon, this.zoom);
    this.centrePy = latToPixelY(centre.lat, this.zoom);
  }

  /** Real coordinates -> AO-local metres, x right, y down. */
  toLocalMetres(p: LatLon): { x: number; y: number } {
    const u = (lonToPixelX(p.lon, this.zoom) - this.centrePx) * this.mpp;
    const v = (latToPixelY(p.lat, this.zoom) - this.centrePy) * this.mpp;
    const c = Math.cos(this.turn);
    const s = Math.sin(this.turn);
    return { x: this.spanMetres / 2 + u * c + v * s, y: this.spanMetres / 2 - u * s + v * c };
  }

  /** AO-local metres -> real coordinates. */
  toLatLon(x: number, y: number): LatLon {
    const dx = (x - this.spanMetres / 2) / this.mpp;
    const dy = (y - this.spanMetres / 2) / this.mpp;
    const c = Math.cos(this.turn);
    const s = Math.sin(this.turn);
    return {
      lon: pixelXToLon(this.centrePx + dx * c - dy * s, this.zoom),
      lat: pixelYToLat(this.centrePy + dx * s + dy * c, this.zoom),
    };
  }

  /** Bounding box as Overpass wants it: south, west, north, east. */
  bbox(padMetres = 40): [number, number, number, number] {
    const lo = -padMetres;
    const hi = this.spanMetres + padMetres;
    const at = [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(([x, y]) => this.toLatLon(x, y));
    const lats = at.map((p) => p.lat);
    const lons = at.map((p) => p.lon);
    return [Math.min(...lats), Math.min(...lons), Math.max(...lats), Math.max(...lons)];
  }
}
