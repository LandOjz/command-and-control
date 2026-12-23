/**
 * The simulation.
 *
 * Time runs ten ticks a second from plans fixed before anything happened. Both
 * sides act at once, and the same plans always give the same fight. It is run in
 * short slices, recorded as frames and played back, so the player can stop it at
 * any moment and a 1v1 can be resolved in one place.
 *
 * It STOPS the instant there is something worth deciding: an enemy seen, the team
 * noticed, a man hit, a man who will not go on. Watching a plan carry on that
 * went wrong two seconds ago is the least interesting thing this game can do.
 */

import { alert, noticed, threats, updateAi } from './ai';
import { cornerFor, coverOf, leanTo } from './lean';
import {
  unaware,
  assessShot, BREAK_THRESHOLD, precise, STEADY, currentStep, DISCIPLINE, hasFiringLine, HINT_RATIO,
  cycleFor, hasCleanLine, isGlassing, isMoving, MOVEMENT, perTick, PINNED_THRESHOLD, resolveShot, ROLE, SIDEARM,
  sighting, spotChance, stanceFor, SUPPRESSION_DECAY, waitingTurn, NADES,
  paceOf, normaliseAngle,
} from './combat';
import { GRADES } from './grades';
import type { SmokePuff, TerrainGrid } from './grid';
import { foeRead, manRead, type Read } from './reads';
import { isClean, trace, past } from './los';
import { tickCivs } from './civs';
import { alongCover, bestNearbyPosition, duckTo, runInstinct, sidestep } from './instinct';
import { aimPoints, AREA, shotFrom, supportSpot } from './engage';
import { clearSteps, FIRING_PACE, nextStep, turnCame } from './orders';
import { climbSeconds } from './climb';
import { blastRadius, letGo, lob, throwReach, tickNades, THROW_RANGE } from './grenade';
import { findPath } from './path';
import type { Contact, Faction, Hint, Nade, SimEvent, Stance, Step, Unit, Vec, MoveMode } from './types';
import { other, TICK, TURN_DURATION, World } from './world';



/** Seconds to climb one flight at a walk. */
const STAIR_SECONDS = 2.6;

/**
 * How far a moving man can be heard, in metres.
 *
 * Sight lines in a built-up area are short — the median on the village map is
 * about twenty metres — so two elements can pass within twenty metres of each
 * other and never once roll a detection, because a wall is between them every
 * tick. Sound does not care about the wall, and it is what makes the approach a
 * thing you are doing rather than a thing you are waiting through.
 */
const BASE_NOISE = 26;
/** Hard surfaces carry footfalls; ploughed earth swallows them. */
const GROUND_NOISE: Record<string, number> = {
  road: 1.3, track: 1.15, industrial: 1.25, building: 1.2, wall: 1,
  open: 1, field: 0.85, scrub: 1.1, woods: 1.15, hedge: 1.15, fence: 1, water: 1.4,
};

export interface Tracer {
  from: Vec;
  to: Vec;
  hit: boolean;
  friendly: boolean;
  /** Suppressing fire draws differently from an aimed shot. */
  suppressing: boolean;
  /** What could get past the things in the way: 1 is a clean line. */
  through?: number;
}

export interface FrameUnit {
  id: string;
  pos: Vec;
  heading: number;
  stance: Stance;
  condition: Unit['condition'];
  suppression: number;
  firing: boolean;
  /** Weapon in the shoulder, as opposed to carried. */
  weaponUp: boolean;
  reloading: boolean;
  moving: boolean;
  /** The square he is leaning into, round a corner. */
  lean: Vec | null;
  /** Up on something, climbing over it. */
  over: boolean;
  stunned: boolean;
  /** Stopped on his way because somebody is in his sights. */
  paused: boolean;
  glassing: boolean;
  ammo: number;
  /** Fighting it out from cover on his own account, half way along his route. */
  contact: boolean;
  read?: Read | null;
}

export interface Frame {
  t: number;
  units: FrameUnit[];
  tracers: Tracer[];
  contacts: Array<Contact & { read?: Read | null }>;
  smoke: SmokePuff[];
  /** Grenades in the air or lying there: where, and how high. */
  nades: Array<{ kind: Nade; pos: Vec; up: number }>;
  hints: Hint[];
  civs: Array<{ pos: Vec; heading: number; running: boolean; gone: boolean }>;
}

/** Why the turn stopped early. */
export type HaltReason =
  | 'contact' | 'casualty' | 'seen' | 'stalled' | 'enemydown' | 'none';

export interface TurnResult {
  frames: Frame[];
  events: SimEvent[];
  halt: HaltReason;
  haltText: string;
  /** Who or what the halt is about. */
  about?: string;
  /** The same for every side being watched, in the order they were given. */
  halts: Array<{ halt: HaltReason; text: string; about?: string } | null>;
  duration: number;
}

/**
 * What the player already knows, so only news stops the clock.
 *
 * Made fresh every time they press GO and carried from slice to slice.
 */
export interface Watch {
  side: Faction;
  known: Set<string>;
  hurt: Map<string, Unit['condition']>;
  down: number;
  fighting: boolean;
  rounds: number;
  /** Seconds since GO. */
  since: number;
  stalled: Unit | null;
}

const downCount = (world: World, f: Faction) => world.side(other(f)).filter((u) => u.condition === 'dead' || u.condition === 'downed').length;
const roundsFired = (world: World, f: Faction) => world.side(f).reduce((n, u) => n + u.record.rounds, 0);
/** Men with orders of their own, as opposed to guards, who only have a post. */
const mates = (world: World, u: Unit) => world.units.filter((m) => m.faction === u.faction);

export function newWatch(world: World, side: Faction = world.me): Watch {
  return {
    side,
    // Everybody on the map, radioed round or not: the player has already seen the marker.
    known: new Set(world.intel[side].contacts.keys()),
    hurt: new Map(world.side(side).map((u) => [u.id, u.condition])),
    down: downCount(world, side),
    fighting: fightOn(world, side),
    rounds: roundsFired(world, side),
    since: 0,
    stalled: null,
  };
}

/** Seconds a fight must run before more news of the same fight may interrupt it. */
const FIGHT_BEAT = 2.5;

function news(world: World, w: Watch): { halt: HaltReason; text: string; about?: string } | null {
  const ours = world.side(w.side);
  const hit = ours.find((u) => u.condition !== w.hurt.get(u.id));
  const fresh = [...world.intel[w.side].contacts.values()].find((c) => c.shared && !w.known.has(c.unitId));
  const stalled = w.stalled;

  if (!w.fighting) {
    if (hit) return { halt: 'casualty', text: `${hit.callsign} IS ${hit.condition === 'wounded' ? 'HIT' : 'DOWN'}`, about: hit.id };
    if (fightOn(world, w.side)) {
      if (roundsFired(world, w.side) === w.rounds) return { halt: 'seen', text: 'YOU HAVE BEEN SEEN' };
      // The player opened this one. It is the plan, not a surprise.
      w.fighting = true;
      w.since = 0;
      return null;
    }
    if (fresh) return { halt: 'contact', text: 'ENEMY SPOTTED', about: fresh.unitId };
    return null;
  }
  if (w.since < FIGHT_BEAT) return null;
  if (hit) return { halt: 'casualty', text: `${hit.callsign} IS ${hit.condition === 'wounded' ? 'HIT' : 'DOWN'}`, about: hit.id };
  if (stalled) return { halt: 'stalled', text: `${stalled.callsign} IS PINNED IN THE OPEN`, about: stalled.id };
  if (fresh) return { halt: 'contact', text: 'ANOTHER ENEMY', about: fresh.unitId };
  // Nobody can lift his head. Waiting will not change that.
  const left = ours.filter((u) => u.condition === 'ok' || u.condition === 'wounded');
  if (w.since > 9 && left.length && left.every((u) => u.suppression > PINNED_THRESHOLD)) {
    return { halt: 'stalled', text: left.length > 1 ? 'EVERYBODY IS PINNED' : `${left[0].callsign} IS PINNED`, about: left[0].id };
  }
  if (downCount(world, w.side) > w.down) return { halt: 'enemydown', text: 'ENEMY DOWN' };
  return null;
}

function snapshot(world: World, t: number, tracers: Tracer[]): Frame {
  const started = world.reads && fightOn(world);
  return {
    t,
    tracers,
    units: world.units.map((u) => ({
      id: u.id,
      pos: { ...u.pos },
      heading: u.heading,
      stance: u.stance,
      condition: u.condition,
      suppression: u.suppression,
      firing: u.firingTimer < 0.25,
      weaponUp: u.weaponUp,
      reloading: u.reloadTimer > 0 && !isMoving(u),
      moving: isMoving(u),
      lean: u.lean ? { ...u.lean } : null,
      over: !!u.vault,
      stunned: (u.stun ?? 0) > 0,
      paused: !!currentStep(u)?.pause?.now && !currentStep(u)!.pause!.mate,
      glassing: isGlassing(u),
      ammo: u.ammo,
      contact: !!currentStep(u)?.react && u.orders.steps.slice(u.orders.cursor + 1).some((s) => s.kind === 'move' && !s.react),
      read: world.reads && u.faction === world.me ? manRead(world, u, started) : null,
    })),
    contacts: [...world.contacts.values()].map((c) => {
      const foe = world.reads && c.live ? world.unit(c.unitId) : undefined;
      return { ...c, pos: { ...c.pos }, read: foe ? foeRead(world, foe, world.mine) : null };
    }),
    smoke: world.grid.smoke.map((s) => ({ ...s, pos: { ...s.pos } })),
    nades: world.nades.map((n) => {
      const k = 1 - Math.max(0, n.air) / n.flight;
      const legs = n.via ? [n.from, n.via, n.pos] : [n.from, n.pos];
      const long = legs.slice(1).map((p, i) => Math.hypot(p.x - legs[i].x, p.y - legs[i].y));
      let left = k * long.reduce((a, b) => a + b, 0);
      let i = 0;
      while (i < long.length - 1 && left > long[i]) left -= long[i++];
      const q = long[i] ? Math.min(1, left / long[i]) : 1;
      return { kind: n.kind, pos: { ...n.pos, x: legs[i].x + (legs[i + 1].x - legs[i].x) * q, y: legs[i].y + (legs[i + 1].y - legs[i].y) * q }, up: Math.sin(k * Math.PI) };
    }),
    hints: [...world.hints.values()].map((h) => ({ ...h, pos: { ...h.pos } })),
    civs: world.civs.map(({ pos, heading, running, gone }) => ({ pos: { ...pos }, heading, running, gone })),
  };
}

export function simulateTurn(
  world: World, haltOnEvents = true, seconds = TURN_DURATION, watching: Watch | Watch[] = newWatch(world),
): TurnResult {
  const events: SimEvent[] = [];
  const frames: Frame[] = [];
  const watches = Array.isArray(watching) ? watching : [watching];
  let halts: TurnResult['halts'] = watches.map(() => null);
  let stopAt = seconds;

  for (let t = 0; t < stopAt - 1e-6; t += TICK) {
    const tracers: Tracer[] = [];

    for (const u of world.units) if (u.ai) updateAi(world, u, TICK);
    fragIdeas(world, TICK);
    for (const c of world.commanders) c.tick(world, TICK);
    // The player's men look after themselves too. Enemy AI always did; yours
    // standing upright in the open waiting for orders is why the firefights
    // never looked like firefights.
    instincts(world, TICK, t, events, watches);
    for (const u of world.units) runStep(world, u, TICK, t, events);
    tickNades(world, TICK, t, events, (by, u, wound) => applyWound(world, by, u, wound, 'torso', t, events, true));

    leans(world);

    tickCivs(world, TICK);
    world.advanceSmoke(TICK);
    world.advanceComms(TICK, events);
    listen(world, TICK, t, events);
    outThere(world, () => {
      perceive(world, TICK, t, events);
      engage(world, TICK, t, events, tracers);
    });
    upkeep(world, TICK, t, events);
    world.ageHints(TICK);
    world.tickMission(TICK);

    frames.push(snapshot(world, t + TICK, tracers));

    for (const w of watches) w.since += TICK;
    if (haltOnEvents && halts.every((h) => !h)) {
      halts = watches.map((w) => news(world, w));
      const ends: number[] = [];
      halts.forEach((h, i) => {
        if (!h) return;
        // Long enough to see it happen, not long enough to suffer for it.
        ends.push(t + (h.halt === 'enemydown' ? 1.0 : 0.6));
        events.push({ t, kind: 'halt', faction: watches[i].side, ear: watches[i].side, text: h.text });
      });
      // The later of the two, whichever side was asked first, so both windows of a match agree.
      if (ends.length) stopAt = Math.min(seconds, Math.max(...ends));
    }
    if (world.winner) break;
  }

  world.updateVisibility();
  world.turn++;
  world.log.push(...events);

  const [first] = halts;
  return { frames, events, halt: first?.halt ?? 'none', haltText: first?.text ?? '', about: first?.about, halts, duration: frames.length * TICK };
}

