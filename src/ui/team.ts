/** Who is going, and what each of them carries. Remembered between missions. */

import { CHOICES, NADES } from '../engine/combat';
import { TEAM, type Kit } from '../engine/world';
import { crew } from './stock';

export type Class = keyof typeof CHOICES;
export const CLASSES: Class[] = ['heavy', 'light', 'recon'];
const KEY = 'cc.team';

/** What the fourth, fifth and sixth man carry until somebody says otherwise. */
const MORE: Kit[] = [{ role: 'light', weapon: 'smg' }, { role: 'heavy', weapon: 'lmg' }, { role: 'recon', weapon: 'bolt' }];

/** Between two players it is always three against three. In a mission it is everybody on the books. */
export function loadTeam(seat = ''): Kit[] {
  try {
    const t = JSON.parse(localStorage.getItem(KEY + seat) ?? 'null') as Kit[] | null;
    if (Array.isArray(t) && t.length >= 3 && t.every((k) => k.role in CHOICES && CHOICES[k.role as Class].some((c) => c.id === k.weapon))) {
      for (const k of t) if (!k.nade || !(k.nade in NADES)) k.nade = 'smoke';
      return fill(t, seat);
    }
  } catch {
    // Fall through to the standard team.
  }
  return fill(structuredClone(TEAM), seat);
}

function fill(t: Kit[], seat: string): Kit[] {
  const n = seat ? 3 : crew();
  while (t.length < n) t.push({ ...MORE[(t.length - 3) % 3], nade: 'smoke' });
  t.length = n;
  // The first three always go.
  for (const k of t.slice(0, 3)) delete k.bench;
  return t;
}

export function saveTeam(team: Kit[], seat = ''): void {
  try { localStorage.setItem(KEY + seat, JSON.stringify(team)); } catch { /* Private window: it lasts until they leave. */ }
}
