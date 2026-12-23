/**
 * The picture under a battleground, where there is no photo to show.
 *
 * Deliberately simple: a flat colour for each thing, big shapes, a ten metre grid to
 * judge distance by. The coloured outlines that say what stops a bullet are drawn on
 * top by the renderer, the same as on any other map.
 */

import { toFeature, type MapObject, type MarkedMap } from '../map/maps';

const CARS = ['#b9bdc0', '#5d666d', '#8c3d36', '#3e5872', '#d9d6cc', '#2f3336'];

export function drawPlain(m: MarkedMap, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const k = size / m.span;
  g.scale(k, k);
  g.fillStyle = '#56624b';
  g.fillRect(0, 0, m.span, m.span);
  const trace = (pts: Array<{ x: number; y: number }>, close = false) => {
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    if (close) g.closePath();
  };
  g.lineCap = g.lineJoin = 'round';
  for (const f of m.ground ?? []) {
    trace(f.points, f.closed);
    const colour = { road: '#77797a', hardstand: '#6d7072', track: '#83755a', field: '#6b7048', water: '#35566b' }[f.kind as string] ?? '#5d6950';
    g.fillStyle = g.strokeStyle = colour;
    if (f.closed) g.fill();
    else { g.lineWidth = f.width; g.stroke(); }
  }
  g.strokeStyle = 'rgba(255,255,255,0.055)';
  g.lineWidth = 0.12;
  for (let i = 10; i < m.span; i += 10) { trace([{ x: i, y: 0 }, { x: i, y: m.span }]); g.stroke(); trace([{ x: 0, y: i }, { x: m.span, y: i }]); g.stroke(); }

  // Low things first, so the treetops and roofs end up over them.
  const order: Array<MapObject['type']> = ['woods', 'fence', 'log', 'rock', 'boulder', 'crate', 'shape', 'lowwall', 'car', 'hedge', 'building', 'wall', 'tree'];
  const all = m.objects.map((o, i) => ({ o, i })).sort((a, b) => order.indexOf(a.o.type) - order.indexOf(b.o.type));
  for (const { o, i } of all) {
    const p = o.points[0];
    const w = toFeature(o).width;
    // A soft shadow to the lower right, the same way the hills are lit.
    const solid = (path: () => void, fill: string, drop = 0.35) => {
      g.save(); g.translate(drop, drop); path(); g.fillStyle = 'rgba(0,0,0,0.35)'; g.fill(); g.restore();
      path(); g.fillStyle = fill; g.fill();
    };
    const bar = (fill: string, width: number, drop = 0.3) => {
      g.save(); g.translate(drop, drop); trace(o.points); g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = width; g.stroke(); g.restore();
      trace(o.points); g.strokeStyle = fill; g.lineWidth = width; g.stroke();
    };
    switch (o.type) {
      case 'woods': trace(o.points, true); g.fillStyle = '#3b5236'; g.fill(); break;
      case 'tree': solid(() => { g.beginPath(); g.arc(p.x, p.y, 1.7, 0, 7); }, '#46643e', 0.6); g.beginPath(); g.arc(p.x, p.y, 0.4, 0, 7); g.fillStyle = '#6a4f36'; g.fill(); break;
      case 'hedge': bar('#3c5a35', w); break;
      case 'log': bar('#7c5b3c', w, 0.2); g.lineWidth = 0.18; g.strokeStyle = '#a27c55'; g.stroke(); break;
      case 'rock': solid(() => { g.beginPath(); for (let n = 0; n < 7; n++) { const a = (n / 7) * 6.283 + i; const r = 1.15 * (0.85 + ((i * 7 + n * 5) % 4) * 0.08); g.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r); } g.closePath(); }, '#90918b'); break;
      case 'boulder': solid(() => trace(o.points, true), '#7f807a', 0.8); break;
      case 'crate': solid(() => { g.beginPath(); g.rect(p.x - 0.8, p.y - 0.8, 1.6, 1.6); }, '#a5824f'); break;
      case 'shape': solid(() => trace(o.points, true), '#8b8d88'); break;
      case 'lowwall': bar('#a3a199', w); break;
      case 'wall': bar('#c3beb2', w, 0.7); break;
      case 'fence': trace(o.points); g.strokeStyle = 'rgba(230,235,228,0.5)'; g.lineWidth = 0.15; g.stroke(); break;
      case 'building': solid(() => trace(o.points, true), '#8d8379', 1); break;
      case 'car': {
        const q = o.points[1];
        const a = Math.atan2(q.y - p.y, q.x - p.x);
        const l = Math.hypot(q.x - p.x, q.y - p.y);
        g.save();
        g.translate((p.x + q.x) / 2, (p.y + q.y) / 2);
        g.rotate(a);
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.roundRect(-l / 2 + 0.25, -w / 2 + 0.25, l, w, 0.5); g.fill();
        g.fillStyle = CARS[i % CARS.length]; g.beginPath(); g.roundRect(-l / 2, -w / 2, l, w, 0.5); g.fill();
        g.fillStyle = 'rgba(16,24,28,0.8)'; g.fillRect(-l * 0.2, -w * 0.38, l * 0.12, w * 0.76); g.fillRect(l * 0.16, -w * 0.38, l * 0.1, w * 0.76);
        g.restore();
        break;
      }
    }
  }
  return c;
}
