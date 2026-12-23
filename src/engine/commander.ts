/**
 * The other side's commander.
 *
 * Runs a team the way the player does: from what its own men have seen, with the
 * same orders and the same answers to a surprise. It splits the team in two, sends
 * the halves in by different hidden ways, waits until both are set, then one half
 * keeps heads down while the other goes in. Told to defend, it holds the windows.
 */

import { isMoving } from './combat';
import { bestNearbyPosition } from './instinct';
import { trace } from './los';
import { busy, clearSteps, consumeCompleted } from './orders';
import { findPathOrClosest } from './path';
import { posts, type Way } from './routes';
import { fightOn } from './sim';
import { applyOption, mainFoe, optionsFor } from './tactics';
import type { Faction, Step, Unit, Vec } from './types';
import type { World } from './world';

type Job = 'none' | 'approach' | 'cover' | 'storm' | 'post' | 'react';

export interface CommanderConfig {
  side: Faction;
  /** Seconds between seeing trouble and giving orders about it. */
  delay: number;
}

export class Commander {
  private since = 0;
  private job = new Map<string, Job>();
  private group = new Map<string, number>();
  private quiet = 0;
  private stagedAt = -1;
  private lastFoe = '';

  constructor(readonly cfg: CommanderConfig, readonly ways: Way[], /** Which way each man takes, when somebody drew it. */ groups?: Map<string, number>) {
    if (groups) this.group = new Map(groups);
  }

  tick(world: World, dt: number): void {
    this.since += dt;
    this.quiet -= dt;
    if (this.since < 0.5) return;
    this.since = 0;
    if (world.winner) return;
    world.as(this.cfg.side, () => this.think(world));
  }

  private think(world: World): void {
    const men = world.active(this.cfg.side);
    if (!men.length) return;
    for (const u of men) if (u.orders.cursor > 0) consumeCompleted(u);
    men.forEach((u, i) => { if (!this.group.has(u.id)) this.group.set(u.id, this.ways.length > 1 ? i % 2 : 0); });

    const inside = (u: Unit) => world.holds(u);
    const defending = world.mode === 'attack' && world.attacker !== this.cfg.side;
    const foe = mainFoe(world);
    const c = foe && world.contacts.get(foe.id);
    const fresh = !!c && (c.live || c.age < 6);
    const fight = fightOn(world);

    // Trouble: give the men an answer to it, then let that answer play out.
    if (fresh && foe && this.quiet <= 0) {
      const changed = foe.id !== this.lastFoe;
      const free = men.filter((u) => !busy(world.units, u));
      if (changed || free.length === men.length || (free.length && !fight)) {
        const opts = optionsFor(world, foe);
        const want = !fight ? ['shot', 'pin'] : defending ? ['hold'] : men.some(inside) ? ['shot', 'cover'] : ['pin', 'bound', 'round', 'shot', 'cover'];
        const pick = want.map((id) => opts.find((o) => o.id === id)).find(Boolean);
        if (pick) {
          for (const u of men) {
            // A man who already holds the place does not leave it to go flanking.
            if (inside(u) && fight && !defending && pick.id === 'pin') pick.plan.delete(u.id);
          }
          for (const u of men) if (pick.plan.has(u.id)) { clearSteps(u); this.job.set(u.id, 'react'); }
          applyOption(world, pick);
          this.lastFoe = foe.id;
          this.quiet = 7 + this.cfg.delay;
          return;
        }
      }
    }
    if (this.quiet > 0 && men.some((u) => this.job.get(u.id) === 'react' && busy(world.units, u))) return;

    if (defending) { this.hold(world, men); return; }
    this.attack(world, men, inside);
  }

  private attack(world: World, men: Unit[], inside: (u: Unit) => boolean): void {
    const goal = world.objective.pos;
    const late = world.limit > 0 && world.time > world.limit * 0.45;
    const race = world.mode === 'secure';
    const taken = men.filter(inside);
    if (taken.length) this.hold(world, taken);
    const out = men.filter((u) => !inside(u));
    if (!out.length) return;

    const staged = (u: Unit) => {
      const way = this.way(u);
      return !way || Math.hypot(u.pos.x - way.staging.x, u.pos.y - way.staging.y) < 8 || Math.hypot(u.pos.x - goal.x, u.pos.y - goal.y) < 24;
    };
    const ready = out.filter(staged).length;
    if (ready && this.stagedAt < 0) this.stagedAt = world.time;
    const go = late || taken.length > 0 || race || ready === out.length || (this.stagedAt >= 0 && world.time - this.stagedAt > 25);

    // One half shoots at the windows, the other half goes in under it.
    const lead = go ? this.assaulters(out) : new Set<string>();
    for (const u of out) {
      const now = this.job.get(u.id);
      if (now && now !== 'react' && busy(world.units, u)) continue;
      const near = Math.hypot(u.pos.x - goal.x, u.pos.y - goal.y);
      if (go && (staged(u) || race)) {
        if (lead.has(u.id) || taken.length || race) { this.send(world, u, goal, race && near > 45 ? 'walk' : 'rush', 'storm'); continue; }
        if (now !== 'cover') { this.cover(world, u, goal); continue; }
        this.send(world, u, goal, 'rush', 'storm');
        continue;
      }
      if (staged(u)) {
        if (now !== 'post') this.watch(world, u, goal);
        continue;
      }
      const way = this.way(u)!;
      this.send(world, u, way.staging, late ? 'rush' : 'walk', 'approach', way);
    }
  }

