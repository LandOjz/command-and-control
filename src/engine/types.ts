export interface Vec {
  x: number;
  y: number;
  /**
   * Which floor of a building, 0 or absent for the ground.
   *
   * It rides on the position itself, so everything that already passes a place
   * around (routes, sight, contacts, recorded frames) knows about upstairs
   * without being told separately.
   */
  f?: number;
  /** Routes only: he comes to this point over something, having taken off from there. */
  over?: { by: Over; x: number; y: number };
}

/** Things a man can climb over in the open. */
export type Over = 'fence' | 'wall' | 'car' | 'log' | 'rock';
/** How good a guard is. See grades.ts. */
export type Grade = 'bad' | 'medium' | 'elite';

export type Faction = 'blue' | 'red';
export type Stance = 'stand' | 'crouch' | 'prone';

/**
 * How a man moves — and, inseparably, how he carries himself.
 *
 * Posture and pace used to be two controls, and neither stated what it cost. One
 * control with four named modes says the whole trade in one place: a crawling
 * man is almost invisible and almost immobile and cannot shoot over a car; a
 * rushing man crosses ground fast and tells everyone within fifty metres that he
 * is doing it.
 */
export type MoveMode = 'crawl' | 'sneak' | 'walk' | 'rush';
export type Condition = 'ok' | 'wounded' | 'downed' | 'dead';

/**
 * The three operator classes, plus the men they fight.
 *
 * All three are equally elite. A class is a trade: what he carries, how fast he
 * moves and what he is best at, never a better or worse man.
 */
export type Role = 'heavy' | 'light' | 'recon' | 'guard';

/**
 * How a man shoots, and whether he shoots at all.
 *
 * This replaces the old hold/return/free toggle, which was asked about three
 * times and never had a visible purpose, because it only answered 'is he
 * willing' and never 'what does that do to him'. Each of these now has a
 * consequence the player can watch happen.
 */
export type Discipline =
  /** Will not fire. The only way to stay unheard; an infiltration tool. */
  | 'hold'
  /** Fires only once rounds have come his way. */
  | 'return'
  /** Deliberate single shots. Accurate, slow, spares ammunition. */
  | 'aimed'
  /** Volume onto the target. Inaccurate, pins hard, eats magazines, very loud. */
  | 'suppress';

export interface Weapon {
  id: string;
  name: string;
  /** Probability of a hit on an unobstructed standing man at effective range, braced, by a baseline shooter. */
  accuracy: number;
  /** Metres at which `accuracy` applies; falls off sharply beyond. */
  effectiveRange: number;
  /** Aimed shots per second in normal use. */
  rof: number;
  magazine: number;
  /** Fraction of body armour ignored. */
  penetration: number;
  /** Metres at which the report is clearly audible — drives enemy alerting. */
  noise: number;
  suppressive: boolean;
  /**
   * Multiplier on hit chance when the target is moving.
   *
   * A bolt gun is devastating against a man who is standing still and close to
   * useless against one who is not. That gap is the whole character of a
   * precision weapon, and a single global 'moving target' factor cannot express
   * it, so it lives on the weapon.
   */
  movingPenalty: number;
  /** Seconds to work the bolt between shots, over and above rate of fire. */
  cycleTime: number;
}

/**
 * One thing a man does, in order, inside a turn.
 *
 * Turning orders into a short ordered list is what makes bounding overwatch
 * expressible: 'put fire on that window for three seconds, THEN cross the road,
 * THEN go firm facing the barn' is one man's turn. A single flat set of orders
 * can only ever say one of those three things.
 */
/** What a man throws. One kind each, chosen before the mission. */
export type Nade = 'smoke' | 'frag' | 'flash';

export type StepKind = 'move' | 'fire' | 'hold' | 'smoke' | 'support';

