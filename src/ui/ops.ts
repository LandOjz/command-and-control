/**
 * The operatives page: every man on the books, what class each one is and what he carries.
 *
 * Every number behind the bars is the one the fight really uses.
 */

import { deskOn, setDesk } from './signin';
import { CHOICES, NADES, ROLE, WEAPONS } from '../engine/combat';
import { fits, GEAR, GEARS, outfit, SLOTS, type GearId } from '../engine/gear';
import type { Nade } from '../engine/types';
import type { Kit, Mode } from '../engine/world';
import type { Mission } from '../map/places';
import { LEVELS, MODES, riskOf } from '../map/risk';
import { bankKey, dollars, loadBank, minutes, mostPay, PAY } from './bank';
import { bought, buy, ITEMS, scouted } from './intel';
import { drone, EACH, FLIGHT, owns, priceOf, purchase } from './stock';
import { loadMap } from '../map/maps';
import { CLASSES, loadTeam, saveTeam, type Class } from './team';
import { dms, esc, operation } from './words';

const CALLSIGNS = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX'];

/** Side view of a weapon, from its own measurements. */
const SHAPE: Record<string, { barrel: number; body: number; mag: 'box' | 'curve' | 'drum' | 'none' | 'tube'; scope?: boolean; bipod?: boolean; can?: boolean; thin?: boolean }> = {
  lmg: { barrel: 62, body: 46, mag: 'drum', bipod: true },
  autorifle: { barrel: 48, body: 38, mag: 'curve', bipod: true },
  battle: { barrel: 46, body: 42, mag: 'box', scope: true },
  smg: { barrel: 12, body: 32, mag: 'curve', can: true },
  carbine: { barrel: 36, body: 36, mag: 'curve' },
  shotgun: { barrel: 52, body: 34, mag: 'tube' },
  bolt: { barrel: 72, body: 42, mag: 'none', scope: true, thin: true, bipod: true },
  quietbolt: { barrel: 46, body: 42, mag: 'none', scope: true, thin: true, can: true },
  dmr: { barrel: 54, body: 38, mag: 'box', scope: true },
};

export function gun(id: string): string {
  const s = SHAPE[id] ?? SHAPE.carbine;
  const x = 46;
  const end = x + s.body;
  const h = s.thin ? 3 : 4.5;
  const parts = [
    `<path d="M6 19 L10 17 L${x} 16 L${x} 25 L30 25 L12 31 L6 31Z"/>`,
    `<rect x="${x}" y="14" width="${s.body}" height="11" rx="1.5"/>`,
    `<path d="M${x + 3} 25 l8 0 l-4 13 l-8 0Z"/>`,
    `<rect x="${end}" y="${19 - h / 2}" width="${s.barrel}" height="${h}"/>`,
  ];
  if (!s.thin && s.mag !== 'tube') parts.push(`<rect x="${end}" y="14.5" width="${Math.min(22, s.barrel * 0.55)}" height="9" rx="1"/>`);
  if (s.mag === 'tube') parts.push(`<rect x="${end}" y="22.5" width="${s.barrel * 0.8}" height="3.6"/>`);
  if (s.mag === 'curve') parts.push(`<path d="M${end - 15} 25 l9 0 q1 9 6 15 l-9 2 q-5 -7 -6 -17Z"/>`);
  if (s.mag === 'box') parts.push(`<rect x="${end - 14}" y="25" width="10" height="13"/>`);
  if (s.mag === 'drum') parts.push(`<rect x="${end - 22}" y="25" width="19" height="17" rx="2"/>`);
  if (s.scope) parts.push(`<rect x="${x + 6}" y="5.5" width="28" height="5.5" rx="2"/><rect x="${x + 12}" y="10" width="3" height="5"/><rect x="${x + 26}" y="10" width="3" height="5"/>`);
  if (s.can) parts.push(`<rect x="${end + s.barrel}" y="15.5" width="24" height="7" rx="2"/>`);
  if (s.bipod) parts.push(`<path d="M${end + s.barrel - 12} 21 l-7 19 l2.6 0 l6 -17 l6 17 l2.6 0 l-7 -19Z"/>`);
  return `<svg viewBox="0 0 172 46" aria-hidden="true"><g fill="currentColor">${parts.join('')}</g></svg>`;
}

