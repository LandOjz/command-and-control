/**
 * The probability model.
 *
 * Real small-unit fights are not won by rolling better than the other man. They
 * are won by SUPPRESSION and FLANKING. Fire pins the enemy and wrecks his
 * accuracy; casualties then come from the element he cannot shoot back at. So a
 * hit on an exposed man is genuinely likely and usually final, and exposure is
 * the thing the player manages.
 *
 * Two things carry most of the character here:
 *
 *   - Each weapon has its OWN penalty against a moving target. A bolt gun is
 *     devastating against a man standing still and close to useless against one
 *     who is not; a machine gun barely notices the difference. One global
 *     'moving' factor cannot say that, and saying it is what makes choosing a
 *     weapon a real decision.
 *   - Discipline changes the shape of a man's fire, not just his willingness.
 *     Aimed fire kills; suppressing fire pins and almost never kills. Making
 *     those two different things is what gives fire-and-manoeuvre a point.
 */

import { GRADES } from './grades';
import type { TerrainGrid } from './grid';
import { trace, isClean, past as past_, through, leak } from './los';
import { coverOf } from './lean';
import type { Rng } from './rng';
import type { Discipline, MoveMode, Role, Stance, Step, Unit, Vec, Weapon, Nade } from './types';

export const WEAPONS: Record<string, Weapon> = {
  ak_worn: {
    id: 'ak_worn', name: 'Worn AKM', accuracy: 0.18, effectiveRange: 110,
    rof: 1.1, magazine: 30, penetration: 0.18, noise: 430, suppressive: false,
    movingPenalty: 0.8, cycleTime: 0,
  },
  smg: {
    id: 'smg', name: 'MP5SD Submachine Gun', accuracy: 0.3, effectiveRange: 70,
    rof: 2.6, magazine: 30, penetration: 0.08, noise: 90, suppressive: false,
    movingPenalty: 0.85, cycleTime: 0,
  },
  carbine: {
    id: 'carbine', name: 'M4 Carbine', accuracy: 0.40, effectiveRange: 170,
    rof: 1.3, magazine: 30, penetration: 0.32, noise: 450, suppressive: false,
    movingPenalty: 0.78, cycleTime: 0,
  },
  /**
   * The scout's rifle. Slow, loud, five rounds, and it will take the head off a
   * man who is standing still at two hundred metres. Against anyone moving it is
   * a liability — which is exactly the tension that makes him worth playing
   * around rather than just worth having.
   */
  bolt: {
    id: 'bolt', name: 'M24 Bolt-Action', accuracy: 0.56, effectiveRange: 400,
    rof: 2.6, magazine: 5, penetration: 0.5, noise: 540, suppressive: false,
    movingPenalty: 0.3, cycleTime: 2.1,
  },
  dmr: {
    id: 'dmr', name: 'MK 12 Marksman Rifle', accuracy: 0.46, effectiveRange: 330,
    rof: 0.55, magazine: 10, penetration: 0.48, noise: 520, suppressive: false,
    movingPenalty: 0.5, cycleTime: 0,
  },
  autorifle: {
    id: 'autorifle', name: 'M27 Automatic Rifle', accuracy: 0.27, effectiveRange: 210,
    rof: 2.6, magazine: 40, penetration: 0.34, noise: 460, suppressive: true,
    movingPenalty: 0.85, cycleTime: 0,
  },
  battle: {
    id: 'battle', name: 'SCAR-H Battle Rifle', accuracy: 0.46, effectiveRange: 260,
    rof: 0.8, magazine: 20, penetration: 0.6, noise: 520, suppressive: false,
    movingPenalty: 0.62, cycleTime: 0,
  },
  shotgun: {
    id: 'shotgun', name: 'M1014 Shotgun', accuracy: 0.85, effectiveRange: 16,
    rof: 1.0, magazine: 7, penetration: 0.12, noise: 430, suppressive: false,
    movingPenalty: 0.95, cycleTime: 0,
  },
  /** Nobody a street away can say where it came from. It pays for that in every other way. */
  quietbolt: {
    id: 'quietbolt', name: 'Suppressed Bolt-Action', accuracy: 0.42, effectiveRange: 230,
    rof: 2.6, magazine: 5, penetration: 0.3, noise: 65, suppressive: false,
    movingPenalty: 0.25, cycleTime: 2.8,
  },
  lmg: {
    id: 'lmg', name: 'M249 Machine Gun', accuracy: 0.12, effectiveRange: 200,
    rof: 6.0, magazine: 100, penetration: 0.3, noise: 500, suppressive: true,
    movingPenalty: 0.9, cycleTime: 0,
  },
};