/** Seconds between one grenade and the next from the same side. */
const FRAG_GAP = 14;

/**
 * Whether anybody on the computer's side throws one.
 *
 * Only at somebody he knows about and cannot shoot, only when none of his own are
 * near it, and never two at once. He throws it from behind what he is behind.
 */
function fragIdeas(world: World, dt: number): void {
  const { grid } = world;
  for (const side of ['blue', 'red'] as const) {
    world.fragWait[side] = Math.max(0, world.fragWait[side] - dt);
    if (world.fragWait[side] > 0) continue;
    const led = world.commanders.some((c) => c.cfg.side === side);
    const men = world.active(side);
    // One man thinks about it at a time.
    const tick = Math.round(world.time / TICK);
    const u = men.length && tick % 3 === 0 ? men[(tick / 3) % men.length] : null;
    if (!u || (!u.ai && !led) || u.nade !== 'frag' || u.smoke <= 0 || isMoving(u) || u.vault || u.climb > 0 || (u.stun ?? 0) > 0) continue;
    if (u.suppression > BREAK_THRESHOLD || u.settled < 1.5 || u.reloadTimer > 0 || (u.ai && u.ai.mode !== 'alert' && u.ai.mode !== 'searching')) continue;
    // Guards go by where they last saw somebody, a team by what it has marked.
    const foes = u.ai ? (u.ai.lastKnown && u.ai.lastKnownAge < 9 ? [u.ai.lastKnown, ...threats(world, u)] : [])
      : [...world.intel[side].contacts.values()].filter((c) => c.condition !== 'dead' && c.condition !== 'downed' && !c.gone && (c.live || c.age < 7) && world.knows(u, c)).map((c) => c.pos);
    for (const pos of foes) {
      const c = { pos };
      const d = Math.hypot(c.pos.x - u.pos.x, c.pos.y - u.pos.y);
      if (d < 9 || d > 24) continue;
      const line = trace(grid, u.pos, c.pos);
      if (!line.blocked && isClean(line) && grid.coverAgainst(c.pos, u.pos) < 0.45) continue;
      const stray = u.grade ? GRADES[u.grade].stray : 1.2;
      const at = { ...c.pos, x: c.pos.x + world.rng.range(-stray, stray), y: c.pos.y + world.rng.range(-stray, stray) };
      const way = lob(grid, u.pos, at, true);
      if (!way) continue;
      const r = blastRadius(grid, 'frag', way.at) + 1.5;
      if (men.some((m) => Math.hypot(m.pos.x - way.at.x, m.pos.y - way.at.y) < r)) continue;
      const step: Step = { kind: 'smoke', at: way.at };
      if (u.ai) { u.orders.steps = [step]; u.orders.cursor = 0; u.ai.dodge = 1.4; }
      else u.orders.steps.splice(u.orders.cursor, 0, step);
      u.orders.elapsed = 0;
      u.throwTimer = 0;
      world.fragWait[side] = FRAG_GAP;
      break;
    }
  }
}

/** Whether a man is in any state to lean out. */
const canLean = (u: Unit): boolean =>
  (!u.ai || (GRADES[u.grade ?? 'medium'].drilled && (u.ai.mode === 'alert' || u.ai.mode === 'searching') && u.ai.reaction <= 0))
  && u.condition !== 'dead' && u.condition !== 'downed' && !isMoving(u) && !u.vault && !((u.stun ?? 0) > 0)
  && u.climb <= 0 && u.stance !== 'prone' && u.suppression <= BREAK_THRESHOLD;

/**
 * Who is leaning round a corner this moment, and which way.
 *
 * What he was told to watch or shoot comes first, then whoever he knows about. He
 * never does it for somebody he can already see, and with rounds coming in he spends
 * a third of the time back behind the wall.
 */
function leans(world: World): void {
  const { grid } = world;
  for (const u of world.units) {
    const was = u.lean ?? u.tucked ?? null;
    u.lean = null;
    u.tucked = null;
    if (!canLean(u)) continue;
    const step = currentStep(u);
    const { contacts } = world.intel[u.faction];
    const told = step?.kind === 'fire' && step.targetId ? contacts.get(step.targetId)?.pos ?? step.at : step?.kind === 'hold' || step?.kind === 'fire' ? step.at : u.ai && u.ai.lastKnownAge < 25 ? u.ai.lastKnown : undefined;
    const known = [...contacts.values()]
      .filter((c) => c.condition !== 'dead' && !c.gone && c.age < 25 && world.knows(u, c))
      .sort((a, b) => Number(b.live) - Number(a.live) || Math.hypot(a.pos.x - u.pos.x, a.pos.y - u.pos.y) - Math.hypot(b.pos.x - u.pos.x, b.pos.y - u.pos.y) || (a.unitId < b.unitId ? -1 : 1));
    // Somebody in plain sight already. He deals with him from where he is.
    if (known.some((c) => c.live && !trace(grid, u.pos, c.pos).blocked)) continue;
    const points = [...(told ? [told] : []), ...known.slice(0, 3).map((c) => c.pos)];
    let to: Vec | null = null;
    for (const p of points) {
      if (!trace(grid, u.pos, p).blocked) { if (p === told) break; continue; }
      // The same side as before, as long as it still does.
      to = was && !trace(grid, was, p).blocked && Math.hypot(was.x - u.pos.x, was.y - u.pos.y) < 1.6 ? was : leanTo(grid, u.pos, p);
      if (to) break;
    }
    if (!to) continue;
    if (u.reloadTimer > 0 || (u.tookFire < 3 && u.settled % PEEK > PEEK_UP)) u.tucked = to;
    else u.lean = to;
  }
}

/** Seeing and shooting are done from where a leaning man's head is, not from where his feet are. */
function outThere(world: World, act: () => void): void {
  const men = world.units.filter((u) => u.lean);
  const feet = men.map((u) => u.pos);
  for (const u of men) u.pos = { ...u.lean! };
  act();
  men.forEach((u, i) => { u.pos = feet[i]; });
}

/**
 * Where a man believes the danger is.
 *
 * His own eyes first, then anything the element has passed him, then the last
 * place rounds came from. With none of those he has nothing to react to.
 */
function threatFor(world: World, u: Unit): { at: Vec | null; target: Unit | null } {
  const told = currentStep(u);
  const mine = told?.kind === 'fire' && told.targetId ? told.targetId : null;
  let nearest: Unit | null = null;
  let best = Infinity;
  const it = world.intel[u.faction];
  for (const c of it.contacts.values()) {
    if (!c.live || c.condition === 'dead') continue;
    if (!world.knows(u, c)) continue;
    const red = world.unit(c.unitId);
    if (!red || red.condition === 'dead' || red.condition === 'downed') continue;
    const d = red.id === mine ? 0 : Math.hypot(red.pos.x - u.pos.x, red.pos.y - u.pos.y);
    if (d < best) { best = d; nearest = red; }
  }
  if (nearest) return { at: { ...nearest.pos }, target: nearest };

  // Nothing seen, but something is shooting: react toward the noise.
  let hint: Vec | null = null;
  let hd = Infinity;
  for (const h of it.hints.values()) {
    if (h.kind === 'movement') continue;
    const d = Math.hypot(h.pos.x - u.pos.x, h.pos.y - u.pos.y);
    if (d < hd) { hd = d; hint = h.pos; }
  }
  return { at: hint, target: null };
}

/**
 * Has it started?
 *
 * Until it has, nobody following a plan fires of his own accord. The first
 * shot gives away everything a careful approach was for, so it belongs to the
 * player: it is taken when he orders it, or when the enemy is already onto them.
 */
export function fightOn(world: World, side: Faction = world.me): boolean {
  const ours = world.side(side).filter((u) => u.condition !== 'dead');
  if (ours.some((u) => u.tookFire < 3 || u.firingTimer < 3)) return true;
  const them = world.side(other(side)).filter((r) => r.condition !== 'dead' && r.condition !== 'downed');
  if (them.some((r) => r.ai?.mode === 'alert')) return true;
  // Two teams looking straight at each other: nobody is waiting for anybody's word.
  const we = world.intel[side].contacts;
  const they = world.intel[other(side)].contacts;
  if (them.some((r) => !r.ai && we.get(r.id)?.live && ours.some((u) => they.get(u.id)?.live && !trace(world.grid, u.pos, r.pos).blocked))) return true;
  // A lull is not the end of it. With shots only just fired and a man who knows about
  // them in plain sight, nobody goes back to waiting for the word.
  return ours.some((u) => u.tookFire < LULL || u.firingTimer < LULL)
    && them.some((r) => !unaware(r) && world.intel[side].contacts.get(r.id)?.live);
}

/** Seconds of quiet before a fight is over, while there is still an enemy in sight. */
const LULL = 25;

function instincts(world: World, dt: number, t: number, events: SimEvent[], watches: Watch[]): void {
  // Before the first shot a man stays exactly where he was put. Dashing about for
  // a better angle is loud, and nobody is shooting yet.
  const on = { blue: fightOn(world, 'blue'), red: fightOn(world, 'red') };
  for (const u of world.units) {
    if (u.ai) continue;
    const started = on[u.faction];
    if (u.instinctLock > 0) u.instinctLock = Math.max(0, u.instinctLock - dt);
    if (u.condition === 'dead' || u.condition === 'downed' || u.vault || (u.stun ?? 0) > 0) continue;
    if (u.orders.quiet && u.tookFire > 2) continue;

    const { at, target } = threatFor(world, u);
    if (!at) continue;
    if (!currentStep(u)) u.heading = Math.atan2(at.y - u.pos.y, at.x - u.pos.x);

    // Lying behind a car he cannot shoot over it. Once it has started, up on a knee.
    if (started && u.orders.move === 'crawl' && !isMoving(u) && u.suppression < BREAK_THRESHOLD && world.grid.coverHeightToward(u.pos, at) === 1 && !world.grid.lowEnough(u.pos, at)) {
      u.orders.move = 'sneak';
      u.stance = 'crouch';
    }

    // Somebody a few steps away. Whoever turns his back on that to look for cover is dead.
    if (started && atHand(world, u)) { u.hunt = 0; continue; }

    // Standing in front of somebody who is behind something, with nothing of his own.
    const step = currentStep(u);
    const free = !step || step.kind === 'support' || (step.kind === 'fire' && !step.react) || (step.kind === 'hold' && !step.ambush);
    // Kneeling in the open with an empty rifle: that is not the place to change it.
    if (started && free && !isMoving(u) && (u.ammo <= 0 || u.reloadTimer > 1.5) && !safeHere(world, u) && runDryToCover(world, u, t, events)) continue;
    const exposed = started && free && !!target && !unaware(target) && !inTheOpen(world, u, target, 70) && !trace(world.grid, u.pos, target.pos).blocked;
    const r = runInstinct(world.grid, u, at, exposed);
    // Once is news. Every two seconds is nagging.
    if (r.stalled && world.time - u.nagged > 12) {
      u.nagged = world.time;
      for (const w of watches) if (w.side === u.faction) w.stalled = u;
    }
    if (r.acted && r.text) {
      events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: r.text });
    }
    if (!r.acted && started && target) slide(world, u, target, dt, t, events);
    else u.hunt = 0;
  }
}

/**
 * Nothing to shoot at from this end of the car, so he tries the other end.
 *
 * That is as far as his own judgement goes. Going round somebody, or across open
 * ground for a better angle, is an order, and orders come from the player.
 */