const bar = (v: number) => `<span class="bar" style="--v:${Math.round(Math.max(0.04, Math.min(1, v)) * 100)}%"></span>`;

function stats(k: Kit): string {
  const fit = outfit(k);
  const w = fit.weapon;
  const r = ROLE[k.role];
  const kill = Math.min(1, (w.accuracy * (0.7 + w.penetration * 0.6)) / 0.62);
  const pin = w.suppressive ? 0.6 + Math.min(0.4, w.rof / 15) : w.cycleTime ? 0.06 : Math.min(0.5, w.rof / 6);
  const rows: Array<[string, number]> = [
    ['REACH', Math.sqrt(w.effectiveRange / 400)], ['KILLS', kill], ['PINS', pin], ['QUIET', 1 - w.noise / 560],
    ['SPEED', (r.speed * fit.pace) / 1.3], ['ARMOUR', fit.armour],
  ];
  return `<dl>${rows.map(([n, v]) => `<div><dt>${n}</dt><dd>${bar(v)}</dd></div>`).join('')}</dl>`;
}

/** Draws the men into a box and keeps their choices. Used here and before a 1v1. */
export function teamCards(root: HTMLElement, seat = '', changed: (team: Kit[]) => void = () => {}): Kit[] {
  const team = loadTeam(seat);
  // Between two players everybody has every weapon and nobody has gear, so money decides nothing.
  const shop = !seat;
  if (!shop) for (const k of team) delete k.gear;
  else for (const k of team) if (!owns(k.weapon)) k.weapon = CHOICES[k.role as Class][0].id;
  let note = '';
  root.classList.add('men');
  const draw = () => {
    root.innerHTML = team.map((k, i) => {
      const head = team.length > 3 && i % 3 === 0 ? `<h3 class="men-team">FIRE TEAM ${i ? 'B' : 'A'}<span>${i ? `${dollars(PAY.extra)} off the pay for each one who goes` : 'Always goes'}</span></h3>` : '';
      return `${head}<article data-i="${i}" class="${k.bench ? 'bench' : ''}">
        ${i > 2 ? `<button class="men-go" data-b aria-pressed="${!k.bench}">${k.bench ? 'STAYS HOME' : 'GOING'}</button>` : ''}<header><b>${CALLSIGNS[i]}</b><span>${((n) => `${n} ${n > 1 ? NADES[k.nade ?? 'smoke'].many : NADES[k.nade ?? 'smoke'].label.toLowerCase()}`)(outfit(k).nades)}</span></header>
        <div class="men-class" role="group" aria-label="Class for ${CALLSIGNS[i]}">${CLASSES.map((c) => `<button data-c="${c}" aria-pressed="${c === k.role}">${ROLE[c].label.replace('RECON ', '')}</button>`).join('')}</div>
        <div class="men-nade" role="group" aria-label="Grenades for ${CALLSIGNS[i]}">${(Object.keys(NADES) as Nade[]).map((n) => `<button data-n="${n}" aria-pressed="${n === (k.nade ?? 'smoke')}">${NADES[n].label} ×${outfit({ ...k, nade: n }).nades}</button>`).join('')}<p>${NADES[k.nade ?? 'smoke'].good}. <span>${NADES[k.nade ?? 'smoke'].bad}</span>${shop && outfit(k).nades > 1 ? ` First one free, then ${dollars(EACH[k.nade ?? 'smoke'])} each he throws` : ''}</p></div>
        <div class="men-gun">${gun(k.weapon)}</div>
        ${stats(k)}
        ${shop ? `<div class="men-gear" role="group" aria-label="Gear for ${CALLSIGNS[i]}">${GEARS.filter((g) => owns(g)).map((g) => {
          const on = k.gear?.includes(g);
          const no = !fits(g, k.weapon);
          return `<button data-g="${g}" aria-pressed="${!!on && !no}" ${no || (!on && (k.gear?.length ?? 0) >= SLOTS) ? 'disabled' : ''} title="${GEAR[g].good}. ${GEAR[g].bad}">${GEAR[g].label}</button>`;
        }).join('') || '<p>No gear yet. The shop sells it.</p>'}</div>` : ''}
        <div class="men-arms" role="group" aria-label="Weapon for ${CALLSIGNS[i]}">${CHOICES[k.role as Class].map((w) => `
          <button data-w="${w.id}" class="${!shop || owns(w.id) ? '' : 'locked'}" aria-pressed="${w.id === k.weapon}"><i>${gun(w.id)}</i><span><b>${WEAPONS[w.id].name}</b>${!shop || owns(w.id) ? '' : `<em class="price">${note === w.id + i ? 'Not enough money' : note === `?${w.id}${i}` ? `Press again to buy for ${dollars(priceOf(w.id))}` : dollars(priceOf(w.id))}</em>`}<em>${w.good}</em><em class="bad">${w.bad}</em></span></button>`).join('')}</div>
      </article>`;
    }).join('');
    for (const a of root.querySelectorAll<HTMLElement>('article')) {
      const k = team[+a.dataset.i!];
      const set = (role: Class, weapon: string) => {
        const focus = document.activeElement as HTMLElement | null;
        const again = focus?.dataset.c ? `[data-c=${focus.dataset.c}]` : focus?.dataset.w ? `[data-w=${focus.dataset.w}]` : focus?.dataset.n ? `[data-n=${focus.dataset.n}]` : focus?.dataset.g ? `[data-g=${focus.dataset.g}]` : '';
        k.role = role;
        k.weapon = weapon;
        if (k.gear) k.gear = k.gear.filter((g) => fits(g, weapon));
        saveTeam(team, seat);
        changed(team);
        draw();
        if (again) root.querySelector<HTMLElement>(`article[data-i="${a.dataset.i}"] ${again}`)?.focus();
      };
      for (const b of a.querySelectorAll<HTMLElement>('[data-b]')) b.onclick = () => {
        k.bench = !k.bench;
        set(k.role as Class, k.weapon);
        root.querySelector<HTMLElement>(`article[data-i="${a.dataset.i}"] [data-b]`)?.focus();
      };
      for (const b of a.querySelectorAll<HTMLElement>('[data-c]')) b.onclick = () => { if (b.dataset.c !== k.role) set(b.dataset.c as Class, CHOICES[b.dataset.c as Class][0].id); };
      for (const b of a.querySelectorAll<HTMLElement>('[data-w]')) b.onclick = () => {
        const id = b.dataset.w!;
        const me = `${id}${a.dataset.i}`;
        if (shop && !owns(id)) {
          // Money goes on the second press, never the first.
          const sure = note === `?${me}`;
          note = sure ? (purchase(id) ? '' : me) : loadBank().money < priceOf(id) ? me : `?${me}`;
          if (!sure || note) { draw(); root.querySelector<HTMLElement>(`article[data-i="${a.dataset.i}"] [data-w=${id}]`)?.focus(); return; }
        }
        note = '';
        set(k.role as Class, id);
      };
      for (const b of a.querySelectorAll<HTMLElement>('[data-g]')) b.onclick = () => {
        const g = b.dataset.g as GearId;
        const have = k.gear ?? [];
        k.gear = have.includes(g) ? have.filter((x) => x !== g) : [...have, g].slice(0, SLOTS);
        set(k.role as Class, k.weapon);
      };
      for (const b of a.querySelectorAll<HTMLElement>('[data-n]')) b.onclick = () => { k.nade = b.dataset.n as Nade; set(k.role as Class, k.weapon); };
    }
  };
  draw();
  return team;
}

