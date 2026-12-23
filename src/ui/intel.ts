/**
 * What you can find out about a mission before you go, and what it costs.
 *
 * The ground is free. The enemy is not. Anything bought is kept until the mission
 * is won, so losing never means paying for the same thing twice, and every word of
 * it is true: it is read straight from the men who are really there.
 */

import type { Unit, Vec } from '../engine/types';
import type { Mode, World } from '../engine/world';
import { bankKey, loadBank, saveBank, type Scouted } from './bank';

/** `places` is no longer sold: finding where they stand is the drone's job. Anybody who bought it keeps it. */
export type IntelId = 'count' | 'places' | 'backup';
export interface Item { id: IntelId; label: string; price: number; about: string }

const COUNT = { id: 'count' as const, label: 'HEAD COUNT', price: 60_000 };
export const ITEMS: Record<Mode, Item[]> = {
  attack: [
    { ...COUNT, about: 'How many guards there are, and what they carry' },
    { id: 'backup', label: 'REINFORCEMENTS', price: 90_000, about: 'Who else is close, where they wait and the way they come. Free if there is nobody' },
  ],
  secure: [{ ...COUNT, about: 'How many men the other team has, and what they carry' }],
  defend: [
    { ...COUNT, about: 'How many are coming, and what they carry' },
  ],
};

export const bought = (key: string, mode: Mode): IntelId[] => loadBank().intel[bankKey(key, mode)] ?? [];

/** What the drone has found here so far. */
export const scouted = (key: string, mode: Mode): Scouted | null => loadBank().scout[bankKey(key, mode)] ?? null;

/** Pay for one. Returns false if there is not enough money. */
export function buy(key: string, mode: Mode, item: Item, free = false): boolean {
  const bank = loadBank();
  const k = bankKey(key, mode);
  const have = bank.intel[k] ?? [];
  if (have.includes(item.id)) return true;
  const price = free ? 0 : item.price;
  if (bank.money < price) return false;
  bank.money -= price;
  bank.intel[k] = [...have, item.id];
  return saveBank(bank);
}

/** What the plan shows because it was paid for. */
export interface Briefing {
  count: string;
  men: Array<{ pos: Vec; label: string; patrol: Vec[]; /** Which way he faces, if the drone got a good look at him. */ look?: number; seen?: boolean }>;
  bases: Array<{ pos: Vec; men: number; gun: boolean; route: Vec[]; late: boolean }>;
  /** Paid to find out, and there was nobody. */
  alone: boolean;
}

const ARM: Record<string, string> = { lmg: 'machine gun', bolt: 'sniper', dmr: 'sniper' };

function tally(men: Unit[]): string {
  const special = new Map<string, number>();
  for (const u of men) if (ARM[u.weapon.id]) special.set(ARM[u.weapon.id], (special.get(ARM[u.weapon.id]) ?? 0) + 1);
  const rifles = men.length - [...special.values()].reduce((a, b) => a + b, 0);
  const words = [...special].map(([w, n]) => `${n} ${w}${n > 1 ? 's' : ''}`);
  if (rifles) words.push(`${rifles} rifle${rifles > 1 ? 's' : ''}`);
  return words.join(', ');
}

export function brief(w: World, have: IntelId[], found: Scouted | null = null): Briefing | null {
  if (!have.length && !found?.seen.length) return null;
  const base = (u: Unit) => u.ai?.drawn?.base;
  const men = w.theirs.filter((u) => !base(u));
  const groups = new Map<string, Unit[]>();
  for (const u of w.theirs) if (base(u)) { const k = JSON.stringify(base(u)!.route); groups.set(k, [...(groups.get(k) ?? []), u]); }
  const backup = have.includes('backup');
  const all = have.includes('places');
  const seen = (u: Unit) => all && !base(u) ? true : !!found?.seen.includes(u.id) && !(backup && base(u));
  const known = (u: Unit) => (all && !base(u)) || !!found?.known.includes(u.id);
  return {
    count: have.includes('count') ? `${men.length} ${w.mode === 'attack' ? (men.length === 1 ? 'GUARD' : 'GUARDS') : 'MEN'}: ${tally(men)}` : found?.seen.length && !all ? `${found.seen.length} FOUND BY THE DRONE` : '',
    men: w.theirs.filter(seen).map((u) => ({
      pos: { ...u.pos }, look: known(u) && !base(u) ? u.heading : undefined, label: known(u) ? (ARM[u.weapon.id] ?? '').toUpperCase() : '', patrol: known(u) && !base(u) ? (u.ai?.route ?? []).map((p) => ({ ...p })) : [],
    })),
    bases: backup ? [...groups.values()].map((g) => ({
      pos: { x: g.reduce((n, u) => n + u.pos.x, 0) / g.length, y: g.reduce((n, u) => n + u.pos.y, 0) / g.length },
      men: g.length, gun: g.some((u) => u.weapon.id === 'lmg'), route: base(g[0])!.route.map((p) => ({ ...p })), late: base(g[0])!.when === 'taken',
    })) : [],
    alone: backup && !groups.size,
  };
}

/** The whole briefing in one or two lines, for the way in. */
export function told(b: Briefing): string {
  const out = [b.count];
  if (b.men.length && !b.count.endsWith('DRONE')) out.push(b.count ? 'their positions are marked' : `${b.men.length} positions marked`);
  for (const g of b.bases) out.push(`${g.men} more ${g.late ? 'come once you are inside' : 'come at the first alarm'}${g.gun ? ', one machine gun' : ''}`);
  if (b.alone) out.push('nobody else is near');
  return out.filter(Boolean).map((t) => t.charAt(0).toUpperCase() + t.slice(1)).join('. ');
}
