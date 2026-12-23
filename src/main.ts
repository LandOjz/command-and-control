/**
 * Application shell: draw the plan, let it run, deal with what goes wrong.
 *
 * The player commands, he does not drive. He drags each man's route all the way
 * to the objective, says what happens at the stops, and presses GO. It then runs
 * on its own until there is news. A surprise stops the clock and asks for one
 * decision about the whole team; whatever was left of the plan waits behind it.
 */

import { freshen, reopened } from './ui/fresh';
import { areaOf, findPlace, type Mission } from './map/places';
import { fetchImagery } from './map/tiles';
import { sharpen } from './map/sharpen';
import { deskOn, signIn, type Desk } from './ui/signin';
import { buildWorld, loadGround } from './map/ground';
import { LEVELS, MODES, riskOf } from './map/risk';
import { FLOOR_NAME } from './engine/grid';
import { currentStep, describeConcealment, describeCover, describeSmoke, isMoving, MOVEMENT, NADES, precise, ROLE, paceOf } from './engine/combat';
import { AREA, shotWith, type ShotKind, protection, snapToCover, aimPoints } from './engine/engage';
import { isClean, trace } from './engine/los';
import { climbable, climbs, climbSeconds, CLIMB, feet, overHere, type Climbs } from './engine/climb';
import { blastRadius, reaches, throwReach, throwSpot, throwTo } from './engine/grenade';
import { findPath, findPathOrClosest, inView } from './engine/path';
import { busy, clearSteps, consumeCompleted, nextStep, planEnd, planStops, release, waiting } from './engine/orders';
import { fightOn, newWatch, simulateTurn, type Frame, type TurnResult, type Watch } from './engine/sim';
import { applyOption, knownFoes, leapfrog, mainFoe, type Offer, offers, optionsFor, type Option, shotNow, type ShotNow, together } from './engine/tactics';
import { knownDanger, waysIn, type Way } from './engine/routes';
import { manRead, placeIn } from './engine/reads';
import { endTape, keepTape, markTape, startTape, tapeOrders, tapeSlice } from './ui/tape';
import { command, LEVEL_ONE, other, type Mode, type World } from './engine/world';
import type { MoveMode, Step, Unit, Vec } from './engine/types';
import { MEN, Renderer, type ViewState } from './render/renderer';
import { reliefLayer, slopeWords } from './render/relief';
import { createEditor } from './ui/editor';
import { createHome } from './ui/home';
import { planArrival, type Arrival } from './ui/arrive';
import { createDebrief, type Moment, type Track } from './ui/debrief';
import { bought, brief, scouted, told } from './ui/intel';
import { createYards, type YardPick } from './ui/yards';
import { yardOf } from './map/battlegrounds';
import { drawPlain } from './render/plain';
import { bankKey, dollars, loadBank, minutes, openShop, parTime, settle, standDown } from './ui/bank';
import { createDuel, pack, PLAN_TIME, printOf, unpack, type Match, type TurnOrders } from './ui/duel';
import { createOps } from './ui/ops';
import { dms, operation } from './ui/words';
import { type Caption, planFlight, surroundings, wideViews, type Cam, type Flight } from './ui/flyover';
import { createScout } from './ui/scout';
import { createRecon } from './ui/recon';
import { createShop } from './ui/shop';
import { EACH, issue, spend } from './ui/stock';
import { loadTeam } from './ui/team';

const PLAYBACK_RATE = 1.4;
/** The sim runs in slices this long, so a pause lands almost at once. */
const SLICE = 0.5;

// ---------------------------------------------------------------- DOM
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const renderer = new Renderer(canvas);

const els = {
  place: $<HTMLInputElement>('place'),
  home: $<HTMLButtonElement>('home-btn'),
  prompt: $('prompt'),
  floors: $('floors'),
  looks: $('looks'),
  feedstat: $('feedstat'),
  roster: $('roster'),
  dock: $('dock'),
  brief: $<HTMLButtonElement>('rebrief'),
  panel: document.querySelector<HTMLElement>('.panel.left')!,
  answers: $('answers'),
  fly: $('fly'),
  orders: $('orders'),
  undo: $<HTMLButtonElement>('undo'),
  clear: $<HTMLButtonElement>('clearplan'),
  ground: $('ground'),
  radio: $('radio'),
  contacts: $('contacts'),
  attrib: $('attrib'),
  clock: $('clock'),
  execute: $<HTMLButtonElement>('execute'),
  phase: $('phase'),
  banner: $('banner'),
  loading: $('loading'),
  debrief: $('debrief'),
};

// ---------------------------------------------------------------- state
let world: World | null = null;
const view: ViewState = {
  camera: { scale: 3, x: 60, y: 60 },
  selected: new Set<string>(),
  draft: null,
  area: null,
  stop: null,
  hover: null,
  frame: null,
  time: 0,
  showTerrain: true,
  showCover: false,
  look: 'photo',
  preview: null,
  tip: null,
  floor: 0,
  spots: [],
  shots: [],
  eye: null,
  aim: null,
  active: null,
  focus: null,
  sky: null,
  study: null,
  zone: null,
  arriving: null,
  intel: null,
};

interface Run {
  /** What each side being watched already knows. The player's own is first. */
  watches: Watch[];
  result: TurnResult;
  elapsed: number;
  index: number;
  emitted: number;
  endUnits: Unit[];
  endContacts: Array<[string, any]>;
  /** The last thing on screen, so movement glides across the join between slices. */
  before: Frame | null;
  /** Seconds since GO, and seconds with nobody doing anything. */
  t: number;
  idle: number;
  least: number;
  stop: boolean;
}
let run: Run | null = null;
/** Mission time, and whether the first GO has been given. */
let clock = 0;
let begun = false;
/** Their alarm has gone off, and the player has been told. */
let alarmUp = false;
/** The time that still earns the whole bonus on this ground. */
let par = 0;

type Plan = Record<string, { steps: Step[]; quiet: boolean }>;
/** The plan as it stood at the first GO, for trying the same thing again. */
let firstPlan: Plan | null = null;
let history: string[] = [];

/** The ground of the mission on screen, kept so a retry does not load it again. */
let field: {
  mission: Mission; mode: Mode; build: () => World; photo: HTMLCanvasElement;
  /** What the objective pays, from its risk. */
  fee: number;
  match: Match | null;
  /** Set on a battleground, where nothing is paid or remembered. */
  yard: YardPick | null;
  /** The views from higher up, kept for playing the briefing again. */
  wide?: Flight['wide'];
} | null = null;

/** Still arranging the men on ground they already hold. */
let placing = false;
/** Ways in, and the ground the objective can shoot at. */
let studied: { danger: Float32Array; ways: Way[]; theirs: boolean } | null = null;
/** 1v1: which turn this is, whether ours is sent, and when planning time runs out. */
let turn = 0;
let sent = false;
let deadline = 0;

/** The story of the fight, for the report afterwards. */
let story: Moment[] = [];
let tracks = new Map<string, Vec[]>();
let fell: Array<{ mine: boolean; how: string }> = [];
let held: string | null = null;

// ---------------------------------------------------------------- tasking
const loadStatus = { imagery: '', terrain: '' };

function setLoading(text: string | null): void {
  if (text === null) {
    els.loading.classList.add('hidden');
    return;
  }
  els.loading.classList.remove('hidden');
  els.loading.querySelector('.loadtext')!.textContent = text;
}

let desk: Desk | null = null;
function loadLine(which: 'imagery' | 'terrain', text: string): void {
  loadStatus[which] = text;
  if (which === 'imagery') desk?.note(text.replace('LOADING PHOTO ', ''));
  setLoading([loadStatus.imagery, loadStatus.terrain].filter(Boolean).join('   ·   '));
}

/** Bumped by every load, so a slow one cannot land on top of a newer one. */
let loadId = 0;

/** You sit down at the desk once an evening, and for a mission you have not been briefed on. A retry goes straight in. */
let satDown = false;
function atDesk(m: Mission, mode: Mode): boolean {
  const first = !satDown;
  satDown = true;
  return first || (!loadBank().best[bankKey(m.key, mode)] && !briefedOn().some((k) => k.startsWith(`${m.key}:${mode}:`)));
}

async function insertAt(mission: Mission, mode: Mode, fly: boolean, match: Match | null = null, yard: YardPick | null = null): Promise<void> {
  const id = ++loadId;
  world = null;
  run = null;
  field = null;
  endCall();
  landed();
  debrief.hide();
  closeMenu();
  loadStatus.imagery = yard ? '' : 'LOADING PHOTO';
  loadStatus.terrain = yard ? 'BUILDING THE GROUND' : 'READING BUILDINGS';
  setLoading([loadStatus.imagery, loadStatus.terrain].filter(Boolean).join('   ·   '));
  const ao = areaOf(mission);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sky = fly && !yard && !still ? wideViews(ao) : null;
  desk?.close();
  desk = sky && !match && deskOn() && atDesk(mission, mode)
    ? signIn({ operation: operation(`${mission.key}:${mode}`), place: [mission.name, mission.where].filter(Boolean).join(', '), team: loadTeam().filter((k) => !k.bench).map((k, i) => `${['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX'][i]} ${{ heavy: 'HEAVY', light: 'LIGHT', recon: 'SNIPER' }[k.role as string] ?? ''}`), frame: () => canvas.getBoundingClientRect() })
    : null;
  const sitting = desk;

  const around = yard ? Promise.resolve(null) : surroundings(ao).catch(() => null);
  const [photo, ground, risks] = await Promise.all([
    yard ? null : fetchImagery(ao, 'esri', (d, t) => loadLine('imagery', d >= t ? 'PHOTO READY' : `LOADING PHOTO ${d}/${t}`)),
    loadGround(mission, (text) => loadLine('terrain', text)),
    yard ? null : riskOf(mission).catch(() => null),
  ]);
  if (id !== loadId) return;
  const imagery = photo ? { ...photo, canvas: sharpen(photo.canvas) } : { canvas: drawPlain(ground.marked!, Math.min(2600, ao.spanMetres * 20)), attribution: '' };

  openShop();
  const duel = match ? { ...match.setup.kits, attacker: match.attacker } : undefined;
  field = {
    mission, mode, match, yard, photo: imagery.canvas,
    fee: LEVELS[risks?.[mode].level ?? 'medium'].pay,
    build: () => {
      const seed = match ? (match.setup.seed + match.round * 7919) >>> 0 : ground.seed;
      const w = buildWorld(ground, { mode, team: match ? loadTeam() : issue(loadTeam()), wary: !match && !!scouted(mission.key, mode)?.heard, enemies: mode === 'defend' ? 5 : LEVEL_ONE.enemies, duel, grade: yard?.grade }, seed, match?.seat ?? 'blue');
      if (match?.practice || (!match && mode !== 'attack')) command(w, 'red');
      w.reads = true;
      return w;
    },
  };

  renderer.setImagery(imagery.canvas);
  void around.then((a) => { if (id === loadId) renderer.setAround(a); });
  renderer.setRelief(reliefLayer(ground.grid));
  renderer.buildOverlay(ground.features, ao, Math.max(10, 1 / ao.mpp));
  renderer.resize();

  startMission(null);

  els.feedstat.textContent = match
    ? `ROUND ${match.round} · ${match.name} ${match.score[match.seat]} — ${match.score[other(match.seat)]} ${match.them}`
    : yard ? `BATTLEGROUND · ${MODES[mode].label} · ${mission.name.toUpperCase()}`
    : `${operation(`${mission.key}:${mode}`)} · ${MODES[mode].label} · ${mission.name.toUpperCase()}`;
  els.feedstat.classList.add('live');
  els.attrib.textContent = yard ? '' : `${imagery.attribution}. Buildings © OpenStreetMap contributors.`;

  if (sky) {
    // The view from above is a flourish. It may not keep anybody waiting for long.
    await Promise.race([sky.ready, new Promise((done) => setTimeout(done, 2500))]);
    if (id !== loadId) return;
    if (sitting) { setLoading(null); refreshUi(); await sitting.enter(canvas, () => { if (id === loadId) takeOff(mission, sky.usable()); }); return; }
    takeOff(mission, sky.usable());
  } else if (yard && fly && !still) takeOff(mission, []);
  setLoading(null);
  refreshUi();
}

// ---------------------------------------------------------------- flyover
let flight: { doors: Vec[]; full: boolean; waysAt: number; alarmAt: number; guardsAt: number[]; plan: Flight; began: number; teams: Array<{ mine: boolean; arrival: Arrival }> } | null = null;

