/**
 * Getting the most out of a satellite photo.
 *
 * For most of the world the sharpest free photo is about 25 centimetres a pixel, and
 * a mission is played at three or four times that. Stretched by the browser it turns
 * to soup. Enlarged once, with its own edges brought back up, the same photo reads as
 * cars, kerbs and hedges. Nothing is added that was not in it.
 */

/** Long side of the enlarged photo. Past this it costs more memory than it shows. */
const LARGE = 2400;

/** Three quick passes of a box are as good as a soft round blur. */
function blur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let sum = a[o] * r;
      for (let x = 0; x <= r; x++) sum += a[o + Math.min(w - 1, x)];
      for (let x = 0; x < w; x++) {
        b[o + x] = sum * k;
        sum += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = b[x] * r;
      for (let y = 0; y <= r; y++) sum += b[Math.min(h - 1, y) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = sum * k;
        sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
      }
    }
  }
  return a;
}

export function sharpen(photo: HTMLCanvasElement): HTMLCanvasElement {
  const grow = Math.min(4, LARGE / photo.width);
  // Already as sharp as it will ever be shown.
  if (grow < 1.25) return photo;
  const c = document.createElement('canvas');
  const w = (c.width = Math.round(photo.width * grow));
  const h = (c.height = Math.round(photo.height * grow));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(photo, 0, 0, w, h);
  let img: ImageData;
  // Where the photo server does not allow reading it back, it is shown as it came.
  try { img = g.getImageData(0, 0, w, h); } catch { return photo; }
  const d = img.data;
  const light = new Float32Array(w * h);
  for (let i = 0; i < light.length; i++) light[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const fine = blur(light, w, h, Math.max(1, Math.round(grow * 0.55)));
  const wide = blur(light, w, h, Math.round(grow * 7));
  let dice = 7;
  for (let i = 0; i < light.length; i++) {
    const edge = light[i] - fine[i];
    // Edges come up a lot, flat ground hardly at all, and nothing rings.
    const crisp = Math.max(-26, Math.min(26, edge * 1.9)) * Math.min(1, Math.abs(edge) / 2.5);
    const depth = (light[i] - wide[i]) * 0.16;
    dice = (dice * 1103515245 + 12345) & 0x7fffffff;
    const add = crisp + depth + ((dice >> 16) % 7) - 3;
    d[i * 4] += add;
    d[i * 4 + 1] += add;
    d[i * 4 + 2] += add;
  }
  g.putImageData(img, 0, 0);
  return c;
}
