/**
 * World state and mission setup.
 *
 * Knowledge is modelled per side and deliberately asymmetric. Blue's picture of
 * red is a list of contacts that go stale; red's picture of blue is held per man
 * and shared over the radio once somebody is alerted. Neither side has the truth.
 * Without drone support, blue's contact list IS the game.
 */

import { outfit, type GearId } from './gear';
import { AreaOfOperations } from '../map/geo';
import type { TerrainFeature } from '../map/osm';
import { isGlassing, NADES, ROLE, SIDEARM, WEAPONS } from './combat';
import type { LiveNade } from './grenade';
import { SMOKE_BUILD, type SmokePuff, TerrainGrid } from './grid';
import { type Civ, populate } from './civs';
import { Commander } from './commander';
import { trace, visibilityMask } from './los';
import { findPathOrClosest, pathLength } from './path';
import { GRADES } from './grades';
import { dangerMap, field, posts, waysIn, type Way } from './routes';
import { Rng } from './rng';
import type { AiState, Contact, DrawnBase, EnemyPlan, Faction, Grade, Hint, Nade, Role, SimEvent, Unit, Vec } from './types';

export const TURN_DURATION = 8;
export const TICK = 0.1;

export type Phase = 'planning' | 'won' | 'lost';

/** What one side knows of the other. */
export interface Intel { contacts: Map<string, Contact>; hints: Map<string, Hint>; seq: number }

export const other = (f: Faction): Faction => (f === 'blue' ? 'red' : 'blue');
export type Light = 'night' | 'dusk' | 'day';

/**
 * Light level is the biggest single lever on this game.
 *
 * In daylight a man walking upright across open ground at fifty metres is seen
 * with near certainty, which is true and which makes a three-man infiltration
 * impossible. Real operations of this shape happen in the dark. Night cuts
 * detection to about eighty metres and turns the approach into something a small
 * element can actually survive — and it is why the early, drone-less missions
 * work at all.
 */
export const LIGHT: Record<Light, { spotRange: number; visionRange: number; label: string }> = {
  night: { spotRange: 85, visionRange: 95, label: 'NIGHT · NO ILLUM' },
  dusk: { spotRange: 150, visionRange: 165, label: 'DUSK' },
  day: { spotRange: 150, visionRange: 160, label: 'DAYLIGHT' },
};

export interface Objective {
  pos: Vec;
  label: string;
  /** Metres within which an operator counts as holding it. */
  radius: number;
  /** An enterable building that has to be entered and cleared, or 0. */
  building: number;
}

/** Compass words for a bearing, so radio traffic reads like radio traffic. */
function compassOf(from: Vec, to: Vec): string {
  const deg = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  const compass = (deg + 90 + 360) % 360;
  const names = ['NORTH', 'NORTH-EAST', 'EAST', 'SOUTH-EAST', 'SOUTH', 'SOUTH-WEST', 'WEST', 'NORTH-WEST'];
  return names[Math.round(compass / 45) % 8];
}

const NAMES: Record<Faction, string[]> = {
  blue: ['Vance', 'Okafor', 'Mercer', 'Hale', 'Brandt', 'Rask'],
  red: ['Donnelly', 'Sayid', 'Kerr', 'Lindqvist', 'Moreau', 'Tanaka'],
};
/** How good the computer's teams are. Set by playing thousands of matches. */
export const SKILL = { secure: 0.6, defend: 0.3 };

/** Metres a man can say something to another in a fight without a radio. */
const EARSHOT = 15;

export class World {
  /** Write what is going on with everybody into each frame, for the screen. Changes nothing in the fight. */
  reads = false;
  readonly ao: AreaOfOperations;
  readonly grid: TerrainGrid;
  readonly features: TerrainFeature[];
  readonly rng: Rng;
  units: Unit[] = [];
  objective: Objective;
  turn = 1;
  mode: 'attack' | 'secure' = 'attack';
  /** Who has to take the place, when somebody already holds it. */
  attacker: Faction = 'blue';
  /** Seconds each side has held the objective, and how many it takes. */
  hold: Record<Faction, number> = { blue: 0, red: 0 };
  need = 0;
  /** Mission clock, and when it runs out. 0 is never. */
  time = 0;
  limit = 0;
  winner: Faction | 'none' | null = null;
  commanders: Commander[] = [];
  /** Ground the defenders may arrange themselves on before it starts. */
  zone: { side: Faction; pos: Vec; radius: number } | null = null;
  starts: Record<Faction, Vec> = { blue: { x: 0, y: 0 }, red: { x: 0, y: 0 } };
  /** How much of each square the objective can shoot at. */
  danger: Float32Array = new Float32Array(0);
  /** Whose eyes the screen is looking through. Nothing in the fight itself may depend on it. */
  me: Faction = 'blue';
  /** What each side has seen and heard of the other. */
  intel: Record<Faction, Intel> = {
    blue: { contacts: new Map(), hints: new Map(), seq: 0 },
    red: { contacts: new Map(), hints: new Map(), seq: 0 },
  };

  get contacts(): Map<string, Contact> { return this.intel[this.me].contacts; }
  set contacts(c: Map<string, Contact>) { this.intel[this.me].contacts = c; }
  get hints(): Map<string, Hint> { return this.intel[this.me].hints; }
  get mine(): Unit[] { return this.side(this.me); }
  get theirs(): Unit[] { return this.side(other(this.me)); }
  side(f: Faction): Unit[] { return this.units.filter((u) => u.faction === f); }