/** Missions the player has sat through the whole briefing for, with what he knew at the time. */
const BRIEFED = 'cc.briefed';
const briefedOn = (): string[] => { try { const v = JSON.parse(localStorage.getItem(BRIEFED) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const briefingId = (): string => (field ? `${field.mission.key}:${field.mode}:${field.match ? '' : [...bought(field.mission.key, field.mode), ...(scouted(field.mission.key, field.mode)?.seen ?? [])].join('+')}` : '');

/**
 * The first time on a mission the briefing takes its time: the objective, the ways
 * in, every target there is intel on, and what the alarm does. After that it is the
 * short version, until the player pays to know something new or asks for it again.
 */
function takeOff(mission: Mission, wide: Flight['wide'], again = false): void {
  if (!world || !field) return;
  // Somebody who has won here knows the ground. Only something new is worth sitting through.
  const won = !!loadBank().best[bankKey(mission.key, field.mode)] && !bought(mission.key, field.mode).length && !scouted(mission.key, field.mode);
  const full = again || (!field.match && !field.yard && !won && !briefedOn().includes(briefingId()));
  field.wide = wide;
  fitCamera();
  const w = world;
  const middle = (men: Unit[]) => ({ x: men.reduce((n, u) => n + u.pos.x, 0) / men.length, y: men.reduce((n, u) => n + u.pos.y, 0) / men.length });
  const goal = w.objective.pos;
  const defending = w.zone?.side === w.me;
  // Both starts are known in a race. In an attack nobody shows you the enemy.
  const teams = defending ? [] : [
    { mine: true, arrival: planArrival(w.grid, w.mine.map((u) => u.pos), goal) },
    ...(w.mode === 'secure' ? [{ mine: false, arrival: planArrival(w.grid, w.theirs.map((u) => u.pos), goal) }] : []),
  ];
  const doors = doorsOf(w);
  const b = w.grid.buildings[w.objective.building];
  const about = b ? [doors.length ? `${doors.length} door${doors.length === 1 ? '' : 's'}` : '', b.floors > 1 && b.stairs ? `${b.floors} floors` : ''].filter(Boolean).join(', ') : '';
  const count = studied?.ways.length ?? 0;
  const known = view.intel ? told(view.intel) : '';
  const looks: Array<{ caption: Caption; seconds: number; at?: Vec }> = [];
  // Which of them draw what: the ways in, one for each guard, and the road the others take.
  let waysAt = -1;
  let alarmAt = -1;
  const guardsAt: number[] = [];
  const add = (seconds: number, title: string, text: string, at?: Vec) => looks.push({ seconds, caption: { title, text }, at }) - 1;
  if (count) waysAt = add(full ? 5.5 : 2.6, studied!.theirs ? 'HOW THEY MAY COME' : `${['', 'ONE WAY', 'TWO WAYS', 'THREE WAYS'][count]} IN`,
    studied!.ways.map((way) => `${way.name} ${way.why.toLowerCase()}`).join(' · ') + (known || full ? '' : '. No intel on the enemy'));
  if (!full) { if (known) guardsAt.push(alarmAt = add(3.4, 'WHAT WE KNOW', known)); }
  else {
    const men = view.intel?.men ?? [];
    const total = view.intel?.count ? `${view.intel.count.toLowerCase().replace(/^\S+ \S+/, (t) => t.toUpperCase())}. ` : '';
    if (men.length) men.forEach((m, i) => guardsAt.push(add(3, `TARGET ${i + 1} OF ${men.length}: ${m.label || 'RIFLE'}`,
      [w.grid.buildingAt(m.pos) ? (m.pos.f ? `Upstairs, floor ${m.pos.f + 1}` : 'Inside, on the ground floor') : 'Outside', m.patrol.length ? 'He walks a round, so he may not be here when you are' : 'He stays put until something happens'].join('. '), m.pos)));
    else if (w.mode !== 'secure') add(4.5, defending ? 'THE ATTACKERS' : 'THE TARGETS', `${total}Nobody has told you where they are. POSITIONS, on the team page, would mark every one of them here`);
    if (w.mode === 'attack') alarmAt = add(6.5, 'THE ALARM', `If one of them sees you, or hears a few loud shots, it goes off. ${!view.intel || (!view.intel.bases.length && !view.intel.alone) ? 'More men may come then. You have not paid to know'
      : view.intel.alone ? 'Nobody else is near enough to come'
      : view.intel.bases.map((g) => `${g.men} more ${g.late ? 'come once you are inside' : 'come this way'}${g.gun ? ', one with a machine gun' : ''}`).join(', and ') + '. They will hunt your team'}`);
  }
  const place = defending ? 'You already hold it. Place your men before they come'
    : w.mode === 'secure' ? 'Nobody holds it yet. Get there first and stay there'
    : w.objective.building ? 'Get a man inside and leave nobody in there' : 'Take this ground and hold it';
  flight = {
    began: performance.now(),
    teams, doors, full, waysAt, alarmAt, guardsAt,
    plan: planFlight({
      span: w.ao.spanMetres, wide, width: renderer.viewWidth, height: renderer.viewHeight,
      land: { ...view.camera }, goal,
      intro: { title: operation(`${mission.key}:${field.mode}`), text: [mission.name, mission.where].filter(Boolean).join(', ') },
      goalText: { title: `${MODES[field.mode].label}: THE OBJECTIVE`, text: [place, about].filter(Boolean).join('. ') },
      looks, dwell: full ? 4 : 1.3,
      stops: teams.map((t) => ({
        pos: middle(t.mine ? w.mine : w.theirs),
        seconds: t.arrival.seconds,
        track: t.arrival.track,
        caption: t.mine
          ? { title: { helicopter: w.mine.length > 3 ? 'TWO BIRDS INBOUND' : 'BIRD INBOUND', boat: 'BOAT INBOUND' }[t.arrival.how as string] ?? 'YOUR TEAM IS IN', text: w.mine.map((u) => `${u.callsign} ${roleName(u)}`).join(' · ') }
          : { title: 'SO IS THE OTHER TEAM', text: 'Same distance, same objective' },
      })),
    }),
  };
  els.fly.querySelector('.fly-where')!.textContent = `${dms(mission.lat, mission.lon)}`;
  els.fly.querySelector('.fly-light')!.textContent = { day: 'DAYLIGHT', dusk: 'DUSK', night: 'NIGHT' }[w.light];
  document.body.classList.add('flying');
}

/** The middle of every door of the building the mission is about. */
function doorsOf(w: World): Vec[] {
  const { grid, objective } = w;
  const out: Array<{ x: number; y: number; n: number }> = [];
  if (!objective.building) return [];
  for (let i = 0; i < grid.inside.length; i++) {
    if (grid.inside[i] !== objective.building || grid.kindOf(i) !== 'door') continue;
    const p = grid.toMetres(i % grid.size, (i / grid.size) | 0);
    const same = out.find((d) => Math.hypot(d.x - p.x, d.y - p.y) < 2.5);
    if (same) { same.x = (same.x * same.n + p.x) / (same.n + 1); same.y = (same.y * same.n + p.y) / (same.n + 1); same.n++; } else out.push({ ...p, n: 1 });
  }
  return out;
}

/** On to the next part of the briefing. A short one just ends. */
function skipAhead(): void {
  if (!flight) return;
  const t = (performance.now() - flight.began) / 1000;
  const to = flight.full ? flight.plan.next(t) : null;
  if (to === null) { landed(); refreshUi(); } else flight.began -= (to - t) * 1000;
}

/** Stop flying, wherever it had got to, and hand over the map. */
function landed(): void {
  if (!flight) return;
  if (flight.full && field && !field.match) {
    const id = briefingId();
    try { localStorage.setItem(BRIEFED, JSON.stringify([...briefedOn().filter((k) => k !== id), id].slice(-300))); } catch { /* Then it plays again. */ }
  }
  flight = null;
  view.sky = null;
  view.arriving = null;
  document.body.classList.remove('flying');
  els.fly.classList.remove('drone');
  els.fly.querySelector('.fly-text b')!.textContent = '';
  fitCamera();
  refreshUi();
}

function fly(now: number): void {
  if (!flight) return;
  const t = (now - flight.began) / 1000;
  const { plan } = flight;
  if (!plan.step(t, view.camera)) { landed(); return; }
  view.sky = { wide: plan.wide, reveal: plan.reveal(t), low: plan.low(t), ways: plan.shown(t, flight.waysAt) * (flight.full ? 1 - plan.shown(t, flight.waysAt + 1) : 1), target: flight.full ? view.intel?.men[flight.guardsAt.filter((i) => plan.shown(t, i) > 0).length - 1]?.pos ?? null : null, alarm: plan.shown(t, flight.alarmAt), intel: flight.guardsAt.reduce((n, i) => n + plan.shown(t, i), 0) / Math.max(1, flight.guardsAt.length), doors: plan.over(t) ? flight.doors : [], drone: plan.drone(t) };
  const eye = view.sky.drone > 0.5;
  els.fly.classList.toggle('drone', eye);
  if (eye) {
    const n = Math.floor(t * 10);
    els.fly.querySelector('.fly-feed')!.innerHTML = `<b>● REC</b> HEAT CAMERA · WHITE HOT<br>${9 + (n % 3) / 10} KM OUT · BEARING ${String((214 + Math.floor(t * 4)) % 360).padStart(3, '0')}<br>${flight.guardsAt.length && flight.full ? `${flight.guardsAt.filter((i) => plan.shown(t, i) > 0).length} OF ${flight.guardsAt.length} MARKED` : 'NOTHING MARKED'}`;
  }
  view.arriving = flight.teams.length ? flight.teams.map((team, i) => ({ mine: team.mine, state: team.arrival.at(plan.since(t, i)) })) : null;
  // How much ground is on the screen, which is what height means here.
  const across = renderer.viewWidth / view.camera.scale;
  els.fly.querySelector('.fly-high')!.textContent = across > 2000 ? `${(across / 1000).toFixed(1)} KM ACROSS` : `${Math.round(across)} M ACROSS`;
  const [part, parts] = plan.part(t);
  els.fly.querySelector('em')!.textContent = flight.full ? `${part} OF ${parts} · SPACE NEXT · ESC SKIP ALL` : 'Any key to skip';
  let c = plan.caption(t);
  // Once they are on their feet, nobody is inbound any more.
  const ours = flight.teams.findIndex((x) => x.mine);
  if (c?.title.endsWith('INBOUND') && ours >= 0 && plan.since(t, ours) > flight.teams[ours].arrival.seconds - 3) c = { ...c, title: 'YOUR TEAM IS IN' };
  const title = els.fly.querySelector('.fly-text b')!;
  if (c && title.textContent !== c.title) {
    title.textContent = c.title;
    els.fly.querySelector('.fly-text span')!.textContent = c.text;
    const box = els.fly.querySelector<HTMLElement>('.fly-text')!;
    box.style.animation = 'none';
    void box.offsetWidth;
    box.style.animation = '';
  }
}

/** Ease the camera somewhere, unless the player takes hold of it first. */
let glide: { from: Cam; to: Cam; began: number; seconds: number } | null = null;
function glideTo(to: Partial<Cam>, seconds = 0.6): void {
  glide = { from: { ...view.camera }, to: { ...view.camera, ...to }, began: performance.now(), seconds };
}
function stepGlide(now: number): void {
  if (!glide) return;
  const k = Math.min(1, (now - glide.began) / 1000 / glide.seconds);
  const e = 1 - (1 - k) ** 3;
  const { from, to } = glide;
  Object.assign(view.camera, { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, scale: from.scale * (to.scale / from.scale) ** e });
  if (k >= 1) glide = null;
}

/** Bring a place on the map into clear view, and only move if it is not. */
function lookAt(p: Vec): void {
  const q = renderer.project(p, view.camera);
  const bottom = renderer.viewHeight - els.dock.offsetHeight - 40;
  const x = Math.max(clearArea().left + 40, Math.min(renderer.viewWidth - 50, q.x));
  const y = Math.max(60, Math.min(bottom, q.y));
  if (x === q.x && y === q.y) return;
  cameraMoved = true;
  glideTo({ x: view.camera.x + (q.x - x) / view.camera.scale, y: view.camera.y + (q.y - y) / view.camera.scale });
}

const roleName = (u: Unit): string => ROLE[u.role].label.replace('RECON ', '');

/** Put everybody back at the start, with a plan already drawn or with none. */
function startMission(plan: Plan | null): void {
  if (!field) return;
  world = field.build();
  startTape(world, field.mission.key, field.mode, field.yard?.grade);
  run = null;
  const far = Math.min(...world.mine.map((u) => Math.hypot(u.pos.x - world!.objective.pos.x, u.pos.y - world!.objective.pos.y)));
  par = field.mode === 'defend' ? Math.round(world.limit * 0.75) : parTime(far) + (field.mode === 'secure' ? world.need : 0);
  placing = world.zone?.side === world.me;
  view.intel = field.match ? null : brief(world, bought(field.mission.key, field.mode), scouted(field.mission.key, field.mode));
  studied = study(world);
  turn = 0;
  sent = false;
  deadline = field.match && !field.match.practice ? performance.now() + (PLAN_TIME + 15) * 1000 : 0;
  bill = 0;
  thrown = new Map();
  story = [];
  fell = [];
  held = null;
  tracks = new Map(world.units.map((u) => [u.id, [{ ...u.pos }]]));
  clock = 0;
  begun = false;
  alarmUp = false;
  firstPlan = null;
  history = [];
  aiming = null;
  drag = null;
  glide = null;
  drawn.clear();
  pending = null;
  offer = null;
  clearHover();
  debrief.hide();
  Object.assign(view, { frame: null, preview: null, draft: null, area: null, stop: null, spots: [], aim: null, floor: 0, study: null, zone: null, arriving: null });
  showStudy(true);
  endCall();
  closeMenu();
  if (plan) restore(plan);
  view.active = null;
  const first = living()[0];
  if (first) focusOn(first);
  fitCamera();
  els.radio.innerHTML = '';
  say(plan ? 'SAME PLAN, FROM THE TOP. CHANGE WHAT WENT WRONG' : `${field.mission.name.toUpperCase()} — ${world.mine.length} OPERATORS IN`, 'turn');
  refreshUi();
}

// ---------------------------------------------------------------- studying the map
/** The ways across this map, worked out once: ours in an attack, theirs in a defence. */
function study(w: World): typeof studied {
  const theirs = w.zone?.side === w.me;
  // Named after the key that picks each one.
  if (!theirs) {
    // Whoever the drone found, the suggested ways keep clear of.
    const danger = knownDanger(w.grid, w.danger, view.intel?.men.map((m) => m.pos) ?? []);
    return { danger, ways: waysIn(w.grid, w.starts[w.me], w.objective, danger).map((way, i) => ({ ...way, name: 'ASD'[i] })), theirs };
  }
  const from = w.theirs.filter((u, i, a) => a.findIndex((v) => Math.hypot(u.pos.x - v.pos.x, u.pos.y - v.pos.y) < 20) === i).map((u) => u.pos);
  const each = from.map((p) => waysIn(w.grid, p, w.objective, w.danger));
  const ways = [...each.map((e) => e[0]), ...(each[0]?.slice(1) ?? [])].filter(Boolean).slice(0, 3);
  return { danger: w.danger, ways: ways.map((way, i) => ({ ...way, name: 'ASD'[i], why: i < from.length ? 'LIKELY' : 'POSSIBLE' })), theirs };
}

function showStudy(on: boolean): void {
  view.study = on && studied ? { ...studied, on: null } : null;
}

/** Give the chosen man one of the ways: walk it, or in a defence, watch it. */
function takeWay(i: number): void {
  const u = activeUnit();
  const way = studied?.ways[i];
  if (!u || !way || !world || !canPlan()) return;
  remember();
  clearSteps(u);
  if (studied!.theirs) u.orders.steps = [{ kind: 'hold', at: { ...way.staging }, radius: AREA, observe: true, go: true, ambush: true }];
  else {
    // As far as the last hidden place. How to cross the rest is the real decision.
    let end = way.path.length - 1;
    let close = Infinity;
    way.path.forEach((p, k) => { const d = Math.hypot(p.x - way.staging.x, p.y - way.staging.y); if (d < close) { close = d; end = k; } });
    if (end > 0) u.orders.steps = [{ kind: 'move', path: [], at: { ...way.path[end] }, via: way.path.slice(1, end).map((p) => ({ ...p })), pace: 'walk', broken: true }];
    layRoutes(u);
  }
  closeMenu();
  // On to the next man, who has nothing to do yet.
  const next = living().find((m) => !m.orders.steps.length);
  if (next) focusOn(next);
  refreshUi();
}

/** Put a man somewhere on the ground he already holds. */
function placeAt(u: Unit, p: Vec): void {
  if (!world?.zone) return;
  const spot = onFloor(p);
  const c = world.grid.toCell(spot);
  const z = world.zone;
  if (Math.hypot(spot.x - z.pos.x, spot.y - z.pos.y) > z.radius || !world.grid.canReach(c.cx, c.cy, spot.f ?? 0)) return;
  if (world.mine.some((m) => m !== u && (m.pos.f ?? 0) === (spot.f ?? 0) && Math.hypot(m.pos.x - spot.x, m.pos.y - spot.y) < 1)) return;
  u.pos = { ...world.grid.spot(c.cx, c.cy, spot.f ?? 0) };
  u.heading = Math.atan2(u.pos.y - z.pos.y, u.pos.x - z.pos.x);
  tracks.set(u.id, [{ ...u.pos }]);
  world.updateVisibility();
}

/** The part of the screen with nothing on top of the map: right of the panel, above the bar. */
function clearArea(): { left: number; wide: number; tall: number } {
  const left = els.panel.offsetWidth + 14;
  return { left, wide: Math.max(200, renderer.viewWidth - left), tall: Math.max(200, renderer.viewHeight - Math.max(110, els.dock.offsetHeight)) };
}
/** The camera that puts this place in the middle of the clear part of the screen. */
function centred(p: Vec, scale: number): Cam {
  const { left, tall } = clearArea();
  return { x: p.x - left / 2 / scale, y: p.y + (renderer.viewHeight - tall) / 2 / scale, scale };
}

function fitCamera(): void {
  if (!world) return;
  const points: Vec[] = [...world.mine.map((u) => u.pos), world.objective.pos];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const pad = 9;
  const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  const { wide, tall } = clearArea();
  const span = world.ao.spanMetres;
  // As close as it goes with every man and the objective on the screen, but never
  // so close that most of the ground between them is off it.
  const scale = Math.max(Math.min(wide, tall) / span, Math.min(wide / (x1 - x0), tall / (y1 - y0), (Math.max(wide, tall) / span) * 1.15));
  // Slide it to show as much of the map as there is room for.
  const slide = (lo: number, hi: number, size: number) => {
    const half = size / scale / 2;
    const c = half * 2 >= span ? span / 2 : Math.max(half, Math.min(span - half, (lo + hi) / 2));
    return Math.max(hi - half, Math.min(lo + half, c));
  };
  Object.assign(view.camera, centred({ x: slide(x0, x1, wide), y: slide(y0, y1, tall) }, scale));
  cameraMoved = false;
}

/** Wherever the player drags it, there is always ground on the screen. */
function keepOnGround(): void {
  const span = world && renderer.aroundSpan();
  if (!world || !span) return;
  const cam = view.camera;
  cam.scale = Math.max(cam.scale, (Math.max(renderer.viewWidth, renderer.viewHeight) / span) * 1.005);
  const mid = world.ao.spanMetres / 2;
  const hold = (c: number, size: number) => { const room = Math.max(0, span / 2 - size / cam.scale / 2); return Math.max(mid - room, Math.min(mid + room, c)); };
  cam.x = hold(cam.x, renderer.viewWidth);
  cam.y = hold(cam.y, renderer.viewHeight);
}

/** True once the player has panned or zoomed, after which the view is theirs. */
let cameraMoved = false;

function fitWholeAo(): void {
  if (!world) return;
  view.camera.scale = (Math.min(renderer.viewWidth, renderer.viewHeight) / world.ao.spanMetres) * 0.9;
  view.camera.x = world.ao.spanMetres / 2;
  view.camera.y = world.ao.spanMetres / 2;
}

els.place.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  const raw = els.place.value.trim();
  if (!raw) return;
  const note = $('place-note');
  note.textContent = 'FINDING IT';
  const at = await findPlace(raw);
  note.textContent = at ? '' : 'COULD NOT FIND THAT PLACE';
  if (!at) return;
  els.place.value = '';
  els.place.blur();
  home.hide();
  scout.frame(at);
});

// ---------------------------------------------------------------- radio
/** Across the top of the map for a few seconds: news too important for the radio. */
let shouted = 0;
function shout(text: string): void {
  els.banner.textContent = text;
  els.banner.classList.add('show');
  clearTimeout(shouted);
  shouted = window.setTimeout(() => els.banner.classList.remove('show'), 4500);
}

/**
 * Three lines in the corner of the map.
 *
 * Radio traffic was eating a whole column of the screen for text you read once
 * and never look at again. The newest line is bright, the two behind it fade,
 * and everything older is simply gone.
 */
function say(text: string, tone: '' | 'hot' | 'warn' | 'good' | 'turn' = ''): void {
  const div = document.createElement('div');
  div.className = `msg ${tone}`;
  div.textContent = text;
  els.radio.prepend(div);
  while (els.radio.children.length > 3) els.radio.lastChild?.remove();
  [...els.radio.children].forEach((c, i) => {
    c.classList.remove('fade1', 'fade2');
    if (i === 1) c.classList.add('fade1');
    if (i === 2) c.classList.add('fade2');
  });
}

// ---------------------------------------------------------------- planning
function living(): Unit[] {
  if (!world) return [];
  return world.mine.filter((u) => u.condition !== 'dead' && u.condition !== 'downed');
}

function activeUnit(): Unit | null {
  if (!world || !view.active) return null;
  const u = world.unit(view.active);
  return u && u.condition !== 'dead' && u.condition !== 'downed' ? u : null;
}

/** Up the stairs or down them, the map looks at the floor the man in hand is on. */
let level = { unit: '', f: 0 };
function followFloor(): void {
  const u = world?.unit(view.active ?? '');
  if (!u || !world) return;
  const pos = view.frame?.units.find((q) => q.id === u.id)?.pos ?? u.pos;
  const f = pos.f ?? 0;
  if (level.unit === u.id && level.f !== f && world.grid.buildingAt(pos)) { view.floor = f; buildFloors(); }
  level = { unit: u.id, f };
}

function focusOn(u: Unit): void {
  if (offer && offer.unit !== u.id) offer = null;
  view.active = u.id;
  view.selected = new Set([u.id]);
  // Look at the floor he is on, or on his way to.
  const at = planEnd(u);
  if (world?.grid.buildingAt(at)) view.floor = at.f ?? 0;
  refreshUi();
}

/**
 * The place under a click, on the floor being looked at if it is in a building.
 *
 * Nobody can stand in a wall or a window, so clicking one means the spot just
 * inside it. That is how you send a man to a window.
 */
function onFloor(p: Vec): Vec {
  if (!world) return p;
  const g = world.grid;
  const c = g.toCell(p);
  if (!g.inBounds(c.cx, c.cy)) return p;
  const f = view.floor;
  const put = (q: Vec): Vec => (f ? { ...q, f } : { x: q.x, y: q.y });
  if (g.buildingAt(p) && g.passable(c.cx, c.cy, f)) return put(p);
  const wall = g.kindAt(p) === 'window' || g.kindAt(p) === 'shell';
  if (!wall && (!f || g.passable(c.cx, c.cy))) return p;
  let best: Vec | null = null;
  let d = 2.6;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (!g.passable(c.cx + dx, c.cy + dy, f)) continue;
      const q = g.toMetres(c.cx + dx, c.cy + dy);
      if (!g.buildingAt(q)) continue;
      const l = Math.hypot(q.x - p.x, q.y - p.y);
      if (l < d) { d = l; best = q; }
    }
  }
  return best ? put(best) : p;
}

/** Three ways of looking at the same ground. L goes round them. */
const LOOKS: Array<[ViewState['look'], string, string]> = [
  ['photo', 'PHOTO', 'The satellite photo'],
  ['heat', 'THERMAL', 'Body heat. A man with a thermal sight finds others through leaves and in the dark'],
  ['sight', 'THEIR EYES', 'Red: ground the enemies you know about can see. Bright: where you could watch them unseen'],
];
function buildLooks(): void {
  els.looks.innerHTML = LOOKS.map(([id, label, title]) => `<button data-l="${id}" title="${title}. L changes it" aria-pressed="${view.look === id}" class="${view.look === id ? 'on' : ''}">${label}</button>`).join('');
  for (const b of els.looks.querySelectorAll<HTMLElement>('button')) b.onclick = () => { b.blur(); setLook(b.dataset.l as ViewState['look']); };
}
function setLook(to: ViewState['look']): void {
  view.look = to;
  buildLooks();
  if (!world) return;
  if (to === 'heat' && !world.mine.some((u) => u.heat)) say('THERMAL. WITHOUT A THERMAL SIGHT IT ONLY SHOWS MEN YOU HAVE SEEN', '');
  else if (to === 'heat') say('THERMAL', '');
  else if (to === 'sight') say([...world.contacts.values()].some((c) => c.condition !== 'dead' && !c.gone) ? 'RED: THEY SEE IT. BRIGHT: WATCH FROM THERE UNSEEN' : 'NOBODY SPOTTED YET, SO NOTHING TO SHOW', '');
}