function slide(world: World, u: Unit, target: Unit, dt: number, t: number, events: SimEvent[]): void {
  if (u.lean || u.tucked) { u.hunt = 0; return; }
  const step = currentStep(u);
  const free = !step || step.kind === 'support' || (step.kind === 'hold' && !step.ambush) || (step.kind === 'fire' && !!step.targetId) || (step.kind === 'move' && waitingTurn(step));
  if (!free || isMoving(u) || u.instinctLock > 0 || u.suppression > BREAK_THRESHOLD || u.reloadTimer > 0 || pickTarget(world, u, (e) => isClean(trace(world.grid, u.pos, e.pos)))) { u.hunt = 0; return; }
  u.hunt += dt;
  if (u.hunt < 1.5) return;
  u.hunt = -3;
  const it = [...world.intel[u.faction].contacts.values()].filter((c) => c.condition !== 'dead' && !c.gone && c.age < 30);
  const taken = mates(world, u).filter((m) => m !== u && m.condition !== 'dead').map((m) => m.pos);
  const mine = step?.kind === 'fire' ? step.targetId : null;
  const foes = it.filter((c) => c.live).sort((a, b) => Number(b.unitId === mine) - Number(a.unitId === mine)
    || Math.hypot(a.pos.x - u.pos.x, a.pos.y - u.pos.y) - Math.hypot(b.pos.x - u.pos.x, b.pos.y - u.pos.y) || (a.unitId < b.unitId ? -1 : 1));
  for (const c of foes.slice(0, 3)) {
    const rest = it.filter((o) => o !== c).map((o) => o.pos);
    // With nothing solid beside him there is nothing to lose by stepping clear of the bush.
    const spot = world.grid.coverAgainst(u.pos, c.pos, 'crouch') >= 0.45
      ? alongCover(world.grid, u, c.pos, rest, taken) : sidestep(world.grid, u, c.pos, rest, taken);
    if (!spot || !duckTo(world.grid, u, spot)) continue;
    // A slide, not a dash: he stays low behind it the whole way.
    currentStep(u)!.pace = 'sneak';
    u.instinctLock = 3;
    events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: SHIFTING ALONG FOR A SHOT` });
    return;
  }
}

// ------------------------------------------------------------------ steps

/**
 * Advance one man through his ordered turn.
 *
 * Steps complete on their own terms — a move ends when the route runs out, a
 * fire or hold ends when its seconds are spent — and the cursor moves on. A man
 * who runs out of steps simply stands there, which is a legitimate order.
 */
function runStep(world: World, u: Unit, dt: number, t: number, events: SimEvent[]): void {
  if (u.condition === 'dead' || u.condition === 'downed') {
    clearSteps(u);
    u.weaponUp = false;
    return;
  }

  if (u.vault) {
    // Up and over. Nothing he hears half way changes his mind.
    const v = u.vault;
    v.done = Math.min(v.secs, v.done + dt);
    const k = v.done / v.secs;
    u.pos = { x: v.from.x + (v.to.x - v.from.x) * k, y: v.from.y + (v.to.y - v.from.y) * k };
    u.heading = Math.atan2(v.to.y - v.from.y, v.to.x - v.from.x);
    u.stance = 'stand';
    u.settled = 0;
    if (k >= 1) { u.pos = { ...v.to }; u.vault = null; }
    return;
  }

  // Blind and deaf: he stays where he is until it passes.
  if ((u.stun ?? 0) > 0) { u.settled = 0; if (u.stance === 'stand') u.stance = 'crouch'; return; }

  applyStance(u, world.grid);

  const step = currentStep(u);
  if (!step) {
    u.settled += dt;
    return;
  }

  u.orders.elapsed += dt;

  switch (step.kind) {
    case 'move': {
      if (waitingTurn(step)) {
        u.settled += dt;
        const mate = world.unit(step.mateId ?? '');
        if (!mate || mate.condition === 'dead' || mate.condition === 'downed') {
          // Nobody left to cover him. He stays where he is until he is told.
          while (currentStep(u)?.turn !== undefined) nextStep(u);
        } else if (u.orders.elapsed > 0.8 && turnCame(world.units, step)) {
          step.ready = true;
          events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: MOVING` });
        }
        break;
      }
      if (stopToReload(world, u, step, dt, t, events) || letHimCatchUp(world, u, step, dt) || stopToShoot(world, u, step, dt, t, events)) break;
      if (step.into) u.orders.move = step.pace === 'sneak' ? 'sneak' : 'walk';
      else if (step.pace) u.orders.move = step.pace;
      if (walk(world, u, step, dt)) {
        nextStep(u);
        settleDown(u);
      }
      break;
    }
    case 'support': {
      if (supportMate(world, u, step, dt, t, events)) nextStep(u);
      break;
    }
    case 'smoke': {
      if (throwSmoke(world, u, step, dt, t, events)) nextStep(u);
      break;
    }
    case 'hold': {
      if (takeCorner(world, u, step, dt, t, events)) break;
      u.settled += dt;
      if (step.at) u.heading = Math.atan2(step.at.y - u.pos.y, step.at.x - u.pos.x);
      else if (step.facing !== null && step.facing !== undefined) u.heading = step.facing;
      if (step.seconds !== undefined && u.orders.elapsed >= step.seconds) nextStep(u);
      break;
    }
    case 'fire': {
      u.settled += dt;
      if (step.targetId) {
        // Told to kill a man who is down, or long gone: that order is finished.
        const foe = world.unit(step.targetId);
        // One nobody has laid eyes on for a minute as well.
        const c = world.intel[u.faction].contacts.get(step.targetId);
        const lost = !u.ai && (!c || !!c.gone || c.age > 60);
        // With more to do after it he does not wait for a shot that is not coming.
        const more = u.orders.cursor < u.orders.steps.length - 1;
        const forMate = mates(world, u).some((m) => m !== u && isMoving(m));
        const done = !!step.react && step.seconds !== undefined && (u.orders.elapsed > step.seconds || (!!foe && u.orders.elapsed > 2 && foe.suppression > 0.7));
        if (!foe || foe.condition === 'dead' || foe.condition === 'downed' || lost || done
          || ((u.ai || more) && u.orders.idle > (precise(u) ? 10 : 5))
          || (!u.ai && more && u.orders.elapsed > (step.mode === 'pin' ? 15 : 30) && !forMate)) nextStep(u);
      } else if (u.orders.idle > 1.5 || u.orders.elapsed > 25 || (u.orders.elapsed > 5 && !mates(world, u).some((m) => m !== u && isMoving(m)))) {
        // Cover fire is for somebody. It lasts as long as they are moving.
        nextStep(u);
      }
      break;
    }
  }
}

/**
 * Told to watch a hallway or a street, he does it from the corner and not from the
 * middle of it: a step or two to where the wall covers him and he can lean round.
 */
function takeCorner(world: World, u: Unit, step: Step, dt: number, t: number, events: SimEvent[]): boolean {
  if (u.ai || !step.at || u.orders.elapsed > dt * 1.5 || step.tucked) return false;
  step.tucked = true;
  // Behind a car or at a window he is already where he ought to be.
  if (world.grid.coverHeightToward(u.pos, step.at) === 1 && !trace(world.grid, u.pos, step.at).blocked) return false;
  const taken = mates(world, u).filter((m) => m !== u && m.condition !== 'dead').map((m) => m.pos);
  const spot = cornerFor(world.grid, u.pos, step.at, taken);
  if (!spot || Math.hypot(spot.x - u.pos.x, spot.y - u.pos.y) < 0.4 || !duckTo(world.grid, u, spot)) return false;
  currentStep(u)!.pace = 'sneak';
  events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: ON THE CORNER` });
  return true;
}

/** Nobody he knows of can put a round into him where he is: they have no line, or he is well behind something. */
function safeHere(world: World, u: Unit): boolean {
  for (const c of world.intel[u.faction].contacts.values()) {
    if (c.condition === 'dead' || c.condition === 'downed' || c.gone || c.age > 20) continue;
    if (!trace(world.grid, u.pos, c.pos).blocked && world.grid.coverAgainst(u.pos, c.pos, 'crouch') < 0.45) return false;
  }
  return true;
}

/** Half a magazine gone and it has gone quiet. */
const runningLow = (u: Unit): boolean => u.ammo <= u.weapon.magazine * 0.45 && u.firingTimer > 2.5 && u.tookFire > 2.5;

/** Two men who look after each other never change magazines at the same moment. */
const mateIsDry = (world: World, u: Unit): boolean => {
  const s = currentStep(u);
  const m = s?.kind === 'support' && s.mateId ? world.unit(s.mateId) : minder(world, u);
  return !!m && (m.reloadTimer > 0 || m.ammo <= 0);
};

/** Empty and in the open: the nearest thing to get behind, a few steps away. */
function runDryToCover(world: World, u: Unit, t: number, events: SimEvent[]): boolean {
  if (u.instinctLock > 0 || u.orders.quiet) return false;
  const { at } = threatFor(world, u);
  if (!at) return false;
  const spot = bestNearbyPosition(world.grid, u.pos, at, 'crouch', 9, false);
  if (!spot || (spot.cover < 0.45 && !trace(world.grid, spot.pos, at).blocked) || !duckTo(world.grid, u, spot.pos)) return false;
  u.instinctLock = 3;
  events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: EMPTY. GETTING INTO COVER` });
  return true;
}

/**
 * Nobody changes a magazine at a run. Empty, he gets behind something and does it there.
 * After a fight he does it before he moves on, if where he is will hide him.
 */
function stopToReload(world: World, u: Unit, step: Step, dt: number, t: number, events: SimEvent[]): boolean {
  if (step.pause?.reload) step.pause = undefined;
  if (u.ai || step.push) return false;
  const empty = u.reloadTimer > 0 || u.ammo <= 0;
  if (!empty && !(runningLow(u) && !step.react && !mateIsDry(world, u))) return false;
  if (!safeHere(world, u)) {
    if (empty && !step.react) runDryToCover(world, u, t, events);
    return false;
  }
  // Already on his way into cover: get there first.
  if (step.react && (step.path?.length ?? 0) > 2) return false;
  if (!empty) u.ammo = 0;
  step.pause = { on: '', secs: 0, now: true, reload: true };
  u.settled += dt;
  settleDown(u);
  return true;
}

/** The man looking after him, if there is one on his feet. */
const minder = (world: World, u: Unit): Unit | undefined =>
  mates(world, u).find((m) => m !== u && m.condition !== 'dead' && m.condition !== 'downed' && currentStep(m)?.kind === 'support' && currentStep(m)!.mateId === u.id);

/** Metres between two men who are still together, and how near they get before they go on. */
const TOGETHER = 13;
const CLOSED_UP = 8;

/**
 * Under fire a pair goes one at a time. Before he starts the next leg he covers the
 * man behind him until that man has closed up.
 */
function letHimCatchUp(world: World, u: Unit, step: Step, dt: number): boolean {
  const waiting = !!step.pause?.mate;
  if (waiting) step.pause!.now = false;
  else if (step.pause) return false;
  if (u.ai || step.push || step.react || step.turn !== undefined) return false;
  const him = minder(world, u);
  const secs = step.waited ?? 0;
  if (!him || secs > 10 || him.suppression > BREAK_THRESHOLD) return false;
  const away = Math.hypot(him.pos.x - u.pos.x, him.pos.y - u.pos.y);
  // Once he has stopped he waits until they are properly together again.
  if (away <= (waiting ? CLOSED_UP : TOGETHER) || (precise(him) && away < 34)) return false;
  // Never out in front of a gun: the next thing worth kneeling behind is soon enough.
  if (!waiting && fightOn(world, u.faction) && !safeHere(world, u)) return false;
  step.waited = secs + dt;
  step.pause = { on: him.id, secs, now: true, mate: true };
  u.settled += dt;
  settleDown(u);
  return true;
}

/** How near an enemy in the open has to be before a man stops on his way for him. */
const STOP_FOR = 45;
/** And one behind something, who has to be fought from behind something. */
const FIGHT_FOR = 55;
/** Seconds he gives a man in the open, and a man in cover, before he gets on with it. */
const STOP_OPEN = 6;
const STOP_COVER = 14;
/** And one his path runs straight into. */
const STOP_FOR_GOOD = 32;
/** Close enough that he will be seen any moment, whatever anybody planned. */
const BUMP = 25;
const BUMP_QUIET = 11;