  /** Do something as one side sees it. */
  as<T>(f: Faction, fn: () => T): T {
    const was = this.me;
    this.me = f;
    try { return fn(); } finally { this.me = was; }
  }
  /** People who live here, and whether they have heard a shot. */
  civs: Civ[] = [];
  panic = false;
  civDice: Rng = new Rng(1);
  /** Red's shared alert level, 0..1, raised by gunfire and sightings. */
  redAlarm = 0;
  /** Seconds before each side thinks about another grenade. */
  fragWait: Record<Faction, number> = { blue: 0, red: 0 };
  /** Bases an attack was drawn from, and which one each man belongs to. */
  drawn: { bases: DrawnBase[]; group: Map<string, number> } | null = null;
  log: SimEvent[] = [];
  /** Grenades in the air or on the ground, and whether one has just gone off. */
  nades: LiveNade[] = [];
  bang = false;
  /** Fog mask, one entry per grid cell: 1 seen now, 0 never seen. */
  visible: Float32Array;
  explored: Float32Array;
  /** Set when the player has drone coverage this mission. */
  hasDrone = false;
  light: Light = 'night';
  /**
   * Radio quality, 0..1.
   *
   * What one man sees is what the team sees — but only once it has gone over the
   * net. Until then nobody else can engage it. Poor comms put a real delay on
   * that, which is why a better radio is worth buying and why the scout's eyes
   * are only as useful as his ability to tell anyone.
   */
  comms = 0.45;

  /** Seconds before a fresh sighting reaches the rest of the element. */
  get shareDelay(): number {
    return 0.4 + (1 - this.comms) * 5;
  }

  /** Open a new contact from one man's eyes, and start it down the net. */
  openContact(target: Unit, spotter: Unit, t: number, events: SimEvent[]): void {
    const delay = this.shareDelay;
    this.intel[spotter.faction].contacts.set(target.id, {
      unitId: target.id,
      pos: { ...target.pos },
      age: 0,
      live: true,
      condition: target.condition,
      spotterId: spotter.id,
      shareIn: delay,
      shared: false,
    });
    const dist = Math.hypot(target.pos.x - spotter.pos.x, target.pos.y - spotter.pos.y);
    const dir = compassOf(spotter.pos, target.pos);
    events.push({
      t, kind: 'spot', actor: spotter.id, target: target.id, faction: spotter.faction, ear: spotter.faction,
      to: { ...target.pos },
      text: `${spotter.callsign}: CONTACT, ${dir} ${Math.round(dist / 10) * 10}`,
    });
  }

  /** Push fresh sightings down the net. */
  advanceComms(dt: number, events: SimEvent[]): void {
    for (const f of ['blue', 'red'] as const) {
      for (const c of this.intel[f].contacts.values()) {
        if (c.shared) continue;
        c.shareIn -= dt;
        if (c.shareIn > 0) continue;
        c.shared = true;
        events.push({ t: 0, kind: 'radio', faction: f, ear: f, target: c.unitId, text: 'ALL CALLSIGNS: CONTACT MARKED' });
      }
    }
  }

  /**
   * Record something a man noticed but could not identify.
   *
   * Hints merge: two men catching the same movement, or the same man catching it
   * twice, tightens one marker rather than littering the map with a dozen. The
   * radius is the information — a scout glassing a treeline at eighty metres
   * gives you a tight circle, a noise in the dark gives you a vague one.
   */
  noteHint(f: Faction, pos: Vec, radius: number, kind: Hint['kind'], text: string): Hint {
    const it = this.intel[f];
    for (const h of it.hints.values()) {
      if (Math.hypot(h.pos.x - pos.x, h.pos.y - pos.y) < Math.max(h.radius, radius) * 0.9) {
        // Converge on the newer fix and tighten, but never below the better of the two.
        h.pos = { x: (h.pos.x + pos.x) / 2, y: (h.pos.y + pos.y) / 2 };
        h.radius = Math.max(6, Math.min(h.radius, radius) * 0.82);
        h.age = 0;
        h.kind = kind;
        h.text = text;
        return h;
      }
    }
    const hint: Hint = { id: `hint-${it.seq++}`, pos: { ...pos }, radius, age: 0, kind, text };
    it.hints.set(hint.id, hint);
    return hint;
  }

  /** Age hints out, and drop any that a live contact has already explained. */
  ageHints(dt: number): void {
    for (const it of Object.values(this.intel)) {
      for (const [id, h] of [...it.hints]) {
        h.age += dt;
        if (h.age > 120) { it.hints.delete(id); continue; }
        for (const c of it.contacts.values()) {
          if (c.live && Math.hypot(c.pos.x - h.pos.x, c.pos.y - h.pos.y) < h.radius) { it.hints.delete(id); break; }
        }
      }
    }
  }

  /** Put a smoke puff on the ground. */
  addSmoke(pos: Vec, radius = 9, life = 42): void {
    this.grid.smoke.push({ pos: { ...pos }, radius, density: 0, age: 0, life });
  }

  /**
   * Advance every puff. Smoke builds over a few seconds, screens for most of its
   * life, then thins out — so throwing it is a commitment made a turn early, not
   * an instant wall.
   */
  advanceSmoke(dt: number): void {
    const live: SmokePuff[] = [];
    for (const s of this.grid.smoke) {
      s.age += dt;
      if (s.age >= s.life) continue;
      const build = Math.min(1, s.age / SMOKE_BUILD);
      const burn = Math.min(1, Math.max(0, (s.life - s.age) / 8));
      s.density = build * burn;
      // It also drifts and spreads a little as it goes.
      s.radius += dt * 0.12;
      live.push(s);
    }
    this.grid.smoke = live;
  }

  get spotRange(): number {
    return LIGHT[this.light].spotRange;
  }

  /** How far this man makes somebody out. The dark is nothing to a heat sight. */
  reachOf(u: Unit): number {
    return u.heat ? LIGHT.day.spotRange : this.spotRange;
  }

  get visionRange(): number {
    return LIGHT[this.light].visionRange;
  }