function buildFloors(): void {
  const n = world?.grid.maxFloors ?? 1;
  els.floors.hidden = n < 2;
  if (n < 2) return;
  els.floors.innerHTML = '';
  for (let f = n - 1; f >= 0; f--) {
    const b = document.createElement('button');
    b.textContent = FLOOR_NAME[f];
    b.title = 'Clicks inside a building mean this floor. X changes it';
    if (view.floor === f) b.classList.add('on');
    b.addEventListener('click', () => { view.floor = f; buildFloors(); });
    els.floors.appendChild(b);
  }
}

// ---------------------------------------------------------------- the plan
const canPlan = (): boolean => !!world && !run && !flight && !sent && world.phase === 'planning';

function snapshot(): Plan {
  return Object.fromEntries(world!.mine.map((u) => [u.id, { steps: u.orders.steps, quiet: u.orders.quiet }]));
}

function restore(plan: Plan): void {
  for (const u of world!.mine) {
    if (!plan[u.id] || u.condition === 'dead') continue;
    clearSteps(u);
    u.orders.steps = structuredClone(plan[u.id].steps);
    u.orders.quiet = plan[u.id].quiet;
  }
}

/** Call before every change, so one press of Z takes back one thing. */
function remember(): void {
  history.push(JSON.stringify(snapshot()));
  if (history.length > 80) history.shift();
}

function undo(): void {
  const was = history.pop();
  if (!was || !canPlan()) return;
  restore(JSON.parse(was) as Plan);
  offer = null;
  // Taking back a call means the question is open again.
  if (call && call.picked >= 0 && history.length <= call.mark) call.picked = -1;
  closeMenu();
  view.preview = null;
  refreshUi();
}

/** The pace the player last chose for each man. */
const lastPace = new Map<string, MoveMode>();
function paceFor(u: Unit): MoveMode {
  return lastPace.get(u.id) ?? (world && fightOn(world) ? 'rush' : 'walk');
}

/** Men the player has given new orders to since the clock last stopped. */
const drawn = new Set<string>();

/**
 * The first new order after the clock stops replaces what a man was doing. The
 * ones after it add on. So 'go there, then shoot him' always means from here, and
 * never from the far end of a plan drawn five minutes ago.
 */
function fresh(u: Unit): void {
  if (begun && !drawn.has(u.id)) clearSteps(u);
  drawn.add(u.id);
}
/** Where his next order would start from. */
const nextFrom = (u: Unit): Vec => (begun && !drawn.has(u.id) ? feet(u) : planEnd(u));

/** Places somebody was paid to find out about, and that nobody has laid eyes on since. */
const reported = (): Vec[] => (view.intel?.men ?? []).filter((m) => !m.seen).map((m) => m.pos);
/** Once a man can see the spot for himself, the report is old news. */
function checkIntel(): void {
  if (!world || !view.intel || !begun) return;
  for (const m of view.intel.men) {
    const c = world.grid.toCell(m.pos);
    if (!m.seen && ((!m.pos.f && world.visible[world.grid.idx(c.cx, c.cy)] > 0.05) || [...world.contacts.values()].some((k) => Math.hypot(k.pos.x - m.pos.x, k.pos.y - m.pos.y) < 5))) m.seen = true;
  }
}

/** Ground the enemy can see, from what is known: where they are, or where they are guarding. */
let watched: { key: string; mask: Float32Array | null } = { key: '', mask: null };
function inTheirSight(): Float32Array | null {
  if (!world) return null;
  const foes = knownFoes(world);
  if (!foes.length) {
    if (world.zone?.side === world.me) return null;
    // Paid to know where they stand: keep out of their sight and not only the building's.
    const men = reported();
    if (!men.length) return world.danger;
    const k = `intel${men.map((p) => `${p.x | 0},${p.y | 0}`).join()}`;
    if (k !== watched.key) {
      const seen = inView(world.grid, men);
      watched = { key: k, mask: seen ? seen.map((v, i) => Math.max(v, world!.danger[i])) : world.danger };
    }
    return watched.mask;
  }
  const key = foes.map((f) => `${f.id}${f.pos.x | 0},${f.pos.y | 0}`).join();
  if (key !== watched.key) watched = { key, mask: inView(world.grid, foes.slice(0, 6).map((f) => f.pos)) };
  return watched.mask;
}

/** Half as shy of being seen, for a man in a hurry. */
const bolder = new WeakMap<Float32Array, Float32Array>();
function lessShy(mask: Float32Array | null): Float32Array | null {
  if (!mask) return null;
  let half = bolder.get(mask);
  if (!half) bolder.set(mask, (half = mask.map((v) => v * 0.5)));
  return half;
}

/** How much further round he would rather go than climb, when the player has drawn the line. */
const SHY = 1.3;

/** Every route keeps out of sight as far as it can. A man told to rush takes the shorter of two hidden ways. */
function routeTo(from: Vec, places: Vec[], pace: MoveMode, /** Over fences and cars as well. */ can: Climbs | null = null): { path: Vec[]; exact: boolean } | null {
  const avoid = pace === 'rush' ? lessShy(inTheirSight()) : inTheirSight();
  const path: Vec[] = [from];
  let exact = true;
  for (const [i, to] of places.entries()) {
    // Pulled right onto a car: over it, just there.
    const over = can && overHere(world!.grid, to, path[path.length - 1], places[i + 1] ?? to, can);
    const run = over && findPathOrClosest(world!.grid, path[path.length - 1], over.off, avoid, can);
    if (over && run?.exact) { path.push(...run.path.slice(1), over.land); exact = true; continue; }
    const leg = findPathOrClosest(world!.grid, path[path.length - 1], to, avoid, can);
    if (!leg) { exact = false; continue; }
    path.push(...leg.path.slice(1));
    exact = leg.exact;
  }
  return path.length > 1 ? { path, exact } : null;
}

/**
 * Join the plan up into one line from the man's feet to the end of it.
 *
 * Anything that changes a leg marks it `broken`, and this works it out again.
 * There is only ever one route on the map for a man, whatever has happened to him.
 */
function layRoutes(u: Unit): void {
  let from: Vec = feet(u);
  for (const s of u.orders.steps.slice(u.orders.cursor)) {
    if (s.kind !== 'move' || !s.at) continue;
    if (s.broken) {
      const left = s.path ?? [];
      // Bends he has already been round are behind him.
      if (left.length && s.via) s.via = s.via.filter((v) => left.some((p) => p.x === v.x && p.y === v.y));
      s.path = routeTo(from, [...(s.via ?? []), s.at], s.pace ?? 'walk', s.over ? climbs(s.pace ?? 'walk', SHY) : null)?.path.slice(1) ?? [];
      s.broken = false;
    }
    from = s.path?.length ? s.path[s.path.length - 1] : s.at;
  }
}
/** This leg changed, and so did the start of the one after it. */
function breakLeg(u: Unit, index: number): void {
  const steps = u.orders.steps;
  if (steps[index]?.kind === 'move') steps[index].broken = true;
  const next = steps.slice(index + 1).find((s) => s.kind === 'move');
  if (next) next.broken = true;
}

/** Seconds a route takes, and how many of them are in somebody's sight. */
function measure(u: Unit, path: Vec[], pace: MoveMode): { seconds: number; seen: number } {
  const { grid } = world!;
  const speed = MOVEMENT[pace].speed * paceOf(u) * (u.condition === 'wounded' ? 0.6 : 1);
  const mask = inTheirSight();
  let seconds = 0;
  let seen = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (b.over) {
      const t = climbSeconds(u, b.over.by);
      const at = grid.toCell(b);
      seconds += t;
      if (mask && mask[grid.idx(at.cx, at.cy)] > 0.3) seen += t;
      continue;
    }
    const n = Math.max(1, Math.ceil(d));
    for (let k = 0; k < n; k++) {
      const c = grid.toCell({ x: a.x + ((b.x - a.x) * (k + 0.5)) / n, y: a.y + ((b.y - a.y) * (k + 0.5)) / n });
      if (!grid.inBounds(c.cx, c.cy)) continue;
      const cell = grid.idx(c.cx, c.cy);
      const t = ((d / n) * (Number.isFinite(grid.moveCost[cell]) && !a.f ? grid.moveCost[cell] : 1)) / speed;
      seconds += t;
      if (mask && mask[cell] > 0.3) seen += t;
    }
  }
  return { seconds, seen };
}
function routeWords(u: Unit, path: Vec[], pace: MoveMode): string {
  const m = measure(u, path, pace);
  const secs = Math.max(1, Math.round(m.seconds));
  const open = Math.round(m.seen);
  return `${MOVEMENT[pace].label} ${secs}s · ${open ? `SEEN FOR ${Math.min(open, secs)}s` : 'UNSEEN'}`;
}

/** Who a man at this place needs protecting from: enemies you know of, or where they are most likely to be. */
function dangerTo(p: Vec): { pos: Vec; others: Vec[]; known: boolean } | null {
  if (!world) return null;
  const foes = knownFoes(world).sort((a, b) => Math.hypot(a.pos.x - p.x, a.pos.y - p.y) - Math.hypot(b.pos.x - p.x, b.pos.y - p.y));
  if (foes.length) return { pos: foes[0].pos, others: foes.slice(1).map((f) => f.pos), known: true };
  const told = reported().sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  if (told.length && world.zone?.side !== world.me) return { pos: told[0], others: told.slice(1), known: false };
  const pos = world.zone?.side === world.me ? studied?.ways[0]?.staging : world.objective.pos;
  return pos ? { pos, others: [], known: false } : null;
}

/** Holding Shift means exactly here, whatever is next to it. */
let exactly = false;
/**
 * The place a click means. Next to a car it means the side of the car that keeps
 * him alive; in the open it means just there.
 */
function pointAt(p: Vec): Vec {
  const q = onFloor(p);
  const from = !exactly && world ? dangerTo(q) : null;
  return (from && snapToCover(world!.grid, q, from.pos, from.others)) ?? q;
}

/** Send him somewhere, after whatever he has been told since the clock stopped. */
function goTo(u: Unit, p: Vec): void {
  const pace = paceFor(u);
  let route = routeTo(nextFrom(u), [p], pace);
  // No way round at all, but there is one over the fence.
  const can = route?.exact ? null : climbs(pace, 3);
  const over = can && routeTo(nextFrom(u), [p], pace, can);
  const climb = !!over?.exact && over.path.some((q) => q.over);
  if (climb) route = over;
  if (!route) { say(`${u.callsign}: CAN'T GET ANYWHERE NEAR THAT`, 'warn'); return; }
  remember();
  fresh(u);
  u.orders.steps.push({ kind: 'move', path: route.path.slice(1), at: { ...route.path[route.path.length - 1] }, pace, over: climb || undefined });
  view.stop = null;
  if (climb) say(`${u.callsign}: NO WAY ROUND. GOING OVER`, 'warn');
  else if (!route.exact) say(`${u.callsign}: CLOSEST HE CAN GET`, '');
}

// ---------------------------------------------------------------- shooting somebody
let lastShot: { unit: string; foe: string; mode: 'kill' | 'pin'; mark: number } | null = null;
/** Asked for while the clock was running. Given the moment it stops. */
let pending: { unit: string; foe: string; mode: 'kill' | 'pin' } | null = null;

/** Cover he could shoot from, drawn on the map for the player to choose. Nobody moves until he does. */
let offer: { unit: string; foe: { id: string; pos: Vec }; mode: 'kill' | 'pin'; spots: Offer[]; /** Shown without being asked for. */ hint: boolean } | null = null;

const MARK = (u: Unit): string => `${world!.mine.indexOf(u) + 1} ${roleName(u)}`;

const SAY_SHOT: Record<ShotNow, string> = {
  clean: 'CLEAN SHOT FROM THERE',
  waits: 'HE IS IN COVER. SHOOTS WHEN HE COMES UP',
  pins: 'KEEPS HIS HEAD DOWN',
  none: 'NO SHOT FROM THERE',
};

/**
 * Shoot him, or keep his head down, from where the man already is.
 *
 * The click never moves anybody. If there is no shot from there it says so and
 * shows the cover that has one, and sending him is a second, separate choice.
 */
function orderShot(u: Unit, foe: { id: string; pos: Vec }, mode: 'kill' | 'pin'): void {
  if (!world) return;
  if (run && !field?.match) {
    pending = { unit: u.id, foe: foe.id, mode };
    run.stop = true;
    say(`${MARK(u)}: ${mode === 'kill' ? 'SHOOT HIM' : 'PIN HIM'}. STOPPING THE CLOCK`, 'turn');
    buildBar();
    return;
  }
  if (!canPlan()) return;
  if (mode === 'pin' && precise(u)) { say(`${MARK(u)}: A SCOPED RIFLE CANNOT PIN ANYBODY. USE ANOTHER MAN`, 'warn'); return; }
  // The same click again takes it back. The other button changes his mind.
  const again = lastShot && lastShot.unit === u.id && lastShot.foe === foe.id && lastShot.mark === history.length;
  if (again) {
    const same = lastShot!.mode === mode;
    lastShot = null;
    undo();
    if (same) { say(`${MARK(u)}: ORDER TAKEN BACK`, ''); return; }
  }
  const from = nextFrom(u);
  const shot = shotNow(world, u, from, foe, mode);
  clearHover();
  if (shot === 'none') {
    const spots = offers(world, u, from, foe, mode);
    offer = spots.length ? { unit: u.id, foe, mode, spots, hint: false } : null;
    say(spots.length ? `${MARK(u)}: NO SHOT FROM THERE. CLICK A SPOT TO SEND HIM` : `${MARK(u)}: NO SHOT, AND NO SAFE WAY TO ONE. PIN HIM WITH SOMEBODY ELSE OR THROW SMOKE`, 'warn');
    refreshUi();
    return;
  }
  remember();
  fresh(u);
  // One man, one target: the new one takes the place of the last.
  const end = u.orders.steps[u.orders.steps.length - 1];
  if (end?.kind === 'fire') u.orders.steps.pop();
  u.orders.steps.push({ kind: 'fire', targetId: foe.id, at: { ...foe.pos }, mode });
  lastShot = { unit: u.id, foe: foe.id, mode, mark: history.length };
  view.stop = null;
  // From the front he can only wait. If there is a side to shoot from, show it.
  const better = shot === 'waits' && !precise(u) ? offers(world, u, from, foe, mode).filter((o) => o.shot === 'kill') : [];
  offer = better.length ? { unit: u.id, foe, mode, spots: better, hint: false } : null;
  // Before the fight has started, everybody with a target waits for the rest.
  const mates = mode === 'kill' && !fightOn(world) ? living().filter((m) => m !== u && m.orders.steps.some((s) => s.kind === 'fire' && s.targetId)) : [];
  if (mates.length) say(`${[u, ...mates].map((m) => world!.mine.indexOf(m) + 1).sort().join(' AND ')} FIRE TOGETHER`, 'good');
  else say(`${MARK(u)}: ${SAY_SHOT[shot]}${better.length ? '. THE MARKED SPOTS HAVE A CLEAN ONE' : ''}`, 'good');
  refreshUi();
}

/** The player picked one of the marked spots: go there, then shoot. */
function takeOffer(spot: Offer): void {
  const u = world?.unit(offer?.unit ?? '');
  if (!u || !offer || !canPlan()) return;
  const { foe, mode } = offer;
  offer = null;
  if (lastShot && lastShot.unit === u.id && lastShot.mark === history.length) undo();
  remember();
  fresh(u);
  u.orders.steps.push(structuredClone(spot.step), { kind: 'fire', targetId: foe.id, at: { ...foe.pos }, mode });
  lastShot = null;
  view.stop = null;
  say(`${MARK(u)}: GOING THERE, THEN SHOOTING`, 'good');
}

/** A man with an enemy about and nothing to shoot at gets the same spots without asking. */
let hinted = '';
/** The man whose spots were waved away with Escape. Asked again the next time the clock stops. */
let waved = '';
function hintSpots(): void {
  if (offer && (!canPlan() || offer.unit !== view.active || (offer.hint && drawn.has(offer.unit)))) offer = null;
  const u = activeUnit();
  if (!world || !u || offer || !begun || !canPlan() || aiming || placing || waved === u.id || drawn.has(u.id) || !fightOn(world) || (call && call.picked >= 0)) { if (!offer) hinted = ''; return; }
  const foe = mainFoe(world);
  if (!foe || knownFoes(world).some((f) => f.live && shotNow(world!, u, u.pos, f, 'kill') !== 'none')) return;
  const key = `${u.id}${u.pos.x | 0},${u.pos.y | 0}${foe.id}${foe.pos.x | 0},${foe.pos.y | 0}${Math.round(clock)}`;
  if (key === hinted) return;
  hinted = key;
  // The nearest one he can do something about.
  for (const f of [foe, ...knownFoes(world).filter((k) => k.live && k.id !== foe.id).slice(0, 2)]) {
    const spots = offers(world, u, u.pos, f, 'kill', 3);
    if (spots.length) { offer = { unit: u.id, foe: f, mode: 'kill', spots, hint: true }; hinted = ''; return; }
  }
}

/** Put something at a stop, after whatever already happens there. */
function addAct(u: Unit, stop: number, step: Step): void {
  const steps = u.orders.steps;
  let i = stop < 0 ? 0 : stop + 1;
  // One of each kind at a stop. A second replaces the first where it stands.
  for (let k = i; k < steps.length && steps[k].kind !== 'move'; k++) {
    if (steps[k].kind === step.kind && step.kind !== 'smoke') { steps[k] = step; return; }
  }
  while (i < steps.length && steps[i].kind !== 'move') i++;
  steps.splice(i, 0, step);
}

function actsAt(u: Unit, stop: number): Array<{ index: number; step: Step }> {
  return planStops(u, world!.grid).find((s) => s.index === stop)?.acts ?? [];
}

function lastLeg(u: Unit): number {
  return u.orders.steps.map((s) => s.kind).lastIndexOf('move');
}

function removeStep(u: Unit, index: number): void {
  if (u.orders.steps[index]?.kind === 'move') breakLeg(u, index);
  u.orders.steps.splice(index, 1);
  layRoutes(u);
}

/** Something that still needs a click on the map: an area, or a mate. */
let aiming: {
  unit: string; stop: number; kind: 'watch' | 'fire' | 'smoke' | 'support'; at: Vec | null;
  /** The version of the order that goes with the path he was just given: shoot on the way, or take turns along it. */
  along: boolean;
  /** There is a path to share, so the other choice is both men going at once. */
  pair?: boolean;
} | null = null;