/** Everybody trained carries one. Nobody chooses it: it comes out when the rifle is empty and there is no time. */
export const SIDEARM: Weapon = {
  id: 'pistol', name: 'MK 25 Pistol', accuracy: 0.36, effectiveRange: 14,
  rof: 1.6, magazine: 15, penetration: 0.06, noise: 90, suppressive: false,
  movingPenalty: 0.85, cycleTime: 0,
};

/** What each class can carry, and what each choice is really for. The first is standard. */
export const CHOICES: Record<'heavy' | 'light' | 'recon', Array<{ id: string; good: string; bad: string }>> = {
  heavy: [
    { id: 'lmg', good: 'Pins a whole window line', bad: 'Rarely kills on its own' },
    { id: 'autorifle', good: 'Pins and kills, half of each', bad: 'Reloads often' },
    { id: 'battle', good: 'Goes through body armour', bad: 'Cannot pin anybody' },
  ],
  light: [
    { id: 'smg', good: 'Nearly silent, fast up close', bad: 'Weak past 60 metres' },
    { id: 'carbine', good: 'Good at every distance', bad: 'Everybody hears it' },
    { id: 'shotgun', good: 'Clears a room in one shot', bad: 'Useless across a street' },
  ],
  recon: [
    { id: 'bolt', good: 'One shot, one man', bad: 'Slow, and they hide after the first' },
    { id: 'quietbolt', good: 'They cannot tell where you are', bad: 'Slower and shorter ranged' },
    { id: 'dmr', good: 'Quick follow-up shots', bad: 'Less deadly per shot' },
  ],
};

/**
 * The classes, as plain multipliers and a kit list.
 *
 *   speed  - how fast he covers ground.
 *   noise  - how far his footsteps carry.
 *   fire   - how hard his fire pins.
 *   optics - how much further he sees when watching a sector.
 *   glass  - how well he picks things out in that sector.
 *   armour - how much a torso hit is likely to be stopped.
 */
export const ROLE: Record<Role, {
  label: string; weapon: string; speed: number; noise: number; fire: number;
  optics: number; glass: number; armour: number; good: string; bad: string;
}> = {
  heavy: {
    label: 'HEAVY', weapon: 'lmg', speed: 0.8, noise: 1.3, fire: 1.3,
    optics: 0.9, glass: 1.3, armour: 0.75,
    good: 'Machine gun pins fast, armour takes hits', bad: 'Slow and loud',
  },
  light: {
    label: 'LIGHT', weapon: 'smg', speed: 1.25, noise: 0.6, fire: 1.0,
    optics: 1.0, glass: 1.6, armour: 0.45,
    good: 'Fast, quiet, silenced gun, most grenades', bad: 'Weak past 60 metres',
  },
  recon: {
    label: 'RECON SNIPER', weapon: 'bolt', speed: 1.0, noise: 0.8, fire: 0.7,
    optics: 2.1, glass: 3.2, armour: 0.5,
    good: 'One shot, one man. Deadliest from a perch', bad: 'Slow, and they hide from him after his first shot',
  },
  guard: {
    label: 'GUARD', weapon: 'ak_worn', speed: 1.0, noise: 1.0, fire: 1.0,
    optics: 1.0, glass: 1.6, armour: 0, good: '', bad: '',
  },
};

/** What he can bring to throw, and how many of them. */
export const NADES: Record<Nade, { label: string; many: string; count: Record<Role, number>; good: string; bad: string }> = {
  smoke: { label: 'SMOKE', many: 'smokes', count: { heavy: 1, light: 3, recon: 1, guard: 0 }, good: 'Hides you while you cross', bad: 'Stops no bullets' },
  frag: { label: 'FRAG', many: 'frags', count: { heavy: 1, light: 2, recon: 1, guard: 0 }, good: 'Clears a room or a man behind a car', bad: 'Kills your own men as well' },
  flash: { label: 'FLASH', many: 'flashes', count: { heavy: 1, light: 3, recon: 1, guard: 0 }, good: 'Stuns a whole room for 5 seconds', bad: 'Hurts nobody. Stay out until it goes off' },
};

