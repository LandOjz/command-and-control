/**
 * Gear: what money changes about a man.
 *
 * Every piece gives something and costs something, so the best loadout depends on
 * the ground and not on the bank balance. The numbers here are the ones the fight
 * uses, and the same ones the bars on the team page are drawn from.
 */

import { NADES, ROLE, WEAPONS } from './combat';
import type { Nade, Role, Weapon } from './types';

export type GearId = 'scope' | 'can' | 'plates' | 'mags' | 'pouch' | 'ghillie' | 'heat';

/** Pieces one man can wear. */
export const SLOTS = 2;

interface Piece {
  label: string;
  good: string;
  bad: string;
  /** Weapons it does nothing for. */
  not?: string[];
  weapon?(w: Weapon): Partial<Weapon>;
  armour?: number;
  speed?: number;
  nades?: number;
  /** How much of him is left to see while he is still, or low and slow. */
  hide?: number;
  /** Sees warm men instead of light. */
  heat?: boolean;
}

export const GEAR: Record<GearId, Piece> = {
  scope: {
    label: 'LONG SCOPE', good: 'Reaches a quarter further, a little more accurate', bad: 'Harder to hit a man who is moving',
    not: ['shotgun', 'smg'],
    weapon: (w) => ({ effectiveRange: w.effectiveRange * 1.25, accuracy: w.accuracy * 1.07, movingPenalty: w.movingPenalty * 0.82 }),
  },
  can: {
    label: 'SUPPRESSOR', good: 'Heard a third as far', bad: 'A tenth less reach and punch',
    not: ['smg', 'quietbolt', 'shotgun'],
    weapon: (w) => ({ noise: w.noise * 0.35, effectiveRange: w.effectiveRange * 0.9, penetration: w.penetration * 0.9 }),
  },
  plates: { label: 'HEAVY PLATES', good: 'Stops more hits to the body', bad: 'A tenth slower', armour: 0.17, speed: 0.9 },
  mags: { label: 'BIG MAGAZINES', good: 'Half as many reloads', bad: 'A little slower', not: ['bolt', 'quietbolt'], speed: 0.96, weapon: (w) => ({ magazine: w.magazine * 2 }) },
  pouch: { label: 'GRENADE POUCH', good: 'One more grenade', bad: 'Takes up a place', nades: 1 },
  ghillie: { label: 'GHILLIE SUIT', good: 'Half as easy to see while still, sneaking or crawling', bad: 'Slower, and a shot still gives him away', not: ['smg', 'carbine', 'shotgun', 'lmg', 'autorifle', 'battle'], speed: 0.88, hide: 0.5 },
  heat: { label: 'THERMAL SIGHT', good: 'Sees men through leaves and in the dark as if it were day', bad: 'Narrow view. No help through walls, windows or smoke', heat: true },
};
export const GEARS = Object.keys(GEAR) as GearId[];

export const fits = (id: GearId, weapon: string): boolean => !GEAR[id].not?.includes(weapon);

/** A man as he goes in: his class, his weapon, and whatever is strapped to them. */
export function outfit(k: { role: Role; weapon: string; nade?: Nade; gear?: GearId[]; carry?: number }): { weapon: Weapon; armour: number; pace: number; nades: number; hide: number; heat: boolean } {
  const on = (k.gear ?? []).filter((g) => GEAR[g] && fits(g, k.weapon)).slice(0, SLOTS);
  let weapon = WEAPONS[k.weapon];
  let armour = ROLE[k.role].armour;
  let pace = 1;
  let hide = 1;
  let heat = false;
  let nades = NADES[k.nade ?? 'smoke'].count[k.role];
  for (const g of on) {
    const p = GEAR[g];
    if (p.weapon) weapon = { ...weapon, ...p.weapon(weapon) };
    armour = Math.min(0.92, armour + (p.armour ?? 0));
    pace *= p.speed ?? 1;
    hide *= p.hide ?? 1;
    nades += p.nades ?? 0;
    heat ||= !!p.heat;
  }
  return { weapon, armour, pace, hide, heat, nades: Math.min(nades, k.carry ?? nades) };
}
