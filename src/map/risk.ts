/**
 * How dangerous a mission is, and what that is worth.
 *
 * The colours come from matches played by the computer on the real map, not from
 * opinion: how often a plain, sensible plan fails there. A map nobody has measured
 * yet is judged from its ground until it has been.
 */

import measured from '../risk.json';
import { waysIn } from '../engine/routes';
import type { Mode } from '../engine/world';
import { buildWorld, fingerprint, loadGround } from './ground';
import type { Mission } from './places';

export type Level = 'low' | 'medium' | 'high';
export interface Risk { level: Level; /** 0 safe, 1 hopeless. */ value: number }
export type Risks = Record<Mode, Risk>;

export const MODES: Record<Mode, { label: string; goal: string; brief: string }> = {
  attack: { label: 'ATTACK', goal: 'Take the objective from the men guarding it', brief: 'They are dug in and do not know you are coming. Take your time.' },
  secure: { label: 'SECURE', goal: 'Get to a neutral objective and hold it', brief: 'Another team is racing you there. Hold it alone for 25 seconds, or put them all down.' },
  defend: { label: 'DEFEND', goal: 'Hold the objective until help arrives', brief: 'Place your men first. A bigger force attacks from two sides. Last three minutes.' },
};

export const LEVELS: Record<Level, { label: string; colour: string; pay: number }> = {
  low: { label: 'LOW RISK', colour: '#5dff9b', pay: 300_000 },
  medium: { label: 'MEDIUM RISK', colour: '#ffd24a', pay: 450_000 },
  high: { label: 'HIGH RISK', colour: '#ff4d5e', pay: 600_000 },
};

const grade = (v: number): Risk => ({ value: v, level: v < 0.2 ? 'low' : v < 0.45 ? 'medium' : 'high' });

type Table = Record<string, { print: string } & Record<Mode, number>>;
const KEY = 'cc.risk';
const table = measured as Table;

function remembered(): Table {
  try { return (JSON.parse(localStorage.getItem(KEY) ?? 'null') as Table | null) ?? {}; } catch { return {}; }
}

const graded = (r: Record<Mode, number>): Risks => ({ attack: grade(r.attack), secure: grade(r.secure), defend: grade(r.defend) });

/** What was measured for a place nobody has drawn over since, without loading it. */
export function measuredRisk(key: string, drawn: Set<string>): Risks | null {
  return table[key] && !drawn.has(key) ? graded(table[key]) : null;
}

export async function riskOf(m: Mission): Promise<Risks> {
  const g = await loadGround(m);
  const print = fingerprint(g.marked, g.grid);
  const kept = table[m.key]?.print === print ? table[m.key] : remembered()[m.key];
  if (kept?.print === print) return graded(kept);

  const w = buildWorld(g, {});
  const ways = waysIn(g.grid, w.starts.blue, w.objective, w.danger);
  const best = ways[0];
  // The open ground on the best way in decides most of it.
  const open = best ? Math.min(1, best.exposed / 20) : 1;
  const base = 0.2 + open * 0.45;
  const row = { print, attack: base, secure: 0.35 + open * 0.2, defend: 0.62 - open * 0.3 };
  try { localStorage.setItem(KEY, JSON.stringify({ ...remembered(), [m.key]: row })); } catch { /* It is worked out again next time. */ }
  return graded(row);
}