const AIM_WORDS = {
  watch: ['Press on the ground to ambush and drag to size it. He shoots whoever walks into it', ''],
  fire: ['Press on the area he shoots into from there, and drag to size it', 'Press on the area he shoots into <b>all the way along his path</b>. F again: only once he gets there'],
  smoke: ['Click inside the ring, which is as far as he can throw', ''],
  frag: ['Click where it lands. <b>Red is what it can hit, your own men too.</b> Into a building it needs a window, a door or the stairs. X changes floor', ''],
  flash: ['Click where it lands. Everybody in the white area is stunned, your own men too. Into a building it needs a window, a door or the stairs. X changes floor', ''],
  support: ['Press a number, or click the man he should stay with', 'Press a number, or click who he <b>takes turns with</b> along this path: one shoots, one moves. G again: both go at once'],
  together: ['Press a number, or click who <b>goes there with him</b>. Both move at once, each to his own cover', ''],
} as const;

function posOfStop(u: Unit, stop: number): Vec {
  return planStops(u, world!.grid).find((s) => s.index === stop)?.pos ?? u.pos;
}

function setSupport(u: Unit, stop: number, mate: Unit): void {
  const his = mate.orders.steps.some((s) => s.kind === 'support' && s.mateId === u.id);
  if (his) { say(`${mate.callsign} IS ALREADY SUPPORTING ${u.callsign}. ONE OF THEM HAS TO LEAD`, 'warn'); return; }
  remember();
  addAct(u, stop, { kind: 'support', mateId: mate.id });
  say(`${MARK(u)} STAYS WITH ${MARK(mate)}. MOVE ${world!.mine.indexOf(mate) + 1} AND HE FOLLOWS`, 'good');
}

/** His fire team: the first three, or the second three. */
const fireTeam = (u: Unit): Unit[] => {
  const t = Math.floor(world!.mine.indexOf(u) / 3);
  return living().filter((m) => Math.floor(world!.mine.indexOf(m) / 3) === t);
};
/** Who is staying with him now, with nothing else to do. */
const behind = (u: Unit): Unit[] => fireTeam(u).filter((m) => m !== u && m.orders.steps[m.orders.cursor]?.kind === 'support' && m.orders.steps[m.orders.cursor].mateId === u.id);

/** The whole fire team on one man: move him and they come along. Again, and they are let go. */
function formUp(u: Unit): void {
  if (!canPlan()) return;
  const rest = fireTeam(u).filter((m) => m !== u);
  if (!rest.length) { say(`${MARK(u)} HAS NOBODY LEFT IN HIS TEAM`, 'warn'); return; }
  const with_ = behind(u);
  remember();
  if (with_.length === rest.length) {
    for (const m of rest) clearSteps(m);
    say('EVERY MAN ON HIS OWN AGAIN', 'turn');
  } else {
    // He was following somebody himself. Not any more.
    u.orders.steps = u.orders.steps.filter((s) => s.kind !== 'support');
    u.orders.cursor = Math.min(u.orders.cursor, u.orders.steps.length);
    for (const m of rest) { clearSteps(m); addAct(m, -1, { kind: 'support', mateId: u.id }); }
    say(`${rest.map((m) => world!.mine.indexOf(m) + 1).join(' AND ')} STAY${rest.length > 1 ? '' : 'S'} WITH ${MARK(u)}. MOVE HIM AND THE TEAM GOES`, 'good');
  }
  focusOn(u);
  refreshUi();
}

/** Two men, one new place. */
function setTogether(u: Unit, stop: number, mate: Unit): void {
  if (!world) return;
  const steps = together(world, nextFrom(mate), u, posOfStop(u, stop), legAt(u, stop)?.pace ?? paceFor(u));
  if (!steps) { say(`${MARK(mate)}: NO WAY THERE`, 'warn'); return; }
  remember();
  // He cannot follow the man who is following him.
  u.orders.steps = u.orders.steps.filter((s) => s.kind !== 'support' || s.mateId !== mate.id);
  drawn.add(u.id);
  fresh(mate);
  mate.orders.steps = mate.orders.steps.filter((s) => s.kind !== 'support');
  mate.orders.steps.push(...steps);
  view.stop = null;
  say(`${MARK(u)} AND ${MARK(mate)}: MOVING THERE TOGETHER`, 'good');
}

/** What G means for this man right now. */
const pairKind = (u: Unit, stop: number): 'turns' | 'together' | 'support' =>
  aiming?.kind === 'support' ? (aiming.along ? 'turns' : aiming.pair ? 'together' : 'support') : canTakeTurns(u, stop) ? 'turns' : 'support';
/** The player has said which other man. */
function setPair(mate: Unit): void {
  const u = world?.unit(aiming?.unit ?? '');
  if (!aiming || !u || u === mate) return;
  const { stop } = aiming;
  const kind = pairKind(u, stop);
  aiming = null;
  if (kind === 'turns') setTurns(u, stop, mate);
  else if (kind === 'together') setTogether(u, stop, mate);
  else setSupport(u, stop, mate);
  refreshUi();
}

// ---------------------------------------------------------------- the order bar
/** Two men, one path: one shoots while the other moves, then they swap. */
function setTurns(u: Unit, stop: number, mate: Unit): void {
  if (!world) return;
  const dest = posOfStop(u, stop);
  const plan = leapfrog(world, { u, from: routeStart(u, stop) }, { u: mate, from: nextFrom(mate) }, dest);
  if (!plan) { say(`${MARK(u)}: NO WAY THERE FOR TWO`, 'warn'); return; }
  remember();
  u.orders.steps.splice(stop, 1, ...plan.get(u.id)!);
  fresh(mate);
  mate.orders.steps.push(...plan.get(mate.id)!);
  drawn.add(u.id);
  view.stop = null;
  say(`${MARK(u)} AND ${MARK(mate)}: TAKING TURNS`, 'good');
}

/** Nothing in particular chosen on the plan: orders go on the end of it. */
function closeMenu(): void { view.stop = null; }

const PACES: Array<[MoveMode, string, string]> = [['crawl', 'Q', 'CRAWL'], ['sneak', 'W', 'SNEAK'], ['walk', 'E', 'WALK'], ['rush', 'R', 'RUSH']];
const HELP: Record<string, string> = {
  crawl: 'Nearly invisible and silent. Very slow, and cannot shoot over cars.',
  sneak: 'Quiet and low, by the hidden way. Lets them get close before he shoots.',
  walk: 'Steady, by the hidden way. Stops to fight if he meets somebody.',
  rush: 'Fast, by the shortest safe way. Loud, and cannot shoot straight.',
  wait: 'Everyone who is waiting moves off together on your next GO.',
  watch: 'Sights on one place, from the nearest corner. Shoots the first man who walks into it.',
  fire: 'Shoots into an area while the others move, and takes anybody who shows himself. Starts the fight.',
  walkfire: 'Walks his path and shoots into an area the whole way. A machine gun is far the best at it.',
  turns: 'Two men share his path. One shoots while the other moves, then they swap.',
  smoke: 'Blocks sight both ways for about half a minute.',
  frag: 'Kills or wounds whoever it can reach. They may run out of cover when it lands.',
  flash: 'Everybody in the room can do nothing for five seconds. Send a man in behind it.',
  support: 'Stays with a mate wherever you send him. One shoots while the other moves.',
  together: 'Both men go to this place at once, each to his own cover. Then they stay a pair.',
  push: 'Does not stop to shoot at anybody on the way. For getting across, not for fighting.',
  quiet: 'Will not shoot at anybody, however close, until you take it off.',
};

/** The place on his plan that the next key press is about. */
function stopFor(u: Unit): number {
  if (view.stop?.unit === u.id) return view.stop.index;
  return begun && !drawn.has(u.id) ? -1 : lastLeg(u);
}

/** The leg that ends at this stop, if he is free to do something along it. */
const legAt = (u: Unit, stop: number): Step | null => (stop >= 0 && u.orders.steps[stop]?.kind === 'move' && u.orders.steps[stop].turn === undefined ? u.orders.steps[stop] : null);
const canWalkFire = (u: Unit, stop: number): boolean => !precise(u) && !!legAt(u, stop);
const canTakeTurns = (u: Unit, stop: number): boolean => living().length > 1 && !!legAt(u, stop) && !legAt(u, stop)!.into && stop === lastLeg(u);

type Act = 'wait' | 'watch' | 'fire' | 'smoke' | 'support' | 'quiet';
function doAct(kind: Act): void {
  const u = activeUnit();
  if (!u || !world || !canPlan() || placing) return;
  const chosen = view.stop?.unit === u.id;
  const stop = stopFor(u);
  // With a path just drawn, F and G are first about the path. Again is about the end of it.
  const along = (kind === 'fire' && canWalkFire(u, stop)) || (kind === 'support' && canTakeTurns(u, stop));
  if (aiming?.kind === kind) {
    if (aiming.along) { aiming.along = false; if (view.hover && kind !== 'support') updateArea(view.hover); refreshUi(); return; }
    aiming = null; view.area = null; refreshUi(); return;
  }
  if (kind === 'smoke' && !u.smoke) { say(`${u.callsign}: NO ${NADES[u.nade].label} LEFT`, 'warn'); return; }
  if (kind === 'quiet') { remember(); u.orders.quiet = !u.orders.quiet; refreshUi(); return; }
  if (kind === 'wait') {
    const had = chosen || drawn.has(u.id) || !begun ? actsAt(u, stop).find((a) => a.step.kind === 'hold' && a.step.go && !a.step.at) : undefined;
    remember();
    if (had) removeStep(u, had.index);
    else { if (!chosen) fresh(u); addAct(u, stop, { kind: 'hold', go: true }); }
    refreshUi();
    return;
  }
  clearHover();
  offer = null;
  aiming = { unit: u.id, stop, kind, at: null, along, pair: kind === 'support' && along };
  view.area = null;
  if (view.hover && kind !== 'support') updateArea(view.hover);
  refreshUi();
}

/** The walk he is on, or the one just drawn. */
const legOf = (u: Unit): Step | null => legAt(u, stopFor(u)) ?? (currentStep(u)?.kind === 'move' ? currentStep(u) : null);
/**
 * He stops for an enemy in the open. This is for the time you would rather he did
 * not: he carries on whatever he sees. It works while the clock is running too.
 */
function keepGoing(): void {
  if (!world) return;
  if (canPlan()) {
    const u = activeUnit();
    const leg = u && legOf(u);
    if (!u || !leg) return;
    remember();
    leg.push = !leg.push;
    say(leg.push ? `${MARK(u)}: WON'T STOP FOR ANYBODY` : `${MARK(u)}: STOPS FOR A CLEAN SHOT`, '');
    refreshUi();
    return;
  }
  // Two players have to agree on every order, so there it waits for the clock.
  if (!run || (field?.match && !field.match.practice)) return;
  const onWay = (u: Unit) => (currentStep(u)?.react ? u.orders.steps.slice(u.orders.cursor).find((s) => s.kind === 'move' && !s.react) : undefined);
  const held = run.endUnits.filter((u) => u.faction === world!.me && u.condition !== 'dead' && (currentStep(u)?.pause?.now || onWay(u)));
  const him = held.find((u) => u.id === view.active) ?? held[0];
  if (!him) return;
  const leg = onWay(him) ?? currentStep(him)!;
  while (currentStep(him) && currentStep(him) !== leg) nextStep(him);
  leg.push = true;
  say(`${him.callsign}: MOVING ON`, 'turn');
}

function pickPace(pace: MoveMode): void {
  const u = activeUnit();
  if (!u || !canPlan()) return;
  const stop = stopFor(u);
  const leg = stop >= 0 ? u.orders.steps[stop] : null;
  lastPace.set(u.id, pace);
  if (leg?.kind === 'move' && leg.pace !== pace) {
    remember();
    leg.pace = pace;
    // Nobody shoots into anything at a run or on his belly.
    if (pace === 'rush' || pace === 'crawl') delete leg.into;
    // A different pace is a different way there.
    breakLeg(u, stop);
    layRoutes(u);
  }
  clearHover();
  refreshUi();
}

/** Take away the chosen stop, or the last thing he was told. */
function dropOrder(): void {
  const u = activeUnit();
  if (!u || !canPlan() || !u.orders.steps.length) return;
  remember();
  if (view.stop?.unit === u.id && view.stop.index >= 0) {
    for (const a of [...actsAt(u, view.stop.index)].reverse()) u.orders.steps.splice(a.index, 1);
    removeStep(u, view.stop.index);
  } else removeStep(u, u.orders.steps.length - 1);
  view.stop = null;
  drawn.add(u.id);
  refreshUi();
}

function stepWords(u: Unit, s: Step, eta: number): string {
  switch (s.kind) {
    case 'move': return `${s.into ? 'WALK + FIRE' : s.turn !== undefined ? `TURN ${s.turn + 1} ·` : MOVEMENT[s.pace ?? 'walk'].label} ${eta}s`;
    case 'fire': return !s.targetId ? 'COVER FIRE' : s.mode === 'pin' ? 'PIN HIM' : 'SHOOT HIM';
    case 'smoke': return NADES[u.nade].label;
    case 'support': return `STAY WITH ${world!.mine.findIndex((m) => m.id === s.mateId) + 1}`;
    case 'hold': return s.ambush ? 'AMBUSH' : s.at ? 'WATCH' : s.go ? 'WAIT FOR GO' : `PAUSE ${Math.round(s.seconds ?? 0)}s`;
  }
  return u.callsign;
}

/** One man's plan as a line of steps, and everything he can be told to do next. */
function buildOrders(): void {
  const u = activeUnit();
  const show = !!u && canPlan() && !placing;
  els.orders.hidden = !show;
  if (!show || !u || !world) return;
  const i = world.mine.indexOf(u);
  const at = stopFor(u);
  const leg = at >= 0 ? u.orders.steps[at] : null;
  const pace = leg?.pace ?? paceFor(u);
  const has = (test: (s: Step) => boolean) => actsAt(u, at).some((a) => test(a.step));
  els.orders.style.setProperty('--c', MEN[i % MEN.length]);
  els.orders.innerHTML = '<div class="steps"><b class="who"></b><ol></ol></div><div class="acts"></div>';
  els.orders.querySelector('.who')!.textContent = `${i + 1} ${roleName(u)}`;
  const list = els.orders.querySelector('ol')!;
  const stops = planStops(u, world.grid);
  let was = 0;
  const old = begun && !drawn.has(u.id) && u.orders.steps.length > 0;
  u.orders.steps.forEach((s, n) => {
    const stop = stops.find((q) => q.index === n);
    const eta = stop ? Math.max(1, Math.round(stop.eta - (stop.eta >= was ? was : 0))) : 0;
    if (stop) was = stop.eta;
    const li = document.createElement('li');
    li.className = [s.react ? 'react' : '', view.stop?.unit === u.id && view.stop.index === n ? 'on' : ''].join(' ');
    const b = document.createElement('button');
    b.textContent = stepWords(u, s, eta);
    b.onclick = () => { view.stop = s.kind === 'move' && view.stop?.index !== n ? { unit: u.id, index: n } : null; b.blur(); refreshUi(); };
    const x = document.createElement('button');
    x.textContent = '×';
    x.setAttribute('aria-label', `Remove ${b.textContent}`);
    x.onclick = () => { remember(); removeStep(u, n); view.stop = null; refreshUi(); };
    li.append(b, x);
    list.append(li);
  });
  if (!u.orders.steps.length) list.innerHTML = begun ? '' : '<li class="none">Click the ground to move him, an enemy to shoot him</li>';
  else if (old) list.insertAdjacentHTML('beforeend', '<li class="none">A new order replaces this</li>');

  const acts = els.orders.querySelector('.acts')!;
  const add = (key: string, label: string, help: string, on: boolean, press: () => void, off = false) => {
    const b = document.createElement('button');
    b.innerHTML = `<i>${key}</i>${label}`;
    b.className = on ? 'on' : '';
    b.disabled = off;
    b.setAttribute('aria-pressed', String(on));
    b.onmouseenter = () => { els.prompt.className = 'prompt'; els.prompt.innerHTML = `<b>${label}</b> ${HELP[help]}`; els.prompt.hidden = false; };
    b.onmouseleave = () => buildPrompt();
    b.onclick = () => { b.blur(); press(); };
    acts.append(b);
  };
  for (const [p, key, label] of PACES) add(key, label, p, pace === p, () => pickPace(p));
  acts.append(document.createElement('span'));
  const walkFire = aiming?.kind === 'fire' ? aiming.along : canWalkFire(u, at);
  const pair = pairKind(u, at);
  add('F', walkFire ? 'WALK + FIRE' : 'COVER FIRE', walkFire ? 'walkfire' : 'fire', aiming?.kind === 'fire' || !!leg?.into || has((s) => s.kind === 'fire' && !s.targetId), () => doAct('fire'));
  add('T', `${NADES[u.nade].label} ×${u.smoke}`, u.nade, aiming?.kind === 'smoke' || has((s) => s.kind === 'smoke'), () => doAct('smoke'), !u.smoke);
  add('V', 'AMBUSH', 'watch', aiming?.kind === 'watch' || has((s) => !!s.ambush), () => doAct('watch'));
  if (living().length > 1) add('G', { turns: 'TAKE TURNS', together: 'GO TOGETHER', support: 'STAY WITH' }[pair], pair, aiming?.kind === 'support' || has((s) => s.kind === 'support'), () => doAct('support'));
  add('H', 'WAIT', 'wait', has((s) => s.kind === 'hold' && !!s.go && !s.at), () => doAct('wait'));
  if (begun && legOf(u) && fightOn(world)) add('J', 'KEEP MOVING', 'push', !!legOf(u)!.push, keepGoing);
  add('B', 'HOLD FIRE', 'quiet', u.orders.quiet, () => doAct('quiet'));
}

// ---------------------------------------------------------------- the call
/**
 * The question a surprise asks, answered where the player is already looking.
 *
 * It opens by itself, right above GO, with the answers on A, S and D. Resting on
 * one draws it on the map; choosing it puts it in the plan and leaves the others
 * there to change to. GO is always the last answer: carry on.
 */
interface Call {
  title: string;
  text: string;
  tone: 'warn' | 'bad' | 'good' | '';
  foe: { id: string; pos: Vec } | null;
  options: Option[];
  /** Which answer is in the plan now, and how long the undo list was before it. */
  picked: number;
  mark: number;
  /** Where the news happened, for the label on the map. */
  at: Vec | null;
}
let call: Call | null = null;

function endCall(): void {
  call = null;
  view.preview = null;
  view.focus = null;
}

function openCall(title: string, text: string, tone: Call['tone'], foe: Call['foe'] = null, at: Vec | null = null): void {
  if (!world) return;
  view.preview = null;
  call = { title, text, tone, foe, options: optionsFor(world, foe), picked: -1, mark: 0, at };
}