export interface Step {
  kind: StepKind;
  /** Route for a move; aim point for fire and smoke; ignored for hold. */
  at?: Vec;
  path?: Vec[];
  /** A specific man to engage, rather than whatever the ground holds. */
  targetId?: string;
  /** What he is meant to do to that man: put him down, or keep his head down. */
  mode?: 'kill' | 'pin';
  /** Shoots whoever shows himself in the area being watched, without waiting for the word. */
  ambush?: boolean;
  /** Places the player bent the route through. The rest of it is worked out. */
  via?: Vec[];
  /** Seconds to spend. Undefined means 'the rest of the turn'. */
  seconds?: number;
  /** Direction to watch during a hold, or null to keep his current facing. */
  facing?: number | null;
  /** Glass the sector during a hold: deeper vision forward, near-blind behind. */
  observe?: boolean;
  /** How he covers this leg. Belongs to the leg, so one man can sneak, then rush. */
  pace?: MoveMode;
  /** Size of the area being watched or shot into, in metres. */
  radius?: number;
  /** Stay here until the player says GO. */
  go?: boolean;
  /** The man being supported, or the one he takes turns with. */
  mateId?: string;
  /** Move only: the player drew it, so it may go over fences and cars where that is shorter. */
  over?: boolean;
  /** Move only: ground he keeps shooting into the whole way there. */
  into?: { at: Vec; radius: number };
  /** Seconds he has had his sights on the man, waiting for the others to be ready too. */
  held?: number;
  /** He has stopped on the way for a clean shot at this man, and for how long so far. */
  pause?: { on: string; secs: number; now: boolean; /** Not for an enemy: his mate is closing up. */ mate?: boolean; /** Nor this: he is changing his magazine. */ reload?: boolean };
  /** Seconds he has stood on this one for his mate to close up. */
  waited?: number;
  /** Seconds he has already spent on each enemy met on this one. */
  met?: Record<string, number>;
  /** He has looked for a corner to do it from, and has said why he stopped. */
  tucked?: boolean;
  told?: boolean;
  /** The player said not to stop for anybody on this one. */
  push?: boolean;
  /** Move only: his place in the queue when two men take turns. He covers until it comes up. */
  turn?: number;
  /** Runtime: it has left his hand. He waits for the bang before he does anything else. */
  thrown?: boolean;
  /** Runtime: his turn has come. */
  ready?: boolean;
  /** Runtime: he was pulled off this route and has to find his way back onto it. */
  broken?: boolean;
  /** Part of a reaction to a surprise, not of the plan. The next reaction replaces it. */
  react?: boolean;
}

export interface Orders {
  /** The man's turn, in order. */
  steps: Step[];
  /** Pace and posture together; `stance` on the unit is derived from this. */
  move: MoveMode;
  discipline: Discipline;
  /** The player told him not to shoot, whatever happens. */
  quiet: boolean;
  /** Runtime: which step is executing, and how long it has been running. */
  cursor: number;
  elapsed: number;
  /** Runtime: seconds he has had no shot, or since he last checked on his mate. */
  idle: number;
}

/** What a man has done, which is what makes him somebody rather than a counter. */
export interface Record_ {
  rounds: number;
  hits: number;
  kills: number;
  missions: number;
  /** Turns spent under effective fire. Feeds nerve. */
  underFire: number;
}