export function createOps(root: HTMLElement, hooks: { insert(m: Mission, mode: Mode): void; back(m: Mission): void; fly(m: Mission, mode: Mode): void }): { show(m: Mission, mode: Mode): void; hide(): void } {
  let at: { m: Mission; mode: Mode } | null = null;
  const show = (m: Mission, mode: Mode) => {
    at = { m, mode };
    root.hidden = false;
    root.innerHTML = `
      <header class="ops-head">
        <button data-a="back">← GLOBE</button>
        <div><h1>${operation(`${m.key}:${mode}`)}</h1><p>${esc(m.name)}${m.where ? `, ${esc(m.where)}` : ''} · ${dms(m.lat, m.lon)}</p></div>
      </header>
      <div class="ops-order"><div class="ops-goal"><b>${MODES[mode].label}</b><p>${MODES[mode].goal}. ${MODES[mode].brief}</p></div><div class="ops-risk"></div></div>
      <div class="ops-intel"></div>
      <div class="ops-men"></div>
      <footer class="ops-foot"><p>Every operative is as good as the next. The weapon and the plan are the difference.</p><button class="plain" data-a="desk" aria-pressed="${deskOn()}">OPS ROOM INTRO: ${deskOn() ? 'ON' : 'OFF'}</button><button class="go" data-a="insert">INSERT TEAM<span>ENTER</span></button></footer>`;
    // Nobody else near by means nothing to sell.
    let others = true;
    const intel = root.querySelector<HTMLElement>('.ops-intel')!;
    const shop = (note = '') => {
      const have = bought(m.key, mode);
      const seen = scouted(m.key, mode);
      const { money } = loadBank();
      intel.innerHTML = `<div><b>INTEL</b><span>${dollars(money)} in the bank</span><p>${note || 'Shown on the way in and on your map. Yours until you win here.'}${seen?.heard ? ' <span class="bad">They heard the drone and are watching.</span>' : ''}</p></div>
        <button data-fly ${money < FLIGHT ? 'disabled' : ''}><b>FLY THE DRONE<i>${dollars(FLIGHT)}</i></b><span>${seen?.seen.length ? `${seen.seen.length} found so far. Fly again to find more` : `Find them yourself. ${drone().cells ? 90 : 50} seconds of battery. Too low and they hear it`}</span></button>${ITEMS[mode].map((i) => {
        const own = have.includes(i.id);
        return `<button data-i="${i.id}" aria-pressed="${own}" ${own || money < i.price ? 'disabled' : ''}><b>${i.label}<i>${own ? (i.id === 'backup' && !others ? 'NOBODY NEAR' : 'BOUGHT') : dollars(i.price)}</i></b><span>${i.about}</span></button>`;
      }).join('')}`;
      intel.querySelector<HTMLElement>('[data-fly]')!.onclick = () => hooks.fly(m, mode);
      for (const b of intel.querySelectorAll<HTMLElement>('[data-i]')) b.onclick = () => {
        const item = ITEMS[mode].find((i) => i.id === b.dataset.i)!;
        const free = item.id === 'backup' && !others;
        shop(!buy(m.key, mode, item, free) ? 'Not enough money for that.' : free ? 'Nobody else is near. No charge.' : `${item.label} bought.`);
      };
    };
    shop();
    void loadMap(m.key).then((k) => { if (at?.m === m && at.mode === mode) { others = !!k?.setup?.enemy?.bases.length; shop(); } });
    teamCards(root.querySelector('.ops-men')!);
    root.querySelector<HTMLElement>('[data-a=back]')!.onclick = () => hooks.back(m);
    root.querySelector<HTMLElement>('[data-a=desk]')!.onclick = (e) => {
      setDesk(!deskOn());
      const b = e.currentTarget as HTMLElement;
      b.textContent = `OPS ROOM INTRO: ${deskOn() ? 'ON' : 'OFF'}`;
      b.setAttribute('aria-pressed', String(deskOn()));
    };
    root.querySelector<HTMLElement>('[data-a=insert]')!.onclick = () => hooks.insert(m, mode);
    void riskOf(m).then((r) => {
      if (at?.m !== m || at.mode !== mode) return;
      const l = LEVELS[r[mode].level];
      const best = loadBank().best[bankKey(m.key, mode)];
      const box = root.querySelector<HTMLElement>('.ops-risk')!;
      box.style.setProperty('--c', l.colour);
      box.innerHTML = `<b>${l.label}</b><p>${dollars(l.pay)} for the objective, up to ${dollars(PAY.time)} for speed, ${dollars(PAY.man)} for each of three men home. Most you can earn: ${dollars(mostPay(l.pay))}.${best ? ` Your best is ${dollars(best.pay)} in ${minutes(best.time)}.` : ''}</p>`;
    });
  };
  addEventListener('keydown', (e) => {
    if (root.hidden || !at) return;
    if (e.key === 'Escape') hooks.back(at.m);
    // Enter on a weapon chooses that weapon. Anywhere else it sends them in.
    if (e.key === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) hooks.insert(at.m, at.mode);
  });
  return { show, hide: () => { at = null; root.hidden = true; } };
}