/** So near that the only thing to do about him is shoot, leaves or no leaves. */
const AT_HAND = 12;
/** How near a route may bring him to a man who is still up and shooting. */
const STAND_OFF = 16;

/** Operators and elite guards: they carry a pistol, and being pinned does not stop them when it is him or them. */
const trained = (u: Unit): boolean => !u.ai || u.grade === 'elite';

/** Pinned, and somebody in plain sight a few steps away. Lying there any longer is dying there. */
function isCornered(world: World, u: Unit): boolean {
  if (u.suppression <= PINNED_THRESHOLD || !trained(u) || u.orders.quiet) return false;
  return world.units.some((e) => e.faction !== u.faction && e.condition !== 'dead' && e.condition !== 'downed'
    && Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= AT_HAND && (u.ai ? noticed(world, u, e) : !!world.intel[u.faction].contacts.get(e.id)?.live)
    && !trace(world.grid, u.pos, e.pos).blocked);
}

/** Magazine out, or the bolt still to work, with somebody this near: he goes to his pistol. */
function pistolFor(world: World, u: Unit, started: boolean): Unit | null {
  if (!started || !trained(u) || u.side <= 0 || u.orders.quiet || (u.reloadTimer <= 0 && u.ammo > 0 && u.cycleTimer <= 0.6 && !(u.drawn && u.weapon.cycleTime > 0))) return null;
  return pickTarget(world, u, (e) => !unaware(e) && Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= AT_HAND + (u.drawn ? 3 : 0));
}

/** The enemy right on top of him, if he can shoot at him this moment. */
function atHand(world: World, u: Unit): Unit | null {
  if (u.orders.quiet || (u.reloadTimer > 0 && !(trained(u) && u.side > 0)) || u.climb > 0 || u.vault || (u.suppression > PINNED_THRESHOLD && !u.cornered)) return null;
  // A grenade at his feet comes first.
  if (world.nades.some((n) => n.air <= 0 && Math.hypot(n.pos.x - u.pos.x, n.pos.y - u.pos.y) < 9)) return null;
  return pickTarget(world, u, (e) => Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= AT_HAND);
}

/**
 * An enemy he has all but walked into, who has not noticed him yet.
 *
 * The first shot is the player's to give, but nobody strolls past a man at twenty
 * metres waiting to be told. Going quietly he lets it get closer.
 */
function bumped(world: World, u: Unit): Unit | null {
  if (u.ai || u.orders.quiet) return null;
  const s = currentStep(u);
  const pace = s?.kind === 'move' ? s.pace ?? u.orders.move : 'sneak';
  const near = isMovingStep(s) && (pace === 'walk' || pace === 'rush') ? BUMP : BUMP_QUIET;
  return pickTarget(world, u, (e) => inTheOpen(world, u, e, near) || Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= Math.min(near, AT_HAND));
}

const isMovingStep = (s: Step | null): boolean => s?.kind === 'move' && !!s.path?.length;

/**
 * Contact on the way somewhere.
 *
 * In the open and nothing in the way: he stops and takes the shot. Behind something:
 * he gets behind something himself, a few steps away at most, and fights it out from
 * there. Either way he goes on where he was going once the man is dead, gone or has
 * his head down. Told to keep moving, he does none of it.
 */
function stopToShoot(world: World, u: Unit, step: Step, dt: number, t: number, events: SimEvent[]): boolean {
  if (step.pause?.mate) step.pause = undefined;
  if (step.pause) step.pause.now = false;
  if (u.ai || step.push) return false;
  if (fightOn(world, u.faction)) {
    const him = atHand(world, u);
    // Flat behind a rise or under a bush, he could be shot at from here all day. After a few
    // seconds of that, the way to him is to go on and get round it.
    const hopeless = !!him && (step.pause?.secs ?? 0) > 4 && assessShot(u, him, world.grid, false).pHit < 0.02;
    if (him && !hopeless) {
      // Whatever he was running for, this comes first.
      step.pause = { on: him.id, secs: (step.pause?.secs ?? 0) + dt, now: true };
      u.settled += dt;
      settleDown(u);
      return true;
    }
  }
  if (step.react || step.turn !== undefined || step.pace === 'crawl') return false;
  if (u.orders.quiet || u.reloadTimer > 0 || u.climb > 0 || u.suppression > BREAK_THRESHOLD) return false;
  const met = (step.met ??= {});
  const stop = (foe: Unit): true => {
    met[foe.id] = (met[foe.id] ?? 0) + dt;
    step.pause = { on: foe.id, secs: met[foe.id], now: true };
    u.settled += dt;
    settleDown(u);
    return true;
  };

  if (!fightOn(world, u.faction)) {
    const foe = bumped(world, u);
    if (!foe || (met[foe.id] ?? 0) > STOP_OPEN) return false;
    if (!met[foe.id]) events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: TOO CLOSE. TAKING HIM` });
    return stop(foe);
  }

  const bare = pickTarget(world, u, (e) => (met[e.id] ?? 0) <= STOP_OPEN && inTheOpen(world, u, e, STOP_FOR));
  if (bare) return stop(bare);

  // Shooting as he walks is already his answer to anybody behind something.
  if (step.into) return false;
  // Nearly there already: that is the cover he was sent to.
  const left = step.path ?? [];
  if (Math.hypot((left[left.length - 1]?.x ?? u.pos.x) - u.pos.x, (left[left.length - 1]?.y ?? u.pos.y) - u.pos.y) < 6) return false;
  // Nor does he run in on a man who is still up. That is what the other two are for, or a
  // grenade, or somebody telling him to do it anyway.
  const helped = mates(world, u).some((m) => m !== u && m.firingTimer < 2 && currentStep(m)?.kind === 'fire');
  const into = helped ? null : pickTarget(world, u, (e) => {
    const d = Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y);
    return d <= FIGHT_FOR && e.suppression < 0.6 && !unaware(e) && (met[e.id] ?? 0) <= STOP_FOR_GOOD
      && left.some((p) => Math.hypot(p.x - e.pos.x, p.y - e.pos.y) < Math.min(STAND_OFF, d - 2));
  });
  const foe = pickTarget(world, u, (e) => (met[e.id] ?? 0) <= STOP_COVER && e.suppression < 0.6
    && Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= FIGHT_FOR) ?? into;
  if (!foe) return false;
  if (world.grid.coverAgainst(u.pos, foe.pos, 'crouch') >= 0.45) return stop(foe);
  if (met[foe.id]) {
    if (foe !== into) return false;
    if (!step.told) { step.told = true; events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: NOT RUNNING IN ON HIM. FLANK HIM OR FRAG HIM` }); }
    return stop(foe);
  }
  met[foe.id] = STOP_COVER + 1;
  const spot = bestNearbyPosition(world.grid, u.pos, foe.pos, 'crouch', 7, true);
  if (!spot || spot.cover < 0.45 || !duckTo(world.grid, u, spot.pos, [{ kind: 'fire', targetId: foe.id, react: true, seconds: STOP_COVER }])) return foe === into ? stop(foe) : false;
  u.instinctLock = 2.2;
  events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: CONTACT. FIGHTING FROM COVER` });
  return true;
}

/** Near enough, and nothing between them that would save him. */
const inTheOpen = (world: World, u: Unit, e: Unit, within: number): boolean =>
  Math.hypot(e.pos.x - u.pos.x, e.pos.y - u.pos.y) <= within && shotFrom(world.grid, u.pos, e.pos) === 'kill' && !e.lean;

/** He has arrived: down on a knee, unless he was crawling, which he keeps up. */
function settleDown(u: Unit): void {
  if (!u.ai && u.orders.move !== 'crawl' && !isMoving(u)) u.orders.move = 'sneak';
}

/** Find the way back onto a route he was pulled off, keeping the rest as drawn. */
function rejoin(world: World, u: Unit, step: Step): void {
  step.broken = false;
  const path = step.path;
  if (!path?.length) return;
  let k = 0;
  let best = Infinity;
  path.forEach((p, i) => {
    const d = Math.hypot(p.x - u.pos.x, p.y - u.pos.y) + Math.abs((p.f ?? 0) - (u.pos.f ?? 0)) * 20;
    if (d < best) { best = d; k = i; }
  });
  // Something to climb comes back in where he was going to take off.
  const lift = path[k].over;
  const back = findPath(world.grid, u.pos, lift ? { x: lift.x, y: lift.y } : path[k]);
  // Routes run from the middle of a square. Standing off to one side, he would
  // clip the corner he is trying to get round, so he squares up first.
  const c = world.grid.toCell(u.pos);
  const here = world.grid.spot(c.cx, c.cy, u.pos.f);
  const rest = back ? [...back.slice(1), ...path.slice(lift ? k : k + 1)] : findPath(world.grid, u.pos, path[path.length - 1])?.slice(1) ?? [];
  step.path = rest.length ? [here, ...rest] : [];
}

/**
 * Stay with a mate and look after him.
 *
 * He watches while the other man moves and closes up when he stops, so only one
 * of them is ever crossing open ground. Returns true if there is nobody left.
 */
function supportMate(world: World, u: Unit, step: Step, dt: number, t: number, events: SimEvent[]): boolean {
  const mate = step.mateId ? world.unit(step.mateId) : undefined;
  if (!mate || mate.condition === 'dead' || mate.condition === 'downed') return true;
  const started = fightOn(world, u.faction);
  const his = currentStep(mate);
  if (isMoving(mate)) step.pace = his?.pace === 'crawl' ? 'sneak' : his?.pace ?? 'walk';

  const away = Math.hypot(mate.pos.x - u.pos.x, mate.pos.y - u.pos.y);
  if (step.path?.length) {
    if (stopToReload(world, u, step, dt, t, events) || stopToShoot(world, u, step, dt, t, events)) return false;
    // He closes the gap at a run, and then keeps the other man's pace.
    u.orders.move = started || (away > TOGETHER && step.pace !== 'sneak') ? 'rush' : step.pace ?? 'walk';
    const there = walk(world, u, step, dt);
    // The other man has gone on: the place he was making for is no longer beside him.
    u.orders.idle += dt;
    const end = step.path?.[step.path.length - 1];
    const stale = !!end && !(started && isMoving(mate)) && u.orders.idle > 1 && Math.hypot(end.x - mate.pos.x, end.y - mate.pos.y) > TOGETHER;
    if (there || stale) { step.path = []; if (there) settleDown(u); u.orders.idle = stale ? 0.5 : 0; }
    if (!stale) return false;
  }

  u.settled += dt;
  const { at, target } = threatFor(world, u);
  // Each looks where the other is not looking. A second man on the same mate takes the other side.
  if (!at) {
    const nth = mates(world, u).filter((m) => m.id < u.id && currentStep(m)?.kind === 'support' && currentStep(m)!.mateId === mate.id).length;
    u.heading = normaliseAngle(mate.heading + (isMoving(mate) ? 0.9 : 2.1) * (nth % 2 ? -1 : 1));
  }
  u.orders.idle += dt;
  if (u.orders.idle < 0.5) return false;
  u.orders.idle = 0;

  const sees = !trace(world.grid, u.pos, mate.pos).blocked;
  // Under fire one of them moves at a time, the other shooting. Before that they go as one.
  // A sniper looks after him from further back, where a long rifle is worth having.
  const far = precise(u);
  let close = isMoving(mate) ? away <= (started ? (far ? 34 : 22) : far ? 24 : 16) && (sees || away <= TOGETHER) : away <= (far ? 28 : TOGETHER) && sees;
  // His mate is fighting somebody he cannot shoot at. Kneeling there is no help to anybody.
  const useless = started && !!target && !isMoving(mate) && u.settled > 1 && u.instinctLock <= 0
    && past(trace(world.grid, u.pos, target.pos)) <= 0 && !u.lean;
  if (useless) close = false;
  // From one bit of cover to the next, never strung out along the road behind him.
  if (close || u.suppression > BREAK_THRESHOLD) return false;
  // He finishes off a man in the open first. Anybody behind cover is for his mate to
  // keep down while he closes up: that is what makes it a pair and not two men.
  if (started && away < 45 && pickTarget(world, u, (e) => inTheOpen(world, u, e, 45))) return false;

  const danger = at ?? { x: mate.pos.x + Math.cos(mate.heading) * 30, y: mate.pos.y + Math.sin(mate.heading) * 30 };
  const taken = mates(world, u).filter((m) => m !== u && m.condition !== 'dead').map((m) => m.pos);
  const helping = useless ? supportSpot(world.grid, u.pos, mate.pos, danger, taken, true) : null;
  if (useless) {
    u.instinctLock = 3;
    if (!helping) { if (away <= 10) return false; }
    else events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: MOVING UP TO HELP ${mate.callsign}` });
  }
  const spot = helping ?? supportSpot(world.grid, u.pos, mate.pos, danger, taken);
  if (!spot || Math.hypot(spot.x - u.pos.x, spot.y - u.pos.y) < 2) return false;
  step.path = findPath(world.grid, u.pos, spot)?.slice(1) ?? [];
  return false;
}