  constructor(ao: AreaOfOperations, grid: TerrainGrid, features: TerrainFeature[], readonly seed: number) {
    this.ao = ao;
    this.grid = grid;
    this.features = features;
    this.rng = new Rng(seed);
    this.visible = new Float32Array(grid.size * grid.size);
    this.explored = new Float32Array(grid.size * grid.size);
    this.objective = { pos: { x: ao.spanMetres / 2, y: ao.spanMetres / 2 }, label: 'OBJECTIVE', radius: 18, building: 0 };
  }

  active(faction: Faction): Unit[] {
    return this.units.filter((u) => u.faction === faction && u.condition !== 'dead' && u.condition !== 'downed');
  }

  /**
   * Does he know about this one? He saw him, it came over the radio, or the man who
   * did see him is close enough to say it out loud.
   */
  knows(u: Unit, c: Contact): boolean {
    if (c.shared || c.spotterId === u.id) return true;
    if (u.ai && u.grade !== 'elite') return false;
    const by = c.spotterId ? this.unit(c.spotterId) : undefined;
    return !!by && by.faction === u.faction && by.condition !== 'dead' && by.condition !== 'downed' && Math.hypot(by.pos.x - u.pos.x, by.pos.y - u.pos.y) <= EARSHOT;
  }

  unit(id: string): Unit | undefined {
    return this.units.find((u) => u.id === id);
  }

  /** Recompute the fog of war from the current positions of the living men on this side. */
  updateVisibility(): void {
    this.visible.fill(0);
    for (const u of this.mine) {
      if (u.condition === 'dead') continue;
      const sees = u.heat ? LIGHT.day.visionRange : this.visionRange;
      let radius = u.condition === 'downed' ? sees * 0.35 : sees;
      // A man glassing a sector sees a long way into it. The fog should show
      // that, or the order has no visible effect at all.
      if (isGlassing(u)) radius *= ROLE[u.role].optics;
      if (u.pos.f || this.grid.ground) this.perchView(u, radius);
      else visibilityMask(this.grid, u.pos, radius, this.visible, 420);
    }
    if (this.hasDrone) {
      // A drone overhead sees everything not under a roof.
      for (let i = 0; i < this.visible.length; i++) {
        if (this.grid.occlusion[i] < 1) this.visible[i] = Math.max(this.visible[i], 0.85);
      }
    }
    for (let i = 0; i < this.visible.length; i++) {
      if (this.visible[i] > this.explored[i]) this.explored[i] = this.visible[i];
    }
  }

  private views = new Map<string, { key: string; mask: Float32Array }>();

  /**
   * What a man sees from upstairs. Working it out is slow and he is usually
   * sitting still, so the answer is kept until he moves.
   */
  private perchView(u: Unit, radius: number): void {
    // On a hillside he is often on the move, and half a metre changes nothing.
    const near = (n: number) => (u.pos.f ? n.toFixed(1) : Math.round(n));
    const key = `${near(u.pos.x)},${near(u.pos.y)},${u.pos.f},${radius},${this.grid.smoke.length ? Math.floor(this.grid.smoke[0].age) : 0}`;
    let view = this.views.get(u.id);
    if (!view || view.key !== key) {
      view = { key, mask: new Float32Array(this.visible.length) };
      visibilityMask(this.grid, u.pos, radius, view.mask);
      this.views.set(u.id, view);
    }
    for (let i = 0; i < view.mask.length; i++) if (view.mask[i] > this.visible[i]) this.visible[i] = view.mask[i];
  }

  isVisible(p: Vec): boolean {
    const { cx, cy } = this.grid.toCell(p);
    if (!this.grid.inBounds(cx, cy)) return false;
    return this.visible[this.grid.idx(cx, cy)] > 0.05;
  }

  /** Is he on the objective: in the building, or on the marked ground. */
  holds(u: Unit): boolean {
    const o = this.objective;
    return o.building ? this.grid.buildingAt(u.pos) === o.building : Math.hypot(u.pos.x - o.pos.x, u.pos.y - o.pos.y) <= o.radius;
  }

  /** Who is on the objective with nobody from the other side there. */
  get holder(): Faction | null {
    const on = (f: Faction) => this.active(f).some((u) => this.holds(u));
    const blue = on('blue');
    const red = on('red');
    return blue === red ? null : blue ? 'blue' : 'red';
  }

  /** Is anybody contesting it? */
  get contested(): boolean {
    return (['blue', 'red'] as const).every((f) => this.active(f).some((u) => this.holds(u)));
  }

  /** Seconds the attackers have stood on an open objective with guards still about. */
  overrun = 0;

  /** The mission clock, and whether anybody has just won. */
  tickMission(dt: number): void {
    if (this.winner) return;
    this.time += dt;
    const blue = this.active('blue').length > 0;
    const red = this.active('red').length > 0;
    if (!blue && !red) { this.winner = 'none'; return; }
    const alone = this.holder;
    const guarded = (f: Faction) => this.side(f).some((u) => !!u.ai);

    if (this.mode === 'attack') {
      const them = other(this.attacker);
      if (!this.active(this.attacker).length) { this.winner = them; return; }
      if (!this.active(them).length && !guarded(them)) { this.winner = this.attacker; return; }
      // Out in the open, nobody with a rifle may still be close by.
      const near = !this.objective.building && this.active(them).some((u) => !!u.ai && Math.hypot(u.pos.x - this.objective.pos.x, u.pos.y - this.objective.pos.y) <= 55);
      const got = alone === this.attacker && !near;
      this.overrun = near && this.active(this.attacker).some((u) => this.holds(u)) ? this.overrun + dt : 0;
      this.hold[this.attacker] = got ? this.hold[this.attacker] + dt : this.contested ? this.hold[this.attacker] : 0;
      if (got && this.hold[this.attacker] >= this.need) { this.winner = this.attacker; return; }
      // Time is up, unless somebody is in there right now settling it.
      if (this.limit && this.time >= this.limit && (this.time >= this.limit + RULES.extra || !this.active(this.attacker).some((u) => this.holds(u)))) this.winner = them;
      return;
    }
    if (!blue || !red) { this.winner = blue ? 'blue' : 'red'; return; }
    if (alone) this.hold[alone] += dt;
    if (alone && this.hold[alone] >= this.need) this.winner = alone;
    else if (this.limit && this.time >= this.limit && (!this.contested || this.time >= this.limit + RULES.extra)) {
      this.winner = this.hold.blue === this.hold.red ? 'none' : this.hold.blue > this.hold.red ? 'blue' : 'red';
    }
  }

