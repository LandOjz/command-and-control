/** The names and numbers a military order is written in. All of it comes from the map. */

export const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Degrees, minutes and seconds, the way a pilot is given them. */
export function dms(lat: number, lon: number): string {
  const one = (v: number, wide: number, pos: string, neg: string) => {
    const s = Math.round(Math.abs(v) * 3600);
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(Math.floor(s / 3600), wide)}°${p(Math.floor(s / 60) % 60)}′${p(s % 60)}″${v < 0 ? neg : pos}`;
  };
  return `${one(lat, 2, 'N', 'S')} ${one(lon, 3, 'E', 'W')}`;
}

const FIRST = ['IRON', 'SILENT', 'BROKEN', 'COPPER', 'WINTER', 'HOLLOW', 'CRIMSON', 'NORTHERN', 'STEADY', 'BLACK', 'DISTANT', 'GRANITE', 'PALE', 'BITTER', 'RISING', 'LONG'];
const SECOND = ['LANTERN', 'HARBOR', 'ANVIL', 'SPARROW', 'COMPASS', 'ORCHARD', 'HAMMER', 'RAVEN', 'BRIDGE', 'TIMBER', 'VIPER', 'BEACON', 'CANYON', 'THISTLE', 'ARROW', 'FURNACE'];

/** Every map and mission type keeps the same operation name for good. */
export function operation(key: string): string {
  let h = 5381;
  for (const c of key) h = (Math.imul(h, 33) ^ c.charCodeAt(0)) >>> 0;
  return `OPERATION ${FIRST[h % 16]} ${SECOND[(h >>> 7) % 16]}`;
}