export interface Unit {
  id: string;
  name: string;
  /** Short callsign shown on the map. */
  callsign: string;
  /** What his gear does to his speed. Left out, nothing. */
  pace?: number;
  /** What his clothes leave to see while he is still or low. Left out, all of him. */
  hide?: number;
  /** He looks through a heat sight. */
  heat?: boolean;
  /** The square his head and rifle are in while he leans round a corner. His body is at `pos`. */
  lean?: Vec | null;
  /** The same corner, while he is back behind it between bursts. */
  tucked?: Vec | null;
  faction: Faction;
  pos: Vec;
  heading: number;
  stance: Stance;
  condition: Condition;
  /** 0..1. Degrades accuracy, then breaks the man's willingness to move. */
  suppression: number;
  /** Seconds of life left once downed. */
  bleedOut: number;
  /** 0..1 marksmanship. */
  skill: number;
  /** 0..1 composure. Steady men resist suppression and recover faster. */
  nerve: number;
  /** 0..1 torso protection. */
  armour: number;
  role: Role;
  weapon: Weapon;
  ammo: number;
  reloadTimer: number;
  /** Out of breath from a climb: 0 rested, 1 finished. */
  blown?: number;
  /** Seconds he has had an empty magazine and no moment to change it. */
  dry?: number;
  /** Rounds in his pistol, for when somebody is on top of him and the rifle is empty. */
  side: number;
  /** He is using it this moment. */
  drawn?: boolean;
  /** Pinned, with somebody right on top of him: he fights for his life. */
  cornered?: boolean;
  /** Grenades left, and which kind he brought. */
  smoke: number;
  nade: Nade;
  /** Seconds before he can see, hear or do anything again. */
  stun?: number;
  /** Seconds until a thrown grenade leaves his hand. */
  throwTimer: number;
  /** Seconds the man has been stationary; braced fire is far more accurate. */
  settled: number;
  /** Seconds since this man last fired. Muzzle flash gives a position away. */
  firingTimer: number;
  /** Seconds since rounds last came his way. Gates return fire and suppression decay. */
  tookFire: number;
  /** Fractional rounds carried between ticks so rate of fire is not quantised to the tick. */
  shotAccum: number;
  /** Seconds left before the weapon can fire again — bolt throw, mostly. */
  cycleTimer: number;
  /** Id of the man currently being engaged. */
  target: string | null;
  /** Seconds his sights have been on that man without moving. */
  lined: number;
  /** Seconds he has been in cover with an enemy about and nothing to shoot at. */
  hunt: number;
  /** World time he last stopped the clock for being caught in the open. */
  nagged: number;
  /** True while he actually has the weapon in his shoulder. Presentation. */
  weaponUp: boolean;
  /** Set once he has reported that he has no shot, so he does not say it every tick. */
  noShotReported: boolean;
  /**
   * Seconds before instinct may fire again.
   *
   * Without this a man re-decides to take cover ten times a second and never
   * actually goes anywhere.
   */
  instinctLock: number;
  /** Seconds spent on the current flight of stairs. */
  climb: number;
  /** Half way over something. He finishes, whatever happens. */
  vault?: { by: Over; from: Vec; to: Vec; secs: number; done: number } | null;
  record: Record_;
  orders: Orders;
  /** Guards only. */
  grade?: Grade;
  /** Red only: patrol route and alert state. */
  ai?: AiState;
}

export type AiMode = 'patrol' | 'suspicious' | 'alert' | 'searching';

/** What a guard does once he knows where you are. */
export type Reaction = 'hold' | 'back' | 'flank' | 'push';

/** One guard, as somebody drew him on the map. */
export interface DrawnGuard {
  at: Vec;
  /** The way he looks, in radians. Left out, he faces your start. */
  look?: number;
  weapon: 'ak_worn' | 'lmg' | 'bolt';
  /** Left out, he is medium. */
  grade?: Grade;
  /** Places he walks round in turn, starting from his post. */
  patrol?: Vec[];
  /** Where he goes when it gets too close. */
  back?: Vec;
  does: Reaction;
}

/** Men kept together somewhere, and the way they come. */
export interface DrawnBase {
  at: Vec;
  men: number;
  grade?: Grade;
  /** One of them carries the machine gun. */
  gun?: boolean;
  route: Vec[];
  /** In an attack: come at the first alarm, or only once you are on the objective. */
  when: 'alarm' | 'taken';
  /** Seconds between that and setting off. */
  delay: number;
}

export interface EnemyPlan { guards: DrawnGuard[]; bases: DrawnBase[]; /** Whoever drew it, in their own words. */ notes?: string }

