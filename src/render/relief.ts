/** Hills, drawn the way a map draws them: height lines and a little shade, and cliffs marked. */

import { CLIFF, type TerrainGrid } from '../engine/grid';

const PX = 6;

/** Metres between height lines. Close enough to read a slope, far enough to see the photo. */
export const interval = (rise: number): number => (rise > 60 ? 10 : rise > 24 ? 5 : 2);

export function reliefLayer(grid: TerrainGrid): HTMLCanvasElement | null {
  const g = grid.ground;
  if (!g) return null;
  const n = grid.size;
  const c = document.createElement('canvas');
  c.width = c.height = n * PX;
  const ctx = c.getContext('2d')!;
  const at = (x: number, y: number) => g[grid.idx(Math.max(0, Math.min(n - 1, x)), Math.max(0, Math.min(n - 1, y)))];

  // Shade: light from the top left, as on any printed map.
  const shade = document.createElement('canvas');
  shade.width = shade.height = n;
  const sx = shade.getContext('2d')!;
  const img = sx.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const lit = Math.max(-1, Math.min(1, ((at(x + 1, y) - at(x - 1, y)) + (at(x, y + 1) - at(x, y - 1))) * 0.55));
      const i = (y * n + x) * 4;
      const v = lit > 0 ? 235 : 0;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = Math.abs(lit) * (lit > 0 ? 34 : 74);
    }
  }
  sx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(shade, 0, 0, c.width, c.height);

  // Ground nobody can walk.
  ctx.strokeStyle = 'rgba(255,120,96,0.6)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let y = 0; y < n; y += 2) for (let x = 0; x < n; x += 2) {
    if (grid.inside[grid.idx(x, y)] || grid.steepness(x, y) <= CLIFF) continue;
    ctx.moveTo(x * PX, (y + 1.5) * PX);
    ctx.lineTo((x + 1.5) * PX, y * PX);
  }
  ctx.stroke();

  const rise = Math.max(...g);
  const step = interval(rise);
  const p = (x: number) => (x + 0.5) * PX;
  for (let h = step; h < rise; h += step) {
    const bold = Math.round(h / step) % 5 === 0;
    const labels: Array<{ x: number; y: number; a: number }> = [];
    ctx.beginPath();
    for (let y = 0; y < n - 1; y++) {
      for (let x = 0; x < n - 1; x++) {
        const v = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
        const cut: Array<[number, number]> = [];
        const edge = (a: number, b: number, ax: number, ay: number, bx: number, by: number) => {
          if (v[a] < h === v[b] < h) return;
          const t = (h - v[a]) / (v[b] - v[a]);
          cut.push([p(x + ax + (bx - ax) * t), p(y + ay + (by - ay) * t)]);
        };
        edge(0, 1, 0, 0, 1, 0); edge(1, 2, 1, 0, 1, 1); edge(2, 3, 1, 1, 0, 1); edge(3, 0, 0, 1, 0, 0);
        for (let i = 0; i + 1 < cut.length; i += 2) {
          ctx.moveTo(cut[i][0], cut[i][1]);
          ctx.lineTo(cut[i + 1][0], cut[i + 1][1]);
        }
        if (cut.length === 2 && x % 38 === 20 && y > 6 && y < n - 6) labels.push({ x: cut[0][0], y: cut[0][1], a: Math.atan2(cut[1][1] - cut[0][1], cut[1][0] - cut[0][0]) });
      }
    }
    ctx.strokeStyle = 'rgba(6,14,14,0.4)';
    ctx.lineWidth = bold ? 4 : 3;
    ctx.stroke();
    ctx.strokeStyle = bold ? 'rgba(236,224,190,0.66)' : 'rgba(236,224,190,0.36)';
    ctx.lineWidth = bold ? 1.7 : 1.1;
    ctx.stroke();
    ctx.font = '600 13px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const l of labels.slice(0, 2)) {
      ctx.save();
      ctx.translate(l.x, l.y);
      ctx.rotate(Math.abs(l.a) > Math.PI / 2 ? l.a + Math.PI : l.a);
      ctx.strokeStyle = 'rgba(6,14,14,0.75)';
      ctx.lineWidth = 4;
      ctx.strokeText(`${h}`, 0, 0);
      ctx.fillStyle = 'rgba(240,230,200,0.9)';
      ctx.fillText(`${h}`, 0, 0);
      ctx.restore();
    }
  }
  return c;
}

/** A slope in words, or nothing if it makes no difference. */
export function slopeWords(steep: number): string {
  if (steep > CLIFF) return 'CLIFF. NOBODY CLIMBS THIS';
  if (steep > 0.6) return 'VERY STEEP. LESS THAN HALF SPEED';
  if (steep > 0.3) return 'STEEP. A THIRD SLOWER OR WORSE';
  if (steep > 0.13) return 'A SLOPE. A LITTLE SLOWER';
  return '';
}
