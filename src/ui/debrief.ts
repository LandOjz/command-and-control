/**
 * The after-action report: did it work, what decided it, and what does it pay.
 *
 * The map shows where everybody really went, the enemy included. That is the one
 * thing nobody could know during the fight and the most useful thing after it.
 */

import type { Vec } from '../engine/types';
import { dollars, minutes, PAY, type Payslip } from './bank';
import { esc } from './words';

export interface Man { callsign: string; role: string; state: 'ok' | 'wounded' | 'down'; kills: number; colour: string }
export interface Moment { t: number; text: string; tone: 'good' | 'bad' | ''; at?: Vec }
export interface Track { points: Vec[]; colour: string; mine: boolean; fell: boolean }

export interface Result {
  won: boolean;
  /** Overrides the big word, for a round or a draw. */
  title?: string;
  code: string;
  place: string;
  time: number;
  par: number;
  men: Man[];
  /** Enemies put down, of how many. */
  down: number;
  of: number;
  lesson: string;
  story: Moment[];
  tracks: Track[];
  photo: HTMLCanvasElement | null;
  span: number;
  goal: Vec;
  slip: Payslip | null;
  note?: string;
  buttons: Array<{ label: string; about: string; main?: boolean; run(): void }>;
}

function drawTracks(c: HTMLCanvasElement, r: Result): void {
  const pts = [...r.tracks.flatMap((t) => t.points), r.goal];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const size = Math.min(r.span, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 18);
  const inside = (mid: number) => Math.max(size / 2, Math.min(r.span - size / 2, mid));
  const x0 = inside((Math.max(...xs) + Math.min(...xs)) / 2) - size / 2;
  const y0 = inside((Math.max(...ys) + Math.min(...ys)) / 2) - size / 2;
  const n = 720;
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  const k = n / size;
  const at = (p: Vec) => ({ x: (p.x - x0) * k, y: (p.y - y0) * k });
  if (r.photo) {
    const s = r.photo.width / r.span;
    g.filter = 'saturate(0.35) brightness(0.62)';
    g.drawImage(r.photo, x0 * s, y0 * s, size * s, size * s, 0, 0, n, n);
    g.filter = 'none';
  }
  const goal = at(r.goal);
  g.strokeStyle = '#ffb648';
  g.lineWidth = 3;
  g.strokeRect(goal.x - 13, goal.y - 13, 26, 26);
  g.lineJoin = g.lineCap = 'round';
  for (const t of [...r.tracks].sort((a, b) => Number(a.mine) - Number(b.mine))) {
    if (!t.points.length) continue;
    for (const [style, width] of [['rgba(2,10,11,0.75)', 9], [t.colour, 4.5]] as const) {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.setLineDash(t.mine || width === 9 ? [] : [11, 9]);
      g.beginPath();
      t.points.forEach((p, i) => { const q = at(p); i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y); });
      g.stroke();
    }
    g.setLineDash([]);
    const s = at(t.points[0]);
    g.fillStyle = t.colour;
    g.beginPath();
    g.arc(s.x, s.y, 7, 0, Math.PI * 2);
    g.fill();
    if (!t.fell) continue;
    const e = at(t.points[t.points.length - 1]);
    g.strokeStyle = t.colour;
    g.lineWidth = 6;
    for (const d of [1, -1]) { g.beginPath(); g.moveTo(e.x - 11, e.y - 11 * d); g.lineTo(e.x + 11, e.y + 11 * d); g.stroke(); }
  }
}