/** The part of a drawn plan one man carries with him. */
export interface Standing {
  does: Reaction;
  post: Vec;
  back?: Vec;
  /** He has given up his post for the one behind it. */
  left?: boolean;
  /** Seconds before he tries his next move, and whether he is making one. */
  wait: number;
  running?: boolean;
  /** Still at the base, or on the way from it. */
  base?: { route: Vec[]; next: number; when: 'alarm' | 'taken'; delay: number; out: boolean };
  /** Roughly where the last shots came from, and when he heard them. */
  heard?: { at: Vec; t: number };
  /** Come to deal with the attackers, wherever they are. */
  hunt?: {
    /** Where he is looking, and seconds before his next move. */
    at: Vec | null; wait: number;
    /** The last place there was a reason to look. He searches the ground around it first. */
    round?: Vec;
    /** Places somebody has been to, and when. A newer report of the same place counts again. */
    done: Array<{ at: Vec; t: number }>;
  };
}

export interface AiState {
  /** When he last had eyes on each of them himself. Nobody shoots at a man he has not noticed. */
  noticed?: Record<string, number>;
  /** He heard a drone before anybody came. He cannot be caught napping. */
  wary?: boolean;
  /** Seconds he is only getting away from a grenade. */
  dodge?: number;
  /** Set when his orders were drawn by hand. */
  drawn?: Standing;
  mode: AiMode;
  route: Vec[];
  routeIndex: number;
  /** Where the last stimulus came from. */
  interest: Vec | null;
  /** Seconds remaining in the current mode before it decays. */
  timer: number;
  /** Remembered enemy position, decaying. */
  lastKnown: Vec | null;
  lastKnownAge: number;
  /** Seconds before this man can shoot after first being alerted. */
  reaction: number;
  /** Where a sniper fired from, how long he keeps out of that man's sight, and when he next checks. */
  /** Seconds before he looks round for better cover again. */
  seek?: number;
  /** Seconds he has had a pinned man in front of him that he cannot hit from here. */
  press?: number;
  sniper?: { at: Vec; left: number; look: number };
  /** The way a man posted at a window is meant to be looking. */
  post?: number;
  /** Where he is posted. He shifts between windows but does not leave the building. */
  postAt?: Vec;
}

export type SimEventKind =
  | 'shot' | 'impact' | 'hit' | 'kill' | 'down' | 'graze'
  | 'spot' | 'lost' | 'contact' | 'reload' | 'suppressed' | 'broke' | 'radio'
  | 'hint' | 'smoke' | 'blast' | 'halt';

export interface SimEvent {
  t: number;
  kind: SimEventKind;
  actor?: string;
  target?: string;
  from?: Vec;
  to?: Vec;
  text?: string;
  faction?: Faction;
  /** Kills only: what made it possible. The report afterwards is written from this. */
  how?: 'unaware' | 'inside' | 'pinned' | 'open' | 'cover' | 'blast';
  /** Blasts only. */
  nade?: Nade;
  /** Whose radio this is on. The other side never hears it. */
  ear?: Faction;
}

/**
 * Something blue noticed but could not resolve into a man.
 *
 * A full contact means somebody has eyes on; a hint means one of your men caught
 * movement, a muzzle flash or a noise and can tell you roughly where it came from
 * and nothing else. The radius IS the information.
 */
export interface Hint {
  id: string;
  pos: Vec;
  /** Metres of uncertainty around `pos`. */
  radius: number;
  age: number;
  kind: 'movement' | 'sound' | 'flash';
  text: string;
}

/** What blue currently believes about a red unit. */
export interface Contact {
  unitId: string;
  pos: Vec;
  /** Seconds since last observed. 0 means currently in sight. */
  age: number;
  live: boolean;
  condition: Condition;
  /** Who is holding eyes on this, so the player can see whose report it is. */
  spotterId: string | null;
  /**
   * Seconds until this sighting reaches the rest of the element.
   *
   * What one man sees is what the team sees — but only once it has gone over the
   * net. Until then nobody else can engage it. Comms quality is what buys that
   * delay down, which is why better radios are worth money.
   */
  shareIn: number;
  /** Somebody can see where he was, and he is not there any more. */
  gone?: boolean;
  shared: boolean;
}