/** How fast this man is, for his class and what he is carrying. */
export const paceOf = (u: Unit): number => ROLE[u.role].speed * (u.pace ?? 1);

/** Seconds between shots for a bolt gun. A window helps him see and follow, not reload. */
export function cycleFor(shooter: Unit): number {
  return shooter.weapon.cycleTime;
}

/**
 * How discipline reshapes a man's fire.
 *
 *   rof        - multiplier on rate.
 *   accuracy   - multiplier on hit chance.
 *   suppress   - multiplier on the suppression a near miss delivers.
 */
export const DISCIPLINE: Record<Discipline, {
  rof: number; accuracy: number; suppress: number; label: string; effect: string;
}> = {
  hold: {
    rof: 0, accuracy: 0, suppress: 0,
    label: 'HOLD FIRE',
    effect: 'WILL NOT SHOOT AT ALL — THE ONLY WAY TO STAY UNHEARD',
  },
  return: {
    rof: 0.8, accuracy: 1.0, suppress: 1.0,
    label: 'ENGAGE',
    effect: 'SHOOTS ANY ENEMY IN SIGHT ONCE THE FIGHT IS ON. THE FIRST SHOT IS YOUR CALL',
  },
  aimed: {
    rof: 0.5, accuracy: 1.3, suppress: 0.7,
    label: 'AIMED',
    effect: 'SLOW DELIBERATE SHOTS — KILLS, SPARES AMMUNITION',
  },
  suppress: {
    rof: 2.4, accuracy: 0.45, suppress: 4.0,
    label: 'PIN DOWN',
    effect: 'KEEPS HIS HEAD DOWN SO HE CANNOT SHOOT. RARELY KILLS',
  },
};

const STANCE_SHOOTER: Record<Stance, number> = { stand: 1.0, crouch: 1.08, prone: 1.18 };
const STANCE_TARGET: Record<Stance, number> = { stand: 1.0, crouch: 0.78, prone: 0.6 };
/** How visible each posture is. Being hard to see and hard to hit are different things. */
const STANCE_SEEN: Record<Stance, number> = { stand: 1.0, crouch: 0.72, prone: 0.45 };

/**
 * The one movement control, and everything it decides.
 *
 * Every number a player might want is here and every one of them is stated on
 * screen. The old split between posture and pace made six combinations, most of
 * which nobody could explain the point of; these four each have an obvious job.
 */
export const MOVEMENT: Record<MoveMode, {
  label: string;
  stance: Stance;
  /** Metres per second on open ground. */
  speed: number;
  /** Multiplier on how far his footfalls carry. */
  noise: number;
  /** Multiplier on how readily he is spotted while doing it. */
  seen: number;
  /** Multiplier on his own accuracy while moving. */
  fire: number;
  pros: string;
  cons: string;
}> = {
  crawl: {
    label: 'CRAWL', stance: 'prone', speed: 0.55, noise: 0.25, seen: 0.25, fire: 0.3,
    pros: 'ALMOST INVISIBLE · SILENT · VERY HARD TO HIT',
    cons: 'BARELY MOVES · CANNOT SHOOT OVER CARS OR WALLS',
  },
  sneak: {
    label: 'SNEAK', stance: 'crouch', speed: 1.3, noise: 0.7, seen: 0.6, fire: 0.6,
    pros: 'QUIET · SMALL TARGET · FULL USE OF LOW COVER',
    cons: 'SLOW — HALF THE GROUND OF A WALK',
  },
  walk: {
    label: 'WALK', stance: 'stand', speed: 2.2, noise: 1.0, seen: 1.0, fire: 0.5,
    pros: 'STEADY PACE · WEAPON UP · CAN FIGHT WHILE MOVING',
    cons: 'STANDING — LOW COVER BARELY HIDES HIM',
  },
  rush: {
    label: 'RUSH', stance: 'stand', speed: 4.6, noise: 1.9, seen: 1.9, fire: 0.12,
    pros: 'CROSSES OPEN GROUND FAST — THE ONLY WAY TO BREAK A STREET',
    cons: 'LOUD · OBVIOUS · CANNOT SHOOT STRAIGHT',
  },
};