  get phase(): Phase {
    return !this.winner ? 'planning' : this.winner === this.me ? 'won' : 'lost';
  }
}

function makeUnit(
  id: string,
  name: string,
  callsign: string,
  faction: Faction,
  pos: Vec,
  weaponId: string,
  skill: number,
  armour: number,
  role: Role = 'guard',
  nade: Nade = 'smoke',
  nerve = 0.4,
): Unit {
  const weapon = WEAPONS[weaponId];
  return {
    id,
    name,
    callsign,
    faction,
    pos: { ...pos },
    heading: 0,
    stance: 'stand',
    condition: 'ok',
    suppression: 0,
    bleedOut: 0,
    skill,
    nerve,
    armour,
    role,
    weapon,
    ammo: weapon.magazine,
    reloadTimer: 0,
    side: SIDEARM.magazine,
    smoke: NADES[nade].count[role],
    nade,
    throwTimer: 0,
    settled: 3,
    firingTimer: 99,
    tookFire: 99,
    shotAccum: 0,
    cycleTimer: 0,
    target: null,
    lined: 0,
    hunt: 0,
    nagged: -99,
    weaponUp: false,
    noShotReported: false,
    instinctLock: 0,
    climb: 0,
    record: { rounds: 0, hits: 0, kills: 0, missions: 0, underFire: 0 },
    orders: { steps: [], move: 'walk', discipline: 'return', quiet: false, cursor: 0, elapsed: 0, idle: 0 },
  };
}

/** Find a cell of one of the preferred kinds nearest to a point. */
function findNear(grid: TerrainGrid, around: Vec, kinds: string[], maxRadius = 60): Vec | null {
  const { cx, cy } = grid.toCell(around);
  const step = 1;
  for (let r = 0; r <= maxRadius / grid.cellSize; r += step) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        // The thing itself is solid; what we want is the open ground beside it.
        if (!grid.canReach(nx, ny)) continue;
        for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (kinds.includes(grid.kindAt(grid.toMetres(nx + ax, ny + ay)))) return grid.toMetres(nx, ny);
        }
      }
    }
  }
  return null;
}

/** Nearest spot a man can actually stand. */
function findStandable(grid: TerrainGrid, around: Vec): Vec {
  const { cx, cy } = grid.toCell(around);
  for (let r = 0; r < grid.size; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (grid.canReach(cx + dx, cy + dy)) return grid.toMetres(cx + dx, cy + dy);
      }
    }
  }
  return grid.toMetres(Math.floor(grid.size / 2), Math.floor(grid.size / 2));
}

/** A walkable place in the middle of a building. */
function insideSpot(grid: TerrainGrid, id: number): Vec {
  const c = grid.buildings[id].centre;
  let best = c;
  let d = Infinity;
  for (let i = 0; i < grid.inside.length; i++) {
    if (grid.inside[i] !== id) continue;
    const cx = i % grid.size;
    const cy = (i / grid.size) | 0;
    if (!grid.canReach(cx, cy) || grid.kindOf(i) !== 'floor') continue;
    const p = grid.toMetres(cx, cy);
    const q = Math.hypot(p.x - c.x, p.y - c.y);
    if (q < d) { d = q; best = p; }
  }
  return best;
}

/** The window on a floor that looks most nearly towards something. */
function windowFacing(grid: TerrainGrid, id: number, f: number, toward: Vec, avoid: Vec[] = []): Vec | null {
  let best: Vec | null = null;
  let most = -Infinity;
  for (let i = 0; i < grid.inside.length; i++) {
    if (grid.inside[i] !== id) continue;
    const cx = i % grid.size;
    const cy = (i / grid.size) | 0;
    if (!grid.canReach(cx, cy, f)) continue;
    const p = grid.spot(cx, cy, f);
    if (avoid.some((a) => Math.hypot(a.x - p.x, a.y - p.y) < 4)) continue;
    const l = Math.hypot(toward.x - p.x, toward.y - p.y) || 1;
    // Behind a sill that faces the right way, with a view out of it.
    if (grid.coverAgainst(p, toward) < 0.6 || grid.coverHeightToward(p, toward) !== 1) continue;
    const out = { x: p.x + ((toward.x - p.x) / l) * 14, y: p.y + ((toward.y - p.y) / l) * 14 };
    const score = (trace(grid, p, out).blocked ? 0 : 5) + (trace(grid, p, toward).blocked ? 0 : 3) - l * 0.02;
    if (score > most) { most = score; best = p; }
  }
  return best;
}

export type Mode = 'attack' | 'secure' | 'defend';

/** What one man brings: a class, and one of the weapons that class can carry. */
export interface Kit { role: Role; weapon: string; /** What he throws. Smoke, if nobody has said. */ nade?: Nade; /** Up to two pieces of gear. */ gear?: GearId[]; /** The most grenades there is money for. */ carry?: number; /** Stays home this time. */ bench?: boolean }

