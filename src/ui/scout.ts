/**
 * Step one of making a map: pick the ground.
 *
 * The photo slides about underneath a frame that stays put. Whatever is in the
 * frame when you press the button is the map, at the size and angle you see.
 */

import { latToPixelY, lonToPixelX, metresPerPixel, pixelXToLon, pixelYToLat, TILE_SIZE, type LatLon } from '../map/geo';
import { loadMap, saveMap, type MapObject } from '../map/maps';
import { areaOf, findPlace, freshKey, savePlace, spanOf, type Found, type Mission } from '../map/places';
import { sharpestZoom, TILE_SOURCES } from '../map/tiles';

const SIZES: Array<[number, string, string]> = [
  [90, 'SMALL', 'Fighting within a turn or two'],
  [120, 'STANDARD', 'Room to sneak up and flank'],
  [160, 'LARGE', 'A long approach, best for a sniper'],
];
const MIN_ZOOM = 12;
const MAX_ZOOM = 21.5;

interface Hooks {
  done(m: Mission, was?: Mission): void;
  back(): void;
}

/** Move a drawn map onto a different frame of the same place. */
async function carryOver(from: Mission, to: Mission): Promise<boolean> {
  const map = await loadMap(from.key);
  if (!map) return true;
  const a = areaOf(from);
  const b = areaOf(to);
  const move = (p: { x: number; y: number }) => {
    const q = b.toLocalMetres(a.toLatLon(p.x, p.y));
    return { x: +q.x.toFixed(2), y: +q.y.toFixed(2) };
  };
  const inFrame = (p?: { x: number; y: number }) => (p && p.x > 0 && p.y > 0 && p.x < b.spanMetres && p.y < b.spanMetres ? p : undefined);
  const objects = map.objects.map((o): MapObject => ({
    ...o,
    points: o.points.map(move),
    ...(o.doors ? { doors: o.doors.map(move) } : {}),
    ...(o.windows ? { windows: o.windows.map(move) } : {}),
    ...(o.stairs ? { stairs: o.stairs.map(move) } : {}),
  }));
  const setup = map.setup && {
    light: map.setup.light,
    start: inFrame(map.setup.start && move(map.setup.start)),
    objective: inFrame(map.setup.objective && move(map.setup.objective)),
    ...(map.setup.enemy ? { enemy: {
      notes: map.setup.enemy.notes,
      guards: map.setup.enemy.guards.filter((g) => inFrame(move(g.at))).map((g) => ({
        ...g, at: { ...g.at, ...move(g.at) }, patrol: g.patrol?.map(move).filter(inFrame), back: g.back && inFrame(move(g.back)) && { ...g.back, ...move(g.back) },
      })),
      bases: map.setup.enemy.bases.filter((g) => inFrame(move(g.at))).map((g) => ({ ...g, at: move(g.at), route: g.route.map(move).filter(inFrame) })),
    } } : {}),
  };
  return saveMap({ version: 1, key: to.key, span: b.spanMetres, objects, setup });
}

