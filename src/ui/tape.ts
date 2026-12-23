/**
 * The recorder.
 *
 * Every mission is written to the project's own games/ folder while the game runs
 * on this computer: where everybody was, second by second, what each man was behind
 * and why he was not shooting, and what was ordered at every GO. It never leaves
 * this machine, and a built copy of the game has nowhere to write it.
 */

import { isMoving } from '../engine/combat';
import type { TurnResult } from '../engine/sim';
import type { Unit } from '../engine/types';
import type { World } from '../engine/world';

interface Tape {
  map: string; mode: string; seed: number; at: string; end: string;
  team: Array<{ id: string; role: string; weapon: string }>;
  orders: Array<{ t: number; men: Record<string, unknown> }>;
  /** What the enemy was set to on a test map, and the moments the player marked as wrong. */
  grade: string;
  marks: Array<{ t: number; man: string }>;
  /**
   * t, then one row a man: id, x, y, floor, stance, condition, suppression, shooting, reading,
   * rounds fired so far, hits so far, rounds left, facing, state, and the enemies his side can see (ours and theirs apart).
   */
  seconds: Array<[number, Array<Array<string | number>>]>;
  events: Array<[number, string, string, string, string]>;
}

let tape: Tape | null = null;
let next = 0;

export function startTape(world: World, map: string, mode: string, grade = ''): void {
  endTape('LEFT');
  tape = {
    map, mode, grade, marks: [], seed: world.seed, at: new Date().toISOString(), end: '',
    team: world.units.map((u) => ({ id: u.id, role: u.role, weapon: u.weapon.id })), orders: [], seconds: [], events: [],
  };
  next = 0;
}

export function tapeOrders(world: World, t: number): void {
  tape?.orders.push({ t: Math.round(t * 10) / 10, men: Object.fromEntries(world.mine.map((u) => [u.id, structuredClone(u.orders.steps)])) });
}

/** The player saw something wrong just now. */
export function markTape(t: number, man: string): boolean {
  if (!tape) return false;
  tape.marks.push({ t: Math.round(t * 10) / 10, man });
  keepTape();
  return true;
}

/** What he is busy with that the picture does not show. */
const stateOf = (u: Unit): string => [
  u.ai?.mode ?? '', u.reloadTimer > 0 ? (isMoving(u) ? 'empty' : 'reload') : '', u.drawn ? 'pistol' : '', u.cornered ? 'cornered' : '', (u.stun ?? 0) > 0 ? 'stun' : '',
  u.lean ? 'lean' : '', u.tucked ? 'tucked' : '', u.orders.quiet ? 'quiet' : '', u.vault ? 'climb' : '', u.orders.steps[u.orders.cursor]?.pause?.now ? 'stopped' : '',
].filter(Boolean).join(' ');

export function tapeSlice(world: World, result: TurnResult, from: number): void {
  if (!tape) return;
  const now = new Map(world.units.map((u) => [u.id, [
    u.record.rounds, u.record.hits, u.ammo, +u.heading.toFixed(2), stateOf(u),
    u.ai ? '' : [...world.intel[u.faction].contacts.values()].filter((c) => c.live).map((c) => c.unitId).join(' '),
  ]]));
  for (const f of result.frames) {
    const t = from + f.t;
    if (t < next) continue;
    next = Math.floor(t) + 1;
    const shown = new Map(f.contacts.map((c) => [c.unitId, c.read]));
    tape.seconds.push([Math.round(t * 10) / 10, f.units.map((u) => {
      const read = u.read ?? shown.get(u.id);
      return [u.id, +u.pos.x.toFixed(1), +u.pos.y.toFixed(1), u.pos.f ?? 0, u.stance, u.condition, +u.suppression.toFixed(2), u.firing ? 1 : 0, read ? [read.cover, read.note].filter(Boolean).join(' / ') : '', ...(now.get(u.id) ?? [])];
    })]);
  }
  for (const e of result.events) if (e.kind !== 'shot' && e.kind !== 'impact') tape.events.push([Math.round((from + e.t) * 10) / 10, e.kind, e.actor ?? '', e.target ?? '', e.text ?? '']);
}

/** Every pause keeps what there is so far, so closing the window loses nothing. */
export function keepTape(): void { send(tape, 'SO FAR'); }

export function endTape(how: string): void {
  const done = tape;
  tape = null;
  send(done, how);
}

function send(done: Tape | null, how: string): void {
  // Looking at a map and leaving again is not a game.
  if (!done || done.seconds.length < 3) return;
  done.end = how;
  const name = `${done.at.replace(/[^0-9]/g, '').slice(0, 14)}-${done.map}`.slice(0, 60);
  void fetch(`/api/games/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-overwatch': 'editor' }, body: JSON.stringify(done), keepalive: JSON.stringify(done).length < 60_000 }).catch(() => { /* A built copy keeps none. */ });
}