/** The posture that pace implies, before suppression overrides it. */
export function stanceFor(move: MoveMode): Stance {
  return MOVEMENT[move].stance;
}

/** The step a man is currently executing, if any. */
export function currentStep(u: Unit): Step | null {
  return u.orders.steps[u.orders.cursor] ?? null;
}

/** True when he is holding still and working a sector with his optic. */
export function isGlassing(u: Unit): boolean {
  const s = currentStep(u);
  return !!s && s.kind === 'hold' && s.observe === true;
}

/**
 * Can this man actually put rounds on that point from where he is lying?
 *
 * This is the rule that makes taking cover worth doing instead of a trap. Low
 * cover you shoot OVER — unless you are prone, in which case you are below it.
 * High cover you cannot shoot through at all; you have to be at its edge, which
 * the line-of-sight trace already decides.
 */
export function hasFiringLine(grid: TerrainGrid, shooter: Unit, at: Vec): boolean {
  if (trace(grid, shooter.pos, at).blocked) return false;
  if (shooter.stance !== 'prone') return true;
  return grid.coverHeightToward(shooter.pos, at) !== 1 || grid.lowEnough(shooter.pos, at);
}

/** A line worth an aimed shot: nothing between them but what either is using as cover. */
export function hasCleanLine(grid: TerrainGrid, shooter: Unit, at: Vec): boolean {
  return hasFiringLine(grid, shooter, at) && isClean(trace(grid, shooter.pos, at));
}

/** True when his current step has him moving. */
export function isMoving(u: Unit): boolean {
  if (u.vault) return true;
  const s = currentStep(u);
  return !!s && (s.kind === 'move' || s.kind === 'support') && !!s.path && s.path.length > 0 && !waitingTurn(s) && !s.pause?.now;
}

/** Two men are taking turns and this one is still covering the other. */
export const waitingTurn = (s: Step): boolean => s.turn !== undefined && !s.ready;

export interface ShotAssessment {
  /** Probability this single round hits. */
  pHit: number;
  range: number;
  occlusion: number;
  cover: number;
  blocked: boolean;
  /** What gets past the things in the way: 1 is nothing there, see los.ts. */
  through: number;
  /** Share of the rounds that get through the cars in the way, and how many cars: for frightening him, not for hitting him. */
  carry: number;
  cars: number;
  /** Metres to where a round that does not get past is stopped, or -1. */
  stop: number;
  /** True when the target was moving, which some weapons mind far more than others. */
  targetMoving: boolean;
  /** How well the fire is placed, ignoring the target's cover. This is what pins him. */
  aim: number;
}

/** He has no idea anybody is there: strolling, upright, and making no effort to hide. */
export function unaware(u: Unit): boolean {
  // Once a shot has been heard, everybody who heard it is on their guard.
  return !!u.ai && (u.ai.mode === 'patrol' || u.ai.mode === 'suspicious') && u.tookFire > 3;
}

/** Seconds of keeping his sights on one man before he is ready for him to show himself. */
export const STEADY = 1.2;
/** Weapons whose job is one shot, one man. */
export const precise = (u: Unit): boolean => u.weapon.cycleTime > 0 || u.weapon.id === 'dmr';

/** How much of a man lying behind something low can be seen from close by. Nothing from 9 metres. */
export const overTop = (metres: number): number => 0.35 * Math.max(0, 1 - metres / 9);