export interface MissionConfig {
  /** They heard something overhead before the mission began, and are watching for it. */
  wary?: boolean;
  mode: Mode;
  light: Light;
  /** Radio quality, 0..1. */
  comms: number;
  team: Kit[];
  /** Men holding the place in an attack, or coming for it in a defence. */
  enemies: number;
  /** Set by whoever drew the map. Without them the game chooses. */
  objective?: Vec;
  start?: Vec;
  /** A match between two players: who carries what, and which side attacks. */
  duel?: { blue: Kit[]; red: Kit[]; attacker: Faction };
  /** Makes everybody on the other side this good. Left out: each guard as he was drawn, or medium, and teams as they were tuned. */
  grade?: Grade;
  /** The enemy as somebody drew them. Not used between two players, who both bring their own plan. */
  enemy?: EnemyPlan;
}

export const TEAM: Kit[] = [{ role: 'recon', weapon: 'bolt' }, { role: 'heavy', weapon: 'lmg' }, { role: 'light', weapon: 'smg' }];

/**
 * There is no levelling. The team is as good on the first mission as the last, so
 * the only thing that decides a fight is the plan.
 */
export const LEVEL_ONE: MissionConfig = { mode: 'attack', light: 'day', comms: 0.95, team: TEAM, enemies: 4 };

/** Every operator is elite, and equally so. */
const ELITE = 0.9;

export const RULES = {
  /** Seconds alone on a neutral objective to take it. */
  secure: 25,
  /** Seconds the attackers have to hold the place once they are in. */
  capture: 6,
  secureLimit: 300,
  defendLimit: 180,
  duelLimit: 240,
  /** The most a fight over the objective itself may run past the clock. */
  extra: 45,
} as const;

/** Somebody who fights for one side with a plan of his own, not from a post. */
function operator(world: World, f: Faction, i: number, pos: Vec, kit: Kit, face: Vec, skill = ELITE): Unit {
  const callsign = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX'][i] ?? `${i + 1}`;
  const r = ROLE[kit.role];
  const u = makeUnit(`${f}-${i}`, NAMES[f][i % NAMES[f].length], callsign, f, pos, kit.weapon, skill, r.armour, kit.role, kit.nade, 0.85);
  const fit = outfit(kit);
  u.weapon = fit.weapon;
  u.ammo = fit.weapon.magazine;
  u.armour = fit.armour;
  u.pace = fit.pace;
  u.hide = fit.hide;
  if (fit.heat) u.heat = true;
  u.smoke = fit.nades;
  u.heading = Math.atan2(face.y - pos.y, face.x - pos.x);
  world.units.push(u);
  return u;
}

/** Side by side at a place, facing where they are going. */
function lineUp(grid: TerrainGrid, at: Vec, face: Vec, i: number, n: number): Vec {
  const a = Math.atan2(face.y - at.y, face.x - at.x) + Math.PI / 2;
  const off = (i - (n - 1) / 2) * 3.5;
  return findStandable(grid, { x: at.x + Math.cos(a) * off, y: at.y + Math.sin(a) * off });
}

/**
 * Where a second team comes in: as far from the objective as the first, on foot,
 * out of sight of it, and on another side of the map.
 */
function farStart(world: World, first: Vec, even: boolean): Vec {
  const { grid, danger } = world;
  const f = field(grid, world.objective.pos);
  const at = (p: Vec) => { const c = grid.toCell(p); return grid.idx(c.cx, c.cy); };
  const mine = f.dist[at(first)];
  let best = first;
  let most = -Infinity;
  for (let cy = 3; cy < grid.size - 3; cy += 3) {
    for (let cx = 3; cx < grid.size - 3; cx += 3) {
      if (!grid.canReach(cx, cy)) continue;
      const i = grid.idx(cx, cy);
      if (!Number.isFinite(f.dist[i]) || grid.inside[i]) continue;
      const p = grid.toMetres(cx, cy);
      const apart = Math.hypot(p.x - first.x, p.y - first.y);
      const straight = Math.hypot(p.x - world.objective.pos.x, p.y - world.objective.pos.y);
      if (straight < 30 || apart < 38) continue;
      const score = Math.min(apart, 90) * 0.35 - (even ? Math.abs(f.dist[i] - mine) * 1.6 : Math.max(0, 55 - straight)) - danger[i] * 14 - (trace(grid, p, first).blocked ? 0 : 18);
      if (score > most) { most = score; best = p; }
    }
  }
  return best;
}

/** A place somebody clicked, as a place a man can stand. */
function standAt(grid: TerrainGrid, p: Vec): Vec {
  const c = grid.toCell(p);
  const f = p.f ?? 0;
  if (grid.inBounds(c.cx, c.cy) && grid.canReach(c.cx, c.cy, f)) {
    if (!grid.buildingAt(p)) return grid.spot(c.cx, c.cy, f);
    // Near a window means at it.
    let best = grid.spot(c.cx, c.cy, f);
    let d = 2.6;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = c.cx + dx;
      const y = c.cy + dy;
      if (!grid.canReach(x, y, f) || grid.buildingAt(grid.spot(x, y, f)) !== grid.buildingAt(p)) continue;
      if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => grid.inBounds(x + a, y + b) && grid.kindOf(grid.idx(x + a, y + b)) === 'window')) continue;
      if (Math.hypot(dx, dy) < d) { d = Math.hypot(dx, dy); best = grid.spot(x, y, f); }
    }
    return best;
  }
  return findStandable(grid, { x: p.x, y: p.y });
}