export function createScout(root: HTMLElement, hooks: Hooks) {
  root.innerHTML = `
    <aside class="ed-side">
      <button class="sc-back">← ALL MAPS</button>
      <h2 class="sc-title">NEW MAP</h2>
      <h3>1. FIND THE SPOT</h3>
      <input class="sc-find" type="text" placeholder="street, square, town" aria-label="Find a place" spellcheck="false" />
      <p class="sc-found"></p>
      <h3>2. SIZE</h3>
      <div class="sc-sizes">${SIZES.map(([m, label]) => `<button data-m="${m}">${label}<em>${m} m</em></button>`).join('')}</div>
      <p class="sc-size"></p>
      <h3>3. TURN THE FRAME</h3>
      <input class="sc-turn" type="range" min="-90" max="90" step="1" aria-label="Turn the frame" />
      <p class="sc-angle"></p>
      <h3>4. NAME IT</h3>
      <input class="sc-name" type="text" maxlength="40" aria-label="Map name" spellcheck="false" />
      <button class="go sc-go">USE THIS GROUND →</button>
      <div class="ed-status"></div>
      <div class="ed-how">Drag the photo to slide it under the frame. Scroll to zoom. Q and E turn the frame, so its sides can follow the streets.</div>
    </aside>
    <div class="ed-stage"><canvas></canvas><div class="sc-sharp"></div><div class="home-credit">${TILE_SOURCES.esri.attribution}</div></div>`;

  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const canvas = $<HTMLCanvasElement>('canvas');
  const ctx = canvas.getContext('2d')!;
  const name = $<HTMLInputElement>('.sc-name');
  const find = $<HTMLInputElement>('.sc-find');
  const slider = $<HTMLInputElement>('.sc-turn');
  const go = $<HTMLButtonElement>('.sc-go');

  let isOpen = false;
  let at: LatLon = { lat: 0, lon: 0 };
  let where = '';
  let zoom = 17;
  let span = 120;
  let degrees = 0;
  let was: Mission | undefined;
  /** The sharpest photo known to exist here. Asking for more returns blank squares. */
  let sharp = 17;
  let checking = 0;
  let drag = false;
  let queued = false;

  const tiles = new Map<string, HTMLImageElement>();
  const status = (t: string) => { $('.ed-status').textContent = t; };

  function tile(z: number, x: number, y: number, ask: boolean): HTMLImageElement | null {
    const n = 2 ** z;
    if (y < 0 || y >= n) return null;
    const key = `${z}/${((x % n) + n) % n}/${y}`;
    let img = tiles.get(key);
    if (!img && ask) {
      img = new Image();
      img.onload = () => draw();
      img.src = TILE_SOURCES.esri.url(z, ((x % n) + n) % n, y);
      tiles.set(key, img);
      if (tiles.size > 900) for (const k of [...tiles.keys()].slice(0, 300)) tiles.delete(k);
    }
    return img?.complete && img.naturalWidth ? img : null;
  }

  function draw(): void {
    if (queued || !isOpen) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; paint(); });
  }

  function paint(): void {
    if (!isOpen) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05100f';
    ctx.fillRect(0, 0, w, h);

    const z = Math.max(3, Math.min(sharp, Math.round(zoom + Math.log2(dpr) * 0.5)));
    const k = 2 ** (zoom - z);
    const size = TILE_SIZE * k;
    const ox = lonToPixelX(at.lon, z) * k - w / 2;
    const oy = latToPixelY(at.lat, z) * k - h / 2;
    ctx.imageSmoothingQuality = 'high';
    for (let y = Math.floor(oy / size); y * size < oy + h; y++) {
      for (let x = Math.floor(ox / size); x * size < ox + w; x++) {
        const dx = Math.floor(x * size - ox);
        const dy = Math.floor(y * size - oy);
        const s = Math.ceil(size) + 1;
        const img = tile(z, x, y, true);
        if (img) { ctx.drawImage(img, dx, dy, s, s); continue; }
        // Show the blurrier photo above it while the sharp one arrives.
        for (let up = 1; up <= 6 && z - up >= 3; up++) {
          const n = 2 ** up;
          const px = Math.floor(x / n);
          const py = Math.floor(y / n);
          const big = tile(z - up, px, py, up === 3);
          if (!big) continue;
          const part = TILE_SIZE / n;
          ctx.drawImage(big, (x - px * n) * part, (y - py * n) * part, part, part, dx, dy, s, s);
          break;
        }
      }
    }

    const side = span / metresPerPixel(at.lat, zoom);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((degrees * Math.PI) / 180);
    ctx.fillStyle = 'rgba(2,9,11,0.52)';
    ctx.beginPath();
    const far = w + h;
    ctx.rect(-far, -far, far * 2, far * 2);
    ctx.rect(side / 2, -side / 2, -side, side);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#5ad1ff';
    ctx.lineWidth = 2;
    ctx.strokeRect(-side / 2, -side / 2, side, side);
    ctx.lineWidth = 5;
    const c = Math.min(26, side / 5);
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo((x * side) / 2, y * (side / 2 - c));
      ctx.lineTo((x * side) / 2, (y * side) / 2);
      ctx.lineTo(x * (side / 2 - c), (y * side) / 2);
      ctx.stroke();
    }
    ctx.font = '800 13px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#02090b';
    ctx.lineJoin = 'round';
    ctx.strokeText(`${span} M`, 0, -side / 2 - 12);
    ctx.fillStyle = '#fff';
    ctx.fillText(`${span} M`, 0, -side / 2 - 12);
    ctx.restore();
  }

  function refresh(): void {
    for (const b of root.querySelectorAll<HTMLButtonElement>('.sc-sizes button')) b.classList.toggle('on', +b.dataset.m! === span);
    $('.sc-size').textContent = SIZES.find(([m]) => m === span)?.[2] ?? `${span} m a side`;
    slider.value = String(degrees);
    $('.sc-angle').textContent = degrees ? `Turned ${Math.abs(degrees)}° ${degrees > 0 ? 'right' : 'left'}` : 'North is up';
    draw();
  }

  /** Ask how sharp the photo is once the map has stopped moving. */
  function look(): void {
    const id = ++checking;
    $('.sc-sharp').textContent = 'CHECKING PHOTO';
    window.setTimeout(async () => {
      if (id !== checking || !isOpen) return;
      const best = await sharpestZoom(at);
      if (id !== checking) return;
      sharp = best;
      const cm = Math.round(metresPerPixel(at.lat, best) * 100);
      const word = cm <= 16 ? 'VERY SHARP' : cm <= 32 ? 'SHARP' : 'BLURRY, CARS WILL BE HARD TO SEE';
      const el = $('.sc-sharp');
      el.textContent = `PHOTO HERE: ${word}`;
      el.classList.toggle('bad', cm > 32);
      draw();
    }, 450);
  }

  function turnTo(d: number): void {
    degrees = ((Math.round(d) + 90 + 180) % 180) - 90;
    refresh();
  }

  function moveTo(p: LatLon, metresAcross: number): void {
    at = { lat: p.lat, lon: p.lon };
    const view = Math.min(canvas.clientWidth, canvas.clientHeight) || 700;
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.log2((metresPerPixel(at.lat, 0) * view) / metresAcross)));
    look();
    refresh();
  }

  canvas.addEventListener('mousedown', (e) => { drag = true; e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur?.(); });
  window.addEventListener('mouseup', () => { if (isOpen && drag) look(); drag = false; });
  window.addEventListener('mousemove', (e) => {
    if (!isOpen || !drag) return;
    at = {
      lon: pixelXToLon(lonToPixelX(at.lon, zoom) - e.movementX, zoom),
      lat: Math.max(-84, Math.min(84, pixelYToLat(latToPixelY(at.lat, zoom) - e.movementY, zoom))),
    };
    draw();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    // About the middle, so whatever is in the frame stays in it.
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom - e.deltaY * 0.0024));
    draw();
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (!isOpen || (e.target as HTMLElement).matches?.('input[type=text]')) return;
    const k = e.key.toLowerCase();
    if (k === 'q') turnTo(degrees - 3);
    else if (k === 'e') turnTo(degrees + 3);
    else return;
    e.preventDefault();
  });
  new ResizeObserver(() => draw()).observe(canvas);

  slider.oninput = () => turnTo(+slider.value);
  for (const b of root.querySelectorAll<HTMLButtonElement>('.sc-sizes button')) b.onclick = () => { span = +b.dataset.m!; refresh(); };
  find.onkeydown = async (e) => {
    if (e.key !== 'Enter' || !find.value.trim()) return;
    const text = find.value.trim();
    $('.sc-found').textContent = 'Finding it';
    const hit = await findPlace(text);
    if (!isOpen) return;
    $('.sc-found').textContent = hit ? `${hit.name || hit.where}` : 'Could not find that. Try adding the town.';
    if (hit) {
      where = hit.name ? hit.where : where || hit.where;
      moveTo(hit, 320);
    }
  };
  $('.sc-back').onclick = () => hooks.back();
  go.onclick = async () => {
    const label = name.value.trim();
    if (!label) { status('Give it a name first'); name.focus(); return; }
    go.disabled = true;
    status('Setting it up');
    const best = await sharpestZoom(at);
    const m: Mission = {
      key: was?.key ?? (await freshKey(label)),
      name: label, where: where || 'My map',
      lat: +at.lat.toFixed(6), lon: +at.lon.toFixed(6), zoom: best,
      why: `${span} m across, framed by you`,
      span, turn: +((degrees * Math.PI) / 180).toFixed(4), own: true,
    };
    // The drawing moves first: a list entry pointing at it must never be ahead of it.
    const ok = (!was || (await carryOver(was, m))) && (await savePlace(m));
    go.disabled = false;
    if (!ok) { status('Not saved. Is the dev server running?'); return; }
    hooks.done(m, was);
  };

  function open(title: string): void {
    root.hidden = false;
    isOpen = true;
    sharp = 17;
    $('.sc-title').textContent = title;
    $('.sc-found').textContent = '';
    find.value = '';
    status('');
  }

  return {
    /** Start a new map around a place somebody typed. */
    frame(p: Found): void {
      was = undefined;
      where = p.where;
      name.value = p.name;
      span = 120;
      degrees = 0;
      open('NEW MAP');
      moveTo(p, 520);
    },
    /** Move the frame of a map that already exists. */
    change(m: Mission): void {
      was = m;
      where = m.where;
      name.value = m.name;
      span = spanOf(m);
      degrees = Math.round(((m.turn ?? 0) * 180) / Math.PI);
      open('CHANGE AREA');
      moveTo(m, span * 1.8);
    },
    hide(): void {
      root.hidden = true;
      isOpen = false;
      drag = false;
      checking++;
    },
  };
}
