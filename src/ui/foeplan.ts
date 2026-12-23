/**
 * Drawing the enemy.
 *
 * Whoever makes a map decides where its guards stand, what they walk round, what
 * each one does when it starts, and where help comes from. The same drawing is
 * read by the game in all three mission types, so what is on the map here is what
 * the player meets.
 */

import { DEFAULT_FLOORS } from '../engine/grid';
import { GRADES } from '../engine/grades';
import type { DrawnBase, DrawnGuard, EnemyPlan, Grade, Reaction } from '../engine/types';
import type { MapObject } from '../map/maps';

type Pt = { x: number; y: number };
export type FoeTool = 'guard' | 'base';
const RED = '255,90,106';
const AMBER = '255,182,72';

const DOES: Record<Reaction, { label: string; says: string }> = {
  hold: { label: 'HOLDS HIS POST', says: 'he stays at his post and fights' },
  back: { label: 'FALLS BACK', says: 'he fights until you are close, then runs to his second spot' },
  flank: { label: 'COMES ROUND THE SIDE', says: 'he leaves his post and comes round your side' },
  push: { label: 'PUSHES UP', says: 'he moves up on you from cover to cover' },
};
const GUNS: Array<[DrawnGuard['weapon'], string, string]> = [['ak_worn', 'RIFLE', 'a rifle'], ['lmg', 'MACHINE GUN', 'a machine gun'], ['bolt', 'SNIPER', 'a sniper rifle']];

const LEVELS = Object.entries(GRADES).map(([v, g]): [string, string] => [v, g.label]);

interface Hooks {
  ctx: CanvasRenderingContext2D;
  card: HTMLElement;
  toScreen(p: Pt): Pt;
  scale(): number;
  span(): number;
  plan(): EnemyPlan | undefined;
  /** The plan, made if there is none yet. */
  edit(): EnemyPlan;
  remember(): void;
  changed(): void;
  status(t: string): void;
  house(p: Pt): MapObject | undefined;
}

type Hold = { what: 'at' } | { what: 'back' } | { what: 'look' } | { what: 'pt'; i: number };