/** One guard, as good as he is said to be. */
function guard(i: number, pos: Vec, weapon: string, grade: Grade = 'medium'): Unit {
  const g = GRADES[grade];
  const u = makeUnit(`red-${i}`, `Sentry ${i + 1}`, `S${i + 1}`, 'red', pos, weapon, g.skill, g.armour, 'guard', 'frag', g.nerve);
  u.grade = grade;
  // The machine gun and the sniper have their hands full. Of the rest, a medium lot has one between two.
  u.smoke = weapon === 'ak_worn' && (grade === 'elite' || i % 2 === 1) ? g.frags : 0;
  return u;
}

/** The garrison exactly as it was drawn: posts, rounds, and men waiting at a base. */
function placeDrawn(world: World, plan: EnemyPlan, from: Vec, usual?: Grade): void {
  const { grid } = world;
  const add = (pos: Vec, weapon: string, look: number, ai: Partial<AiState>, grade?: Grade): void => {
    const i = world.side('red').length;
    const u = guard(i, pos, weapon, usual ?? grade);
    const walks = !!ai.route?.length;
    u.heading = look;
    u.ai = { mode: 'patrol', route: [], routeIndex: 0, interest: null, timer: 0, lastKnown: null, lastKnownAge: 0, reaction: 0, ...ai };
    u.orders.move = walks ? 'walk' : 'sneak';
    u.stance = walks ? 'stand' : 'crouch';
    world.units.push(u);
  };
  for (const g of plan.guards) {
    const pos = standAt(grid, g.at);
    const look = g.look ?? Math.atan2(from.y - pos.y, from.x - pos.x);
    const route = g.patrol?.length ? [...g.patrol.map((p) => standAt(grid, p)), pos] : [];
    add(pos, g.weapon, look, {
      route, routeIndex: route.length ? route.length - 1 : 0,
      ...(route.length ? {} : { post: look, postAt: { ...pos } }),
      drawn: { does: g.does, post: { ...pos }, back: g.back && standAt(grid, g.back), wait: 2 },
    }, g.grade);
  }
  for (const b of plan.bases) {
    const route = (b.route.length ? b.route : [world.objective.pos]).map((p) => standAt(grid, p));
    for (let i = 0; i < b.men; i++) {
      const pos = lineUp(grid, b.at, route[0], i, b.men);
      const look = Math.atan2(route[0].y - pos.y, route[0].x - pos.x);
      add(pos, b.gun && !i ? 'lmg' : 'ak_worn', look, {
        post: look, postAt: { ...pos },
        // One behind the other, not four men on the same square.
        drawn: { does: 'push', post: { ...pos }, wait: 2 + i, base: { route: route.map((p) => ({ ...p })), next: 0, when: b.when, delay: b.delay + i * 1.2, out: false } },
      }, b.grade);
    }
  }
}

/** What the men of a base bring when they attack. */
const baseKits = (b: DrawnBase): Kit[] => Array.from({ length: b.men }, (_, i): Kit => (b.gun && !i ? { role: 'heavy', weapon: 'lmg' } : { role: 'light', weapon: i % 2 ? 'ak_worn' : 'carbine', ...(i === 1 ? { nade: 'frag' as const } : {}) }));

/** A drawn route as a way in for the commander: along the points, then the objective. */
function drawnWay(world: World, b: DrawnBase): Way | undefined {
  const { grid } = world;
  const from = standAt(grid, b.at);
  if (!b.route.length) return waysIn(grid, from, world.objective, world.danger)[0];
  const path: Vec[] = [from];
  for (const p of [...b.route.map((q) => standAt(grid, q)), world.objective.pos]) {
    const leg = findPathOrClosest(grid, path[path.length - 1], p);
    if (leg) path.push(...leg.path.slice(1));
  }
  return { name: '', why: '', path, metres: pathLength(path), exposed: 0, staging: standAt(grid, b.route[b.route.length - 1]) };
}

/**
 * Lay a mission onto whatever terrain the real world provided.
 *
 * ATTACK: a garrison holds the place and you take it. SECURE: nobody holds it, a
 * second team starts as far away as you, and whoever holds it alone long enough
 * has it. DEFEND: you hold it, and a larger force comes from two sides.
 */
export function layoutMission(world: World, config: MissionConfig): void {
  world.grid.parkCars(world.features);
  lay(world, config);
  if (config.wary) for (const u of world.units) if (u.ai) u.ai.wary = true;
  populate(world);
}