export function assessShot(
  shooter: Unit,
  target: Unit,
  grid: TerrainGrid,
  shooterMoving: boolean,
): ShotAssessment {
  const t = trace(grid, shooter.pos, target.pos);
  // Cover is worth what the target's posture lets it be worth.
  // Up on top of the car there is nothing in front of him at all.
  const cover = coverOf(grid, target, shooter.pos);
  const targetMoving = isMoving(target);

  if (t.blocked) {
    return { pHit: 0, range: t.distance, occlusion: 1, cover, blocked: true, targetMoving, aim: 0, through: 0, carry: 0, cars: 0, stop: -1 };
  }

  const w = shooter.weapon;
  const ratio = t.distance / w.effectiveRange;
  // 1.0 at the weapon's effective range, rising close in, collapsing beyond.
  const rangeFactor = Math.min(1.8, 2 / (1 + Math.pow(ratio, 2.2)));

  const skillFactor = (0.6 + 0.8 * shooter.skill) * (shooter.grade ? GRADES[shooter.grade].aim : 1);
  // A man who has just stopped running is not yet a marksman.
  const braceFactor = shooterMoving
    ? MOVEMENT[shooter.orders.move].fire
    : 1 - 0.5 * Math.exp(-shooter.settled / 1.2);
  const suppressionFactor = 1 - 0.5 * shooter.suppression;
  // Lungs going like a bellows after a run uphill. A few seconds of rest cures it.
  const breathFactor = 1 - 0.4 * (shooter.blown ?? 0);
  const woundFactor = shooter.condition === 'wounded' ? 0.6 : 1;
  const disciplineFactor = DISCIPLINE[shooter.orders.discipline].accuracy;

  // A sniper with a rest and a view from above can follow a running man.
  const perched = grid.isPerch(shooter.pos);
  // The weapon's own opinion of a moving target.
  // Nobody misses a man who is strolling along with no idea he is being watched.
  const caught = unaware(target) && !shooterMoving;
  const movingFactor = target.vault ? 0.9 : targetMoving && !caught
    ? (perched && shooter.role === 'recon' ? Math.max(0.5, w.movingPenalty) : w.movingPenalty) * (target.orders.move === 'rush' ? 0.4 : 1)
    : 1;

  // From the front, cover saves him. He gives a little of that up whenever he
  // comes over the top to shoot, and all of it to anyone who gets round the side.
  const shooting = target.firingTimer < 1.0;
  // Down behind it there is next to nothing to hit, and a round into the cover
  // itself gets through one time in a hundred.
  // A man who comes over the top to shoot shows his head and shoulders. Somebody
  // already steady on that spot takes it: this is the kill shot, and how good it
  // is depends on the shooter, not on luck.
  const ready = shooting && !shooterMoving && shooter.lined >= STEADY;
  const peek = ready ? (precise(shooter) ? 0.75 : 0.42) * shooter.skill * shooter.skill : 0;
  // A few steps away you look down over a car or a rise, and there he is.
  const over = target.lean || grid.coverHeightToward(target.pos, shooter.pos) === 2 ? 0 : overTop(t.distance);
  const shown = Math.max(peek, over, Math.pow(1 - cover, shooting ? 1.3 : cover > 0.6 ? 3.5 : 2));
  const coverFactor = shown + (1 - shown) * leak(grid.wornToward(target.pos, shooter.pos));
  const past = through(t);

  const profile =
    STANCE_TARGET[target.stance] *
    movingFactor *
    (caught ? 1 : 1 - 0.35 * grid.concealmentAt(target.pos));

  // Leaves are in `past`. This is only what smoke does to his aim.
  const occlusionFactor = 1 - Math.min(1, t.smoke);

  const aim = Math.max(
    0,
    Math.min(
      0.95,
      w.accuracy *
        rangeFactor *
        skillFactor *
        STANCE_SHOOTER[shooter.stance] *
        braceFactor *
        suppressionFactor *
        breathFactor *
        woundFactor *
        disciplineFactor *
        occlusionFactor,
    ),
  );
  const pHit = Math.min(0.95, aim * profile * coverFactor) * past;

  return { pHit, range: t.distance, occlusion: t.occlusion, cover, blocked: false, targetMoving, aim, through: past, carry: past_(t), cars: t.cars, stop: t.blue >= 0 ? t.blue + 0.6 : cover > 0.42 ? Math.max(0, t.distance - 1.1) : -1 };
}

export type HitLocation = 'head' | 'torso' | 'limb';
export type WoundResult = 'kill' | 'down' | 'wound' | 'graze';

