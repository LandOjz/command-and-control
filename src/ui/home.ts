/**
 * Home: the Earth, turning, with every mission on it in the colour of its risk.
 *
 * Nothing else competes with it. Choosing a dot turns the Earth to face it and
 * opens one small order beside it; the team is picked on its own page after that.
 */

import type { Mode } from '../engine/world';
import { drawnKeys, loadPicks, savePicks, type Picks } from '../map/maps';
import { areaOf, loadPlaces, removePlace, SHORTLIST, type Mission } from '../map/places';
import { LEVELS, measuredRisk, MODES, riskOf, type Level, type Risks } from '../map/risk';
import { fetchImagery } from '../map/tiles';
import { bankKey, dollars, loadBank, minutes, mostPay } from './bank';
import { Backdrop } from './backdrop';
import { Globe } from './globe';
import { dms, esc } from './words';

interface Hooks {
  team(m: Mission, mode: Mode): void;
  edit(m: Mission): void;
  reframe(m: Mission): void;
  duel(): void;
  shop(): void;
  yards(): void;
}

const GREY = '#7f9a9c';

export function createHome(root: HTMLElement, hooks: Hooks): { show(key?: string): Promise<void>; hide(): void } {
  root.innerHTML = `
    <canvas class="backdrop" aria-hidden="true"></canvas><canvas class="earth"></canvas><canvas class="pins"></canvas>
    <h1 class="title">COMMAND<span>&amp;</span>CONTROL</h1>
    <button class="home-shop">SHOP<span class="home-money"></span></button>
    <div class="home-foot">
      <div class="risk-key" role="group" aria-label="Show missions by risk"></div>
      <div class="home-side"><button class="yard-btn">BATTLEGROUNDS</button><button class="duel-btn">1 V 1</button></div>
    </div>
    <div class="home-card" hidden></div>
    <div class="home-fix"></div>
    <div class="home-credit">Imagery © Esri, Maxar, Earthstar Geographics</div>`;
  const $ = <T extends HTMLElement>(q: string) => root.querySelector<T>(q)!;
  const card = $('.home-card');
  const globe = new Globe(root.querySelector('.earth')!, root.querySelector('.pins')!);
  const backdrop = new Backdrop(root.querySelector('.backdrop')!);
  backdrop.places = () => all();
  globe.onPick = (key) => select(key);
  globe.area = () => {
    const top = 78;
    const foot = 96;
    const w = root.clientWidth;
    const h = root.clientHeight - top - foot;
    const aside = !card.hidden && w - card.offsetWidth > 420 ? card.offsetWidth + 30 : 0;
    return { x: 0, y: top, w: w - aside, h };
  };

  let picks: Picks = {};
  let own: Mission[] = [];
  let marked = new Set<string>();
  let open: string | null = null;
  let mode: Mode = 'attack';
  let only: Level | null = null;
  const risks = new Map<string, Risks>();
  const all = () => [...own, ...SHORTLIST].filter((m) => picks[m.key] !== 'drop');

  /** A dot is the colour of its attack: the mission every map has. */
  const level = (key: string): Level | null => risks.get(key)?.attack.level ?? null;

  const refresh = () => {
    globe.pins = all().map((m) => {
      const l = level(m.key);
      return { key: m.key, lat: m.lat, lon: m.lon, label: m.name, live: marked.has(m.key), colour: l ? LEVELS[l].colour : GREY, dim: !!only && l !== only };
    });
    const bar = $('.risk-key');
    bar.innerHTML = (Object.keys(LEVELS) as Level[]).map((l) => {
      const n = all().filter((m) => level(m.key) === l).length;
      return `<button data-l="${l}" aria-pressed="${only === l}" style="--c:${LEVELS[l].colour}"><i></i>${LEVELS[l].label}<b>${n}</b></button>`;
    }).join('');
    for (const b of bar.querySelectorAll('button')) b.onclick = () => { only = only === b.dataset.l ? null : (b.dataset.l as Level); refresh(); };
    const { money } = loadBank();
    $('.home-money').textContent = dollars(money);
  };

  const close = () => { open = null; card.hidden = true; globe.release(); refresh(); };

  const select = (key: string) => {
    const m = all().find((x) => x.key === key);
    if (!m) return;
    const changed = open !== key;
    if (changed) mode = 'attack';
    open = key;
    globe.focus(key);
    refresh();
    const live = marked.has(key);
    const r = risks.get(key);
    const now = r?.[mode];
    const l = now ? LEVELS[now.level] : null;
    const best = loadBank().best[bankKey(key, mode)];
    const photo = changed ? null : card.querySelector('canvas');
    card.hidden = false;
    card.style.setProperty('--c', l?.colour ?? GREY);
    card.innerHTML = `
      <button class="card-x" aria-label="Close">×</button>
      <div class="card-photo"></div>
      <h3>${esc(m.name)}<em>${esc(m.where)} · ${dms(m.lat, m.lon)}</em></h3>
      <div class="card-modes">${(Object.keys(MODES) as Mode[]).map((k) => `
        <button data-m="${k}" aria-pressed="${k === mode}" style="--c:${r ? LEVELS[r[k].level].colour : GREY}"><i></i>${MODES[k].label}</button>`).join('')}</div>
      <p>${MODES[mode].goal}.</p>
      <div class="card-risk"><span>${l ? l.label : 'READING THE GROUND'}</span><b>${l ? `UP TO ${dollars(mostPay(l.pay))}` : ''}</b></div>
      ${best ? `<p class="card-best">Your best: ${minutes(best.time)}, ${best.lost ? `${best.lost} lost` : 'nobody lost'}, ${dollars(best.pay)}</p>` : ''}
      ${live ? '' : '<p class="card-note">Only the buildings are solid here so far. Its cars and walls are not marked.</p>'}
      <button class="go" data-a="team">SELECT OPERATIVES</button>
      <div class="card-small"><button data-a="edit">${live ? 'EDIT MAP' : 'MARK UP MAP'}</button>${m.own
        ? '<button data-a="reframe">CHANGE AREA</button><button data-a="remove">REMOVE</button>'
        : '<button data-a="hide">HIDE PLACE</button>'}</div>`;
    const box = card.querySelector('.card-photo')!;
    if (photo) box.appendChild(photo);
    else {
      box.textContent = 'LOADING PHOTO';
      void fetchImagery(areaOf(m, 20, 1400)).then((p) => {
        if (open !== key) return;
        const at = card.querySelector('.card-photo')!;
        at.textContent = '';
        at.appendChild(p.canvas);
      });
    }
    card.querySelector<HTMLElement>('.card-x')!.onclick = close;
    for (const b of card.querySelectorAll<HTMLElement>('[data-m]')) b.onclick = () => { mode = b.dataset.m as Mode; select(key); };
    const on = (a: string, fn: () => void) => { const b = card.querySelector<HTMLElement>(`[data-a=${a}]`); if (b) b.onclick = fn; };
    on('team', () => hooks.team(m, mode));
    on('edit', () => hooks.edit(m));
    on('reframe', () => hooks.reframe(m));
    on('hide', async () => {
      picks[key] = 'drop';
      close();
      fixes();
      if (!(await savePicks(picks))) $('.home-fix').textContent = 'COULD NOT SAVE THAT';
    });
    let sure = false;
    on('remove', async () => {
      const b = card.querySelector<HTMLElement>('[data-a=remove]')!;
      if (!sure) { sure = true; b.textContent = 'CLICK AGAIN'; b.classList.add('warn'); return; }
      if (!(await removePlace(key))) { b.textContent = 'NOT REMOVED'; return; }
      own = own.filter((x) => x.key !== key);
      close();
    });
  };

  /** Hidden places can always be brought back. */
  const fixes = () => {
    const n = SHORTLIST.filter((m) => picks[m.key] === 'drop').length;
    const box = $('.home-fix');
    box.innerHTML = n ? `<button>SHOW ${n} HIDDEN</button>` : '';
    const b = box.querySelector('button');
    if (b) b.onclick = async () => { picks = {}; await savePicks(picks); refresh(); fixes(); };
  };

  $('.home-shop').onclick = () => hooks.shop();
  $('.yard-btn').onclick = () => hooks.yards();
  $('.duel-btn').onclick = () => hooks.duel();
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden && open) close(); });

  let visit = 0;
  /** One map at a time, so the Earth keeps turning smoothly meanwhile. */
  const grade = async (mine: number) => {
    for (const m of all()) {
      if (mine !== visit) return;
      if (!m.own && measuredRisk(m.key, marked)) continue;
      try { risks.set(m.key, await riskOf(m)); } catch { continue; }
      if (mine !== visit) return;
      refresh();
      if (open === m.key) select(open);
      await new Promise((r) => setTimeout(r, 40));
    }
  };

  return {
    async show(key) {
      const mine = ++visit;
      root.hidden = false;
      globe.start();
      backdrop.start();
      if (key) open = key;
      own = await loadPlaces();
      refresh();
      const [p, maps] = await Promise.all([
        loadPicks(),
        drawnKeys(),
      ]);
      if (mine !== visit) return;
      picks = p;
      marked = maps;
      for (const m of all()) {
        const r = m.own ? null : measuredRisk(m.key, marked);
        if (r) risks.set(m.key, r);
      }
      refresh();
      fixes();
      if (open) select(open);
      void backdrop.load();
      void grade(mine);
    },
    hide() {
      visit++;
      root.hidden = true;
      globe.stop();
      backdrop.stop();
    },
  };
}
