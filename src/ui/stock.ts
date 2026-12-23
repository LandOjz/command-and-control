/**
 * What the shop sells.
 *
 * Gear is bought once and kept. Supplies are used up: grenades past the first are
 * paid for when they are thrown, and the drone needs a fresh battery every flight.
 */

import { CHOICES, WEAPONS } from '../engine/combat';
import { GEAR, GEARS, type GearId } from '../engine/gear';
import type { Nade } from '../engine/types';
import type { DroneFit } from '../engine/recon';
import type { Kit } from '../engine/world';
import { loadBank, saveBank } from './bank';

export type DroneId = keyof DroneFit;
export interface Ware { id: string; kind: 'weapon' | 'gear' | 'drone' | 'crew'; label: string; price: number; good: string; bad: string }

const GUNS: Record<string, number> = { shotgun: 240_000, carbine: 320_000, autorifle: 480_000, dmr: 520_000, battle: 560_000, quietbolt: 680_000 };
const KIT: Record<GearId, number> = { pouch: 180_000, mags: 220_000, ghillie: 340_000, scope: 360_000, plates: 420_000, can: 460_000, heat: 540_000 };
const DRONE: Record<DroneId, Omit<Ware, 'id' | 'kind'>> = {
  cells: { label: 'LONG BATTERY', price: 300_000, good: 'Ninety seconds in the air instead of fifty', bad: 'Every flight still needs a fresh one' },
  rotors: { label: 'QUIET ROTORS', price: 480_000, good: 'They hear it half as well', bad: 'A little slower' },
  thermal: { label: 'HEAT CAMERA', price: 750_000, good: 'Sees men under trees and in the dark, and picks them out twice as fast', bad: 'Does not see through a roof' },
};

/** More men, one after the other. Three make a fire team, six make two. */
const CREW: Array<Omit<Ware, 'kind'>> = [
  { id: 'four', label: 'FOURTH OPERATOR', price: 600_000, good: 'As good as the first three. The start of a second fire team', bad: 'Costs money every time he goes' },
  { id: 'five', label: 'FIFTH OPERATOR', price: 900_000, good: 'Two of them can take turns while the first team fights', bad: 'One more to keep in cover' },
  { id: 'six', label: 'SIXTH OPERATOR', price: 1_200_000, good: 'Two whole fire teams: one pins, the other goes round', bad: 'Six men make six times the noise' },
];

export const WARES: Ware[] = [
  ...CREW.map((c): Ware => ({ ...c, kind: 'crew' })),
  ...Object.values(CHOICES).flat().filter((c) => GUNS[c.id]).map((c): Ware => ({ id: c.id, kind: 'weapon', label: WEAPONS[c.id].name, price: GUNS[c.id], good: c.good, bad: c.bad })),
  ...GEARS.map((id): Ware => ({ id, kind: 'gear', label: GEAR[id].label, price: KIT[id], good: GEAR[id].good, bad: GEAR[id].bad })),
  ...(Object.keys(DRONE) as DroneId[]).map((id): Ware => ({ id, kind: 'drone', ...DRONE[id] })),
];

/** One battery, one flight. */
export const FLIGHT = 40_000;
/** The first one every man carries is free. */
export const EACH: Record<Nade, number> = { smoke: 10_000, flash: 15_000, frag: 20_000 };

export const priceOf = (id: string): number => WARES.find((w) => w.id === id)?.price ?? 0;
export const owns = (id: string): boolean => !priceOf(id) || loadBank().own.includes(id);

/** The one that has to be bought before this one, if there is one and it has not been. */
export function first(id: string): Ware | null {
  const i = CREW.findIndex((c) => c.id === id);
  return i > 0 && !owns(CREW[i - 1].id) ? WARES.find((w) => w.id === CREW[i - 1].id)! : null;
}
/** How many operators there are to choose from. */
export const crew = (): number => 3 + CREW.filter((c) => owns(c.id)).length;

export function purchase(id: string): boolean {
  if (first(id)) return false;
  const bank = loadBank();
  const price = priceOf(id);
  if (bank.own.includes(id)) return true;
  if (bank.money < price) return false;
  bank.money -= price;
  bank.own.push(id);
  return saveBank(bank);
}

/** Take money for something used up. Never more than there is. */
export function spend(amount: number): number {
  const bank = loadBank();
  const taken = Math.min(amount, bank.money);
  bank.money -= taken;
  saveBank(bank);
  return taken;
}

export const drone = (): DroneFit => ({ cells: owns('cells'), rotors: owns('rotors'), thermal: owns('thermal') });

/** The team with only what has been paid for, and the grenades there is money for. */
export function issue(team: Kit[]): Kit[] {
  let { money } = loadBank();
  return team.filter((k) => !k.bench).map((k) => {
    const kit: Kit = { ...k, gear: (k.gear ?? []).filter(owns) };
    if (!owns(kit.weapon)) kit.weapon = CHOICES[kit.role as keyof typeof CHOICES][0].id;
    const each = EACH[kit.nade ?? 'smoke'];
    const extra = Math.min(3, Math.floor(money / each));
    money -= extra * each;
    kit.carry = 1 + extra;
    return kit;
  });
}