export interface ShotResult {
  hit: boolean;
  location?: HitLocation;
  wound?: WoundResult;
  /** Suppression delivered to the target whether or not the round connected. */
  suppression: number;
}

/**
 * Resolve one round already on its way.
 *
 * Hit location shifts with cover: a man behind a wall is exposing his head and
 * shoulders and not much else, so of the rounds that get through, a larger share
 * are to the head. Absolute head hits still fall, because far fewer rounds get
 * through at all.
 */
export function resolveShot(
  assessment: ShotAssessment,
  shooter: Unit,
  target: Unit,
  rng: Rng,
): ShotResult {
  if (assessment.blocked) return { hit: false, suppression: 0 };

  const hit = rng.chance(assessment.pHit);
  const disc = DISCIPLINE[shooter.orders.discipline];

  if (!hit) {
    // A round smacking into the car you are behind frightens you exactly as much
    // as one that would have hit. Scaling this by hit chance meant a man in good
    // cover could never be pinned, so there was no way to beat him.
    const nearness = Math.min(1, 0.35 + assessment.aim);
    // Ordinary fire only rattles a man; pinning him takes somebody whose whole
    // job is pinning him. A machine gun's rounds count for less each, not more.
    // Hitting a car well short of him is loud, but it is not the same.
    const base = 0.04 * (assessment.cars > 0 && assessment.cars < Infinity ? (assessment.carry > 0 ? 1 : 0.15) : assessment.through < 0.05 ? 0.6 : 1) * nearness * disc.suppress * (ROLE[shooter.role] ?? ROLE.guard).fire * Math.pow(Math.min(1, 1.5 / shooter.weapon.rof), 0.7);
    return { hit: false, suppression: base };
  }

  const cover = assessment.cover;
  const headShare = 0.08 + cover * 0.14;
  const torsoShare = Math.max(0.1, 0.52 - cover * 0.22);
  const roll = rng.next();

  let location: HitLocation;
  if (roll < headShare) location = 'head';
  else if (roll < headShare + torsoShare || unaware(target)) location = 'torso';
  else location = 'limb';

  const effectiveArmour = target.armour * (1 - shooter.weapon.penetration);
  let wound: WoundResult;

  if (location === 'head') {
    wound = rng.chance(0.88) ? 'kill' : 'down';
  } else if (location === 'torso') {
    const stopped = rng.chance(Math.max(0, effectiveArmour * 0.85));
    if (stopped) {
      wound = rng.chance(0.3) ? 'wound' : 'graze';
    } else {
      const r = rng.next();
      wound = r < 0.58 ? 'kill' : r < 0.91 ? 'down' : 'wound';
    }
  } else {
    const r = rng.next();
    wound = r < 0.06 ? 'kill' : r < 0.4 ? 'down' : 'wound';
  }

  const suppression = wound === 'graze' ? 0.18 : 0.35;
  return { hit: true, location, wound, suppression };
}

/**
 * Per-second probability that `observer` picks out `target`.
 *
 * Movement is by far the strongest cue, then muzzle flash. A stationary man in
 * brush is very hard to find, which is what makes the no-drone missions playable
 * from the defender's side and terrifying from the attacker's.
 */
/**
 * How visible a man is, 0..1, independent of who is looking.
 *
 * Posture, what he is standing in, how fast he is moving, and whether he has put
 * something between himself and the watcher. A man lying still behind a car is
 * close to zero; a man running upright across a road is close to one.
 */
export function exposureOf(unit: Unit, grid: TerrainGrid, from: Vec): number {
  const stanceTerm = STANCE_SEEN[unit.stance];
  const concealment = grid.concealmentAt(unit.pos);
  // MOVEMENT is the one place these numbers live; a stationary man is judged on
  // the posture his mode puts him in, not on how fast he would have been going.
  const moving = isMoving(unit);
  // Standing still helps a little. It does not make a man in the open invisible.
  const motion = Math.min(1, MOVEMENT[unit.orders.move].seen) * (moving ? 1 : 0.9);

  let e = stanceTerm * (1 - concealment) * motion;
  if (unit.hide && unit.stance !== 'stand') e *= unit.hide;
  // Half a head and a rifle barrel.
  if (unit.lean) e *= 0.45;

  // Down behind something waist-high is the single best thing a man can do about
  // being seen, and it is why 'GET DOWN' is worth a button.
  const low = grid.lowCoverAgainst(unit.pos, from);
  if (low > 0.35) {
    const byStance = unit.stance === 'prone' ? 0.12 : unit.stance === 'crouch' ? 0.45 : 1;
    e *= byStance;
  }
  return Math.max(0, Math.min(1, e));
}