/** Put an answer in the plan. Choosing it again takes it back out. */
function answer(i: number): void {
  if (!world || !call || !canPlan() || !call.options[i]) return;
  const again = call.picked === i;
  takeBack();
  closeMenu();
  view.preview = null;
  if (!again) {
    call.mark = history.length;
    remember();
    applyOption(world, call.options[i]);
    for (const u of living()) layRoutes(u);
    call.picked = i;
  }
  refreshUi();
}

function takeBack(): void {
  if (!call || call.picked < 0) return;
  const was = history[call.mark];
  history.length = Math.min(history.length, call.mark);
  if (was) restore(JSON.parse(was) as Plan);
  call.picked = -1;
}

/** Ask about a different enemy: the one clicked, or the next one along. */
function askAbout(foe: { id: string; pos: Vec } | null): void {
  if (!world || !canPlan()) return;
  const foes = knownFoes(world);
  const next = foe ?? foes[(foes.findIndex((f) => f.id === call?.foe?.id) + 1) % foes.length];
  if (!next || (call?.foe?.id === next.id && call.options.length)) return;
  takeBack();
  closeMenu();
  openCall('WHAT ABOUT THIS ONE?', '', 'warn', next);
  lookAt(next.pos);
  refreshUi();
}

const planLeft = (): boolean => living().some((u) => u.orders.steps.some((s) => !s.react));

function buildCall(): void {
  const open = call && !run && canPlan() && !aiming ? call : null;
  view.focus = open ? { foe: open.foe?.pos ?? null, at: open.at, text: open.title, tone: open.tone } : null;
  els.answers.innerHTML = '';
  if (!open && view.study && canPlan() && !placing && !aiming) { buildWays(); return; }
  els.answers.hidden = !open?.options.length;
  if (!open || !world) return;
  open.options.forEach((o, i) => {
    const b = document.createElement('button');
    b.className = open.picked === i ? 'on' : '';
    b.setAttribute('aria-pressed', String(open.picked === i));
    b.innerHTML = `<i>${'ASD'[i] ?? ''}</i><b>${o.label}</b>`;
    // Rest on it: the map shows it, and the line above says who does what.
    b.onmouseenter = b.onfocus = () => { if (open.picked !== i) view.preview = o.plan; tellCall(o); };
    b.onmouseleave = b.onblur = () => { view.preview = null; tellCall(); };
    b.onclick = () => { b.blur(); answer(i); };
    els.answers.append(b);
  });
}

/** Before the first GO the answers are the ways across the map. */
function buildWays(): void {
  const list = studied?.ways ?? [];
  els.answers.hidden = !list.length;
  list.forEach((w, i) => {
    const b = document.createElement('button');
    b.className = 'way';
    b.innerHTML = `<i>${w.name}</i><span><b>${w.why}</b><em>${w.exposed ? `${w.exposed}s in the open` : 'hidden all the way'}</em></span>`;
    b.onmouseenter = b.onfocus = () => { if (view.study) view.study.on = i; };
    b.onmouseleave = b.onblur = () => { if (view.study) view.study.on = null; };
    b.onclick = () => { b.blur(); takeWay(i); };
    els.answers.append(b);
  });
}

/** The line above the answers: the news, or what the answer under the mouse does. */
function tellCall(o: Option | null = call?.options[call.picked] ?? null): void {
  if (!call) return;
  els.prompt.className = `prompt call ${o ? 'good' : call.tone}`;
  els.prompt.innerHTML = '<b></b><span></span>';
  els.prompt.querySelector('b')!.textContent = o?.label ?? call.title;
  els.prompt.querySelector('span')!.textContent = o?.blurb ?? (call.text || 'Make a team call, or give each man his own orders');
  if (world && !o && knownFoes(world).length > 1) {
    const b = document.createElement('button');
    b.innerHTML = 'OTHER ENEMY <i>TAB</i>';
    b.onclick = () => { b.blur(); askAbout(null); };
    els.prompt.append(b);
  }
  els.prompt.hidden = false;
}

/** The run has stopped. Say why, and ask for whatever it needs. */
function pause(why: TurnResult['halt'] | 'ready' | 'asked' | 'theirs', text = '', about?: string): void {
  if (!world) return;
  run = null;
  keepTape();
  view.frame = null;
  drawn.clear();
  waved = '';
  lastShot = null;
  for (const u of living()) layRoutes(u);
  if (world.phase === 'won' || world.phase === 'lost') { finish(); return; }
  if (field?.match && !field.match.practice) deadline = performance.now() + PLAN_TIME * 1000;
  const foe = knownFoes(world).find((f) => f.id === about) ?? mainFoe(world);
  const inPlace = living().some(waiting);
  const at = about ? world.contacts.get(about)?.pos ?? world.unit(about)?.pos ?? null : null;
  if (why === 'contact') {
    openCall(text, fightOn(world) ? '' : 'He has not noticed you. The first shot is yours, unless a man walks right into him.', 'warn', foe, at);
  } else if (why === 'seen') openCall(text, 'They know where you are.', 'bad', foe);
  else if (why === 'casualty') openCall(text, '', 'bad', foe, at);
  else if (why === 'stalled') openCall(text, 'He has stopped and is waiting for you.', 'bad', foe, at);
  else if (why === 'enemydown') openCall(text, foe ? 'More of them are still out there.' : planLeft() ? 'Your plan still stands.' : 'Draw what comes next.', 'good', foe);
  else if (why === 'asked') { if (foe) openCall('PAUSED', 'Change anything you like, or make a call.', '', foe); }
  else if (why === 'theirs') openCall('THE CLOCK STOPPED', `Something happened to ${field?.match?.them ?? 'them'}. You do not know what.`, 'warn', foe);
  else if (inPlace) openCall(living().length > 1 ? 'EVERYONE IS IN POSITION' : 'IN POSITION', living().length > 1 ? 'GO sends them off together.' : 'GO sends him off.', 'good', foe);
  else openCall(foe ? 'WAITING FOR YOU' : 'PLAN FINISHED', foe ? 'Everybody has done what you asked.' : 'Press 1, 2 or 3 and click where he goes next.', '', foe);
  const lead = activeUnit() ?? living()[0];
  if (lead) focusOn(lead);
  refreshUi();
  const asked = pending;
  pending = null;
  if (asked) {
    const u = world.unit(asked.unit);
    const him = knownFoes(world).find((f) => f.id === asked.foe);
    if (u && him && living().includes(u)) { focusOn(u); orderShot(u, him, asked.mode); return; }
  }
  if ((why === 'contact' || why === 'seen') && !cameraMoved) closeUp();
  else if (at) lookAt(at);
}

