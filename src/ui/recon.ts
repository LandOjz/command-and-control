/**
 * The drone, flown by hand before the mission.
 *
 * The screen is the camera. What it shows is the real photo of the place, and the
 * men are only as big as men are from up there, so finding them means looking.
 */

import { HIGHEST, LOWEST, reach, Recon, type ReconNews } from '../engine/recon';
import type { Unit, Vec } from '../engine/types';
import type { Mode, World } from '../engine/world';
import { buildWorld, loadGround } from '../map/ground';
import { areaOf, type Mission } from '../map/places';
import { fetchImagery } from '../map/tiles';
import { reliefLayer } from '../render/relief';
import { bankKey, dollars, loadBank, saveBank } from './bank';
import { surroundings } from './flyover';
import { drone, FLIGHT, issue, spend } from './stock';
import { loadTeam } from './team';
import { esc, operation } from './words';

interface Hooks { back(m: Mission, mode: Mode): void; insert(m: Mission, mode: Mode): void }

const ARM: Record<string, string> = { lmg: 'MACHINE GUN', bolt: 'SNIPER', dmr: 'SNIPER' };
const armOf = (u: Unit): string => ARM[u.weapon.id] ?? 'RIFLE';

export function createRecon(root: HTMLElement, hooks: Hooks): { open(m: Mission, mode: Mode): Promise<void>; close(): void } {
  root.innerHTML = `
    <canvas aria-label="Drone camera"></canvas>
    <div class="rc-top"><b></b><span>FIND THE ENEMY. HOLD A MAN IN THE MIDDLE OF THE PICTURE</span></div>
    <div class="rc-news" role="status"></div>
    <div class="rc-hud">
      <div class="rc-gauge" data-g="high"><span>HEIGHT</span><b></b><i><u></u></i><em></em></div>
      <div class="rc-gauge" data-g="cell"><span>BATTERY</span><b></b><i><u></u></i><em></em></div>
      <div class="rc-gauge" data-g="noise"><span>THEY HEAR</span><b></b><i><u></u></i><em></em></div>
      <div class="rc-keys"><b>W A S D</b> fly &nbsp; <b>Q</b> lower &nbsp; <b>E</b> higher</div>
      <button data-a="land">LAND<span>ESC</span></button>
    </div>
    <canvas class="rc-map" width="340" height="340" aria-hidden="true"></canvas>
    <div class="rc-end" hidden></div>
    <div class="rc-load">LAUNCHING</div>`;
  const $ = <T extends HTMLElement>(q: string) => root.querySelector<T>(q)!;
  const canvas = root.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const map = $('.rc-map') as unknown as HTMLCanvasElement;
  const end = $('.rc-end');
  const held = new Set<string>();

  let visit = 0;
  let at: { m: Mission; mode: Mode } | null = null;
  let fly: { r: Recon; world: World; photo: HTMLCanvasElement; wide: { canvas: HTMLCanvasElement; span: number } | null; relief: HTMLCanvasElement | null; last: number; done: boolean } | null = null;
  let newsTimer = 0;

  const say = (text: string, tone = '') => {
    const n = $('.rc-news');
    n.textContent = text;
    n.className = `rc-news in ${tone}`;
    clearTimeout(newsTimer);
    newsTimer = window.setTimeout(() => n.classList.remove('in'), 2600);
  };

  const gauge = (g: string, value: string, fill: number, note: string, tone = '') => {
    const el = $(`[data-g=${g}]`);
    el.className = `rc-gauge ${tone}`;
    el.querySelector('b')!.textContent = value;
    el.querySelector<HTMLElement>('u')!.style.width = `${Math.round(fill * 100)}%`;
    el.querySelector('em')!.textContent = note;
  };

  const told = (n: ReconNews) => {
    if (!fly) return;
    if (n.kind === 'found') say('MAN FOUND. GO LOWER TO SEE WHAT HE CARRIES', 'good');
    else if (n.kind === 'known') {
      const u = fly.world.unit(n.id)!;
      say(`${armOf(u)}${(u.ai?.route?.length ?? 0) > 1 && !u.ai?.drawn?.base ? ', WALKS A ROUND' : u.ai?.drawn?.base ? ', WAITING IN RESERVE' : ''}`, 'good');
    } else if (n.kind === 'wary') say('THEY ARE LISTENING. CLIMB OR MOVE OFF', 'warn');
    else if (n.kind === 'heard') say('THEY HEARD IT. THEY WILL BE WATCHING WHEN YOU LAND', 'bad');
    else land();
  };

  /** Keep what it found. Flights add up until the mission is won. */
  const keep = (r: Recon) => {
    if (!at) return;
    const bank = loadBank();
    const k = bankKey(at.m.key, at.mode);
    const was = bank.scout[k] ?? { seen: [], known: [], heard: false };
    const join = (a: string[], b: string[]) => [...new Set([...a, ...b])];
    bank.scout[k] = { seen: join(was.seen, r.seen), known: join(was.known, r.known), heard: was.heard || r.heard };
    saveBank(bank);
  };

  const land = () => {
    if (!fly || fly.done || !at) return;
    fly.done = true;
    held.clear();
    const { r } = fly;
    keep(r);
    const { m, mode } = at;
    const all = loadBank().scout[bankKey(m.key, mode)];
    const { money } = loadBank();
    const line = !all.seen.length ? 'The camera found nobody.' : `${all.seen.length} ${all.seen.length === 1 ? 'man' : 'men'} on your map, ${all.known.length ? `${all.known.length} seen well enough to know what ${all.known.length === 1 ? 'he carries' : 'they carry'}` : 'none close enough to see what they carry'}.`;
    end.hidden = false;
    end.innerHTML = `<div role="dialog" aria-labelledby="rc-h"><h2 id="rc-h">${r.left <= 0 ? 'BATTERY FLAT' : 'DRONE HOME'}</h2>
      <p>${line} There may be more.</p>
      <p class="${r.heard ? 'bad' : 'good'}">${r.heard ? 'They heard it. Next time you go in, they are watching for you.' : 'Nobody heard it.'}</p>
      <div><button class="go" data-a="insert">INSERT TEAM</button><button data-a="back">BACK TO THE TEAM</button><button data-a="again" ${money < FLIGHT ? 'disabled' : ''}>FLY AGAIN <i>${dollars(FLIGHT)}</i></button></div></div>`;
    end.querySelector<HTMLElement>('[data-a=insert]')!.onclick = () => { close(); hooks.insert(m, mode); };
    end.querySelector<HTMLElement>('[data-a=back]')!.onclick = () => { close(); hooks.back(m, mode); };
    end.querySelector<HTMLElement>('[data-a=again]')!.onclick = () => void open(m, mode);
    end.querySelector<HTMLElement>('.go')!.focus();
  };

  const man = (p: Vec, s: number, u: Unit, hot: boolean) => {
    const k = Math.max(3.2, 0.62 * s);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(u.heading);
    if (!hot) { ctx.fillStyle = 'rgba(0,0,0,0.42)'; ctx.beginPath(); ctx.ellipse(k * 0.6, k * 0.6, k * 0.9, k * 0.6, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = hot ? '#ffffff' : '#2c2f28';
    ctx.shadowColor = hot ? '#fff' : 'transparent';
    ctx.shadowBlur = hot ? 9 : 0;
    ctx.beginPath(); ctx.ellipse(0, 0, k * 0.5, k * 0.95, 0, 0, 7); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = hot ? '#ffffff' : '#b99a76';
    ctx.beginPath(); ctx.arc(k * 0.1, 0, k * 0.42, 0, 7); ctx.fill();
    ctx.strokeStyle = hot ? '#cfd6d6' : '#141512';
    ctx.lineWidth = Math.max(1, k * 0.2);
    ctx.beginPath(); ctx.moveTo(k * 0.2, k * 0.5); ctx.lineTo(k * (u.weapon.id === 'lmg' ? 1.9 : 1.4), k * 0.2); ctx.stroke();
    ctx.restore();
  };

  const draw = (now: number) => {
    if (!fly) return;
    const { r, world, photo, wide, relief } = fly;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const [w, h] = [root.clientWidth, root.clientHeight];
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const span = world.ao.spanMetres;
    const s = Math.min(w, h) / 2 / reach(r.high);
    // A light machine in the wind.
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1;
    const sway = { x: Math.sin(now / 900) * 0.14 * calm, y: Math.cos(now / 1130) * 0.14 * calm };
    const X = (p: Vec) => ({ x: w / 2 + (p.x - r.pos.x + sway.x) * s, y: h / 2 + (p.y - r.pos.y + sway.y) * s });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05100f';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    const dark = world.light !== 'day';
    ctx.filter = r.fit.thermal ? 'grayscale(1) contrast(1.15) brightness(0.62)' : dark ? 'saturate(0.35) brightness(0.62)' : 'saturate(0.75) contrast(1.06)';
    if (wide) { const o = (span - wide.span) / 2; const p = X({ x: o, y: o }); ctx.drawImage(wide.canvas, p.x, p.y, wide.span * s, wide.span * s); }
    const o = X({ x: 0, y: 0 });
    ctx.drawImage(photo, o.x, o.y, span * s, span * s);
    ctx.filter = 'none';
    if (relief) { ctx.globalAlpha = 0.6; ctx.drawImage(relief, o.x, o.y, span * s, span * s); ctx.globalAlpha = 1; }
    ctx.strokeStyle = 'rgba(125,255,212,0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(o.x, o.y, span * s, span * s);

    ctx.font = '700 11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    const goal = X(world.objective.pos);
    ctx.strokeStyle = '#ffb648';
    ctx.lineWidth = 2;
    const b = 15;
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.beginPath(); ctx.moveTo(goal.x + i * b, goal.y + j * (b - 8)); ctx.lineTo(goal.x + i * b, goal.y + j * b); ctx.lineTo(goal.x + i * (b - 8), goal.y + j * b); ctx.stroke(); }
    label('OBJECTIVE', goal.x, goal.y + b + 14, '#ffb648');

    for (const t of r.sights.values()) {
      const u = world.unit(t.id)!;
      const p = X(t.pos);
      if (t.now) man(p, s, u, r.fit.thermal);
      if (t.look >= 1) {
        ctx.globalAlpha = t.now ? 1 : 0.6;
        ctx.strokeStyle = '#ff4d5e';
        ctx.lineWidth = 2;
        const k = Math.max(13, s * 1.3);
        ctx.strokeRect(p.x - k, p.y - k, k * 2, k * 2);
        label(t.look >= 2 ? armOf(u) : 'MAN', p.x, p.y - k - 8, '#ff8a94');
        if (t.now && t.look < 2 && t.look > 1) ring(p, k + 7, t.look - 1);
        ctx.globalAlpha = 1;
      } else if (t.now && t.look > 0.12) ring(p, 15, t.look);
    }

    // The lens.
    const lens = Math.min(w, h) / 2;
    const shade = ctx.createRadialGradient(w / 2, h / 2, lens * 0.86, w / 2, h / 2, lens * 1.25);
    shade.addColorStop(0, 'rgba(2,9,10,0)');
    shade.addColorStop(1, 'rgba(2,9,10,0.8)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(223,243,241,0.75)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(w / 2 + i * 9, h / 2 + j * 9); ctx.lineTo(w / 2 + i * 24, h / 2 + j * 24); }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(223,243,241,0.2)';
    ctx.beginPath(); ctx.arc(w / 2, h / 2, lens * 0.55, 0, 7); ctx.stroke();

    minimap();
  };

  const label = (text: string, x: number, y: number, colour: string) => {
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(3,12,13,0.85)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = colour;
    ctx.fillText(text, x, y);
  };
  const ring = (p: Vec, k: number, v: number) => {
    ctx.strokeStyle = 'rgba(3,12,13,0.7)';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(p.x, p.y, k, 0, 7); ctx.stroke();
    ctx.strokeStyle = '#ffd24a';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, k, -Math.PI / 2, -Math.PI / 2 + v * Math.PI * 2); ctx.stroke();
  };

  const minimap = () => {
    if (!fly) return;
    const { r, world, photo } = fly;
    const g = map.getContext('2d')!;
    const n = map.width;
    const k = n / world.ao.spanMetres;
    g.filter = 'saturate(0.3) brightness(0.55)';
    g.drawImage(photo, 0, 0, n, n);
    g.filter = 'none';
    g.strokeStyle = '#ffb648';
    g.lineWidth = 4;
    g.strokeRect(world.objective.pos.x * k - 9, world.objective.pos.y * k - 9, 18, 18);
    g.strokeStyle = '#dff3f1';
    g.lineWidth = 3;
    g.beginPath(); g.arc(r.pos.x * k, r.pos.y * k, reach(r.high) * k, 0, 7); g.stroke();
    g.fillStyle = '#ff4d5e';
    for (const t of r.sights.values()) if (t.look >= 1) { g.beginPath(); g.arc(t.pos.x * k, t.pos.y * k, 6, 0, 7); g.fill(); }
  };

  const frame = (now: number) => {
    if (!fly || root.hidden) return;
    const dt = Math.min(0.1, (now - fly.last) / 1000);
    fly.last = now;
    const { r } = fly;
    if (!fly.done) {
      const on = (...k: string[]) => (k.some((x) => held.has(x)) ? 1 : 0);
      for (const n of r.tick(dt, { x: on('d', 'arrowright') - on('a', 'arrowleft'), y: on('s', 'arrowdown') - on('w', 'arrowup'), up: on('e') - on('q') })) told(n);
      gauge('high', `${Math.round(r.high)} M`, (r.high - LOWEST) / (HIGHEST - LOWEST), r.high < 48 ? 'CAN SEE WEAPONS' : 'SEES MEN, NOT WEAPONS');
      gauge('cell', `${Math.ceil(r.left)} S`, r.left / r.full, '', r.left < 12 ? 'bad' : '');
      gauge('noise', r.heard ? 'YES' : r.noise > 0.55 ? 'ALMOST' : r.noise > 0.15 ? 'A LITTLE' : 'NO', r.heard ? 1 : r.noise, '', r.heard ? 'bad' : r.noise > 0.55 ? 'warn' : '');
    }
    draw(now);
    requestAnimationFrame(frame);
  };

  const close = () => { visit++; fly = null; at = null; held.clear(); root.hidden = true; end.hidden = true; };

  async function open(m: Mission, mode: Mode): Promise<void> {
    const mine = ++visit;
    fly = null;
    at = { m, mode };
    held.clear();
    end.hidden = true;
    root.hidden = false;
    $('.rc-load').hidden = false;
    $('.rc-top b').textContent = `${operation(`${m.key}:${mode}`)} · ${esc(m.name).toUpperCase()}`;
    const ao = areaOf(m);
    const [photo, ground, wide] = await Promise.all([fetchImagery(ao), loadGround(m), surroundings(ao).catch(() => null)]);
    if (mine !== visit) return;
    // The very men who will be there.
    const world = buildWorld(ground, { mode, team: issue(loadTeam()), enemies: mode === 'defend' ? 5 : 4 });
    // It lifts off beside the team.
    const from = world.starts[world.me];
    spend(FLIGHT);
    fly = { r: new Recon(world, drone(), from), world, photo: photo.canvas, wide, relief: reliefLayer(ground.grid), last: performance.now(), done: false };
    $('.rc-load').hidden = true;
    requestAnimationFrame(frame);
  }

  addEventListener('keydown', (e) => {
    if (root.hidden) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { if (fly && !fly.done) land(); else if (at) { const { m, mode } = at; close(); hooks.back(m, mode); } return; }
    if (!fly || fly.done || e.metaKey || e.ctrlKey) return;
    if ('wasdqe'.includes(k) || k.startsWith('arrow')) { held.add(k); e.preventDefault(); }
  });
  addEventListener('keyup', (e) => held.delete(e.key.toLowerCase()));
  addEventListener('blur', () => held.clear());
  canvas.addEventListener('wheel', (e) => { if (fly && !fly.done) { fly.r.high = Math.max(LOWEST, Math.min(HIGHEST, fly.r.high + e.deltaY * 0.05)); e.preventDefault(); } }, { passive: false });
  $('[data-a=land]').onclick = land;

  // For looking inside while testing.
  Object.assign(root, { flight: () => fly });
  return { open, close };
}
