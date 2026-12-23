/**
 * Building and reading a man's plan.
 *
 * A plan is an ordered list of steps that lasts the whole mission, not one turn.
 * It is drawn once and runs until something changes. Three kinds of step make
 * three men into a team: WAIT stops everybody at the same word, COVER FIRE lasts
 * exactly as long as somebody else is moving, and SUPPORT follows a mate without
 * needing a route of its own.
 */

import { climbSeconds, feet } from './climb';
import { currentStep, MOVEMENT, waitingTurn, paceOf } from './combat';
import type { TerrainGrid } from './grid';
import type { Step, Unit, Vec } from './types';

/** A man shooting as he walks covers ground a little slower. */
export const FIRING_PACE = 0.8;

export function clearSteps(u: Unit): void {
  u.orders.steps = [];
  u.orders.cursor = 0;
  u.orders.elapsed = 0;
  u.orders.idle = 0;
}

export function setMove(u: Unit, path: Vec[]): void {
  clearSteps(u);
  u.orders.steps = [{ kind: 'move', path: [...path], at: path[path.length - 1] }];
}

export function nextStep(u: Unit): void {
  u.orders.cursor++;
  u.orders.elapsed = 0;
  u.orders.idle = 0;
}

/** Drop what he has already done. The step he is in the middle of keeps its clock. */
export function consumeCompleted(u: Unit): void {
  u.orders.steps.splice(0, u.orders.cursor);
  u.orders.cursor = 0;
}

/** Is everything his partner had to do first already done? */
export function turnCame(units: Unit[], s: Step): boolean {
  const mate = units.find((m) => m.id === s.mateId);
  return !mate || !mate.orders.steps.some((q, i) => i >= mate.orders.cursor && q.turn !== undefined && q.turn < s.turn!);
}

/** Has he still got something to do before he needs another word from the player? */
export function busy(units: Unit[], u: Unit, depth = 0): boolean {
  if (u.condition === 'dead' || u.condition === 'downed') return false;
  if (u.vault) return true;
  const s = currentStep(u);
  if (!s) return false;
  switch (s.kind) {
    case 'move': {
      if (!s.path?.length) return false;
      if (!waitingTurn(s) || turnCame(units, s)) return true;
      const mate = units.find((m) => m.id === s.mateId);
      return !!mate && depth < 3 && busy(units, mate, depth + 1);
    }
    // He keeps an enemy in mind for as long as it takes, but nobody waits for him.
    case 'fire': return !s.targetId || u.orders.idle < 5;
    case 'hold': return s.seconds !== undefined;
    case 'support': {
      if (s.path?.length) return true;
      const mate = units.find((m) => m.id === s.mateId);
      return !!mate && depth < 3 && busy(units, mate, depth + 1);
    }
    default: return true;
  }
}

/** Is he standing at a WAIT, or covering a mate with more of his own plan to come? */
export function waiting(u: Unit): boolean {
  const s = currentStep(u);
  return !!s && ((s.kind === 'hold' && !!s.go) || (s.kind === 'support' && u.orders.cursor < u.orders.steps.length - 1));
}

/** GO. Everybody who was waiting for the word moves on to the next part of his plan. */
export function release(u: Unit): boolean {
  if (!waiting(u)) return false;
  if (currentStep(u)?.kind === 'support') nextStep(u);
  const s = currentStep(u);
  if (s?.kind === 'hold' && s.go) nextStep(u);
  return true;
}

export interface Stop {
  /** Where in the list the leg is, or -1 for the place he is standing now. */
  index: number;
  pos: Vec;
  /** What he does there before the next leg, with where each one is in the list. */
  acts: Array<{ index: number; step: Step }>;
  /** Seconds to get here, counted from the last GO. */
  eta: number;
  /** Which GO sends him off again: 1 for his first wait, 2 for his second. */
  wait: number;
}

/** The plan as places on the map. This is what gets drawn, clicked and listed. */
export function planStops(u: Unit, grid: TerrainGrid): Stop[] {
  const stops: Stop[] = [{ index: -1, pos: feet(u), acts: [], eta: 0, wait: 0 }];
  let clock = 0;
  let waits = 0;
  for (let i = u.orders.cursor; i < u.orders.steps.length; i++) {
    const step = u.orders.steps[i];
    let here = stops[stops.length - 1];
    if (step.kind === 'move') {
      const end = step.path?.length ? step.path[step.path.length - 1] : step.at ?? here.pos;
      clock += legSeconds(grid, u, here.pos, step);
      stops.push({ index: i, pos: end, acts: [], eta: clock, wait: 0 });
      continue;
    }
    here = stops[stops.length - 1];
    here.acts.push({ index: i, step });
    if (step.kind === 'hold' && step.go) {
      here.wait = ++waits;
      clock = 0;
    } else clock += step.kind === 'smoke' ? (u.nade === 'smoke' ? 0.7 : u.nade === 'frag' ? 3 : 1.8) : step.seconds ?? 0;
  }
  return stops;
}

function legSeconds(grid: TerrainGrid, u: Unit, from: Vec, step: Step): number {
  const speed = MOVEMENT[step.pace ?? u.orders.move].speed * paceOf(u) * (u.condition === 'wounded' ? 0.6 : 1) * (step.into ? FIRING_PACE : 1);
  let t = 0;
  let a = from;
  for (const b of step.path ?? []) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if ((a.f ?? 0) !== (b.f ?? 0)) t += 2.6;
    if (b.over) { t += climbSeconds(u, b.over.by); a = b; continue; }
    const n = Math.max(1, Math.ceil(d));
    for (let i = 0; i < n; i++) {
      const c = grid.toCell({ x: a.x + ((b.x - a.x) * (i + 0.5)) / n, y: a.y + ((b.y - a.y) * (i + 0.5)) / n });
      const cost = !a.f && grid.inBounds(c.cx, c.cy) ? grid.moveCost[grid.idx(c.cx, c.cy)] : 1;
      t += ((d / n) * (Number.isFinite(cost) ? cost : 1)) / speed;
    }
    a = b;
  }
  return t;
}

/** Where he will be standing once he has done everything on his list. */
export function planEnd(u: Unit): Vec {
  for (let i = u.orders.steps.length - 1; i >= u.orders.cursor; i--) {
    const s = u.orders.steps[i];
    if (s.kind === 'move') return s.path?.length ? s.path[s.path.length - 1] : s.at ?? feet(u);
  }
  return feet(u);
}

/** One line for the list beside the map. */
export function describeStep(s: Step, mate = ''): string {
  switch (s.kind) {
    case 'move': return `${MOVEMENT[s.pace ?? 'walk'].label}`;
    case 'fire': return s.targetId ? 'SHOOT HIM' : 'COVER FIRE';
    case 'smoke': return 'THROW';
    case 'support': return `SUPPORT ${mate}`;
    case 'hold': return s.at ? 'WATCH AREA, WAIT FOR GO' : s.go ? 'WAIT FOR GO' : 'PAUSE';
  }
}