/** Trouble: bring the men and whoever they can see close enough to judge every car between them. */
function closeUp(): void {
  if (!world) return;
  const points = [...living().map((u) => u.pos), ...knownFoes(world).filter((f) => f.live).map((f) => f.pos)];
  if (points.length < 2) return;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const { wide, tall } = clearArea();
  const scale = Math.min(11, wide / (x1 - x0 + 22), tall / (y1 - y0 + 22));
  // Only ever closer. A team spread over the whole map stays as it is.
  if (scale < view.camera.scale * 1.1) return;
  glideTo(centred({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, scale), 0.9);
}

/** What decided it, in one sentence the player can use next time. */
function lesson(w: World, won: boolean): string {
  const ours = fell.filter((f) => f.mine);
  const them = fell.filter((f) => !f.mine);
  const n = (list: typeof fell, how: string) => list.filter((f) => f.how === how).length;
  const most = (list: typeof fell) => ['unaware', 'pinned', 'inside', 'open', 'cover', 'blast'].sort((a, b) => n(list, b) - n(list, a))[0];
  if (won) {
    if (w.need && w.hold[w.me] >= w.need) return w.mode === 'secure' ? 'You were on the objective first and nobody could move you off it.' : 'You got inside and stayed there. That is what takes a building.';
    if (!them.length) return 'Nobody had to be put down. You were simply there first.';
    const how = most(them);
    const k = `${n(them, how)} of the ${them.length} enemies you put down`;
    return how === 'unaware' ? `${k} never knew you were there. The quiet approach won this.`
      : how === 'pinned' ? `${k} were pinned when they fell. Fire first, then movement, won this.`
      : how === 'inside' ? `${k} fell inside the building. Getting through the door won this.`
      : how === 'open' ? `${k} had nothing between them and you. Your angles won this.`
      : how === 'blast' ? `${k} went down to a grenade. Clearing the room before you walked in won this.`
      : `${k} were behind cover. That was hard won: a flank would have been quicker.`;
  }
  if (living().length && w.limit && w.time >= w.limit) return 'The clock beat you, not the enemy. Start the assault sooner.';
  if (living().length) return w.mode === 'secure' ? 'They held the objective alone for longer than you did.' : 'They got inside and stayed there. Somebody has to be in the room with them.';
  const how = most(ours);
  const k = `${n(ours, how)} of your ${ours.length} men`;
  return how === 'pinned' ? `${k} were pinned when they fell. Break away or throw smoke before the second gun finds you.`
    : how === 'open' ? `${k} were hit with no cover from that side. Check which way each man is exposed.`
    : how === 'inside' ? `${k} were lost inside the building. Send a grenade in first, then two men, not one.`
    : how === 'blast' ? `${k} were lost to a grenade. Keep everybody out of the red circle.`
    : `${k} were hit behind cover. Staying in one place let them find the range.`;
}

/** Won or lost: let the last moment land, then write it up. */
function finish(): void {
  if (!world || !field) return;
  const w = world;
  const won = w.phase === 'won';
  endTape(won ? 'WON' : 'LOST');
  const { mission, mode, match, photo, yard } = field;
  const lost = w.mine.length - living().length;
  const slip = won && !match && !yard ? settle(bankKey(mission.key, mode), { fee: field.fee, time: clock, par, men: w.mine.length, lost }) : null;
  // They only stay on edge for the one attempt.
  if (match) match.roundOver(w.winner);
  else if (!yard) standDown(bankKey(mission.key, mode));
  say(won ? 'OBJECTIVE SECURED' : living().length ? 'OBJECTIVE LOST' : 'ALL OPERATORS DOWN', won ? 'good' : 'hot');
  refreshUi();
  const small = Math.min(renderer.viewWidth, renderer.viewHeight);
  if (won) glideTo({ ...w.objective.pos, scale: Math.max(view.camera.scale, small / 70) }, 1.3);
  const down = (u: Unit) => u.condition === 'dead' || u.condition === 'downed';
  const paths: Track[] = w.units.map((u) => ({
    points: tracks.get(u.id) ?? [], mine: u.faction === w.me, fell: down(u),
    colour: u.faction === w.me ? MEN[w.mine.indexOf(u) % MEN.length] : '#ff5a6a',
  }));
  // The falls matter most. Everything else fills whatever room is left.
  const key = story.filter((m) => m.tone);
  const rest = story.filter((m) => !m.tone).slice(0, Math.max(0, 9 - key.length));
  const told = [...key.slice(0, 9), ...rest].sort((a, b) => a.t - b.t);

  const buttons = match ? matchButtons(match) : [
    { label: won ? 'BEAT IT' : 'TRY AGAIN', about: 'Same plan, ready to change', main: true, run: () => { if (yard) void freshen('yards', () => true, () => { if (world === w && inGame) startMission(firstPlan); }); else startMission(firstPlan); } },
    { label: 'START CLEAN', about: 'Empty map', run: () => startMission(null) },
    ...(yard ? [{ label: 'BATTLEGROUNDS', about: 'Pick another', run: () => showYards() }] : [
      { label: 'CHANGE TEAM', about: 'Classes and weapons', run: () => showTeam(mission, mode) },
      { label: 'GLOBE', about: 'All missions', run: () => showHome(mission.key) },
    ]),
  ];
  setTimeout(() => {
    // They may have gone home or started again in the meantime.
    if (world !== w || !inGame) return;
    debrief.show({
      won, slip, par, time: clock, photo, tracks: paths, span: w.ao.spanMetres, goal: w.objective.pos,
      title: match ? (w.winner === 'none' ? 'ROUND DRAWN' : won ? 'ROUND WON' : 'ROUND LOST') : undefined,
      code: operation(`${mission.key}:${mode}`),
      place: [mission.name, mission.where].filter(Boolean).join(', '),
      lesson: lesson(w, won), story: told,
      note: match ? matchNote(match) : bill ? `Grenades after each man's first cost you ${dollars(bill)}, already paid.` : undefined,
      men: w.mine.map((u, i) => ({
        callsign: u.callsign, role: `${roleName(u)} · ${u.weapon.name}`, kills: u.record.kills, colour: MEN[i % MEN.length],
        state: down(u) ? 'down' : u.condition === 'wounded' ? 'wounded' : 'ok',
      })),
      down: w.theirs.filter(down).length, of: w.theirs.length, buttons,
    });
  }, won ? 1400 : 1000);
}
const debrief = createDebrief($('debrief'));

function matchNote(m: Match): string {
  const score = `${m.name} ${m.score[m.seat]}, ${m.them} ${m.score[other(m.seat)]}.`;
  if (!m.over) return `${score} Next: ${m.round === 1 ? (m.seat === 'blue' ? 'you defend.' : 'you attack.') : 'one neutral objective decides it.'}`;
  const s = m.settle();
  const what = s.result === 'won' ? 'You win the match.' : s.result === 'lost' ? 'You lose the match.' : 'The match is drawn.';
  return `${score} ${what}${m.practice ? ' Practice does not change your rating.' : ` Rating ${s.elo} (${s.by >= 0 ? '+' : ''}${s.by}), ${dollars(s.money)} earned.`}`;
}
function matchButtons(m: Match): Array<{ label: string; about: string; main?: boolean; run(): void }> {
  if (m.over) return [
    { label: 'PLAY AGAIN', about: 'Back to the lobby', main: true, run: () => showDuel() },
    { label: 'GLOBE', about: 'All missions', run: () => { duel.leave(); showHome(); } },
  ];
  return [
    { label: 'NEXT ROUND', about: 'Starts when both are ready', main: true, run: () => { setLoading(`WAITING FOR ${m.them}`); m.next(); } },
    { label: 'LEAVE', about: 'Ends the match', run: () => { duel.leave(); showHome(); } },
  ];
}

// ---------------------------------------------------------------- panels
function buildPrompt(): void {
  buildCall();
  let text = '';
  if (aiming && world) text = `<b>${world.mine.findIndex((m) => m.id === aiming!.unit) + 1}</b> ${AIM_WORDS[aiming.pair && !aiming.along ? 'together' : aiming.kind === 'smoke' ? world.unit(aiming.unit)?.nade ?? 'smoke' : aiming.kind][aiming.along ? 1 : 0]}`;
  else if (offer && !offer.hint && canPlan()) text = `<b>WHERE FROM?</b> Click a marked spot and he goes there, then shoots. The number is how much of their fire it stops`;
  else if (call && canPlan()) { tellCall(); return; }
  else if (sent && field?.match) text = `<b>ORDERS SENT</b> Waiting for ${field.match.them}`;
  else if (canPlan() && placing) text = `<b>PLACE YOUR MEN</b> Drag each one anywhere in the ring${world!.grid.maxFloors > 1 ? '. X changes floor' : ''}, then press Space`;
  else if (canPlan() && view.study && !begun) {
    const u = activeUnit();
    text = studied?.theirs ? `<b>THEIR WAYS IN</b> Red ground is where your building can hit them. Pick what ${u ? `${world!.mine.indexOf(u) + 1} ${roleName(u)}` : 'he'} watches, or press Space`
      : `<b>STUDY THE GROUND</b> Red is where they can hit you. Pick a way for ${u ? `${world!.mine.indexOf(u) + 1} ${roleName(u)}` : 'him'}, or click the ground`;
  }
  else if (canPlan()) {
    const ready = living().filter((u) => u.orders.steps.length).length;
    text = !ready ? '<b>MAKE THE PLAN</b> Press 1, 2 or 3 to pick a man, then click where he goes'
      : ready < living().length ? `<b>${living().length - ready} WITHOUT ORDERS</b> Press his number and click where he goes, or press Space to go`
      : '<b>PLAN READY</b> Drag a line to bend it, drag a stop to move it. Space to go';
  }
  els.prompt.className = 'prompt';
  els.prompt.innerHTML = text;
  els.prompt.hidden = !text;
}

function buildRoster(): void {
  if (!world) return;
  els.roster.innerHTML = '';
  world.mine.forEach((u, i) => {
    // Two fire teams, each with a button that moves it as one.
    if (world!.mine.length > 3 && i % 3 === 0) {
      const head = document.createElement('div');
      head.className = 'fireteam';
      const men = world!.mine.slice(i, i + 3);
      const up = men.filter((m) => m.condition !== 'dead' && m.condition !== 'downed');
      const lead = up.find((m) => m.id === view.active) ?? up.find((m) => behind(m).length) ?? up[0];
      const on = !!lead && up.length > 1 && behind(lead).length === up.length - 1;
      head.innerHTML = `<b>FIRE TEAM ${i ? 'B' : 'A'}</b>${up.length > 1 && canPlan() ? `<button aria-pressed="${on}">${on ? `WITH ${world!.mine.indexOf(lead!) + 1}` : 'MOVE AS ONE'}</button>` : ''}`;
      head.querySelector('button')?.addEventListener('click', () => formUp(lead!));
      els.roster.appendChild(head);
    }
    const div = document.createElement('div');
    div.className = `op ${u.condition}${view.active === u.id ? ' active' : ''}`;
    div.style.setProperty('--c', MEN[i % MEN.length]);
    const out = u.condition === 'dead' || u.condition === 'downed';
    const step = currentStep(u);
    const state = out ? 'DOWN'
      : u.suppression > 0.85 ? 'PINNED'
      : u.reloadTimer > 0 ? (isMoving(u) ? 'EMPTY' : 'RELOADING')
      : !step ? (begun ? 'HOLDING' : 'NO ORDERS')
      : waiting(u) && step.kind === 'hold' ? (step.ambush ? 'IN AMBUSH' : step.at ? 'WATCHING' : 'WAITING')
      : !run ? 'READY'
      : step.kind === 'move' ? 'MOVING' : step.kind === 'fire' ? 'FIRING' : step.kind === 'support' ? 'SUPPORTING' : 'BUSY';
    const place = out ? null : placeIn(world!.grid, u.pos);
    const where = place ? [place.floor === 'INSIDE' ? '' : u.pos.f ? `${u.pos.f + 1}F` : 'GF', place.spot === 'NOT AT A WINDOW' ? 'INSIDE' : place.spot].filter(Boolean).join(' ') : '';
    // The thing a commander most needs to know about a man who is not shooting.
    const read = begun && !out ? manRead(world!, u, fightOn(world!)) : null;
    const noShot = read?.note === 'NO SHOT FROM HERE';
    // And how safe he is from the worst placed of them.
    const worst = begun && !out && !isMoving(u) ? knownFoes(world!).map((f) => protection(world!.grid, u.pos, f.pos)).sort((a, b) => a.pct - b.pct)[0] : undefined;
    const cover = read?.cover === 'HIDDEN' ? '<span class="hard">HIDDEN</span>' : !worst ? '' : worst.by === 'hidden' ? '<span class="hard">OUT OF SIGHT</span>' : worst.by === 'none' ? '<span class="exposed">NO COVER</span>' : `<span class="${worst.pct >= 60 ? 'hard' : 'exposed'}">${worst.pct}% COVER</span>`;
    div.innerHTML = `
      <div class="op-row"><span class="op-name"><span class="op-cs">${i + 1}</span> ${roleName(u)}</span><span class="op-state${noShot ? ' bad' : ''}">${noShot ? 'NO SHOT' : state}</span></div>
      <div class="op-sub">${[where, cover, read?.note && !noShot && read.note !== 'RELOADING' && read.note !== 'PINNED' && read.note !== 'HOLDING FIRE' ? read.note : '', u.condition === 'wounded' ? 'WOUNDED' : '', begun ? '' : u.weapon.name.toUpperCase(), u.orders.quiet ? 'HOLDING FIRE' : ''].filter(Boolean).join(' · ')}</div>`;
    if (!out) div.addEventListener('click', () => { closeMenu(); focusOn(u); });
    els.roster.appendChild(div);
  });
}

function buildContacts(): void {
  if (!world) return;
  const cs = [...world.contacts.values()];
  const n = (test: (c: (typeof cs)[number]) => boolean) => cs.filter(test).length;
  const up = (c: (typeof cs)[number]) => c.condition !== 'dead' && !c.gone;
  const parts = [
    [n((c) => up(c) && c.live), 'IN SIGHT', 'live'], [n((c) => up(c) && !c.live), 'LAST SEEN', 'stale'],
    [world.hints.size, 'HEARD', 'hint'], [n((c) => c.condition === 'dead'), 'DOWN', ''],
  ] as const;
  els.contacts.innerHTML = parts.filter(([k]) => k).map(([k, word, cls]) => `<span class="${cls}"><b>${k}</b> ${word}</span>`).join('') || '<span>NOBODY SEEN YET</span>';
}

function buildGround(): void {
  if (!world || !view.hover) {
    els.ground.innerHTML = '<span style="color:#4e7175">HOVER THE GROUND TO ANALYSE IT</span>';
    return;
  }
  const p = onFloor(view.hover);
  const kind = world.grid.kindAt(p);
  const cell = world.grid.toCell(p);
  const conceal = world.grid.inBounds(cell.cx, cell.cy)
    ? world.grid.concealment[world.grid.idx(cell.cx, cell.cy)]
    : 0;

  const threats = [...world.contacts.values()].filter((c) => c.condition !== 'dead');
  let coverLine = 'NO KNOWN THREAT AXIS';
  let viewLine = '';

  if (threats.length) {
    let nearest = threats[0];
    let best = Infinity;
    for (const c of threats) {
      const d = Math.hypot(c.pos.x - p.x, c.pos.y - p.y);
      if (d < best) { best = d; nearest = c; }
    }
    const against = nearest.live ? 'CONTACT' : 'LAST SEEN';
    if (trace(world.grid, p, nearest.pos).blocked) {
      coverLine = `VS ${against}: <span class="hard">DEFILADE</span>`;
      viewLine = `OUT OF HIS SIGHT · ${Math.round(best)} M`;
    } else {
      const u = activeUnit();
      const cover = world.grid.coverAgainst(p, nearest.pos, u ? MOVEMENT[u.orders.move].stance : 'crouch');
      const cls = cover >= 0.75 ? 'hard' : cover < 0.15 ? 'exposed' : '';
      coverLine = `VS ${against}: <span class="${cls}">${describeCover(cover)}</span>`;
      viewLine = `HE CAN SEE THIS GROUND · ${Math.round(best)} M`;
    }
  }

  const names: Record<string, string> = {
    building: 'BUILDING', shed: 'OUTBUILDING', wall: 'HIGH WALL', lowwall: 'LOW WALL',
    fence: 'FENCE LINE', hedge: 'HEDGEROW', woods: 'WOODLINE', tree: 'TREE',
    scrub: 'SCRUB', water: 'WATER', road: 'METALLED ROAD', track: 'TRACK',
    field: 'WORKED FIELD', industrial: 'HARDSTANDING', hardstand: 'HARDSTANDING',
    vehicle: 'CAR', debris: 'COVER', log: 'FALLEN TREE', rock: 'ROCK', boulder: 'BIG ROCK', open: 'OPEN GROUND',
    floor: 'INSIDE', shell: 'BUILDING WALL', window: 'WINDOW', door: 'DOORWAY', stairs: 'STAIRS',
  };

  // What this ground lets a man DO, which is the thing the player actually needs
  // and could never previously find out.
  const h = world.grid.heightAt(p);
  const use =
    h === 1 ? '<span class="hard">COVER — KNEEL BEHIND IT AND SHOOT OVER</span>'
    : h === 2 ? '<span class="hard">STRUCTURE — FIGHT FROM ITS CORNER</span>'
    : '';
  const smoke = describeSmoke(world.grid.smokeAt(p.x, p.y));

  const lie = world.grid.ground ? [`${Math.round(world.grid.groundAt(p))} M UP`, slopeWords(world.grid.steepness(cell.cx, cell.cy))].filter(Boolean).join(' · ') : '';
  if (world.grid.ground && viewLine && threats.length) {
    const foe = threats.reduce((a, b) => (Math.hypot(a.pos.x - p.x, a.pos.y - p.y) < Math.hypot(b.pos.x - p.x, b.pos.y - p.y) ? a : b));
    const up = Math.round(world.grid.groundAt(p) - world.grid.groundAt(foe.pos));
    if (Math.abs(up) >= 2) viewLine += up > 0 ? ` · ${up} M ABOVE HIM` : ` · ${-up} M BELOW HIM`;
  }
  els.ground.innerHTML = `
    <b>${names[kind] ?? kind.toUpperCase()}${p.f ? ` · ${FLOOR_NAME[p.f]}` : ''}</b>
    ${world.grid.isPerch(p) ? '<span class="hard">PERCH — SEES OVER WALLS, AND CARS HIDE LESS FROM HERE</span><br>' : ''}
    ${lie ? `${lie}<br>` : ''}${describeConcealment(conceal)}<br>
    ${use ? `${use}<br>` : ''}
    ${smoke ? `<span class="smoke">${smoke}</span><br>` : ''}
    ${coverLine}<br>
    ${viewLine}
  `;
}

function clockText(): string {
  return minutes(world?.limit ? Math.max(0, world.limit - clock) : clock);
}

function refreshUi(): void {
  if (!world) return;
  buildRoster();
  buildContacts();
  buildGround();
  buildFloors();
  buildLooks();
  hintSpots();
  view.spots = offer?.spots ?? [];
  countShots();
  buildOrders();
  buildPrompt();
  buildBar();
}

/** Who can shoot whom right now, for the numbers beside each enemy. */
function countShots(): void {
  const u = activeUnit();
  const on = !!world && canPlan() && !placing;
  view.eye = on && u ? nextFrom(u) : null;
  view.shots = !on ? [] : knownFoes(world!).filter((f) => f.live).map((f) => ({
    foe: f.id, pos: f.pos,
    men: living().map((m) => ({
      unit: m.id, n: world!.mine.indexOf(m) + 1, shot: shotNow(world!, m, nextFrom(m), f, 'kill'),
      ordered: m.orders.steps.some((s) => s.kind === 'fire' && s.targetId === f.id) && !(begun && !drawn.has(m.id) && !m.orders.steps.length),
    })).filter((m) => m.shot === 'clean' || m.shot === 'waits' || m.ordered),
  }));
}

/** A man's number beside an enemy, under the mouse. */
function chipAt(sx: number, sy: number): { unit: Unit; foe: { id: string; pos: Vec } } | null {
  if (!world || !canPlan()) return null;
  const c = renderer.chips.find((q) => Math.abs(q.x - sx) <= 10 && Math.abs(q.y - sy) <= 10);
  const unit = c && world.unit(c.unit);
  const foe = c && knownFoes(world).find((f) => f.id === c.foe);
  return unit && foe ? { unit, foe } : null;
}

function buildBar(): void {
  if (!world) return;
  const over = world.phase === 'won' || world.phase === 'lost';
  els.clock.textContent = clockText();
  els.clock.parentElement!.firstChild!.textContent = world.limit ? 'LEFT ' : 'TIME ';
  const plan = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  els.phase.textContent = over ? (world.phase === 'won' ? 'SECURED' : 'LOST') : world.need && world.mode === 'secure' && begun ? `YOU ${Math.floor(world.hold[world.me])} · THEM ${Math.floor(world.hold[other(world.me)])} OF ${world.need}`
    : world.need && world.hold[world.attacker] > 0 ? `${world.attacker === world.me ? 'YOU ARE' : 'THEY ARE'} IN: ${Math.ceil(world.need - world.hold[world.attacker])}`
    : sent ? 'WAITING' : run ? (run.stop ? 'STOPPING' : 'RUNNING') : deadline ? `PLAN ${minutes(plan)}` : placing ? 'PLACING' : begun ? 'PAUSED' : 'PLANNING';
  els.phase.className = `phase ${run ? 'exec' : world.phase}`;
  const word = run ? (field?.match ? 'RUNNING' : 'PAUSE') : sent ? 'WAITING' : placing ? 'IN POSITION' : call?.options.length && call.picked < 0 && !drawn.size && canPlan() ? (planLeft() ? 'KEEP TO THE PLAN' : 'HOLD HERE') : 'GO';
  els.execute.innerHTML = `${word} &nbsp;<span class="key">SPACE</span>`;
  els.execute.classList.toggle('running', !!run);
  els.execute.disabled = over || sent || (!!run && !!field?.match);
  els.undo.disabled = !history.length || !!run;
  els.undo.parentElement!.hidden = els.undo.disabled && !living().some((u) => u.orders.steps.length) && begun || !!run;
  els.brief.hidden = begun || !field || !!field.match || !!field.yard || !!run;
  els.clear.disabled = !!run || !living().some((u) => u.orders.steps.length);
}

// ---------------------------------------------------------------- running it
/** Start the plan, or stop it. The only button that moves time. */
function go(): void {
  if (!world || flight || sent || world.phase !== 'planning') return;
  const match = field?.match;
  // Nobody can stop the clock on the other player.
  if (run) { if (!match) { run.stop = true; buildBar(); } return; }
  if (placing) {
    placing = false;
    view.zone = null;
    history = [];
    refreshUi();
    return;
  }
  closeMenu();
  endCall();
  aiming = null;
  offer = null;
  drag = null;
  Object.assign(view, { draft: null, area: null, spots: [], aim: null });
  clearHover();
  if (!begun) {
    begun = true;
    firstPlan = structuredClone(snapshot());
  }
  history = [];
  showStudy(false);
  if (!match || match.practice) { start(); return; }
  turn++;
  sent = true;
  const men: TurnOrders['men'] = {};
  for (const u of world.mine) men[u.id] = { orders: u.orders, pos: u.pos, heading: u.heading };
  match.commit(turn, structuredClone({ men, print: turn === 1 ? '' : printOf(world) }));
  refreshUi();
  exchange();
}

/** Both sets of orders are in: put them on the same board and run it. */
function exchange(): void {
  const match = field?.match;
  if (!world || !match || !sent || run) return;
  const theirs = match.theirs(turn);
  if (!theirs) return;
  if (theirs.print && theirs.print !== printOf(world)) {
    // The two windows disagree. ALPHA's version counts, and BRAVO takes it over.
    if (match.seat === 'blue') match.sendState(turn, pack(world));
    else {
      const text = match.state(turn);
      if (!text) return;
      const own = new Map(world.mine.map((u) => [u.id, { orders: u.orders, heading: u.heading }]));
      unpack(world, text);
      for (const u of world.mine) Object.assign(u, own.get(u.id));
    }
  }
  for (const u of world.theirs) {
    const o = theirs.men[u.id];
    if (!o || u.condition === 'dead') continue;
    u.orders = structuredClone(o.orders);
    u.heading = o.heading;
    if (turn === 1) { u.pos = { ...o.pos }; tracks.set(u.id, [{ ...u.pos }]); }
  }
  sent = false;
  start();
}

/** Everybody on both sides with orders of his own. */
const planners = (): Unit[] => world!.units.filter((u) => !u.ai && u.condition !== 'dead' && u.condition !== 'downed');
const working = (): boolean => world!.nades.length > 0 || (field?.match ? planners() : living()).some((u) => busy(world!.units, u));

function start(): void {
  if (!world) return;
  const w = world;
  // Waiting men go together, and only once everybody is where he should be.
  for (const f of field?.match ? (['blue', 'red'] as const) : [w.me]) {
    if (w.commanders.some((c) => c.cfg.side === f)) continue;
    const men = w.active(f);
    if (!men.some((u) => busy(w.units, u))) for (const u of men) release(u);
  }
  for (const u of w.units) u.noShotReported = false;
  tapeOrders(w, clock);
  run = {
    watches: [newWatch(w, w.me), ...(field?.match && !field.match.practice ? [newWatch(w, other(w.me))] : [])],
    result: null!, elapsed: 0, index: 0, emitted: 0, endUnits: [], endContacts: [],
    before: null, t: 0, idle: 0, least: working() ? 0.5 : anyFight() ? 4 : 6, stop: false,
  };
  deadline = 0;
  slice();
  refreshUi();
}

/** In a match both windows have to agree when to stop, so both sides count. */
const anyFight = (): boolean => fightOn(world!) || (!!field?.match && fightOn(world!, other(world!.me)));

const HOW: Record<string, [string, string]> = {
  unaware: ['never saw it coming', 'never saw it coming'],
  inside: ['inside the building', 'inside the building'],
  pinned: ['pinned first', 'while pinned'],
  open: ['out in the open', 'out in the open'],
  cover: ['behind his cover', 'behind cover'],
  blast: ['with a grenade', 'to a grenade'],
};

/** Grenades each man has thrown, and what they have cost. */
let thrown = new Map<string, number>();
let bill = 0;

/** Keep what matters from this half second for the report. */
function noteDown(w: World, result: TurnResult): void {
  tapeSlice(w, result, clock);
  if (!alarmUp && w.mode === 'attack' && !field?.match && (w.redAlarm > 0.3 || w.theirs.some((u) => u.ai?.mode === 'alert'))) {
    alarmUp = true;
    // Never says whether anybody is really coming, unless that was paid for.
    const news = view.intel?.bases.some((b) => !b.late) ? 'THE ALARM IS UP. THE OTHERS ARE COMING FOR YOU' : view.intel?.alone ? 'THE ALARM IS UP. NOBODY ELSE IS NEAR' : 'THE ALARM IS UP. MORE MEN MAY COME FOR YOU';
    say(news, 'warn');
    shout(news);
  }
  const add = (t: number, text: string, tone: Moment['tone'] = '') => story.push({ t: clock + t, text, tone });
  for (const e of result.events) {
    if (e.kind === 'kill' && e.ear === w.me) {
      const mine = e.faction === w.me;
      const how = e.how ?? 'open';
      fell.push({ mine, how });
      const by = w.unit(e.actor ?? '')?.callsign ?? '';
      add(e.t, mine ? `${w.unit(e.target ?? '')?.callsign} fell, ${HOW[how][1]}` : `${by} put one down, ${HOW[how][0]}`, mine ? 'bad' : 'good');
    } else if (e.kind === 'smoke' && e.ear === w.me) {
      // The first one each man throws is issue. The rest come out of the money.
      const nth = (thrown.get(e.actor ?? '') ?? 0) + 1;
      thrown.set(e.actor ?? '', nth);
      if (nth > 1 && !field?.match && !field?.yard) bill += spend(EACH[e.nade ?? 'smoke']);
      add(e.t, `${w.unit(e.actor ?? '')?.callsign} threw ${e.nade === 'frag' ? 'a frag' : e.nade === 'flash' ? 'a flash' : 'smoke'}`);
    }
    else if (e.kind === 'spot' && e.ear === w.me && !story.some((m) => m.text.endsWith('first enemy'))) add(e.t, `${w.unit(e.actor ?? '')?.callsign} saw the first enemy`);
    else if (e.text === 'YOU HAVE BEEN SEEN' && !story.some((m) => m.text === 'They saw you')) add(e.t, 'They saw you');
  }
  for (const u of w.units) {
    const line = tracks.get(u.id);
    const end = line?.[line.length - 1];
    if (line && (!end || Math.hypot(end.x - u.pos.x, end.y - u.pos.y) > 0.4)) line.push({ x: u.pos.x, y: u.pos.y });
  }
  const now = w.holder;
  if (now !== held && now && (w.mode === 'secure' || now === w.attacker)) {
    const text = now === w.me ? 'You were alone on the objective' : 'They were alone on the objective';
    if (!story.some((m) => m.text === text)) add(result.duration, text);
  }
  if (w.winner && w.need && w.hold[w.attacker] + w.hold[other(w.attacker)] > 0) {
    if (w.winner !== 'none' && w.hold[w.winner] >= w.need) add(result.duration, w.winner === w.me ? 'You held it long enough' : 'They held it long enough', w.winner === w.me ? 'good' : 'bad');
  }
  held = now;
}

/** Work out the next half second, then play it. */
function slice(): void {
  if (!world || !run) return;
  const spare = run.result ? Math.max(0, run.elapsed - run.result.duration) : 0;
  run.before = run.result ? run.result.frames[run.result.frames.length - 1] : null;
  run.result = simulateTurn(world, true, SLICE, run.watches);
  noteDown(world, run.result);
  run.elapsed = spare;
  run.index = 0;
  run.emitted = 0;
  run.endUnits = structuredClone(world.units);
  run.endContacts = structuredClone([...world.contacts.entries()]);
  applyFrame(run.before ?? run.result.frames[0]);
}

function endSlice(): void {
  if (!world || !run) return;
  world.units = run.endUnits;
  world.contacts = new Map(run.endContacts);
  for (const u of field?.match ? planners() : world.mine) if (!world.commanders.some((c) => c.cfg.side === u.faction)) consumeCompleted(u);
  world.updateVisibility();
  checkIntel();
  const { result } = run;
  clock += result.duration;
  run.t += result.duration;
  const going = working();
  run.idle = going ? 0 : run.idle + result.duration;
  const [mine, theirs] = result.halts;

  if (world.phase !== 'planning') pause('none');
  else if (mine) pause(mine.halt, mine.text, mine.about);
  else if (theirs) pause('theirs');
  else if (run.stop) pause('asked');
  else if (field?.match && !field.match.practice && run.t >= 14) pause('ready');
  else if (run.t >= run.least && run.idle >= (anyFight() ? 3 : world.zone?.side === world.me && !field?.match ? 25 : world.zone || world.mode === 'secure' ? 6 : 0.5)) pause('ready');
  else slice();
}

/** Part way between two recorded moments, so men glide instead of stepping. */
function between(a: Frame | null, b: Frame, k: number): Frame {
  if (!a) return b;
  const mix = (p: Vec, q: Vec): Vec =>
    (p.f ?? 0) === (q.f ?? 0) ? { ...q, x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k } : q;
  return {
    ...b,
    units: b.units.map((u) => {
      const was = a.units.find((v) => v.id === u.id);
      if (!was) return u;
      let turn = u.heading - was.heading;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      return { ...u, pos: mix(was.pos, u.pos), heading: was.heading + turn * k };
    }),
    contacts: b.contacts.map((c) => {
      const was = a.contacts.find((v) => v.unitId === c.unitId);
      return was ? { ...c, pos: mix(was.pos, c.pos) } : c;
    }),
  };
}

function applyFrame(frame: Frame): void {
  if (!world) return;
  for (const fu of frame.units) {
    const u = world.unit(fu.id);
    if (!u) continue;
    u.pos = { ...fu.pos };
    u.lean = fu.lean ? { ...fu.lean } : null;
    u.heading = fu.heading;
    u.stance = fu.stance;
    u.condition = fu.condition;
    u.suppression = fu.suppression;
    u.weaponUp = fu.weaponUp;
    u.ammo = fu.ammo;
  }
  world.contacts.clear();
  for (const c of frame.contacts) world.contacts.set(c.unitId, { ...c, pos: { ...c.pos } });
  world.hints.clear();
  for (const h of frame.hints) world.hints.set(h.id, { ...h, pos: { ...h.pos } });
  world.grid.smoke = frame.smoke.map((s) => ({ ...s, pos: { ...s.pos } }));
  world.updateVisibility();
}

// ---------------------------------------------------------------- input
/** What the mouse went down on, until it comes up again. */
let drag: {
  kind: 'place' | 'man' | 'stop' | 'line' | 'foe' | 'ground' | 'pan' | 'area';
  sx: number; sy: number;
  cx: number; cy: number;
  moved: boolean;
  unit?: Unit;
  stop?: number;
  foe?: { id: string; pos: Vec };
  /** Right button: on an enemy it means pin him. */
  right: boolean;
  /** Which bend in the line is being pulled. */
  bend: number;
  last: Vec | null;
} | null = null;

const near = (p: Vec, sx: number, sy: number): number => {
  const q = renderer.project(p, view.camera);
  return Math.hypot(q.x - sx, q.y - sy);
};

function manAt(sx: number, sy: number, reach = 17): Unit | null {
  let best: Unit | null = null;
  for (const u of living()) {
    const d = near(u.pos, sx, sy);
    if (d < reach) { reach = d; best = u; }
  }
  return best;
}

function foeAt(sx: number, sy: number, reach = 13): { id: string; pos: Vec } | null {
  if (!world) return null;
  let best: { id: string; pos: Vec } | null = null;
  for (const f of knownFoes(world)) {
    const d = near(f.pos, sx, sy);
    if (d < reach) { reach = d; best = f; }
  }
  return best;
}

/** A stop on somebody's plan. The man being planned is looked at first. */
function stopAt(sx: number, sy: number): { unit: Unit; stop: number } | null {
  if (!world) return null;
  for (const unit of byChoice()) {
    const stops = planStops(unit, world.grid);
    for (let k = stops.length - 1; k > 0; k--) {
      if (near(stops[k].pos, sx, sy) < 12) return { unit, stop: stops[k].index };
    }
  }
  return null;
}
const byChoice = (): Unit[] => living().sort((a, b) => Number(b.id === view.active) - Number(a.id === view.active));

/** A place along the chosen man's route, to pull it another way. */
function lineAt(sx: number, sy: number): { unit: Unit; stop: number; bend: number } | null {
  const u = activeUnit();
  if (!u || !world) return null;
  let from: Vec = u.pos;
  for (const [n, s] of u.orders.steps.entries()) {
    if (s.kind !== 'move' || !s.path?.length) continue;
    let passed = 0;
    let a = from;
    for (const b of s.path) {
      const p = renderer.project(a, view.camera);
      const q = renderer.project(b, view.camera);
      const l = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
      const k = l ? Math.max(0, Math.min(1, ((sx - p.x) * (q.x - p.x) + (sy - p.y) * (q.y - p.y)) / l)) : 0;
      if (Math.hypot(p.x + (q.x - p.x) * k - sx, p.y + (q.y - p.y) * k - sy) < 7) return { unit: u, stop: n, bend: passed };
      if (s.via?.some((v) => v.x === b.x && v.y === b.y)) passed++;
      a = b;
    }
    from = s.path[s.path.length - 1];
  }
  return null;
}

let lastPick = 0;

/** Forget whatever the mouse was resting on. */
let resting = '';
function clearHover(): void {
  resting = '';
  view.tip = null;
  view.draft = null;
  view.aim = null;
  if (view.preview && !els.answers.querySelector(':hover')) view.preview = null;
}

/** What a click here would do, drawn before it is made. */
function showHover(p: Vec, sx: number, sy: number): void {
  const chip = chipAt(sx, sy);
  const u = chip?.unit ?? activeUnit();
  if (!u || !world || !canPlan() || placing || aiming || drag) { if (resting) clearHover(); return; }
  const foe = chip?.foe ?? foeAt(sx, sy);
  const man = manAt(sx, sy);
  const stop = stopAt(sx, sy);
  const spot = foe || man ? null : offerAt(sx, sy);
  const key = foe ? `foe ${foe.id} ${u.id} ${history.length}` : spot ? `spot ${spot.pos.x},${spot.pos.y}` : man || stop || lineAt(sx, sy) ? 'grab' : `${u.id} ${(p.x * 1.5) | 0},${(p.y * 1.5) | 0},${view.floor},${history.length},${paceFor(u)},${exactly}`;
  if (key === resting) return;
  clearHover();
  resting = key;
  if (foe) {
    const from = nextFrom(u);
    const who = `${world.mine.indexOf(u) + 1}`;
    const shot = shotNow(world, u, from, foe, 'kill');
    view.tip = { at: foe.pos, good: shot !== 'none', lines: [
      shot === 'none' ? `${who} HAS NO SHOT. CLICK TO SEE WHERE HE WOULD` : `CLICK: ${who} ${shot === 'clean' ? 'HAS A CLEAN SHOT' : 'SHOOTS WHEN HE COMES UP'}`,
      ...(precise(u) ? [] : [shotNow(world, u, from, foe, 'pin') === 'none' ? `${who} CANNOT PIN HIM FROM THERE` : `RIGHT CLICK: ${who} PINS HIM`]),
    ] };
    if (shot !== 'none') view.preview = new Map([[u.id, [...(begun && !drawn.has(u.id) ? [] : u.orders.steps), { kind: 'fire', targetId: foe.id, at: { ...foe.pos }, mode: 'kill' }]]]);
    return;
  }
  if (key === 'grab') return;
  if (spot && offer) {
    const from = nextFrom(u);
    const pace = spot.step.pace ?? 'rush';
    view.draft = { unit: u.id, path: [from, ...spot.step.path!], pace, onto: null, hint: true, text: routeWords(u, [from, ...spot.step.path!], pace) };
    view.aim = aimFrom(spot.pos, offer.foe.pos);
    return;
  }
  const from = nextFrom(u);
  const pace = paceFor(u);
  const route = routeTo(from, [pointAt(p)], pace);
  if (!route) return;
  view.draft = { unit: u.id, path: route.path, pace, onto: null, hint: true, text: routeWords(u, route.path, pace) };
  const end = route.path[route.path.length - 1];
  view.aim = aimAt(end);
}

/** One of the marked spots under the mouse. */
function offerAt(sx: number, sy: number): Offer | null {
  if (!offer) return null;
  return offer.spots.map((o) => ({ o, d: near(o.pos, sx, sy) })).filter((q) => q.d < 16).sort((a, b) => a.d - b.d)[0]?.o ?? null;
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('mousedown', (e) => {
  if (!world || flight) return;
  glide = null;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const start = { sx, sy, cx: view.camera.x, cy: view.camera.y, moved: false, last: null, bend: 0, right: e.button === 2 || (e.button === 0 && e.ctrlKey) };
  const chip = aiming ? null : chipAt(sx, sy);
  if (e.button !== 0 || e.altKey || start.right) { drag = { kind: 'pan', ...start, unit: chip?.unit, foe: chip?.foe ?? foeAt(sx, sy) ?? undefined }; return; }
  clearHover();

  const at = renderer.unproject(sx, sy, view.camera);
  const man = manAt(sx, sy);
  const foe = foeAt(sx, sy);
  if (!canPlan()) {
    // Reaching for an enemy while it runs means the player wants to step in.
    const u = activeUnit();
    if (run && foe && u) { orderShot(u, foe, 'kill'); return; }
    if (run && man) { focusOn(man); return; }
    drag = { kind: 'pan', ...start };
    return;
  }
  if (placing) { drag = man ? { kind: 'place', ...start, unit: man } : { kind: 'pan', ...start }; if (man) focusOn(man); return; }
  if (aiming) {
    if (aiming.kind === 'support') {
      if (man) setPair(man);
      return;
    }
    aiming.at = onFloor(at);
    drag = { kind: 'area', ...start };
    updateArea(at);
    return;
  }
  const stop = stopAt(sx, sy);
  const line = lineAt(sx, sy);
  // An enemy comes first: when he is under the mouse, he is what it is about.
  if (chip) drag = { kind: 'foe', ...start, unit: chip.unit, foe: chip.foe };
  else if (foe) drag = { kind: 'foe', ...start, foe };
  else if (man) drag = { kind: 'man', ...start, unit: man };
  else if (stop) drag = { kind: 'stop', ...start, unit: stop.unit, stop: stop.stop };
  else if (line) drag = { kind: 'line', ...start, unit: line.unit, stop: line.stop, bend: line.bend };
  else drag = { kind: 'ground', ...start };
});

function updateArea(p: Vec): void {
  const u = aiming && world?.unit(aiming.unit);
  if (!aiming || !u || !world) { view.area = null; return; }
  let at = aiming.at ?? onFloor(p);
  let hand = posOfStop(u, aiming.stop);
  if (aiming.kind === 'fire' && aiming.along) {
    // Measured from wherever on his path he can see the most of it.
    const path = [routeStart(u, aiming.stop), ...(legAt(u, aiming.stop)?.path ?? [])];
    let most = 0;
    for (const q of path) { const n = aimPoints(world.grid, q, at, AREA).length; if (n > most) { most = n; hand = q; } }
  }
  if (aiming.kind === 'smoke') {
    // He can throw it so far and no further. The mark stops at the edge.
    const d = Math.hypot(at.x - hand.x, at.y - hand.y);
    const far = throwReach(world.grid, hand, at);
    if (d > far) at = { ...at, x: hand.x + ((at.x - hand.x) / d) * far, y: hand.y + ((at.y - hand.y) / d) * far };
  }
  const pulled = aiming.at ? Math.hypot(p.x - at.x, p.y - at.y) : 0;
  if (aiming.kind === 'smoke' && u.nade !== 'smoke') { aimNade(u, hand, at); return; }
  const radius = aiming.kind === 'smoke' ? 9 : pulled > 3 ? Math.min(20, pulled) : AREA;
  view.area = { at, radius, from: hand, kind: aiming.kind as 'watch' | 'fire' | 'smoke', reach: aiming.kind === 'smoke' ? throwReach(world.grid, hand, at) : undefined };
}

/** A frag or a flash: whether it can get there, and who is standing too close to it. */
function aimNade(u: Unit, hand: Vec, at: Vec): void {
  const grid = world!.grid;
  const down = throwTo(grid, hand, at);
  // Not from here. The game finds where from, sooner than have the player try spots.
  const go = down ? null : spotToThrow(u, hand, at);
  if (go) hand = go;
  const spot = down ?? at;
  const rolled = Math.hypot(spot.x - at.x, spot.y - at.y) - Math.max(0, Math.hypot(at.x - hand.x, at.y - hand.y) - throwReach(grid, hand, at));
  const radius = blastRadius(grid, u.nade, spot);
  const near = !down && !go ? [] : living().filter((m) => {
    const p = m === u ? hand : planEnd(m);
    return Math.hypot(p.x - spot.x, p.y - spot.y) < radius && reaches(grid, spot, p);
  });
  view.area = {
    at: spot, radius, from: hand, kind: u.nade as 'frag' | 'flash', reach: throwReach(grid, hand, at),
    go: go ?? undefined,
    warn: !down && !go ? "CAN'T GET IT IN THERE FROM HERE" : near.length ? `TOO CLOSE TO ${near.map((m) => world!.mine.indexOf(m) + 1).join(' AND ')}` : go ? 'HE THROWS IT FROM HERE' : down && rolled > 1.2 ? 'IT ROLLS DOWNHILL TO HERE' : undefined, no: !down && !go,
  };
}

let lastThrow = { key: '', spot: null as Vec | null };
function spotToThrow(u: Unit, hand: Vec, at: Vec): Vec | null {
  const c = world!.grid.toCell(at);
  const key = `${u.id}${hand.x.toFixed(1)},${hand.y.toFixed(1)},${hand.f ?? 0}>${c.cx},${c.cy},${at.f ?? 0}`;
  if (key !== lastThrow.key) lastThrow = { key, spot: throwSpot(world!.grid, hand, at, u.nade, knownFoes(world!).filter((f) => f.live).map((f) => f.pos)) };
  return lastThrow.spot;
}

/** Take hold of a route: a new one from his feet, a stop to move, or a bend to pull. */
function startRoute(): void {
  if (!drag?.unit || !world) return;
  const u = drag.unit;
  view.active = u.id;
  view.selected = new Set([u.id]);
  view.stop = null;
  remember();
  if (drag.kind === 'man') {
    clearSteps(u);
    u.orders.steps.push({ kind: 'move', path: [], at: { ...feet(u) }, pace: paceFor(u) });
    drag.stop = 0;
  } else if (drag.kind === 'line') {
    const leg = u.orders.steps[drag.stop!];
    leg.via = [...(leg.via ?? [])];
    leg.via.splice(drag.bend, 0, { ...u.pos });
  }
  // Drawn by hand, so it may go over things. A click always goes round.
  u.orders.steps[drag.stop!].over = true;
  drawn.add(u.id);
  view.spots = [];
}

/** The line follows the mouse: one route, worked out again as it moves. */
function pullRoute(p: Vec, sx: number, sy: number): void {
  if (!drag?.unit || !world) return;
  const u = drag.unit;
  const leg = u.orders.steps[drag.stop!];
  if (!leg || leg.kind !== 'move') return;
  const mate = drag.kind === 'man' ? manAt(sx, sy) : null;
  const foe = drag.kind === 'man' ? foeAt(sx, sy) : null;
  const onto = mate && mate !== u ? mate.pos : foe?.pos ?? null;
  const goal = drag.kind === 'line' ? onFloor(p) : pointAt(p);
  if (!drag.last || Math.hypot(goal.x - drag.last.x, goal.y - drag.last.y) > 0.4) {
    drag.last = goal;
    if (drag.kind === 'line') leg.via![drag.bend] = { ...goal };
    else { leg.at = { ...goal }; if (drag.kind === 'man') leg.via = undefined; }
    // Laid from nothing, so no bend is mistaken for one he has already passed.
    leg.path = [];
    breakLeg(u, drag.stop!);
    layRoutes(u);
  }
  const end = leg.path?.[leg.path.length - 1];
  view.draft = end ? { unit: '', path: [end], pace: leg.pace ?? 'walk', onto, text: onto || !end ? '' : tooSlow(goal, leg.pace ?? 'walk') ?? routeWords(u, [routeStart(u, drag.stop!), ...leg.path!], leg.pace ?? 'walk') } : null;
  view.aim = !onto && drag.kind !== 'line' && end ? aimAt(end) : null;
}
/** Pulled onto something he cannot get over at this pace: say which pace would. */
function tooSlow(p: Vec, pace: MoveMode): string | null {
  const c = world!.grid.toCell(p);
  const on = drag?.kind === 'line' ? climbable(world!.grid, c.cx, c.cy) : null;
  return on && climbs(pace, 1)?.[on] === undefined ? CLIMB[on].needs : null;
}
/** Where a leg begins. */
function routeStart(u: Unit, index: number): Vec {
  let from: Vec = feet(u);
  for (const s of u.orders.steps.slice(0, index)) if (s.kind === 'move' && s.path?.length) from = s.path[s.path.length - 1];
  return from;
}

/** What this place would mean: how safe he is there, and whether he has a shot. */
function aimAt(p: Vec): ViewState['aim'] {
  const d = dangerTo(p);
  return d ? aimFrom(p, d.pos, d.known) : null;
}

function aimFrom(from: Vec, to: Vec, known = true): ViewState['aim'] {
  const grid = world!.grid;
  const c = grid.toCell(from);
  if (!grid.passable(c.cx, c.cy, from.f)) return null;
  const got = protection(grid, from, to);
  const shot = shotWith(grid, from, to);
  const safe = got.by === 'hidden' ? 'OUT OF SIGHT' : got.by === 'none' ? 'NO COVER' : got.clean ? `${got.pct}% COVER` : got.by === 'green' ? 'BEHIND LEAVES' : 'A CAR IS IN THE WAY';
  const line = !known ? '' : got.by === 'hidden' ? '' : !got.clean ? 'NO SHOT' : shot === 'kill' ? 'CLEAN SHOT' : 'HE IS IN COVER TOO';
  return {
    from, to, shot: got.clean ? shot : shot === 'none' ? 'none' : 'pin', known,
    tone: got.by === 'none' ? 'bad' : got.by === 'hidden' || (got.clean && got.pct >= 60) ? 'good' : 'warn',
    text: [from.f ? FLOOR_NAME[from.f] : '', safe, line, grid.skyline(from, to) ? 'ON THE SKYLINE' : ''].filter(Boolean).join(' · '),
  };
}

window.addEventListener('mousemove', (e) => {
  if (!world || !inGame) return;
  exactly = e.shiftKey;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  // Over the panel or a button, the map under it is not being pointed at.
  if (!drag && e.target !== canvas) { clearHover(); return; }
  if (drag && Math.hypot(sx - drag.sx, sy - drag.sy) > 5 && !drag.moved) {
    drag.moved = true;
    if (drag.kind === 'man' || drag.kind === 'stop' || drag.kind === 'line') startRoute();
    if (drag.kind === 'ground' || drag.kind === 'foe') drag.kind = 'pan';
  }
  if (drag?.kind === 'pan') {
    if (drag.moved) {
      cameraMoved = true;
      view.camera.x = drag.cx - (sx - drag.sx) / view.camera.scale;
      view.camera.y = drag.cy - (sy - drag.sy) / view.camera.scale;
    }
    return;
  }
  const p = renderer.unproject(sx, sy, view.camera);
  if (drag?.moved && (drag.kind === 'man' || drag.kind === 'stop' || drag.kind === 'line')) pullRoute(p, sx, sy);
  if (drag?.kind === 'place' && drag.unit) placeAt(drag.unit, p);
  if (aiming && aiming.kind !== 'support') updateArea(p);
  // Over a button or off the map: nothing here is about to be clicked.
  if (e.target !== canvas) { view.hover = null; if (!drag) clearHover(); return; }
  view.hover = p;
  if (!drag) showHover(p, sx, sy);
  const foe = foeAt(sx, sy) ?? chipAt(sx, sy)?.foe;
  const grab = !foe && (manAt(sx, sy) || stopAt(sx, sy) || lineAt(sx, sy));
  canvas.style.cursor = drag ? 'grabbing' : aiming || foe ? 'crosshair' : grab ? 'grab' : 'default';
  buildGround();
});

window.addEventListener('mouseup', (e) => {
  const d = drag;
  drag = null;
  if (!d || !world || !inGame) return;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const p = renderer.unproject(sx, sy, view.camera);
  exactly = e.shiftKey;
  Object.assign(view, { draft: null, aim: null });
  if (d.kind === 'place') { refreshUi(); return; }
  if (d.kind === 'pan') {
    const u = d.unit ?? activeUnit();
    if (!d.moved && d.right && d.foe && u && (canPlan() || run)) { if (d.unit) focusOn(d.unit); orderShot(u, d.foe, 'pin'); }
    return;
  }
  if (!canPlan()) return;

  if (d.kind === 'area' && aiming) {
    const u = world.unit(aiming.unit);
    const a = view.area;
    const { kind, stop, along } = aiming;
    if (a?.no) { say(`${MARK(u!)}: HE NEEDS A WINDOW, A DOOR OR THE STAIRS TO THROW THROUGH`, 'warn'); aiming.at = null; return; }
    aiming = null;
    view.area = null;
    if (u && a) {
      remember();
      const leg = kind === 'fire' && along ? legAt(u, stop) : null;
      if (leg) {
        leg.into = { at: a.at, radius: a.radius };
        if (leg.pace !== 'sneak' && leg.pace !== 'walk') { leg.pace = 'walk'; lastPace.set(u.id, 'walk'); breakLeg(u, stop); layRoutes(u); }
        refreshUi();
        return;
      }
      if (view.stop?.unit !== u.id) fresh(u);
      if (a.go) {
        const way = findPath(world.grid, posOfStop(u, stop), a.go);
        if (way && way.length > 1) {
          // After whatever else he does at that stop, and before he goes on.
          let i = stop < 0 ? 0 : stop + 1;
          while (i < u.orders.steps.length && u.orders.steps[i].kind !== 'move') i++;
          u.orders.steps.splice(i, 0, { kind: 'move', path: way.slice(1), at: { ...a.go }, pace: paceFor(u) }, { kind: 'smoke', at: a.at });
          breakLeg(u, i);
          layRoutes(u);
          refreshUi();
          return;
        }
      }
      addAct(u, stop, kind === 'watch' ? { kind: 'hold', at: a.at, radius: a.radius, observe: true, go: true, ambush: true }
        : kind === 'fire' ? { kind: 'fire', at: a.at, radius: a.radius } : { kind: 'smoke', at: a.at });
    }
    refreshUi();
    return;
  }

  const chosen = !d.moved && d.kind !== 'foe' && d.kind !== 'man' ? offerAt(sx, sy) : null;
  if (chosen) { clearHover(); takeOffer(chosen); refreshUi(); return; }

  if (d.moved && d.unit && (d.kind === 'man' || d.kind === 'stop' || d.kind === 'line')) {
    const u = d.unit;
    const leg = u.orders.steps[d.stop!];
    const mate = d.kind === 'man' ? manAt(sx, sy) : null;
    const foe = d.kind === 'man' ? foeAt(sx, sy) : null;
    if (mate || foe || !leg?.path?.length) {
      // Not a route after all. Put things back as they were.
      const was = history.pop();
      if (was) restore(JSON.parse(was) as Plan);
      if (mate && mate !== u) { clearSteps(u); setSupport(u, -1, mate); }
      else if (foe) orderShot(u, foe, 'kill');
      else if (d.kind === 'line' || (d.kind === 'stop')) say(`${u.callsign}: CAN'T GET THERE`, 'warn');
    } else {
      // Settle on what he can really reach.
      if (d.kind === 'line') {
        const c = leg.path.reduce((a, b) => (Math.hypot(a.x - d.last!.x, a.y - d.last!.y) <= Math.hypot(b.x - d.last!.x, b.y - d.last!.y) ? a : b));
        const on = world.grid.toCell(d.last!);
        const over = climbable(world.grid, on.cx, on.cy) && leg.path.some((q) => q.over && Math.hypot(q.x - d.last!.x, q.y - d.last!.y) < 5);
        leg.via![d.bend] = over ? { ...d.last! } : { x: c.x, y: c.y, ...(c.f ? { f: c.f } : {}) };
      } else leg.at = { ...leg.path[leg.path.length - 1] };
    }
    refreshUi();
    return;
  }

  if (d.kind === 'man' && d.unit) { closeMenu(); focusOn(d.unit); }
  else if (d.kind === 'stop' && d.unit) {
    const open = view.stop?.unit === d.unit.id && view.stop.index === d.stop;
    focusOn(d.unit);
    view.stop = open ? null : { unit: d.unit.id, index: d.stop! };
    refreshUi();
  } else if (d.kind === 'foe' && d.foe) {
    if (d.unit) focusOn(d.unit);
    const u = activeUnit();
    if (u) orderShot(u, d.foe, 'kill');
  } else if (d.kind === 'ground' || d.kind === 'line') {
    const u = activeUnit();
    if (!u) return;
    clearHover();
    offer = null;
    goTo(u, pointAt(p));
    refreshUi();
  }
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const before = renderer.unproject(sx, sy, view.camera);
  cameraMoved = true;
  const factor = Math.exp(-e.deltaY * 0.0014);
  view.camera.scale = Math.max(0.6, Math.min(16, view.camera.scale * factor));
  const after = renderer.unproject(sx, sy, view.camera);
  view.camera.x += before.x - after.x;
  view.camera.y += before.y - after.y;
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (document.activeElement === els.place) return;
  if (!world || !inGame) return;
  if (e.metaKey || e.ctrlKey) return;
  const key = e.key.toLowerCase();
  if (!els.debrief.hidden) return;
  if (flight) {
    if (key === 'shift' || key === 'alt') return;
    e.preventDefault();
    if (e.repeat) return;
    if (key === 'escape') { landed(); refreshUi(); } else skipAhead();
    return;
  }

  if (e.code === 'Space' || e.key === 'Enter') {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    go();
    return;
  }
  if (e.key === 'Tab') { e.preventDefault(); askAbout(null); return; }
  // The numbers are always your men. While a question is open, A, S and D answer it.
  if (key >= '1' && key <= '6') {
    const u = world.mine[parseInt(key, 10) - 1];
    if (!u || u.condition === 'dead' || u.condition === 'downed') return;
    if (aiming?.kind === 'support') {
      setPair(u);
      return;
    }
    if (aiming) { aiming = null; view.area = null; }
    // Twice quickly brings the map to him.
    const again = view.active === u.id && performance.now() - lastPick < 450;
    lastPick = performance.now();
    closeMenu();
    clearHover();
    focusOn(u);
    if (again) { cameraMoved = true; glideTo({ x: u.pos.x, y: u.pos.y }, 0.35); }
    return;
  }
  const letter = 'asd'.indexOf(key);
  if (letter >= 0) {
    if (!canPlan()) return;
    if (call?.options.length) answer(letter);
    else if (view.study) takeWay(letter);
    return;
  }
  if (key === 'j') { keepGoing(); return; }
  if (key === 'u') { const lead = activeUnit(); if (lead) formUp(lead); return; }
  if (key === 'y') { if (begun && markTape(clock + (run?.elapsed ?? 0), view.active ?? '')) say('MARKED. SAVED IN THE RECORDING', 'good'); return; }
  if (key === 'm') { if (!begun || canPlan()) { showStudy(!view.study); refreshUi(); } return; }
  const acts: Record<string, Act> = { f: 'fire', t: 'smoke', v: 'watch', g: 'support', h: 'wait', b: 'quiet' };
  if (acts[key]) { doAct(acts[key]); return; }
  if (key === 'k' || key === 'p') {
    const him = call?.foe?.id ? knownFoes(world).find((f) => f.id === call!.foe!.id) : mainFoe(world);
    const who = activeUnit();
    if (him && who) orderShot(who, him, key === 'k' ? 'kill' : 'pin');
    else say('NOBODY IN SIGHT TO SHOOT AT', 'warn');
    return;
  }

  const paces: Record<string, MoveMode> = { q: 'crawl', w: 'sneak', e: 'walk', r: 'rush' };
  const u = activeUnit();
  if (u && paces[key]) pickPace(paces[key]);
  else if (key === 'z') undo();
  else if (key === 'escape') {
    // Let go of a line half way and it goes back to where it was.
    if (drag?.moved && (drag.kind === 'man' || drag.kind === 'stop' || drag.kind === 'line') && canPlan()) undo();
    drag = null;
    aiming = null;
    if (offer) { waved = offer.unit; offer = null; }
    Object.assign(view, { draft: null, area: null, aim: null });
    clearHover();
    closeMenu();
    refreshUi();
  }
  else if (key === 'delete' || key === 'backspace') { e.preventDefault(); dropOrder(); }
  else if (key === 'n') { view.showTerrain = !view.showTerrain; }
  else if (key === 'l') setLook(LOOKS[(LOOKS.findIndex(([id]) => id === view.look) + 1) % LOOKS.length][0]);
  else if (key === 'c') {
    view.showCover = !view.showCover;
    say(view.showCover ? 'COVER OVERLAY ON — GREEN IS GROUND YOU CAN FIGHT FROM' : 'COVER OVERLAY OFF', '');
  }
  else if (key === 'x' && world.grid.maxFloors > 1) {
    view.floor = (view.floor + 1) % world.grid.maxFloors;
    buildFloors();
    buildGround();
  }
  else if (key === '0') fitCamera();
});

// Follow the canvas itself, not the window: opening a side panel resizes one
// without the other, which used to stretch the map and throw every click off.
new ResizeObserver(() => {
  renderer.resize();
  if (!cameraMoved && !flight) fitCamera();
}).observe(canvas);

// ---------------------------------------------------------------- loop
let last = performance.now();
let lastPanel = 0;
let lastNet = 0;
const net = $('net');

/** What time it is where they are, how long they have been in, and where the mouse is on the grid. */
function buildNet(): void {
  if (!world || !inGame) return;
  const start = { day: 9 * 60, dusk: 20 * 60 + 5, night: 60 }[world.light] + (world.seed % 97);
  const s = Math.floor(clock);
  const two = (n: number) => String(n).padStart(2, '0');
  const minute = start + Math.floor(s / 60);
  const local = `${two(Math.floor(minute / 60) % 24)}:${two(minute % 60)}:${two(s % 60)}`;
  const at = view.hover;
  const cell = at && world.grid.toCell(at);
  const on = !!cell && world.grid.inBounds(cell.cx, cell.cy);
  // Counted from the bottom left, the way a map is read. Height is above the lowest ground here.
  const grid = on ? `GRID ${String(Math.round(at!.x)).padStart(3, '0')} ${String(Math.round(world.ao.spanMetres - at!.y)).padStart(3, '0')}` : '';
  const up = on && world.grid.ground ? `${Math.round(world.grid.ground[world.grid.idx(cell!.cx, cell!.cy)])} M UP` : '';
  const line = [grid, up, `${local} LOCAL`].filter(Boolean).join('   ');
  if (net.textContent !== line) net.textContent = line;
}

/** The picture runs slow until then. */
let slowUntil = 0;

function loop(now: number): void {
  // Asked for first, so one bad frame is one bad frame and not the end of the game.
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  if (world) {
    if (run) {
      run.elapsed += dt * PLAYBACK_RATE * (now < slowUntil ? 0.28 : 1);
      const { frames, events } = run.result;
      const at = run.elapsed / 0.1;
      while (run.index < frames.length && run.index < at) {
        applyFrame(frames[run.index]);
        for (const tracer of frames[run.index].tracers) renderer.noteTracer(tracer, now);
        run.index++;
      }
      while (run.emitted < events.length && events[run.emitted].t <= run.elapsed) {
        const ev = events[run.emitted++];
        if (ev.kind === 'kill' && ev.ear === world.me && ev.faction !== world.me && ev.to) {
          const by = view.frame?.units.find((m) => m.id === ev.actor)?.pos ?? world.unit(ev.actor ?? '')?.pos;
          if (by) renderer.noteKill(by, ev.to, now);
          // A beat to see it land. Two players share a clock, so not between them.
          if (!field?.match || field.match.practice) slowUntil = now + 700;
        }
        if (ev.kind === 'blast' && ev.to) renderer.noteBlast(ev.to, ev.nade === 'flash', now);
        if (!ev.text || ev.kind === 'halt' || (ev.ear && ev.ear !== world.me)) continue;
        const tone =
          ev.kind === 'kill' || ev.kind === 'down' ? (ev.faction === world.me ? 'hot' : 'good')
          : ev.kind === 'contact' || ev.kind === 'spot' || ev.kind === 'hit' ? 'warn' : '';
        say(ev.text, tone);
      }
      const i = Math.min(frames.length - 1, Math.floor(at));
      view.frame = between(i ? frames[i - 1] : run.before, frames[i], Math.min(1, at - i));
      followFloor();
      if (now - lastPanel > 220) { lastPanel = now; buildRoster(); buildContacts(); buildBar(); }
      if (run.elapsed >= run.result.duration) endSlice();
    }
    if (now - lastNet > 200) { lastNet = now; buildNet(); }
    stepGlide(now);
    if (!flight) keepOnGround();
    fly(now);
    view.zone = placing && !flight ? world.zone : null;
    if (deadline && !run && !sent && inGame && now - lastPanel > 500) {
      lastPanel = now;
      buildBar();
      if (now > deadline) { if (flight) landed(); placing = false; go(); }
    }
    renderer.draw(world, view, now);
  }
}

/**
 * Debug handle. Every number in this game is a guess until it has been played.
 *
 *   OA.world.light = 'day'; OA.world.updateVisibility()
 *   OA.world.comms = 1
 */
Object.defineProperty(window, 'OA', {
  get: () => ({
    get world() { return world; },
    get run() { return run; },
    get call() { return call; },
    get flight() { return flight; },
    get field() { return field; },
    get studied() { return studied; },
    view, renderer, go, refreshUi, answer, takeWay, showTeam, showHome, recon, shop, playMission, fitCamera, fitWholeAo, startMission,
  }),
});

// ---------------------------------------------------------------- screens
let inGame = false;

const homeRoot = $('screen-home');
const editorRoot = $('screen-editor');

const editor = createEditor(editorRoot, {
  play: (m) => { editor.hide(); playMission(m, 'attack', false); },
  back: (m) => { editor.hide(); showHome(m?.key); },
});
const home = createHome(homeRoot, {
  team: (m, mode) => { home.hide(); showTeam(m, mode); },
  shop: () => { home.hide(); shop.show(); },
  duel: () => showDuel(),
  yards: () => showYards(),
  edit: (m) => { home.hide(); void editor.show(m); },
  reframe: (m) => { home.hide(); scout.change(m); },
});
const scout = createScout($('screen-scout'), {
  done: (m, was) => { scout.hide(); void editor.show(m, was); },
  back: () => { scout.hide(); showHome(); },
});
homeRoot.querySelector('.home-foot')!.prepend($('go-anywhere'));
const ops = createOps($('screen-ops'), {
  insert: (m, mode) => { ops.hide(); playMission(m, mode); },
  back: (m) => { ops.hide(); showHome(m.key); },
  fly: (m, mode) => { ops.hide(); void recon.open(m, mode); },
});
const recon = createRecon($('screen-recon'), {
  insert: (m, mode) => playMission(m, mode),
  back: (m, mode) => showTeam(m, mode),
});
const yards = createYards($('screen-yards'), {
  play: (p) => { yards.hide(); showGame(); void insertAt(p.m, p.mode, !!yardOf(p.m.key)?.fly, null, p); },
  back: () => { yards.hide(); showHome(); },
});
const shop = createShop($('screen-shop'), { back: () => { shop.hide(); showHome(); } });
const duel = createDuel($('screen-duel'), {
  play: (match) => {
    const round = () => { showGame(); void insertAt(match.setup.mission, match.mode, true, match); };
    match.onOrders = exchange;
    match.onNext = round;
    match.onGone = () => {
      if (!inGame || field?.match !== match) return;
      inGame = false;
      run = null;
      landed();
      debrief.hide();
      duel.leave();
      setLoading(null);
      showHome();
      $('place-note').textContent = `${match.them} left the match.`;
    };
    round();
  },
  home: () => { duel.hide(); showHome(); },
});

function showTeam(m: Mission, mode: Mode): void {
  inGame = false;
  loadId++;
  landed();
  debrief.hide();
  ops.show(m, mode);
}

function showYards(): void {
  endTape('LEFT');
  inGame = false;
  loadId++;
  landed();
  debrief.hide();
  setLoading(null);
  home.hide();
  yards.show();
  void freshen('yards', () => !inGame);
}

function showDuel(): void {
  inGame = false;
  loadId++;
  landed();
  debrief.hide();
  setLoading(null);
  home.hide();
  duel.show();
}

function showGame(): void {
  home.hide();
  ops.hide();
  duel.hide();
  inGame = true;
}

function playMission(m: Mission, mode: Mode = 'attack', fly = true): void {
  showGame();
  void insertAt(m, mode, fly);
}

function showHome(key?: string): void {
  desk?.close();
  endTape('LEFT');
  inGame = false;
  loadId++;
  landed();
  debrief.hide();
  void home.show(key);
  void freshen('home', () => !inGame);
}

els.home.addEventListener('click', () => { if (field?.yard) { showYards(); return; } if (field?.match) duel.leave(); showHome(field?.match ? undefined : field?.mission.key); });
els.fly.addEventListener('click', skipAhead);
els.brief.addEventListener('click', () => {
  els.brief.blur();
  if (!field || field.yard || begun || !canPlan()) return;
  takeOff(field.mission, field.wide ?? [], true);
});
// Let go of the button afterwards, or the next press of Space clicks it again.
els.execute.addEventListener('click', () => { els.execute.blur(); go(); });
els.undo.addEventListener('click', () => { els.undo.blur(); undo(); });
els.clear.addEventListener('click', () => {
  els.clear.blur();
  if (!canPlan()) return;
  remember();
  for (const u of living()) clearSteps(u);
  closeMenu();
  refreshUi();
});

renderer.resize();
requestAnimationFrame(loop);
if (reopened() === 'yards') showYards(); else showHome();

// Closing the window part-way still keeps the record.
window.addEventListener('pagehide', () => endTape('CLOSED'));
