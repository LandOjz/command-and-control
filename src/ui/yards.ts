/** The list of battlegrounds, and how good the men on them should be. */

import { GRADES } from '../engine/grades';
import type { Grade } from '../engine/types';
import type { Mode } from '../engine/world';
import { YARDS } from '../map/battlegrounds';
import { MODES } from '../map/risk';
import { drawPlain } from '../render/plain';
import type { Mission } from '../map/places';

export interface YardPick { m: Mission; mode: Mode; grade?: Grade }

export function createYards(root: HTMLElement, hooks: { play(p: YardPick): void; back(): void }): { show(): void; hide(): void } {
  let mode: Mode = 'attack';
  let grade: Grade | '' = '';
  root.innerHTML = `
    <header class="ops-head"><button data-a="back">← GLOBE</button><div><h1>BATTLEGROUNDS</h1><p>Plain made-up maps for trying things out. They pay nothing, cost nothing and change no records. See something wrong? Press <b>Y</b> and that moment is marked in the recording.</p></div></header>
    <div class="yard-set"></div><div class="yard-list"></div>`;
  const set = root.querySelector<HTMLElement>('.yard-set')!;
  const list = root.querySelector<HTMLElement>('.yard-list')!;
  root.querySelector<HTMLElement>('[data-a=back]')!.onclick = () => hooks.back();
  const draw = () => {
    const group = (name: string, label: string, all: Array<[string, string]>, on: string) =>
      `<div role="group" aria-label="${label}"><b>${label}</b>${all.map(([v, t]) => `<button data-${name}="${v}" aria-pressed="${v === on}">${t}</button>`).join('')}</div>`;
    set.innerHTML = group('grade', 'THE ENEMY IS', [['', 'AS PLACED'], ...Object.entries(GRADES).map(([v, g]): [string, string] => [v, g.label])], grade)
      + group('mode', 'MISSION', (Object.keys(MODES) as Mode[]).map((v): [string, string] => [v, MODES[v].label]), mode)
      + `<p>${grade ? GRADES[grade].says : 'Each guard as the map has him. The Compound is mostly bad ones, the rest are medium'}.</p>`;
    for (const b of set.querySelectorAll<HTMLElement>('[data-grade]')) b.onclick = () => { grade = b.dataset.grade as Grade | ''; draw(); set.querySelector<HTMLElement>(`[data-grade="${grade}"]`)?.focus(); };
    for (const b of set.querySelectorAll<HTMLElement>('[data-mode]')) b.onclick = () => { mode = b.dataset.mode as Mode; draw(); set.querySelector<HTMLElement>(`[data-mode="${mode}"]`)?.focus(); };
  };
  const fill = () => {
    if (list.childElementCount) return;
    for (const y of YARDS) {
      const m = y.build();
      const b = document.createElement('button');
      const n = m.setup!.enemy!.guards.length;
      b.append(drawPlain(m, 440));
      b.insertAdjacentHTML('beforeend', `<b>${y.mission.name.toUpperCase()}<i>${m.span} M · ${n} GUARDS</i></b><span>${y.tries}.</span>`);
      b.onclick = () => hooks.play({ m: y.mission, mode, grade: grade || undefined });
      list.append(b);
    }
  };
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden) hooks.back(); });
  return { show() { root.hidden = false; draw(); fill(); }, hide() { root.hidden = true; } };
}