/**
 * What one man can see of another, right now.
 *
 * The old model rolled dice every tick even when a man had a clean, close,
 * unobstructed view, which is why enemies walked to within twenty metres without
 * ever being noticed. That is not how eyes work. If you are looking that way, he
 * is in the open, and nothing is between you, you see him — full stop.
 *
 * Dice are kept only for the cases where a real soldier genuinely might miss
 * something: a man who is still and concealed, one at the edge of his vision, or
 * one outside the arc he is watching. Uncertainty belongs there and nowhere else.
 */
export interface Sighting {
  /** He is seen this instant, no roll. */
  certain: boolean;
  /** Per-second probability, for the marginal cases. */
  chance: number;
  distance: number;
  exposure: number;
}

/** Seconds of lying still before the eye stops finding him, and since his last shot. */
const STILL = 1.5;
const COLD = 4;

/**
 * Watching without being seen.
 *
 * A man keeping still behind leaves, or in the dark of a room with the window well in
 * front of him, sees out far better than anybody sees in. It ends the moment he fires,
 * moves or stands up in the leaves, and it is the same for both sides.
 */
export function hiding(u: Unit, grid: TerrainGrid, from: Vec): 'leaves' | 'room' | null {
  if (u.vault || u.lean || isMoving(u) || u.settled < STILL || u.firingTimer < COLD) return null;
  const d = Math.hypot(from.x - u.pos.x, from.y - u.pos.y) || 1;
  const ux = (from.x - u.pos.x) / d;
  const uy = (from.y - u.pos.y) / d;
  const lair = lairAt(grid, u.pos, ux, uy);
  if (lair === 'room') return grid.buildingAt(from) !== grid.buildingAt(u.pos) ? lair : null;
  return u.stance === 'stand' ? null : lair;
}
/** Is this a place to do it, looking that way? */
export function lairAt(grid: TerrainGrid, p: Vec, ux: number, uy: number): 'leaves' | 'room' | null {
  if (grid.buildingAt(p)) return grid.atWindow(p, ux, uy) ? null : 'room';
  for (const m of [0, 0.9, 1.8]) if (grid.leavesAt({ x: p.x + ux * m, y: p.y + uy * m })) return 'leaves';
  return null;
}
/** What is left of him to see while he does it. */
const HIDDEN = 0.35;

const NOTHING: Sighting = { certain: false, chance: 0, distance: Infinity, exposure: 0 };