  private way(u: Unit): Way | undefined {
    return this.ways[(this.group.get(u.id) ?? 0) % Math.max(1, this.ways.length)];
  }

  /** The half with the fewer machine guns goes through the door. */
  private assaulters(men: Unit[]): Set<string> {
    if (men.length < 2) return new Set(men.map((u) => u.id));
    const by = [0, 1].map((g) => men.filter((u) => (this.group.get(u.id) ?? 0) % 2 === g));
    if (!by[0].length || !by[1].length) return new Set(men.filter((u) => !u.weapon.suppressive).slice(0, Math.ceil(men.length / 2)).map((u) => u.id));
    const guns = by.map((g) => g.filter((u) => u.weapon.suppressive || u.weapon.cycleTime > 0).length);
    return new Set(by[guns[0] <= guns[1] ? 0 : 1].map((u) => u.id));
  }

  private send(world: World, u: Unit, to: Vec, pace: Step['pace'], job: Job, way?: Way): void {
    let path: Vec[] | undefined;
    if (way) {
      // Join the hidden way at its nearest point and stop where the cover ends.
      let k = 0;
      let best = Infinity;
      way.path.forEach((p, i) => { const d = Math.hypot(p.x - u.pos.x, p.y - u.pos.y); if (d <= best) { best = d; k = i; } });
      let end = way.path.length - 1;
      let close = Infinity;
      way.path.forEach((p, i) => { const d = Math.hypot(p.x - to.x, p.y - to.y); if (d < close) { close = d; end = i; } });
      const join = findPathOrClosest(world.grid, u.pos, way.path[k]);
      if (join && end > k) path = [...join.path.slice(1), ...way.path.slice(k + 1, end + 1)];
    }
    path ??= findPathOrClosest(world.grid, u.pos, to)?.path.slice(1);
    clearSteps(u);
    this.job.set(u.id, job);
    if (path?.length) u.orders.steps = [{ kind: 'move', path: path.map((p) => ({ ...p })), at: { ...path[path.length - 1] }, pace }];
  }

  private cover(world: World, u: Unit, at: Vec): void {
    clearSteps(u);
    this.job.set(u.id, 'cover');
    const spot = bestNearbyPosition(world.grid, u.pos, at, 'crouch', 12, true);
    const path = spot && findPathOrClosest(world.grid, u.pos, spot.pos)?.path.slice(1);
    u.orders.steps = [
      ...(path?.length ? [{ kind: 'move' as const, path, at: { ...path[path.length - 1] }, pace: 'rush' as const }] : []),
      { kind: 'fire', at: { ...at }, radius: Math.max(8, world.objective.radius) },
    ];
  }

  private watch(world: World, u: Unit, at: Vec): void {
    clearSteps(u);
    this.job.set(u.id, 'post');
    const spot = bestNearbyPosition(world.grid, u.pos, at, 'crouch', 8, false);
    const path = spot && findPathOrClosest(world.grid, u.pos, spot.pos)?.path.slice(1);
    u.orders.steps = [
      ...(path?.length ? [{ kind: 'move' as const, path, at: { ...path[path.length - 1] }, pace: 'sneak' as const }] : []),
      { kind: 'hold', at: { ...at }, radius: 8, observe: true, go: true },
    ];
  }

  /** Spread out over the windows, each man on a different one, looking down a way in. */
  private hold(world: World, men: Unit[]): void {
    const { grid } = world;
    const spots = posts(grid, world.objective);
    const used: Vec[] = [];
    for (const u of men) {
      const now = this.job.get(u.id);
      if (now === 'post') { used.push(u.orders.steps.find((s) => s.kind === 'move')?.at ?? u.pos); continue; }
    }
    men.forEach((u, n) => {
      if (this.job.get(u.id) === 'post' || (isMoving(u) && this.job.get(u.id) !== 'react')) return;
      const way = this.ways[n % Math.max(1, this.ways.length)];
      const look = way ? way.staging : { x: u.pos.x + Math.cos(u.heading) * 25, y: u.pos.y + Math.sin(u.heading) * 25 };
      let best: Vec | null = null;
      let most = -Infinity;
      for (const p of spots) {
        if (used.some((q) => (q.f ?? 0) === (p.f ?? 0) && Math.hypot(q.x - p.x, q.y - p.y) < 3)) continue;
        const score = grid.coverAgainst(p, look, 'crouch') * 2 + (trace(grid, p, look).blocked ? 0 : 1.5) - Math.hypot(p.x - u.pos.x, p.y - u.pos.y) * 0.05;
        if (score > most) { most = score; best = p; }
      }
      clearSteps(u);
      this.job.set(u.id, 'post');
      if (!best) return;
      used.push(best);
      const path = findPathOrClosest(grid, u.pos, best)?.path.slice(1);
      u.orders.steps = [
        ...(path?.length ? [{ kind: 'move' as const, path, at: { ...path[path.length - 1] }, pace: 'walk' as const }] : []),
        { kind: 'hold', at: { ...look }, radius: 10, observe: true, go: true },
      ];
    });
  }
}