export function createDebrief(root: HTMLElement): { show(r: Result): void; hide(): void } {
  let ticket = 0;
  const hide = () => { ticket++; root.hidden = true; root.innerHTML = ''; };

  const show = (r: Result) => {
    const mine = ++ticket;
    const lost = r.men.filter((m) => m.state === 'down').length;
    const s = r.slip;
    const line = (name: string, note: string, value: number) =>
      `<li><span><b>${name}</b><em>${note}</em></span><strong data-n="${value}">${dollars(value)}</strong></li>`;
    root.className = `debrief ${r.won ? 'won' : 'lost'}`;
    root.innerHTML = `
      <div class="db-box" role="dialog" aria-labelledby="db-title">
        <header><div><p>AFTER-ACTION REPORT</p><p>${esc(r.code)}</p><p>${esc(r.place)}</p></div><h2 id="db-title">${r.title ?? (r.won ? 'MISSION ACCOMPLISHED' : 'MISSION FAILED')}</h2></header>
        <p class="db-lesson">${esc(r.lesson)}</p>
        <div class="db-cols">
          <figure><canvas></canvas><figcaption><span>Solid: your team</span><span>Dashed: the enemy</span><span>× where a man fell</span></figcaption></figure>
          <div>
            <ol class="db-story">${r.story.map((m) => `<li class="${m.tone}"><time>${minutes(m.t)}</time><span>${esc(m.text)}</span></li>`).join('')}</ol>
          </div>
        </div>
        <div class="db-men">${r.men.map((m) => `<div class="${m.state}" style="--c:${m.colour}"><b>${m.callsign}</b><span>${m.role}</span><em>${m.state === 'down' ? 'LOST' : m.state === 'wounded' ? 'WOUNDED' : 'HOME'}</em><i>${m.kills} down</i></div>`).join('')}
          <div class="them"><b>ENEMY</b><span>${r.down} of ${r.of} down</span><em>${minutes(r.time)}</em><i>on the clock</i></div></div>
        ${s ? `<ul>
          ${line('OBJECTIVE', '', s.objective)}
          ${line('SPEED', s.time === PAY.time ? `under ${minutes(r.par)}, full bonus` : `${minutes(r.par)} or less pays ${dollars(PAY.time)}`, s.time)}
          ${line(lost ? `${lost} LOST` : 'EVERYONE HOME', `${dollars(PAY.man)} a man`, s.home)}
          ${s.extra ? line('SECOND FIRE TEAM', `${dollars(PAY.extra)} a man`, -s.extra) : ''}
        </ul>
        <div class="db-total"><span>${s.before ? 'NEW MONEY' : 'PAID'}</span><strong data-n="${s.paid}">${dollars(s.paid)}</strong></div>
        ${s.before ? `<p class="db-note">${s.paid ? `Your best here was ${dollars(s.before.pay)}, so you are paid the difference.` : `Your best here is ${dollars(s.before.pay)}. Beat it to be paid again.`}</p>` : ''}` : ''}
        ${r.note ? `<p class="db-note">${esc(r.note)}</p>` : ''}
        <div class="db-go">${r.buttons.map((b, i) => `<button data-i="${i}" class="${b.main ? 'main' : ''}"><b>${b.label}</b><span>${b.about}</span></button>`).join('')}</div>
      </div>`;
    root.hidden = false;
    drawTracks(root.querySelector('canvas')!, r);
    r.buttons.forEach((b, i) => { root.querySelector<HTMLElement>(`[data-i="${i}"]`)!.onclick = () => { hide(); b.run(); }; });

    // Count the money up, one line after another.
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const nums = [...root.querySelectorAll<HTMLElement>('[data-n]')];
    if (!nums.length) return;
    const began = performance.now();
    for (const n of nums) n.textContent = dollars(0);
    const tick = (now: number) => {
      if (mine !== ticket) return;
      let busy = false;
      nums.forEach((el, i) => {
        const k = Math.max(0, Math.min(1, (now - began - 650 - i * 420) / 420));
        el.textContent = dollars(Number(el.dataset.n) * (1 - (1 - k) ** 3));
        el.closest('li, .db-total')?.classList.toggle('in', k > 0);
        if (k < 1) busy = true;
      });
      if (busy) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  return { show, hide };
}