function lay(world: World, config: MissionConfig): void {
  const span = world.ao.spanMetres;
  const grid = world.grid;
  const rng = world.rng;
  world.light = config.light;
  world.comms = config.comms;
  world.mode = config.duel ? (config.mode === 'secure' ? 'secure' : 'attack') : config.mode === 'defend' ? 'attack' : config.mode;
  world.attacker = config.duel?.attacker ?? (config.mode === 'defend' ? 'red' : 'blue');

  // Build the mission around whatever the real place offers: the objective is
  // the biggest structure on the ground, not a fixed point in the middle.
  const centre = { x: span / 2, y: span / 2 };
  const structure = grid.findStructure(60);
  const objectiveSpot = config.objective ?? structure?.centre ?? findNear(grid, centre, ['building', 'wall', 'industrial'], 120) ?? centre;
  // A building somebody has opened up is always the better fight. The one marked
  // as the objective, or else the biggest, has to be entered and cleared.
  const worth = (id: number) => grid.buildings[id].cells + (grid.buildings[id].objective ? 1e6 : 0);
  let target = 0;
  for (let id = 1; id < grid.buildings.length && !config.objective; id++) {
    const b = grid.buildings[id];
    const { cx, cy } = grid.toCell(insideSpot(grid, id));
    if (b.cells >= 10 && grid.canReach(cx, cy) && (!target || worth(id) > worth(target))) target = id;
  }
  world.objective = target
    ? {
        pos: insideSpot(grid, target), label: 'CLEAR THIS BUILDING', building: target,
        radius: Math.sqrt(grid.buildings[target].cells / Math.PI) + 3,
      }
    // Otherwise stand just outside the structure.
    : { pos: findStandable(grid, objectiveSpot), label: 'OBJECTIVE', radius: 18, building: 0 };

  if (!target && world.mode === 'secure') world.objective.radius = 9;
  world.danger = dangerMap(grid, world.objective);

  // Pick the approach edge with the most concealment in its first 60 metres.
  const edges: Array<{ name: string; sample: (t: number, d: number) => Vec }> = [
    { name: 'north', sample: (t, d) => ({ x: t * span, y: d }) },
    { name: 'south', sample: (t, d) => ({ x: t * span, y: span - d }) },
    { name: 'west', sample: (t, d) => ({ x: d, y: t * span }) },
    { name: 'east', sample: (t, d) => ({ x: span - d, y: t * span }) },
  ];

  const anchorT = 0.3 + rng.next() * 0.4;
  let bestEdge = edges[0];
  let bestScore = -Infinity;
  for (const edge of edges) {
    // Starting on top of the objective is not an approach, however leafy it is.
    const start = findStandable(grid, edge.sample(anchorT, 10));
    const away = Math.hypot(start.x - world.objective.pos.x, start.y - world.objective.pos.y);
    let score = away < 60 ? (away - 60) * 8 : 0;
    for (let i = 0; i < 24; i++) {
      for (const d of [6, 20, 40, 60]) {
        const p = edge.sample(i / 23, d);
        const { cx, cy } = grid.toCell(p);
        if (!grid.inBounds(cx, cy)) continue;
        const idx = grid.idx(cx, cy);
        score += grid.concealment[idx] * 2 + (Number.isFinite(grid.moveCost[idx]) ? 0.3 : -2);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestEdge = edge;
    }
  }

  const start = findStandable(grid, config.start ?? bestEdge.sample(anchorT, 10));
  const goal = world.objective.pos;
  const force = (f: Faction, at: Vec, kits: Kit[], skill = ELITE) =>
    kits.forEach((k, i) => operator(world, f, i, lineUp(grid, at, goal, i, kits.length), k, goal, skill));
  /** Defenders start inside, or right on it, each at a different post. */
  const garrisonTeam = (f: Faction, kits: Kit[], from: Vec) => {
    const spots = posts(grid, world.objective);
    const used: Vec[] = [];
    kits.forEach((k, i) => {
      const apart = (gap: number) => spots.filter((p) => !used.some((q) => Math.hypot(q.x - p.x, q.y - p.y) + ((q.f ?? 0) === (p.f ?? 0) ? 0 : 2) < gap));
      const free = [8, 5, 3].map(apart).find((l) => l.length) ?? [];
      const p = free.sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))[0] ?? goal;
      used.push(p);
      operator(world, f, i, p, k, from);
    });
  };
  world.zone = null;
  const bases = config.duel ? [] : config.enemy?.bases ?? [];
  world.drawn = null;

  if (config.duel || config.mode !== 'attack') {
    const kits = config.duel ?? {
      blue: config.team,
      red: config.mode === 'secure'
        ? [{ role: 'light', weapon: 'carbine', nade: 'frag' }, { role: 'heavy', weapon: 'lmg' }, { role: 'light', weapon: 'smg', nade: 'frag' }] as Kit[]
        : Array.from({ length: config.enemies }, (_, i): Kit => (i === 1 ? { role: 'heavy', weapon: 'lmg' } : { role: 'light', weapon: i === 0 ? 'carbine' : 'ak_worn', ...(i === 2 ? { nade: 'frag' as const } : {}) })),
    };
    if (world.mode === 'secure') {
      const across = bases.length ? standAt(grid, bases[0].at) : farStart(world, start, true);
      if (bases.length) world.drawn = { bases: bases.slice(0, 1), group: new Map() };
      // One end is always a little better, so between two players a coin decides who gets it.
      const swap = !!config.duel && rng.next() < 0.5;
      world.starts = swap ? { blue: across, red: start } : { blue: start, red: across };
      force('blue', world.starts.blue, kits.blue);
      force('red', world.starts.red, kits.red, config.duel ? ELITE : config.grade ? GRADES[config.grade].skill : SKILL.secure);
      world.need = RULES.secure;
      world.objective.label = 'GET THERE AND HOLD IT';
      world.limit = RULES.secureLimit;
    } else {
      const by = world.attacker;
      const hold = other(by);
      garrisonTeam(hold, kits[hold], start);
      if (config.duel) force(by, start, kits[by]);
      else if (bases.length) {
        const group = new Map<string, number>();
        let n = 0;
        bases.forEach((b, k) => baseKits(b).forEach((kit, i) => {
          const u = operator(world, by, n++, lineUp(grid, b.at, b.route[0] ?? goal, i, b.men), kit, b.route[0] ?? goal, config.grade ? GRADES[config.grade].skill : SKILL.defend);
          group.set(u.id, k);
        }));
        world.drawn = { bases, group };
      } else {
        // Two halves, from two sides.
        const second = farStart(world, start, false);
        kits[by].forEach((k, i) => operator(world, by, i, lineUp(grid, i % 2 ? second : start, goal, i >> 1, Math.ceil(kits[by].length / 2)), k, goal, config.grade ? GRADES[config.grade].skill : SKILL.defend));
      }
      world.starts = { [by]: bases.length ? standAt(grid, bases[0].at) : start, [hold]: goal } as Record<Faction, Vec>;
      world.zone = { side: hold, pos: { x: goal.x, y: goal.y }, radius: Math.max(16, world.objective.radius + 9) };
      world.need = RULES.capture;
      world.limit = config.duel ? RULES.duelLimit : RULES.defendLimit;
      world.objective.label = world.me === hold ? 'HOLD THIS' : 'TAKE THIS';
    }
    world.updateVisibility();
    return;
  }

  world.starts = { blue: start, red: goal };
  force('blue', start, config.team);
  // The dice have to fall the same way on every map as they always have.
  for (const _ of config.team) rng.next();

  // Red: a garrison on the objective, plus two pickets pushed out toward the
  // likely approach. The pickets matter for pacing as much as for realism: they
  // put first contact three or four turns in, instead of after a long unopposed
  // walk across the whole map.
  const blues = world.side('blue');
  const approach = Math.atan2(blues[0].pos.y - goal.y, blues[0].pos.x - goal.x);
  // Measured against where blue actually started, not a fixed distance: on a tight
  // map a 90 m picket lands in blue's lap.
  const toBlue = Math.hypot(blues[0].pos.x - goal.x, blues[0].pos.y - goal.y);
  const picketDist = Math.max(26, Math.min(62, toBlue * 0.45));

  // Drawn guards replace the ones the game would have picked. A base is extra.
  const drawn = !!config.enemy?.guards.length;
  for (let i = 0; i < (drawn ? 0 : config.enemies); i++) {
    const picket = i < 2;
    const angle = picket
      ? approach + rng.range(-0.75, 0.75)
      : (i / config.enemies) * Math.PI * 2 + rng.range(-0.4, 0.4);
    const dist = picket ? picketDist * rng.range(0.85, 1.15) : rng.range(10, 32);
    const raw = {
      x: world.objective.pos.x + Math.cos(angle) * dist,
      y: world.objective.pos.y + Math.sin(angle) * dist,
    };
    const place = (at: Vec) =>
      findStandable(grid, findNear(grid, at, ['vehicle', 'lowwall', 'wall', 'building', 'debris', 'hedge', 'log', 'rock', 'boulder'], 22) ?? at);
    const gap = (p: Vec) => Math.min(...blues.map((b) => Math.hypot(b.pos.x - p.x, b.pos.y - p.y)));
    // Nobody starts the mission standing next to the enemy.
    let pos = place(raw);
    for (let n = 0; n < 24 && gap(pos) < 38; n++) {
      const a = rng.range(0, Math.PI * 2);
      const d = rng.range(6, 34);
      const next = place({ x: world.objective.pos.x + Math.cos(a) * d, y: world.objective.pos.y + Math.sin(a) * d });
      if (gap(next) > gap(pos)) pos = next;
    }
    // Some of the garrison holds the building itself: a rifleman upstairs at a
    // window over the approach, and the machine gun on the ground floor. A machine
    // gun with height on top left nobody a way in.
    let posted = false;
    if (target && (i === 0 || i === 2)) {
      const upstairs = grid.buildings[target].stairs ? grid.buildings[target].floors - 1 : 0;
      const from = blues[0].pos;
      const at = i === 2
        ? windowFacing(grid, target, Math.min(1, upstairs), from, world.side('red').map((q) => q.pos)) ?? windowFacing(grid, target, 0, from)
        : windowFacing(grid, target, 0, { x: from.x + rng.range(-30, 30), y: from.y + rng.range(-30, 30) }, world.side('red').map((q) => q.pos));
      const spot = at ?? insideSpot(grid, target);
      if (gap(spot) > 30) { pos = spot; posted = true; }
    }
    const weapon = i === 0 ? 'lmg' : 'ak_worn';
    const u = guard(i, pos, weapon, config.grade);
    u.heading = posted
      ? Math.atan2(blues[0].pos.y - pos.y, blues[0].pos.x - pos.x)
      : angle + rng.range(-2.4, 2.4);

    const patrolling = !posted && (picket || i >= config.enemies - 2);
    const route: Vec[] = [];
    if (patrolling) {
      for (let k = 0; k < 3; k++) {
        const a = angle + (k + 1) * 1.6;
        const d = rng.range(14, 34);
        route.push(
          findStandable(grid, {
            x: world.objective.pos.x + Math.cos(a) * d,
            y: world.objective.pos.y + Math.sin(a) * d,
          }),
        );
      }
    }
    u.ai = {
      mode: 'patrol',
      route,
      routeIndex: 0,
      interest: null,
      timer: 0,
      lastKnown: null,
      lastKnownAge: 0,
      reaction: 0,
      post: posted ? u.heading : undefined,
      postAt: posted ? { ...pos } : undefined,
    };
    u.orders.discipline = 'return';
    u.orders.move = patrolling ? 'walk' : 'sneak';
    u.stance = patrolling ? 'stand' : 'crouch';
    world.units.push(u);
  }
  if (config.enemy) placeDrawn(world, config.enemy, start, config.grade);

  world.updateVisibility();
}

/** Give a side to the computer. */
export function command(world: World, side: Faction, delay = 1): void {
  const men = world.active(side);
  if (!men.length) return;
  if (world.drawn && side === 'red') {
    const ways = world.drawn.bases.map((b) => drawnWay(world, b));
    if (ways.every(Boolean)) { world.commanders.push(new Commander({ side, delay }, ways as Way[], world.drawn.group)); return; }
  }
  const attacking = world.mode === 'secure' || world.attacker === side;
  const first = attacking ? men[0].pos : world.starts[other(side)];
  const ways = waysIn(world.grid, first, world.objective, world.danger);
  const second = men.find((u) => Math.hypot(u.pos.x - men[0].pos.x, u.pos.y - men[0].pos.y) > 30);
  // The other half started somewhere else, so it has its own best way.
  if (attacking && second) {
    const theirs = waysIn(world.grid, second.pos, world.objective, world.danger)[0];
    if (theirs) ways.splice(1, ways.length, theirs);
  }
  world.commanders.push(new Commander({ side, delay }, ways));
}