export function createFoePlan(h: Hooks) {
  let sel: { kind: FoeTool; i: number } | null = null;
  /** Clicks add to this until Enter. */
  let adding: 'patrol' | 'back' | 'route' | null = null;
  let grab: { hold: Hold; saved: boolean; fresh: boolean } | null = null;
  const { ctx } = h;
  const round = (p: Pt): Pt => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) });
  const near = (a: Pt, b: Pt, px: number) => Math.hypot(a.x - b.x, a.y - b.y) < px / h.scale();
  const guard = (): DrawnGuard | undefined => (sel?.kind === 'guard' ? h.plan()?.guards[sel.i] : undefined);
  const base = (): DrawnBase | undefined => (sel?.kind === 'base' ? h.plan()?.bases[sel.i] : undefined);
  const line = (): Pt[] | undefined => guard()?.patrol ?? base()?.route;
  const lookAt = (g: DrawnGuard): Pt => ({ x: g.at.x + (Math.cos(g.look ?? 0) * 34) / h.scale(), y: g.at.y + (Math.sin(g.look ?? 0) * 34) / h.scale() });

  function handleAt(p: Pt): Hold | null {
    const g = guard();
    const pts = line() ?? [];
    const i = pts.findIndex((q) => near(p, q, 11));
    if (i >= 0) return { what: 'pt', i };
    if (g?.back && near(p, g.back, 13)) return { what: 'back' };
    if (g && g.look !== undefined && near(p, lookAt(g), 9)) return { what: 'look' };
    return null;
  }
  function manAt(p: Pt): { kind: FoeTool; i: number } | null {
    const plan = h.plan();
    if (!plan) return null;
    const i = plan.guards.findIndex((g) => near(p, g.at, 15));
    if (i >= 0) return { kind: 'guard', i };
    const k = plan.bases.findIndex((b) => near(p, b.at, 20));
    return k >= 0 ? { kind: 'base', i: k } : null;
  }

  const HELP = {
    patrol: 'Click each place he walks to. Enter when done. He goes back to his post and starts again.',
    back: 'Click where he falls back to.',
    route: 'Click the way they come, one point at a time. Enter when done. They find their own way round walls.',
  };
  function start(what: typeof adding): void {
    adding = what;
    if (what) h.status(HELP[what]);
    card();
  }

  function down(tool: FoeTool, at: Pt): void {
    if (at.x < 0 || at.y < 0 || at.x > h.span() || at.y > h.span()) { h.status('Click inside the photo'); return; }
    if (adding && sel) {
      h.remember();
      const g = guard();
      if (adding === 'back' && g) {
        g.back = round(at);
        g.does = 'back';
        adding = null;
        h.status('');
      } else if (adding === 'patrol' && g) (g.patrol ??= []).push(round(at));
      else base()?.route.push(round(at));
      h.changed();
      return;
    }
    const hold = handleAt(at);
    if (hold) { grab = { hold, saved: false, fresh: false }; return; }
    const hit = manAt(at);
    if (hit) { sel = hit; grab = { hold: { what: 'at' }, saved: false, fresh: false }; card(); return; }
    h.remember();
    const plan = h.edit();
    if (tool === 'guard') {
      plan.guards.push({ at: round(at), weapon: 'ak_worn', does: 'hold' });
      sel = { kind: 'guard', i: plan.guards.length - 1 };
      // Dragging away from him is the way he looks.
      grab = { hold: { what: 'look' }, saved: true, fresh: true };
    } else {
      plan.bases.push({ at: round(at), men: 3, gun: true, route: [], when: 'alarm', delay: 5 });
      sel = { kind: 'base', i: plan.bases.length - 1 };
      start('route');
    }
    h.changed();
  }

  function move(at: Pt): void {
    if (!grab) return;
    const g = guard();
    const b = base();
    const { hold } = grab;
    if (!grab.saved) { h.remember(); grab.saved = true; }
    if (hold.what === 'at') { const m = g ?? b; if (m) m.at = { ...round(at), ...(g?.at.f && h.house(at) ? { f: g.at.f } : {}) }; }
    else if (hold.what === 'pt') line()![hold.i] = round(at);
    else if (hold.what === 'back' && g) g.back = round(at);
    else if (hold.what === 'look' && g && Math.hypot(at.x - g.at.x, at.y - g.at.y) > 6 / h.scale()) g.look = +Math.atan2(at.y - g.at.y, at.x - g.at.x).toFixed(3);
    h.changed();
  }
  function up(): void { grab = null; }

  /** Enter, Escape and Delete, while one of these tools is in hand. */
  function key(k: string): boolean {
    if (k === 'enter') { if (!adding) return false; adding = null; h.status(''); card(); return true; }
    if (k === 'escape') { if (adding) adding = null; else sel = null; h.status(''); card(); return true; }
    if (k !== 'delete' && k !== 'backspace') return false;
    const plan = h.plan();
    if (!sel || !plan) return true;
    h.remember();
    if (adding && adding !== 'back' && line()?.length) line()!.pop();
    else {
      (sel.kind === 'guard' ? plan.guards : plan.bases).splice(sel.i, 1);
      sel = null;
      adding = null;
    }
    h.changed();
    return true;
  }

  /** What he will do, said back in a sentence, so the drawing can be checked by reading it. */
  function says(): string {
    const g = guard();
    if (g) {
      const gun = GUNS.find(([id]) => id === g.weapon)![2];
      const walk = g.patrol?.length ? `Walks round ${g.patrol.length + 1} points with ${gun}.` : `Stands guard with ${gun}${g.at.f ? `, floor ${g.at.f + 1}` : ''}.`;
      return `${walk} Once he knows where you are, ${DOES[g.does].says}.${g.does === 'back' && !g.back ? ' He still needs a second spot.' : ''}`;
    }
    const b = base()!;
    const who = b.men === 1 ? 'One man waits' : `${b.men} men wait`;
    return `${who} here. In an attack they come ${b.delay ? `${b.delay} seconds after` : 'at'} ${b.when === 'alarm' ? 'the alarm' : 'you get into the objective'}${b.route.length ? ' along the line' : ', straight for the objective'}. In Defend they start here and attack you ${b.route.length ? 'the same way' : 'by the most hidden way'}.`;
  }

  function card(): void {
    const g = guard();
    const b = base();
    if (sel && !g && !b) sel = null;
    h.card.hidden = !sel;
    if (!sel) return;
    const pick = (name: string, all: Array<[string, string]>, on: string) =>
      `<div class="ed-pick">${all.map(([v, t]) => `<button data-${name}="${v}" class="${v === on ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const house = g && h.house(g.at);
    const floors = house?.doors?.length ? house.floors ?? DEFAULT_FLOORS : 1;
    h.card.innerHTML = g
      ? `<b>GUARD ${sel.i + 1}</b><span>${says()}</span>
         <h4>CARRIES</h4>${pick('gun', GUNS.map(([v, t]) => [v, t]), g.weapon)}
         <h4>HOW GOOD HE IS</h4>${pick('grade', LEVELS, g.grade ?? 'medium')}
         ${floors > 1 ? `<h4>FLOOR</h4>${pick('floor', Array.from({ length: floors }, (_, i) => [String(i), String(i + 1)]), String(g.at.f ?? 0))}` : ''}
         <h4>ONCE HE KNOWS WHERE YOU ARE</h4>${pick('does', Object.entries(DOES).map(([v, d]) => [v, d.label]), g.does)}
         <button data-a="line" class="${adding === 'patrol' ? 'on' : ''}">${adding === 'patrol' ? 'DONE DRAWING (ENTER)' : g.patrol?.length ? 'ADD TO HIS PATROL' : 'DRAW A PATROL'}</button>
         ${g.patrol?.length ? '<button data-a="clear">REMOVE PATROL</button>' : ''}
         ${g.does === 'back' ? `<button data-a="back" class="${adding === 'back' ? 'on' : ''}">${g.back ? 'MOVE HIS SECOND SPOT' : 'CLICK HIS SECOND SPOT'}</button>` : ''}
         <button data-a="gone">DELETE</button>`
      : `<b>BASE ${sel.i + 1}</b><span>${says()}</span>
         <h4>MEN</h4>${pick('men', [1, 2, 3, 4, 5].map((n) => [String(n), String(n)]), String(b!.men))}
         ${pick('lmg', [['1', 'WITH A MACHINE GUN'], ['0', 'RIFLES ONLY']], b!.gun ? '1' : '0')}
         <h4>HOW GOOD THEY ARE</h4>${pick('grade', LEVELS, b!.grade ?? 'medium')}
         <h4>IN AN ATTACK THEY COME</h4>${pick('when', [['alarm', 'AT THE ALARM'], ['taken', 'WHEN YOU GET IN']], b!.when)}
         <h4>SECONDS LATER</h4>${pick('delay', [0, 5, 15, 30, 60].map((n) => [String(n), String(n)]), String(b!.delay))}
         <button data-a="line" class="${adding === 'route' ? 'on' : ''}">${adding === 'route' ? 'DONE DRAWING (ENTER)' : b!.route.length ? 'ADD TO THEIR WAY IN' : 'DRAW THEIR WAY IN'}</button>
         ${b!.route.length ? '<button data-a="clear">REMOVE THE LINE</button>' : ''}
         <button data-a="gone">DELETE</button>`;
    const on = (name: string, fn: (v: string) => void) => {
      for (const e of h.card.querySelectorAll<HTMLButtonElement>(`[data-${name}]`)) e.onclick = () => { h.remember(); fn(e.dataset[name]!); h.changed(); };
    };
    on('gun', (v) => { guard()!.weapon = v as DrawnGuard['weapon']; });
    on('grade', (v) => { (guard() ?? base())!.grade = v as Grade; });
    on('floor', (v) => { const m = guard()!; m.at = +v ? { ...m.at, f: +v } : { x: m.at.x, y: m.at.y }; });
    on('does', (v) => { guard()!.does = v as Reaction; if (v === 'back' && !guard()!.back) start('back'); });
    on('men', (v) => { base()!.men = +v; });
    on('lmg', (v) => { base()!.gun = v === '1'; });
    on('when', (v) => { base()!.when = v as DrawnBase['when']; });
    on('delay', (v) => { base()!.delay = +v; });
    const act = (name: string, fn: () => void) => { const e = h.card.querySelector<HTMLButtonElement>(`[data-a=${name}]`); if (e) e.onclick = fn; };
    act('line', () => { const what = guard() ? 'patrol' : 'route'; start(adding === what ? null : what); });
    act('back', () => start('back'));
    act('clear', () => { h.remember(); if (guard()) delete guard()!.patrol; else base()!.route = []; adding = null; h.changed(); });
    act('gone', () => { adding = null; key('delete'); });
  }

  // ------------------------------------------------------------ drawing
  function stroke(pts: Pt[], colour: string, dash: number[], width = 2.5, close = false): void {
    for (const [style, w] of [['rgba(3,12,14,0.75)', width + 2.5], [colour, width]] as const) {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (close) ctx.closePath();
      ctx.strokeStyle = style;
      ctx.lineWidth = w;
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  function dot(p: Pt, r: number, fill: string): void {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = '#04181c';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  function word(t: string, p: Pt, dy: number, fill = '#fff'): void {
    ctx.font = '800 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#02090b';
    ctx.strokeText(t, p.x, p.y + dy);
    ctx.fillStyle = fill;
    ctx.fillText(t, p.x, p.y + dy);
  }
  function arrow(a: Pt, b: Pt, colour: string): void {
    const t = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - Math.cos(t - 0.45) * 12, b.y - Math.sin(t - 0.45) * 12);
    ctx.lineTo(b.x - Math.cos(t + 0.45) * 12, b.y - Math.sin(t + 0.45) * 12);
    ctx.fillStyle = colour;
    ctx.fill();
  }
  /** Somebody walking the line, so a route can be judged by watching it. */
  function walker(pts: Pt[], loop: boolean, now: number, speed: number, lag = 0): void {
    const all = loop ? [...pts, pts[0]] : pts;
    let total = 0;
    for (let i = 1; i < all.length; i++) total += Math.hypot(all[i].x - all[i - 1].x, all[i].y - all[i - 1].y);
    if (total < 1) return;
    let d = ((now / 1000) * speed - lag) % (total + (loop ? 0 : speed * 1.5));
    if (d < 0) return;
    for (let i = 1; i < all.length; i++) {
      const l = Math.hypot(all[i].x - all[i - 1].x, all[i].y - all[i - 1].y);
      if (d <= l) { dot(h.toScreen({ x: all[i - 1].x + ((all[i].x - all[i - 1].x) * d) / l, y: all[i - 1].y + ((all[i].y - all[i - 1].y) * d) / l }), 4.5, '#fff'); return; }
      d -= l;
    }
  }

  function draw(live: boolean, mouse: Pt | null, now: number): void {
    const plan = h.plan();
    if (!plan) return;
    const quiet = live ? 1 : 0.65;
    plan.bases.forEach((b, i) => {
      const on = live && sel?.kind === 'base' && sel.i === i;
      const p = h.toScreen(b.at);
      ctx.globalAlpha = quiet;
      const pts = [b.at, ...b.route, ...(on && adding === 'route' && mouse ? [mouse] : [])];
      if (pts.length > 1) {
        const q = pts.map(h.toScreen);
        stroke(q, `rgb(${RED})`, []);
        arrow(q[q.length - 2], q[q.length - 1], `rgb(${RED})`);
        if (live && !(on && adding)) for (let k = 0; k < b.men; k++) walker(pts, false, now, 9, k * 2.2);
        if (on) for (const m of b.route) dot(h.toScreen(m), 5.5, '#fff');
      }
      ctx.beginPath();
      ctx.rect(p.x - 13, p.y - 13, 26, 26);
      ctx.fillStyle = on ? `rgba(${RED},0.95)` : `rgba(${RED},0.55)`;
      ctx.fill();
      ctx.strokeStyle = on ? '#fff' : `rgb(${RED})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      word(`${b.men}`, p, 4);
      word(`BASE ${i + 1}`, p, 27);
    });
    plan.guards.forEach((g, i) => {
      const on = live && sel?.kind === 'guard' && sel.i === i;
      const p = h.toScreen(g.at);
      ctx.globalAlpha = quiet;
      const pts = [g.at, ...(g.patrol ?? []), ...(on && adding === 'patrol' && mouse ? [mouse] : [])];
      if (pts.length > 1) {
        stroke(pts.map(h.toScreen), `rgb(${RED})`, [7, 6], 2, pts.length > 2);
        if (live && !(on && adding)) walker(pts, true, now, 7);
        if (on) for (const m of g.patrol ?? []) dot(h.toScreen(m), 5.5, '#fff');
      }
      const back = on && adding === 'back' && mouse ? mouse : g.does === 'back' ? g.back : undefined;
      if (back) {
        const q = h.toScreen(back);
        stroke([p, q], `rgb(${AMBER})`, [3, 5], 2);
        arrow(p, q, `rgb(${AMBER})`);
        dot(q, 6, `rgb(${AMBER})`);
        if (on) word('SECOND SPOT', q, 21, `rgb(${AMBER})`);
      }
      if (g.look !== undefined) {
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.arc(p.x, p.y, 34, g.look - 0.45, g.look + 0.45);
        ctx.closePath();
        ctx.fillStyle = `rgba(${RED},0.35)`;
        ctx.fill();
        if (on) dot(h.toScreen(lookAt(g)), 4.5, '#fff');
      }
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 12);
      ctx.lineTo(p.x + 12, p.y);
      ctx.lineTo(p.x, p.y + 12);
      ctx.lineTo(p.x - 12, p.y);
      ctx.closePath();
      ctx.fillStyle = on ? '#fff' : `rgb(${RED})`;
      ctx.fill();
      ctx.strokeStyle = on ? `rgb(${RED})` : '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = '800 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#04181c';
      ctx.fillText(String(i + 1), p.x, p.y + 4);
      const tag = [g.weapon === 'lmg' ? 'MG' : g.weapon === 'bolt' ? 'SNIPER' : '', g.at.f ? `${g.at.f + 1}F` : ''].filter(Boolean).join(' ');
      if (tag) word(tag, p, 26);
    });
    ctx.globalAlpha = 1;
  }

  return {
    down, move, up, key, card, draw,
    get busy() { return !!grab; },
    get adding() { return adding; },
    /** Put everything down, when another tool is picked up. */
    drop(): void { sel = null; adding = null; grab = null; },
    count: (t: FoeTool): number => (t === 'guard' ? h.plan()?.guards.length : h.plan()?.bases.length) ?? 0,
  };
}