/**
 * Posture follows pace, and suppression overrides both.
 *
 * A man under heavy fire gets down whatever he was told to do; that is not him
 * disobeying, it is the single most reliable fact about people being shot at.
 */
function applyStance(u: Unit, grid: TerrainGrid): void {
  let desired: Stance = stanceFor(u.orders.move);
  // Nobody trained stops in a fight standing up. Moving posture is the player's
  // call; the moment he is in position he takes a knee behind whatever is there.
  const alertMan = !u.ai || u.ai?.mode === 'alert' || u.ai?.mode === 'searching';
  if (alertMan && !isMoving(u) && desired === 'stand') desired = 'crouch';
  // A fallen tree is no use to a man on his knees. Flat behind it he shoots over the top.
  if (alertMan && !isMoving(u) && desired === 'crouch' && grid.lowEnough(u.pos, { x: u.pos.x + Math.cos(u.heading) * 9, y: u.pos.y + Math.sin(u.heading) * 9 })) desired = 'prone';
  if (u.suppression > PINNED_THRESHOLD) desired = u.cornered ? 'crouch' : 'prone';
  else if (u.suppression > BREAK_THRESHOLD && desired === 'stand') desired = 'crouch';
  u.stance = desired;
}

/** How fast each pace uses up his breath, per unit of slope. A 15 degree hill at a rush takes about nine seconds to finish him. */
const BREATH: Record<MoveMode, number> = { crawl: 0.12, sneak: 0.08, walk: 0.14, rush: 0.42 };

/** Rise over run the way he is going, uphill positive. */
function gradeAhead(world: World, u: Unit, to: Vec): number {
  if (!world.grid.ground || u.pos.f) return 0;
  const d = Math.hypot(to.x - u.pos.x, to.y - u.pos.y);
  if (d < 0.2) return 0;
  const k = 2 / d;
  const at = { x: u.pos.x + (to.x - u.pos.x) * k, y: u.pos.y + (to.y - u.pos.y) * k };
  if (world.grid.buildingAt(at) || world.grid.buildingAt(u.pos)) return 0;
  return Math.max(-1, Math.min(1, (world.grid.groundAt(at) - world.grid.groundAt(u.pos)) / 2));
}

/** Walk the current move step. Returns true once the route is exhausted. */
function walk(world: World, u: Unit, step: Step, dt: number): boolean {
  if (step.broken) rejoin(world, u, step);
  const path = step.path;
  if (!path || path.length === 0) return true;

  // A pinned man does not advance, whatever the plan said. He can still crawl.
  const flat = u.suppression > PINNED_THRESHOLD;
  let speed = flat ? MOVEMENT.crawl.speed * 0.6 : MOVEMENT[u.orders.move].speed * paceOf(u);
  if (u.condition === 'wounded') speed *= 0.6;
  if (step.into) speed *= FIRING_PACE;
  if (!flat && u.suppression > BREAK_THRESHOLD) speed *= 0.35;

  const cell = world.grid.toCell(u.pos);
  const cost = world.grid.inBounds(cell.cx, cell.cy)
    ? world.grid.moveCost[world.grid.idx(cell.cx, cell.cy)]
    : 1;
  if (Number.isFinite(cost) && !u.pos.f) speed /= cost;
  // Steep ground is slow either way. Up it is slower still, and it costs him his breath.
  const grade = gradeAhead(world, u, path[0]);
  if (grade > 0.04) {
    speed /= 1 + 0.8 * grade + 0.35 * (u.blown ?? 0);
    u.blown = Math.min(1, (u.blown ?? 0) + dt * grade * BREATH[u.orders.move] * (u.role === 'heavy' ? 1.25 : 1));
  } else if (grade < -0.04) speed *= 1 + Math.min(0.2, -grade * 0.5);

  let budget = speed * dt;
  while (budget > 0 && path.length) {
    const wp = path[0];
    const dx = wp.x - u.pos.x;
    const dy = wp.y - u.pos.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.3 && (wp.f ?? 0) !== (u.pos.f ?? 0)) {
      // On the stairs. A flight takes a moment, and he is not shooting on it.
      u.climb += dt * (speed / MOVEMENT.walk.speed);
      if (u.climb < STAIR_SECONDS) break;
      u.climb = 0;
      u.pos = { ...wp };
      path.shift();
      break;
    }
    if (wp.over) {
      // To the foot of it first, then up. Nobody pinned climbs anything.
      const off = Math.hypot(wp.over.x - u.pos.x, wp.over.y - u.pos.y);
      if (off > 0.05) {
        path.unshift({ x: wp.over.x, y: wp.over.y });
        continue;
      }
      if (u.suppression > BREAK_THRESHOLD) break;
      u.vault = { by: wp.over.by, from: { x: u.pos.x, y: u.pos.y }, to: { x: wp.x, y: wp.y }, secs: climbSeconds(u, wp.over.by), done: 0 };
      path.shift();
      break;
    }
    if (dist < 1e-4) {
      path.shift();
      continue;
    }
    u.heading = Math.atan2(dy, dx);
    if (dist <= budget) {
      u.pos = { ...wp };
      path.shift();
      budget -= dist;
    } else {
      const next = { ...u.pos, x: u.pos.x + (dx / dist) * budget, y: u.pos.y + (dy / dist) * budget };
      // Whatever the route says, a man never enters a solid cell.
      const from = world.grid.toCell(u.pos);
      const to = world.grid.toCell(next);
      if (!world.grid.passable(to.cx, to.cy, u.pos.f) && world.grid.passable(from.cx, from.cy, u.pos.f)) {
        step.broken = true;
        return false;
      }
      u.pos = next;
      budget = 0;
    }
  }
  u.settled = 0;
  return path.length === 0;
}

/**
 * Smoke leaves the hand early and takes a few seconds to screen, so throwing it
 * is a decision made before you need it rather than an instant wall.
 */
function throwSmoke(world: World, u: Unit, step: Step, dt: number, t: number, events: SimEvent[]): boolean {
  if (step.thrown) return !world.nades.some((n) => n.by === u.id);
  if (!step.at || u.smoke <= 0) return true;

  u.throwTimer += dt;
  if (u.throwTimer < 0.7) return false;

  if (u.nade !== 'smoke') {
    u.throwTimer = 0;
    const way = lob(world.grid, u.pos, step.at);
    const land = way?.at;
    if (!land) {
      events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: CAN'T GET IT IN THERE FROM HERE` });
      return true;
    }
    u.smoke -= 1;
    letGo(world, u, land, way.via);
    events.push({ t, kind: 'smoke', nade: u.nade, actor: u.id, faction: u.faction, ear: u.faction, to: land, text: `${u.callsign}: ${NADES[u.nade].label} OUT` });
    step.thrown = true;
    return false;
  }

  const dx = step.at.x - u.pos.x;
  const dy = step.at.y - u.pos.y;
  const d = Math.hypot(dx, dy) || 1;
  const reach = Math.min(d, throwReach(world.grid, u.pos, step.at));
  const land = { x: u.pos.x + (dx / d) * reach, y: u.pos.y + (dy / d) * reach };

  u.smoke -= 1;
  u.throwTimer = 0;
  world.addSmoke(land, 9, 42);
  events.push({
    t, kind: 'smoke', actor: u.id, faction: u.faction, ear: u.faction, to: land,
    text: `${u.callsign}: SMOKE OUT${reach < d - 1 ? ' — FELL SHORT' : ''}`,
  });

  // Smoke is not free: a cloud appearing in front of a sentry tells him somebody
  // is there, even though he can no longer see who.
  for (const r of world.side(other(u.faction))) {
    if (r.condition === 'dead' || r.condition === 'downed') continue;
    if (Math.hypot(r.pos.x - land.x, r.pos.y - land.y) > 120) continue;
    alert(r, 'suspicious', land, 20);
  }
  world.redAlarm = Math.min(1, world.redAlarm + 0.12);
  return true;
}

// ------------------------------------------------------------------ senses

function noiseRadius(world: World, u: Unit): number {
  if (!isMoving(u)) return 0;
  if (u.condition === 'downed' || u.condition === 'dead') return 0;
  const ground = GROUND_NOISE[world.grid.kindAt(u.pos)] ?? 1;
  // Boots on a bonnet, or a fence rattling the length of the street.
  return BASE_NOISE * (u.vault ? 1.9 : MOVEMENT[u.orders.move].noise) * ground * ROLE[u.role].noise;
}

/** Who hears whom moving. Sound ignores line of sight entirely; that is the point. */
function listen(world: World, dt: number, t: number, events: SimEvent[]): void {
  for (const mover of world.units) {
    const radius = noiseRadius(world, mover);
    if (radius <= 0) continue;

    for (const listener of world.units) {
      if (listener.faction === mover.faction) continue;
      if (listener.condition === 'dead' || (listener.stun ?? 0) > 0) continue;

      const d = Math.hypot(listener.pos.x - mover.pos.x, listener.pos.y - mover.pos.y);
      if (d > radius) continue;

      const closeness = 1 - d / radius;
      const perSecond = 0.5 * closeness * closeness * (listener.condition === 'wounded' ? 0.6 : 1);
      if (!world.rng.chance(perTick(perSecond, dt))) continue;

      const spread = Math.max(8, d * 0.45);
      const pos = {
        x: mover.pos.x + world.rng.range(-spread * 0.5, spread * 0.5),
        y: mover.pos.y + world.rng.range(-spread * 0.5, spread * 0.5),
      };

      if (listener.ai) {
        alert(listener, 'suspicious', pos, 16);
      } else {
        const text = `${listener.callsign}: MOVEMENT HEARD, ${bearing(listener.pos, mover.pos)} ${Math.round(d / 10) * 10}`;
        const { hints } = world.intel[listener.faction];
        const before = hints.size;
        world.noteHint(listener.faction, pos, spread, 'sound', text);
        if (hints.size > before) {
          events.push({ t, kind: 'hint', actor: listener.id, faction: listener.faction, ear: listener.faction, to: pos, text });
        }
      }
    }
  }
}

function perceive(world: World, dt: number, t: number, events: SimEvent[]): void {
  for (const f of ['blue', 'red'] as const) look(world, f, dt, t, events);
}

