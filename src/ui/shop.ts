/** The shop: gear for good, on one page. */

import { gun } from './ops';
import { dollars, loadBank } from './bank';
import { EACH, first, FLIGHT, owns, purchase, WARES, type Ware } from './stock';

const ICON: Record<string, string> = {
  ...Object.fromEntries((['four', 'five', 'six'] as const).map((id, n) => [id, Array.from({ length: n + 1 }, (_, i) => { const x = 48 + (i - n / 2) * 27; return `<path d="M${x - 10} 18a10 10 0 0 1 20 0v3h-20z"/><rect x="${x - 7}" y="22" width="14" height="8" rx="3"/><path d="M${x - 12} 60V42q0-10 12-10t12 10v18z"/><rect x="${x - 6}" y="40" width="12" height="9" fill="#0a2023"/>`; }).join('')])),
  scope: '<path d="M14 26h62v14H14zM8 22h10v22H8zM72 20h14v26H72zM36 18h16v8H36zM30 40h6v12h-6zM54 40h6v12h-6z"/>',
  can: '<path d="M10 24h66v18H10zM76 28h12v10H76z"/><path d="M22 24v18M34 24v18M46 24v18M58 24v18" stroke="#0a2023" stroke-width="2"/>',
  plates: '<path d="M26 8h44l8 14v22L66 58H30L18 44V22z"/><path d="M48 14v38M26 32h44" stroke="#0a2023" stroke-width="2.5"/>',
  mags: '<path d="M18 10h18l6 44-20 4zM52 10h18l6 44-20 4z"/>',
  pouch: '<path d="M16 24h64v32H16zM22 12h52v14H22z"/><circle cx="48" cy="40" r="8" fill="#0a2023"/>',
  ghillie: '<path d="M48 6c-12 0-18 8-18 18L14 58h68L66 24c0-10-6-18-18-18z"/><path d="M24 58l8-20M36 58l4-24M48 58V32M60 58l-4-24M72 58l-8-20" stroke="#0a2023" stroke-width="3"/><circle cx="48" cy="20" r="6" fill="#0a2023"/>',
  heat: '<path d="M18 22h50v22H18zM12 18h8v30h-8zM68 16h12v34H68z"/><circle cx="43" cy="33" r="8" fill="#0a2023"/><path d="M43 27c4 4 5 6 5 8a5 5 0 0 1-10 0c0-2 2-3 2-5 1 1 2 1 3-3z"/>',
  cells: '<path d="M14 18h62v30H14zM76 27h8v12h-8z"/><path d="M48 21l-12 14h9l-4 11 13-15h-9z" fill="#0a2023"/>',
  rotors: '<path d="M40 27h16v12H40z"/><path d="M42 30L22 16M54 30l20-14M42 36L22 50M54 36l20 14" stroke="currentColor" stroke-width="4"/><path d="M8 14h28M60 14h28M8 52h28M60 52h28" stroke="currentColor" stroke-width="5"/>',
  thermal: '<path d="M12 16h56v34H12zM68 24l16-6v30l-16-6z"/><circle cx="40" cy="33" r="11" fill="#0a2023"/><circle cx="40" cy="33" r="5"/>',
};

const GROUPS: Array<[Ware['kind'], string, string]> = [
  ['crew', 'OPERATORS', 'Hired once. You choose who goes on every mission'],
  ['weapon', 'WEAPONS', 'Any man of the right class can carry one'],
  ['gear', 'GEAR', 'One of each is enough for the whole team. A man wears two at most'],
  ['drone', 'DRONE', 'Fitted the moment you buy it'],
];
const FOR: Record<string, string> = { autorifle: 'HEAVY', battle: 'HEAVY', carbine: 'LIGHT', shotgun: 'LIGHT', quietbolt: 'RECON', dmr: 'RECON', ghillie: 'RECON' };

export function createShop(root: HTMLElement, hooks: { back(): void }): { show(): void; hide(): void } {
  const draw = (note = '') => {
    const { money } = loadBank();
    const top = root.scrollTop;
    root.innerHTML = `
      <header class="ops-head"><button data-a="back">← GLOBE</button><div><h1>SHOP</h1><p role="status">${note || 'Gear is yours for good. It never makes a man better, only different.'}</p></div><strong class="shop-money">${dollars(money)}</strong></header>
      ${GROUPS.map(([kind, title, about]) => `
      <section class="shop-row" data-k="${kind}"><h2>${title}<span>${about}</span></h2><div>${WARES.filter((w) => w.kind === kind).map((w) => {
        const own = owns(w.id);
        const short = w.price - money;
        const before = first(w.id);
        return `<article class="${own ? 'own' : short > 0 ? 'far' : ''}"><i>${kind === 'weapon' ? gun(w.id) : `<svg viewBox="0 0 96 66" aria-hidden="true"><g fill="currentColor">${ICON[w.id]}</g></svg>`}</i>
          <h3>${w.label}${FOR[w.id] ? `<span>${FOR[w.id]}</span>` : ''}</h3><p>${w.good}</p><p class="bad">${w.bad}</p>
          <button data-w="${w.id}" ${own || before || short > 0 ? 'disabled' : ''}>${own ? (w.kind === 'crew' ? 'HIRED' : 'YOURS') : before ? `${dollars(w.price)}<em>after the ${before.label.split(' ')[0].toLowerCase()}</em>` : short > 0 ? `${dollars(w.price)}<em>${dollars(short)} short</em>` : `${w.kind === 'crew' ? 'HIRE' : 'BUY'} ${dollars(w.price)}`}</button></article>`;
      }).join('')}</div></section>`).join('')}
      <section class="shop-row"><h2>SUPPLIES<span>Used up in the field. Nothing to buy here, it comes off your balance</span></h2>
        <dl><div><dt>Drone battery</dt><dd>${dollars(FLIGHT)} a flight</dd></div><div><dt>Smoke</dt><dd>${dollars(EACH.smoke)} each</dd></div><div><dt>Flash</dt><dd>${dollars(EACH.flash)} each</dd></div><div><dt>Frag</dt><dd>${dollars(EACH.frag)} each</dd></div></dl>
        <p>The first grenade each man throws on a mission is free. You pay for the rest only if he throws them.</p></section>`;
    root.scrollTop = top;
    root.querySelector<HTMLElement>('[data-a=back]')!.onclick = hooks.back;
    for (const b of root.querySelectorAll<HTMLElement>('[data-w]')) b.onclick = () => {
      const w = WARES.find((x) => x.id === b.dataset.w)!;
      draw(purchase(w.id) ? w.kind === 'crew' ? `${w.label} hired. Give him a weapon on the team page.` : `${w.label} is yours. ${w.kind === 'drone' ? 'It is on the drone now.' : 'Pick it on the team page.'}` : 'Not enough money for that.');
    };
  };
  addEventListener('keydown', (e) => { if (!root.hidden && e.key === 'Escape') hooks.back(); });
  return { show() { root.hidden = false; root.scrollTop = 0; draw(); }, hide() { root.hidden = true; } };
}