export function sighting(
  observer: Unit,
  target: Unit,
  grid: TerrainGrid,
  targetFiring: boolean,
  visionRange = 260,
): Sighting {
  const role = ROLE[observer.role] ?? ROLE.guard;
  const glassing = isGlassing(observer);
  // A guard with nothing going on is not really looking. Until something puts him
  // on edge he notices men at half the distance, which is what makes a careful
  // approach possible in daylight.
  const awake = !observer.ai ? 1 : observer.ai.mode === 'patrol' ? (observer.ai.wary ? 0.75 : 0.42) : observer.ai.mode === 'suspicious' ? (observer.ai.wary ? 0.85 : 0.7) : 1;
  // One more person walking down the street. Not a man running, crawling or shooting.
  const blend = grid.crowd.length && !targetFiring && target.orders.move !== 'rush' && target.stance !== 'prone'
    ? Math.min(2, grid.crowd.filter((p) => Math.hypot(p.x - target.pos.x, p.y - target.pos.y) < 9).length) * 0.1 : 0;
  // A man on the skyline is picked out from further off, however careful he is being.
  const sky = target.stance !== 'prone' && grid.skyline(target.pos, observer.pos);
  const range = (glassing ? visionRange * role.optics : visionRange) * awake * (1 - blend) * (sky ? 1.35 : 1);

  const t = trace(grid, observer.pos, target.pos, observer.heat);
  if (t.blocked || t.distance > range) return NOTHING;
  const lair = targetFiring ? null : hiding(target, grid, observer.pos);
  const veiled = lair === 'room' || (lair === 'leaves' && !observer.heat);

  const exposure = target.vault ? 1 : Math.min(1, exposureOf(target, grid, observer.pos) * (sky ? 1.6 : 1) * (veiled ? HIDDEN : 1));
  const seeThrough = Math.pow(1 - t.occlusion, 1.4);

  const toTarget = Math.atan2(target.pos.y - observer.pos.y, target.pos.x - observer.pos.x);
  const delta = Math.abs(normaliseAngle(toTarget - observer.heading));

  // Where he is actually looking. Glassing is a narrow, deep sector; otherwise a
  // man has a wide working arc and poor awareness behind him.
  const arc = glassing ? 0.55 : observer.heat ? 0.95 : 1.25;
  const inArc = delta <= arc;
  const arcFactor = inArc ? 1 : delta < 2.1 ? 0.3 : 0.12;

  const near = t.distance / range;
  const rangeFactor = Math.pow(Math.max(0, 1 - near), 0.9);

  // Muzzle flash at night is its own announcement; it does not need an arc.
  if (targetFiring && t.distance < range && seeThrough > 0.5) {
    return { certain: true, chance: 1, distance: t.distance, exposure };
  }

  // The certain case: looking that way, close enough, clear enough, and he is
  // not doing anything to hide.
  if (inArc && seeThrough > 0.65 && near < 0.85 && exposure >= 0.5) {
    return { certain: true, chance: 1, distance: t.distance, exposure };
  }

  // At arm's length nobody misses anybody.
  if (inArc && seeThrough > 0.5 && t.distance < (veiled ? 6 : 15) && exposure > (veiled ? 0.05 : 0.15)) {
    return { certain: true, chance: 1, distance: t.distance, exposure };
  }

  const chance =
    1.7 * exposure * rangeFactor * seeThrough * arcFactor *
    (glassing ? role.glass * 0.6 : 1) *
    (observer.condition === 'wounded' ? 0.7 : 1);

  return { certain: false, chance: Math.max(0, Math.min(0.97, chance)), distance: t.distance, exposure };
}

/** Kept for callers that only want a per-second number. */
export function spotChance(
  observer: Unit,
  target: Unit,
  grid: TerrainGrid,
  targetFiring: boolean,
  visionRange = 260,
): number {
  const s = sighting(observer, target, grid, targetFiring, visionRange);
  return s.certain ? 1 : s.chance;
}

export function normaliseAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Convert a per-second probability into one for a tick of `dt` seconds. */
export function perTick(perSecond: number, dt: number): number {
  if (perSecond <= 0) return 0;
  if (perSecond >= 1) return 1;
  return 1 - Math.pow(1 - perSecond, dt);
}

export const SUPPRESSION_DECAY = 0.22;
/** Above this, a man will not cross open ground. */
export const BREAK_THRESHOLD = 0.62;
/** Above this, he is flat on his face and barely returning fire. */
export const PINNED_THRESHOLD = 0.85;

/**
 * How much more often a man catches *something* than identifies a man.
 *
 * Failing to identify is not the same as seeing nothing. Most looks end with
 * 'something moved, over there' — and that partial result is the no-drone
 * player's entire intelligence picture.
 */
export const HINT_RATIO = 2.6;

/** Qualitative cover readout. The player never sees a percentage. */
export function describeCover(cover: number): string {
  if (cover >= 0.75) return 'HARD COVER';
  if (cover >= 0.4) return 'COVER';
  if (cover >= 0.15) return 'LIGHT COVER';
  return 'EXPOSED';
}

export function describeSmoke(d: number): string {
  if (d >= 0.6) return 'SMOKE — BLIND BOTH WAYS';
  if (d >= 0.25) return 'THIN SMOKE';
  return '';
}

export function describeConcealment(c: number): string {
  if (c >= 0.6) return 'CONCEALED';
  if (c >= 0.3) return 'BROKEN GROUND';
  return 'OPEN GROUND';
}
