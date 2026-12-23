/**
 * What a mission pays.
 *
 * A fee for the objective that follows the risk, more for being quick, more for bringing everybody
 * home. A map pays its best result once: doing it better pays the difference, and
 * doing it again pays nothing, so the money measures how good you got, not how
 * many times you pressed PLAY.
 */

import type { IntelId } from './intel';

const KEY = 'cc.bank';

/** `extra` is what each man past the third costs to send. */
export const PAY = { time: 150_000, man: 50_000, extra: 75_000 } as const;
/** What a new commander is given to begin with. */
export const START = 250_000;
/** What a dollar from before the pay was put up is worth now. */
const OLD = 290;

export interface Best { pay: number; time: number; lost: number }
interface Bank { v: 2; money: number; best: Record<string, Best>; /** Bought for a mission and not used up yet. */ intel: Record<string, IntelId[]>; /** Bought in the shop, for good. */ own: string[]; /** What the drone found, until the mission is won. */ scout: Record<string, Scouted> }
/** Men the drone picked out, those it got a good look at, and whether they heard it. */
export interface Scouted { seen: string[]; known: string[]; heard: boolean }

export interface Payslip {
  objective: number;
  time: number;
  home: number;
  /** Taken off for sending more than three. */
  extra: number;
  total: number;
  /** What was really paid, once an earlier result on this map is taken off. */
  paid: number;
  before: Best | null;
  balance: number;
}

/** Weapons the team already carried when the shop opened stay theirs. */
function before(): string[] {
  try {
    const t = JSON.parse(localStorage.getItem('cc.team') ?? 'null') as Array<{ weapon?: string }> | null;
    return Array.isArray(t) ? [...new Set(t.map((k) => k?.weapon).filter((w): w is string => !!w && !['lmg', 'smg', 'bolt'].includes(w)))] : [];
  } catch { return []; }
}

export function loadBank(): Bank {
  try {
    const b = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Omit<Bank, 'v'> & { v?: number }) | null;
    if (b && Number.isFinite(b.money) && b.best && typeof b.best === 'object') {
      if (b.v === 2) return { ...b, v: 2, intel: b.intel ?? {}, own: b.own ?? before(), scout: b.scout ?? {} };
      // Earned at the old rates. The same results are worth the same again at the new ones.
      const now = (n: number) => Math.round((n * OLD) / 10_000) * 10_000;
      const best = Object.fromEntries(Object.entries(b.best).map(([k, r]) => [k, { ...r, pay: now(r.pay) }]));
      return { v: 2, money: now(b.money) + START, best, intel: {}, own: before(), scout: {} };
    }
  } catch {
    // An unreadable bank is an empty one.
  }
  return { v: 2, money: START, best: {}, intel: {}, own: before(), scout: {} };
}

/** Write the shop into an old bank once, so what the team carries later does not count as owned. */
export function openShop(): void { saveBank(loadBank()); }

/** The drone was heard, and that attempt is over. */
export function standDown(key: string): void {
  const bank = loadBank();
  if (!bank.scout[key]?.heard) return;
  bank.scout[key].heard = false;
  saveBank(bank);
}

export function saveBank(bank: Bank): boolean {
  try { localStorage.setItem(KEY, JSON.stringify(bank)); return true; } catch { return false; /* Private window: the mission still counts, the money does not keep. */ }
}

/** Seconds that still earn the whole time bonus, from how far there is to go. */
export const parTime = (metres: number): number => Math.round((30 + metres * 0.8) / 5) * 5;

/** The most a mission can pay. */
export const mostPay = (fee: number, men = 3): number => fee + PAY.time + PAY.man * men;

/** One best result for each kind of mission on each map. */
export const bankKey = (key: string, mode: string): string => (mode === 'attack' ? key : `${key}:${mode}`);

export function settle(key: string, r: { fee: number; time: number; par: number; men: number; lost: number }): Payslip {
  const bank = loadBank();
  const before = bank.best[key] ?? null;
  // Full bonus up to par, then draining away to nothing at twice that.
  const quick = Math.max(0, Math.min(1, 2 - r.time / r.par));
  const time = Math.round((PAY.time * quick) / 1000) * 1000;
  // Three men's worth, however many went. Every one lost costs the same.
  const home = PAY.man * Math.max(0, Math.min(3, r.men) - r.lost);
  const extra = PAY.extra * Math.max(0, r.men - 3);
  const total = Math.max(0, r.fee + time + home - extra);
  const paid = Math.max(0, total - (before?.pay ?? 0));
  bank.money += paid;
  if (!before || total > before.pay) bank.best[key] = { pay: total, time: Math.round(r.time), lost: r.lost };
  // Paid for until it is won, and no longer.
  delete bank.intel[key];
  delete bank.scout[key];
  saveBank(bank);
  return { objective: r.fee, time, home, extra, total, paid, before, balance: bank.money };
}

export const dollars = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;
export const minutes = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