/** Everything one side sees of the other this tick. Both sides see by the same rules. */
function look(world: World, side: Faction, dt: number, t: number, events: SimEvent[]): void {
  const eyes = world.active(side).filter((u) => !((u.stun ?? 0) > 0));
  const them = world.side(other(side)).filter((u) => u.condition !== 'dead');
  const { contacts } = world.intel[side];

  for (const observer of eyes) {
    for (const target of them) {
      if (!observer.ai && contacts.get(target.id)?.live) continue;
      const firing = target.firingTimer < 0.6;
      // Once he has him he does not lose him again until something comes between them.
      if (observer.ai && noticed(world, observer, target) && !trace(world.grid, observer.pos, target.pos).blocked) observer.ai.noticed![target.id] = world.time;
      const see = sighting(observer, target, world.grid, firing, world.reachOf(observer));
      if (!see.certain && see.chance <= 0) continue;
      // If he is looking that way and the man is in the open, he sees him. No
      // roll, no delay. Dice are only for the genuinely marginal cases.
      const seen = see.certain || world.rng.chance(perTick(see.chance * (observer.grade ? GRADES[observer.grade].eyes : 1), dt));
      if (!observer.ai) {
        if (seen) world.openContact(target, observer, t, events);
        else if (world.rng.chance(perTick(see.chance * HINT_RATIO, dt))) noteSighting(world, observer, target, firing, t, events);
        continue;
      }
      if (!seen) continue;
      (observer.ai.noticed ??= {})[target.id] = world.time;
      if (observer.ai.mode === 'patrol' || observer.ai.mode === 'suspicious') {
        events.push({ t, kind: 'radio', actor: observer.id, faction: side, ear: target.faction, text: 'YOU HAVE BEEN SEEN', to: { ...target.pos } });
      }
      alert(observer, 'alert', target.pos, 30);
      world.redAlarm = Math.min(1, world.redAlarm + 0.5);
      // On a big place the far end only knows that something is up.
      for (const o of eyes) {
        // A radio is no use to a man who has none to listen on.
        const tells = Math.min(GRADES[observer.grade ?? 'medium'].tells, GRADES[o.grade ?? 'medium'].tells);
        const d = Math.hypot(o.pos.x - observer.pos.x, o.pos.y - observer.pos.y);
        if (o !== observer && d < tells * 2) alert(o, d < tells ? 'alert' : 'searching', target.pos, 28);
      }
    }
  }

  // Eyes stay on a known enemy while sight holds. Contacts are never forgotten:
  // his last known position stays on the map, ageing, until he is confirmed down.
  for (const c of contacts.values()) {
    const foe = world.unit(c.unitId);
    if (!foe || foe.condition === 'dead') {
      if (foe) { c.live = false; c.condition = 'dead'; }
      continue;
    }
    const spotter = eyes.find((b) =>
      Math.hypot(b.pos.x - foe.pos.x, b.pos.y - foe.pos.y) < world.reachOf(b) * (isGlassing(b) ? ROLE[b.role].optics : 1)
      && (!trace(world.grid, b.pos, foe.pos, b.heat).blocked || (c.live && !!b.tucked && !trace(world.grid, b.tucked, foe.pos).blocked)));
    if (spotter) {
      Object.assign(c, { pos: { ...foe.pos }, age: 0, live: true, gone: false, condition: foe.condition, spotterId: spotter.id });
      continue;
    }
    if (c.live) events.push({ t, kind: 'lost', target: c.unitId, faction: side, ear: side, text: 'LOST SIGHT OF HIM' });
    c.live = false;
    c.spotterId = null;
    c.age += dt;
    // Looking straight at the place with nothing in the way, and it is empty.
    // Without this the team goes on flanking a spot he left minutes ago.
    if (!c.gone && c.age > 1.5 && c.condition !== 'downed') {
      const by = eyes.find((b) => Math.hypot(b.pos.x - c.pos.x, b.pos.y - c.pos.y) < world.spotRange && shotFrom(world.grid, b.pos, c.pos) === 'kill');
      if (by) {
        c.gone = true;
        events.push({ t, kind: 'lost', actor: by.id, target: c.unitId, faction: side, ear: side, text: `${by.callsign}: HE HAS MOVED` });
      }
    }
  }
}

/** Record a partial sighting. The radius is the whole message. */
function noteSighting(
  world: World, observer: Unit, target: Unit, firing: boolean, t: number, events: SimEvent[],
): void {
  const dist = Math.hypot(target.pos.x - observer.pos.x, target.pos.y - observer.pos.y);
  const quality = isGlassing(observer) ? ROLE[observer.role].optics : 0.75;

  const radius = Math.max(7, Math.min(34, (dist * 0.26 + 9) / quality));
  const jitter = radius * 0.45;
  const pos = {
    x: target.pos.x + world.rng.range(-jitter, jitter),
    y: target.pos.y + world.rng.range(-jitter, jitter),
  };

  const kind: Hint['kind'] = firing ? 'flash' : 'movement';
  const what = firing ? 'MUZZLE FLASH' : 'MOVEMENT';
  const text = `${observer.callsign}: ${what}, ${bearing(observer.pos, target.pos)} ${Math.round(dist / 10) * 10}`;

  const { hints } = world.intel[observer.faction];
  const before = hints.size;
  world.noteHint(observer.faction, pos, radius, kind, text);
  if (hints.size > before) {
    events.push({ t, kind: 'hint', actor: observer.id, faction: observer.faction, ear: observer.faction, to: pos, text });
  }
}

/** Gunfire from somebody nobody can see still says roughly where it came from. */
function heardGunfire(world: World, shooter: Unit, t: number, events: SimEvent[]): void {
  if (shooter.weapon.noise < 150) return;
  const side = other(shooter.faction);
  const { contacts, hints } = world.intel[side];
  if (contacts.get(shooter.id)?.live) return;

  // Men sent for because of the shooting know roughly where it is. A new fix every few seconds, not every round.
  for (const b of world.side(side)) {
    const d = b.ai?.drawn;
    if (!d || (!d.base && !d.hunt) || b.condition === 'dead' || (d.heard && world.time - d.heard.t < 3)) continue;
    const far = Math.hypot(b.pos.x - shooter.pos.x, b.pos.y - shooter.pos.y);
    if (far > shooter.weapon.noise) continue;
    const off = Math.max(4, Math.min(16, far * 0.18));
    d.heard = { at: { x: shooter.pos.x + world.rng.range(-off, off), y: shooter.pos.y + world.rng.range(-off, off) }, t: world.time };
  }

  let nearest: Unit | null = null;
  let best = Infinity;
  for (const b of world.side(side)) {
    if (b.condition === 'dead' || b.ai) continue;
    const d = Math.hypot(b.pos.x - shooter.pos.x, b.pos.y - shooter.pos.y);
    if (d < best) { best = d; nearest = b; }
  }
  if (!nearest || best > shooter.weapon.noise) return;

  const radius = Math.max(12, Math.min(40, best * 0.42));
  const jitter = radius * 0.5;
  const pos = {
    x: shooter.pos.x + world.rng.range(-jitter, jitter),
    y: shooter.pos.y + world.rng.range(-jitter, jitter),
  };
  const text = `INCOMING — ${bearing(nearest.pos, shooter.pos)} ${Math.round(best / 10) * 10}`;

  const before = hints.size;
  world.noteHint(side, pos, radius, 'sound', text);
  if (hints.size > before) {
    events.push({ t, kind: 'hint', faction: side, ear: side, to: pos, text });
  }
}

// ------------------------------------------------------------------ fire

/** Seconds of one peek over cover under fire, and how much of it he is up. */
const PEEK = 3.2;
const PEEK_UP = 2.1;

function engage(world: World, dt: number, t: number, events: SimEvent[], tracers: Tracer[]): void {
  const on = { blue: fightOn(world, 'blue'), red: fightOn(world, 'red') };
  for (const u of world.units) {
    const started = on[u.faction];
    u.weaponUp = false;
    if (u.condition === 'dead' || u.condition === 'downed') continue;

    if (u.cycleTimer > 0) u.cycleTimer = Math.max(0, u.cycleTimer - dt);

    // Hands full on the stairs, or on top of a fence.
    if (u.climb > 0 || u.vault || (u.stun ?? 0) > 0) { u.lined = 0; continue; }

    u.cornered = isCornered(world, u);
    const near = pistolFor(world, u, started);
    if (near) {
      // Half a second to get it out.
      if (!u.drawn) { u.drawn = true; u.shotAccum = -0.5 * SIDEARM.rof; }
      shootPistol(world, u, near, dt, t, events, tracers);
      continue;
    }
    u.drawn = false;

    // Not at a run, not even at a walk. A guard who never gets a quiet moment does it all the same.
    if (u.reloadTimer > 0 || u.ammo <= 0) {
      if (isMoving(u) && (!u.ai || (u.dry ?? 0) < 6)) { u.dry = (u.dry ?? 0) + dt; u.lined = 0; continue; }
      u.dry = 0;
    }
    if (u.reloadTimer > 0) {
      u.reloadTimer -= dt;
      if (u.reloadTimer <= 0) u.side = SIDEARM.magazine;
      continue;
    }
    if (u.ammo <= 0) {
      u.reloadTimer = (u.weapon.suppressive ? 6 : u.weapon.magazine <= 5 ? 4.5 : 3.2) * (trained(u) ? 0.7 : 1);
      u.ammo = u.weapon.magazine;
      events.push({ t, kind: 'reload', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: RELOADING` });
      continue;
    }

    // A quiet moment and a magazine half gone: he changes it now, not with somebody in front of him.
    if (!u.ai && runningLow(u) && !isMoving(u) && !mateIsDry(world, u)
      && ![...world.intel[u.faction].contacts.values()].some((c) => c.live && !trace(world.grid, u.pos, c.pos).blocked)) { u.ammo = 0; continue; }

    if (u.orders.quiet) { u.orders.discipline = 'hold'; continue; }

    const step = currentStep(u);
    const ordered = step && step.kind === 'fire' ? step : null;
    const area = ordered && !ordered.targetId && ordered.at ? { at: ordered.at, radius: ordered.radius ?? AREA } : coverFor(world, u, step, started);

    let aim: Vec | null = null;
    let target: Unit | null = null;
    /** Only rattling the car he is behind. Slower, and never the bolt gun. */
    let blind = false;

    if (ordered?.targetId) {
      // A man he was told to shoot. He shoots where that man IS while somebody can
      // see him, and where he was last seen when nobody can.
      const foe = world.unit(ordered.targetId);
      const seen = world.intel[u.faction].contacts.get(ordered.targetId);
      const live = !!foe && foe.condition !== 'dead' && foe.condition !== 'downed' && (!!u.ai || !!seen?.live);
      const point = live ? foe!.pos : seen?.pos ?? ordered.at ?? null;
      const pin = ordered.mode === 'pin' && !precise(u);
      if (point && (pin ? hasFiringLine(world.grid, u, point) : hasCleanLine(world.grid, u, point))) {
        aim = point;
        target = live ? foe! : null;
        u.orders.idle = live ? 0 : u.orders.idle + dt;
        // His man is behind something and somebody else walks into the open. That
        // one first, then back to his own. Holding a head down for a mate comes
        // before anybody who is not right on top of him.
        if (started && !u.ai && (!live || shotFrom(world.grid, u.pos, point) !== 'kill')) {
          const nearer = pickTarget(world, u, (e) => e.id !== ordered.targetId && inTheOpen(world, u, e, ordered.mode === 'pin' ? 18 : 45));
          if (nearer) { target = nearer; aim = nearer.pos; }
        }
      } else {
        // He cannot reach the man he was given. If somebody else is in his sights
        // he takes that shot rather than kneeling there doing nothing.
        u.orders.idle += dt;
        target = pickTarget(world, u);
        aim = target?.pos ?? null;
        if (!aim) noShot(u, point, world, t, events);
      }
    } else if (area) {
      // Cover fire over an area. Anybody who shows himself in it, then anybody
      // shooting at us, then keep rounds going into it so that nobody does.
      const { radius, at: centre } = area;
      // The job is every head down, not one man dead: once somebody is down behind
      // his window he moves on to the next, and comes back when that one looks up.
      // The ground he was given, and whoever turns up either side of it.
      const way = Math.atan2(centre.y - u.pos.y, centre.x - u.pos.x);
      const mine = (e: Unit) => Math.hypot(e.pos.x - centre.x, e.pos.y - centre.y) <= radius + 3
        || Math.abs(normaliseAngle(Math.atan2(e.pos.y - u.pos.y, e.pos.x - u.pos.x) - way)) < 0.6;
      // A man in the open is not somebody to frighten. He stays on him until he is down.
      const best = pickTarget(world, u, (e) => inTheOpen(world, u, e, mine(e) ? 90 : 25))
        ?? pickTarget(world, u, (e) => e.suppression < 0.7 && mine(e))
        ?? (u.tookFire < 2.5 ? pickTarget(world, u) : null)
        // Everybody he can see has his head down. Keep it there, sooner than shoot at the grass.
        ?? pickTarget(world, u, mine)
        // Behind a car or three. Most of it gets through, and his head stays down.
        ?? pickTarget(world, u, (e) => trained(u) && mine(e) && e.suppression < 0.9 && past(trace(world.grid, u.pos, e.pos)) > 0, true);
      if (best) {
        target = best;
        aim = best.pos;
        u.orders.idle = 0;
      } else {
        const points = aimPoints(world.grid, u.pos, centre, radius);
        aim = points.length ? points[Math.floor(u.orders.elapsed / 0.7) % points.length] : null;
        if (aim) u.orders.idle = 0;
        else { u.orders.idle += dt; if (ordered) noShot(u, null, world, t, events); }
      }
    } else {
      const trap = step?.kind === 'hold' && step.ambush && step.at ? step : null;
      if (!u.ai && !started) {
        // Lying in wait: his sights are already on the ground they walk into.
        target = !trap ? bumped(world, u) : pickTarget(world, u, (e) => Math.hypot(e.pos.x - trap.at!.x, e.pos.y - trap.at!.y) <= (trap.radius ?? AREA) + 2 && shotFrom(world.grid, u.pos, e.pos) === 'kill');
        if (!target) continue;
        if (trap) { u.target = target.id; u.lined = Math.max(u.lined, STEADY); }
      } else target = pickTarget(world, u);
      // Nothing clean. He puts a burst into the car now and then to keep heads down.
      if (!target && !u.weapon.cycleTime && !isMoving(u) && (u.ai ? u.settled % 6 < 0.8 : u.weapon.suppressive && u.settled % 4 < 1.6)) {
        target = pickTarget(world, u, (e) => trace(world.grid, u.pos, e.pos).cars === Infinity || past(trace(world.grid, u.pos, e.pos)) > 0, true);
        blind = !!target;
      }
      aim = target?.pos ?? null;
      // Rounds coming in and nobody in sight: put some back where they came from.
      if (!aim && !u.ai && u.tookFire < 3 && u.role !== 'recon' && !isMoving(u)) aim = whereFrom(world, u);
    }
    if (!aim) { u.lined = 0; continue; }
    if (!u.ai) u.orders.discipline = ordered?.mode === 'pin' && !precise(u) ? 'suppress' : howToShoot(world, u, target, (!!ordered && ordered.mode !== 'kill') || !!area);
    else u.orders.discipline = blind ? 'suppress' : 'return';
    const disc = DISCIPLINE[u.orders.discipline];

    // Pinned means pinned: head down, not shooting. This is what the base of fire buys.
    if (u.suppression > PINNED_THRESHOLD && !(u.cornered && target && Math.hypot(target.pos.x - u.pos.x, target.pos.y - u.pos.y) <= AT_HAND)) continue;
    // Up, a few rounds, down again. Nobody being shot at stays up over a bonnet.
    if (!area && !precise(u) && u.tookFire < 3 && !isMoving(u) && u.settled % PEEK > PEEK_UP && !(target && Math.hypot(target.pos.x - u.pos.x, target.pos.y - u.pos.y) <= AT_HAND) && world.grid.coverAgainst(u.pos, aim, 'crouch') >= 0.45) { u.lined = 0; continue; }

    u.weaponUp = true;
    u.heading = Math.atan2(aim.y - u.pos.y, aim.x - u.pos.x);
    const moving = isMoving(u);
    const sightsOn = target?.id ?? ordered?.targetId ?? null;
    u.lined = sightsOn && sightsOn === u.target && !moving ? u.lined + dt : 0;
    u.target = sightsOn;

    // The first shots go off together. Nobody gives the rest away by shooting early.
    if (ordered?.targetId && !started && !u.ai) {
      const others = shootersToCome(world, u);
      if (others.length && (ordered.held ?? 0) < 20) {
        if (!steady(u) || others.some((m) => !readyToFire(world, m))) {
          if (!ordered.held && steady(u)) events.push({ t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction, text: `${u.callsign}: SIGHTS ON HIM. WAITING FOR ${others.map((m) => m.callsign).join(' AND ')}` });
          if (steady(u)) ordered.held = (ordered.held ?? 0) + dt;
          continue;
        }
        u.shotAccum = Math.max(u.shotAccum, 1);
      }
    }

    if (u.cycleTimer > 0) continue;
    if (precise(u) && !moving && ordered?.mode !== 'pin' && !(target && Math.hypot(target.pos.x - u.pos.x, target.pos.y - u.pos.y) <= AT_HAND)) {
      // He keeps his sights on the last place he saw him rather than shooting at it.
      if (!target) { if (ordered?.targetId) continue; }
      // One round every few seconds is not for spending on a bush. He looks for a way round it first.
      else if (u.lined < 3 && !isClean(trace(world.grid, u.pos, target.pos))) continue;
      // Behind cover and keeping down: there is nothing to hit. Wait for him to come up.
      else if (!unaware(target) && !isMoving(target) && coverOf(world.grid, target, u.pos) > 0.45
        && (target.firingTimer >= 1 || u.lined < STEADY)) continue;
    }
    // There is no hurry while he has not noticed. Let the sights settle first.
    if (!u.ai && target && !moving && unaware(target) && u.settled < 1.6 && u.tookFire > 3 && Math.hypot(target.pos.x - u.pos.x, target.pos.y - u.pos.y) > AT_HAND) continue;
    const rof = u.weapon.rof * disc.rof * (blind ? 0.7 : 1) * (moving ? 0.6 : 1) * (u.suppression > BREAK_THRESHOLD ? 0.4 : 1);
    u.shotAccum += rof * dt;

    while (u.shotAccum >= 1 && u.ammo > 0) {
      const firstRound = u.firingTimer > 1.5;
      u.shotAccum -= 1;
      u.ammo -= 1;
      u.firingTimer = 0;
      u.record.rounds++;
      if (u.weapon.cycleTime > 0) {
        u.cycleTimer = cycleFor(u);
        u.shotAccum = 0;
      }

      if (target) fireAtUnit(world, u, target, t, events, tracers);
      else fireAtArea(world, u, aim, t, events, tracers);

      noise(world, u, t, events);
      if (firstRound) heardGunfire(world, u, t, events);
      if (u.weapon.cycleTime > 0) break;
    }
  }
}

function shootPistol(world: World, u: Unit, foe: Unit, dt: number, t: number, events: SimEvent[], tracers: Tracer[]): void {
  u.weaponUp = true;
  u.heading = Math.atan2(foe.pos.y - u.pos.y, foe.pos.x - u.pos.x);
  u.lined = u.target === foe.id ? u.lined + dt : 0;
  u.target = foe.id;
  u.orders.discipline = 'return';
  u.shotAccum += SIDEARM.rof * dt * (u.suppression > BREAK_THRESHOLD ? 0.6 : 1);
  if (u.shotAccum < 1) return;
  u.shotAccum -= 1;
  u.side -= 1;
  u.firingTimer = 0;
  u.record.rounds++;
  const rifle = u.weapon;
  u.weapon = SIDEARM;
  fireAtUnit(world, u, foe, t, events, tracers);
  noise(world, u, t, events);
  u.weapon = rifle;
}

const steady = (u: Unit): boolean => !isMoving(u) && u.settled >= 1.6;

/** Men on this side who have been given somebody to shoot and will get to it without being told again. */
function shootersToCome(world: World, u: Unit): Unit[] {
  return world.active(u.faction).filter((m) => {
    if (m === u || m.ai) return false;
    for (const s of m.orders.steps.slice(m.orders.cursor)) {
      if (s.kind === 'hold' && s.go) return false;
      // One who got there and has nothing to shoot at is not worth waiting for.
      if (s.kind === 'fire' && s.targetId) return !(s === currentStep(m) && m.orders.idle > 2);
    }
    return false;
  });
}

function readyToFire(world: World, m: Unit): boolean {
  const s = currentStep(m);
  if (s?.kind !== 'fire' || !s.targetId || !steady(m)) return false;
  const at = world.unit(s.targetId)?.pos;
  return !!at && hasFiringLine(world.grid, m, at);
}

/** The player never sets this. The man can see whether he has a clean shot. */
function howToShoot(world: World, u: Unit, target: Unit | null, ordered: boolean): Unit['orders']['discipline'] {
  if (u.weapon.cycleTime > 0) return 'aimed';
  if (!target) return 'suppress';
  if (shotFrom(world.grid, u.pos, target.pos) === 'kill') return 'return';
  return ordered || u.weapon.suppressive ? 'suppress' : 'return';
}

/**
 * Ground he should be shooting into while something else is going on: his own walk
 * across it, or his partner's turn to move.
 */
function coverFor(world: World, u: Unit, step: Step | null, started: boolean): { at: Vec; radius: number } | null {
  if (precise(u) || u.ai) return null;
  if (step?.kind === 'move' && step.into && isMoving(u)) return step.into;
  if (!started || isMoving(u) || u.orders.quiet) return null;
  // Whoever of the two is standing still shoots for the one who is not.
  const mate = (step?.kind === 'move' && waitingTurn(step)) || step?.kind === 'support' ? world.unit(step.mateId ?? '') : minder(world, u);
  // On the move, with his magazine out, or with his head down: somebody has to shoot for him.
  const bare = !!mate && (mate.reloadTimer > 0 || mate.ammo <= 0 || mate.suppression > 0.45);
  if (!mate || !(isMoving(mate) || bare)) return null;
  // In bursts, unless the two of them have worked out turns. Between them the other side can look up.
  if (step?.kind !== 'move' && !bare && u.settled % 4 > 2.7) return null;
  let best: { at: Vec; radius: number } | null = null;
  let d = Infinity;
  for (const c of world.intel[u.faction].contacts.values()) {
    if (c.condition === 'dead' || c.gone || c.age > 20 || !world.knows(u, c)) continue;
    // Whoever can shoot at the man in the open is the one to keep down.
    const q = Math.hypot(c.pos.x - mate.pos.x, c.pos.y - mate.pos.y) + (trace(world.grid, c.pos, mate.pos).blocked ? 80 : 0) + (trace(world.grid, u.pos, c.pos).blocked ? 200 : 0);
    if (q < d) { d = q; best = { at: c.pos, radius: 5 }; }
  }
  return d < 200 ? best : null;
}

function noShot(u: Unit, point: Vec | null, world: World, t: number, events: SimEvent[]): void {
  if (u.ai || u.noShotReported) return;
  u.noShotReported = true;
  const low = !!point && u.stance === 'prone' && world.grid.coverHeightToward(u.pos, point) === 1 && !world.grid.lowEnough(u.pos, point);
  events.push({
    t, kind: 'radio', actor: u.id, faction: u.faction, ear: u.faction,
    text: low ? `${u.callsign}: CAN'T SHOOT OVER IT LYING DOWN` : `${u.callsign}: NO SHOT FROM HERE`,
  });
}

/** The nearest fresh noise or flash he has a line to. */
function whereFrom(world: World, u: Unit): Vec | null {
  let best: Vec | null = null;
  let d = 90;
  const it = world.intel[u.faction];
  for (const h of it.hints.values()) {
    if (h.kind === 'movement' || h.age > 4) continue;
    const q = Math.hypot(h.pos.x - u.pos.x, h.pos.y - u.pos.y);
    if (q < d && hasFiringLine(world.grid, u, h.pos)) { d = q; best = h.pos; }
  }
  for (const c of it.contacts.values()) {
    if (c.live || !c.shared || c.condition === 'dead' || c.age > 6) continue;
    const q = Math.hypot(c.pos.x - u.pos.x, c.pos.y - u.pos.y);
    if (q < d && hasFiringLine(world.grid, u, c.pos)) { d = q; best = c.pos; }
  }
  return best;
}

/**
 * What a man will shoot at of his own accord.
 *
 * A team may only engage what the ELEMENT knows about — a sighting one man has not
 * yet passed over the net is not something his mates can shoot at. That is what
 * makes comms worth buying and the scout worth protecting.
 */
function pickTarget(world: World, u: Unit, only?: (e: Unit) => boolean, /** Even with a car or a hedge in the way. */ dirty = false): Unit | null {
  const enemies = world.units.filter(
    (e) => e.faction !== u.faction && e.condition !== 'dead' && e.condition !== 'downed',
  );

  if (u.ai) {
    if (u.ai.mode !== 'alert' && u.ai.mode !== 'searching') return null;
    if (u.ai.reaction > 0) return null;
  }

  // Whoever can shoot the man he is looking after comes first.
  const step = currentStep(u);
  const mate = (step?.kind === 'support' || step?.turn !== undefined) && step.mateId ? world.unit(step.mateId) : undefined;

  let best: Unit | null = null;
  let bestScore = -Infinity;
  for (const e of enemies) {
    if (only && !only(e)) continue;
    if (!u.ai) {
      const c = world.intel[u.faction].contacts.get(e.id);
      if (!c || !c.live) continue;
      // His own eyes, or something that has reached him over the radio.
      if (!world.knows(u, c)) continue;
    }
    const tr = trace(world.grid, u.pos, e.pos);
    // Whoever can be seen through leaves can be shot at through them, badly. A car or a wall
    // of smoke is another matter.
    const veiled = !isClean(tr);
    if (tr.blocked || (!dirty && veiled && (tr.blue >= 0 || tr.smoke > 0.3))) continue;
    if (!hasFiringLine(world.grid, u, e.pos)) continue;
    if (tr.distance > u.weapon.effectiveRange * 2.4) continue;
    // Nobody shoots at what he cannot make out. In the dark a man firing gives himself away from further off.
    if (u.ai && !noticed(world, u, e)) continue;
    if (u.ai && tr.distance > world.spotRange * (e.firingTimer < 1.5 ? 1.35 : 1)) continue;
    const cover = coverOf(world.grid, e, u.pos);
    const score = -tr.distance * 0.02 - cover * 2 - tr.occlusion * 1.5 - (veiled ? 2 : 0)
      + (!u.ai && u.target === e.id ? 0.4 : 0)
      + (mate && !trace(world.grid, e.pos, mate.pos).blocked ? 1.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best;
}

/** Where a round is stopped, so it is seen to hit the car and not go through it. */
function along(a: Vec, b: Vec, d: number): Vec {
  const k = Math.min(1, d / (Math.hypot(b.x - a.x, b.y - a.y) || 1));
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

function fireAtUnit(world: World, u: Unit, target: Unit, t: number, events: SimEvent[], tracers: Tracer[]): void {
  const a = assessShot(u, target, world.grid, isMoving(u));
  // One round in five stops in every car on the way. The rest crack past his ears.
  if (a.cars > 0) a.carry = world.rng.chance(a.carry) ? 1 : 0;
  const r = resolveShot(a, u, target, world.rng);

  tracers.push({
    from: { ...u.pos }, to: r.hit || a.stop < 0 || (a.cars > 0 && a.carry) ? { ...target.pos } : along(u.pos, target.pos, a.stop), hit: r.hit,
    friendly: u.faction === world.me, suppressing: u.orders.discipline === 'suppress', through: a.through,
  });
  target.tookFire = 0;
  applySuppression(world, target, r.suppression);
  if (!r.hit && a.stop >= 0 && !(a.cars > 0 && a.carry)) intoCar(world, u, target.pos, a.stop, 0.35 + 0.65 * a.aim);

  if (!r.hit) return;
  u.record.hits++;
  applyWound(world, u, target, r.wound!, r.location!, t, events);
}

function fireAtArea(world: World, u: Unit, point: Vec, t: number, events: SimEvent[], tracers: Tracer[]): void {
  const way = trace(world.grid, u.pos, point);
  const gets = way.blue < 0 || (way.cars < Infinity && world.rng.chance(past(way)));
  tracers.push({
    from: { ...u.pos }, to: !gets ? along(u.pos, point, way.blue + 0.6) : { ...point }, hit: false,
    friendly: u.faction === world.me, suppressing: u.orders.discipline === 'suppress',
  });

  if (!gets) intoCar(world, u, point, way.blue + 0.6, 0.6);
  else intoCar(world, u, point, way.distance, 0.5);

  for (const e of world.units) {
    if (e.faction === u.faction || e.condition === 'dead') continue;
    const d = Math.hypot(e.pos.x - point.x, e.pos.y - point.y);
    if (d > 7) continue;
    if (trace(world.grid, u.pos, e.pos).blocked) continue;

    // Area fire is overwhelmingly about keeping heads down, not hitting anyone.
    const falloff = 1 - d / 7;
    e.tookFire = 0;
    applySuppression(world, e, 0.035 * (gets ? 1 : way.cars < Infinity ? 0.15 : 0.6) * falloff * ROLE[u.role].fire * DISCIPLINE[u.orders.discipline].suppress);

    const a = assessShot(u, e, world.grid, isMoving(u));
    a.pHit *= 0.3 * falloff;
    const r = resolveShot(a, u, e, world.rng);
    if (r.hit) {
      u.record.hits++;
      applyWound(world, u, e, r.wound!, r.location!, t, events);
    }
  }
}

/**
 * A round that stopped in a car. It takes about ninety rifle rounds, two or three
 * magazines, to make a car useless, and fewer from something heavy.
 */
function intoCar(world: World, u: Unit, to: Vec, at: number, share: number): void {
  if (world.grid.cars.length === 1) return;
  for (const m of [at, at + 0.7, at - 0.7]) {
    const p = along(u.pos, to, m);
    const c = world.grid.toCell(p);
    if (!world.grid.inBounds(c.cx, c.cy) || !world.grid.carAt[world.grid.idx(c.cx, c.cy)]) continue;
    world.grid.hitCar(p, (u.drawn ? 0.004 : 0.007 + 0.016 * u.weapon.penetration) * share);
    return;
  }
}

function applySuppression(world: World, target: Unit, amount: number): void {
  if (amount <= 0) return;
  const resist = 1 - target.nerve * 0.45;
  target.suppression = Math.min(1, target.suppression + amount * resist);

  for (const other of world.units) {
    if (other === target || other.faction !== target.faction) continue;
    if (other.condition === 'dead') continue;
    const d = Math.hypot(other.pos.x - target.pos.x, other.pos.y - target.pos.y);
    if (d < 7) other.suppression = Math.min(1, other.suppression + amount * 0.35 * (1 - d / 7));
  }
}

function applyWound(
  world: World, shooter: Unit, target: Unit,
  wound: 'kill' | 'down' | 'wound' | 'graze',
  location: 'head' | 'torso' | 'limb',
  t: number, events: SimEvent[], blast = false,
): void {
  const who = target.callsign;
  const own = shooter.faction === target.faction;

  if (wound === 'graze') {
    events.push({ t, kind: 'graze', actor: shooter.id, target: target.id, faction: target.faction, ear: target.faction, text: `${who}: ROUND OFF THE PLATE` });
    return;
  }

  // A man is up, hit, or out of the fight. A second hit puts anybody out.
  if (wound === 'down' || (wound === 'wound' && target.condition === 'wounded')) wound = 'kill';

  if (wound === 'kill') {
    target.condition = 'dead';
    clearSteps(target);
    if (!own) shooter.record.kills++;
    const room = world.grid.buildingAt(target.pos);
    const how = blast ? 'blast' as const : unaware(target) ? 'unaware' as const
      : room && room === world.grid.buildingAt(shooter.pos) ? 'inside' as const
      : target.suppression > 0.6 ? 'pinned' as const
      : world.grid.coverAgainst(target.pos, shooter.pos, target.stance) < 0.4 ? 'open' as const : 'cover' as const;
    const what = { t, kind: 'kill' as const, how, actor: shooter.id, target: target.id, faction: target.faction, to: { ...target.pos } };
    events.push({ ...what, ear: target.faction, text: own ? `${who} IS DOWN. OUR OWN GRENADE` : `${who} IS DOWN` });
    if (!own) events.push({ ...what, ear: shooter.faction, text: `${shooter.callsign}: TARGET DOWN` });
    for (const mate of world.units) {
      if (mate.faction === target.faction && mate.condition !== 'dead') {
        const d = Math.hypot(mate.pos.x - target.pos.x, mate.pos.y - target.pos.y);
        if (d < 25) mate.suppression = Math.min(1, mate.suppression + 0.22 * (1 - d / 25));
      }
    }
    return;
  }

  target.condition = 'wounded';
  const what = { t, kind: 'hit' as const, actor: shooter.id, target: target.id, faction: target.faction, to: { ...target.pos } };
  events.push({ ...what, ear: target.faction, text: `${who} IS HIT — ${location === 'limb' ? 'ARM' : 'SIDE'}, STILL UP` });
  if (!own) events.push({ ...what, ear: shooter.faction, text: `${shooter.callsign}: HIT HIM, STILL UP` });
}

/**
 * A shot is heard a long way further than it is seen. A rifle crack is remembered:
 * they stay down behind something facing it, so a sniper gets one free shot from a
 * place and has to move for the next.
 */
function noise(world: World, shooter: Unit, t: number, events: SimEvent[]): void {
  for (const r of world.side(other(shooter.faction))) {
    if (!r.ai) continue;
    if (r.condition === 'dead' || r.condition === 'downed') continue;
    const d = Math.hypot(r.pos.x - shooter.pos.x, r.pos.y - shooter.pos.y);
    if (d > shooter.weapon.noise) continue;
    if (shooter.weapon.cycleTime > 0) r.ai.sniper = { at: { ...shooter.pos }, left: 150, look: 0.6 + (1 - r.skill) };
    if (d < shooter.weapon.noise * 0.35) alert(r, 'searching', shooter.pos, 30);
    else alert(r, 'suspicious', shooter.pos, 18);
  }
  world.redAlarm = Math.min(1, world.redAlarm + 0.08);
  void t;
  void events;
}

/**
 * Two men who stop on the same spot stand side by side, the second one stepping to
 * whichever free place next to it is best covered from where he is looking.
 */
function makeRoom(world: World): void {
  const { grid } = world;
  const up = world.units.filter((u) => u.condition !== 'dead' && u.condition !== 'downed');
  const crowded = (p: Vec, me: Unit) => up.some((o) => o !== me && (o.pos.f ?? 0) === (p.f ?? 0) && Math.hypot(o.pos.x - p.x, o.pos.y - p.y) < 0.95);
  up.forEach((u, i) => {
    if (isMoving(u)) return;
    const on = up.some((o, j) => j < i && !isMoving(o) && (o.pos.f ?? 0) === (u.pos.f ?? 0) && Math.hypot(o.pos.x - u.pos.x, o.pos.y - u.pos.y) < 0.8);
    if (!on) return;
    const { cx, cy } = grid.toCell(u.pos);
    const looking = { x: u.pos.x + Math.cos(u.heading) * 30, y: u.pos.y + Math.sin(u.heading) * 30 };
    let best: Vec | null = null;
    let most = -Infinity;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if ((!dx && !dy) || !grid.canReach(cx + dx, cy + dy, u.pos.f)) continue;
        const p = grid.spot(cx + dx, cy + dy, u.pos.f);
        if (grid.buildingAt(p) !== grid.buildingAt(u.pos) || crowded(p, u)) continue;
        // Next to him has to mean a step away, not over a wall.
        const walk = findPath(grid, u.pos, p);
        if (!walk || walk.length > 4) continue;
        const score = grid.coverAgainst(p, looking, 'crouch') * 2 - Math.hypot(dx, dy) * 0.4;
        if (score > most) { most = score; best = p; }
      }
    }
    if (best) u.pos = best;
  });
}

function upkeep(world: World, dt: number, t: number, events: SimEvent[]): void {
  makeRoom(world);
  for (const u of world.units) {
    u.firingTimer += dt;
    if (u.blown) u.blown = Math.max(0, u.blown - dt * (isMoving(u) ? 0.05 : 0.14));
    u.tookFire += dt;
    if (u.stun) u.stun = Math.max(0, u.stun - dt);
    if (u.tookFire < 0.2) u.record.underFire += dt;

    if (u.tookFire > 1.2) {
      u.suppression = Math.max(0, u.suppression - SUPPRESSION_DECAY * dt * (0.6 + u.nerve));
    }

  }
  void t;
  void events;
  world.redAlarm = Math.max(0, world.redAlarm - 0.004 * dt);
}

export function bearing(from: Vec, to: Vec): string {
  const deg = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  const compass = (deg + 90 + 360) % 360;
  const names = ['NORTH', 'NORTH-EAST', 'EAST', 'SOUTH-EAST', 'SOUTH', 'SOUTH-WEST', 'WEST', 'NORTH-WEST'];
  return names[Math.round(compass / 45) % 8];
}
