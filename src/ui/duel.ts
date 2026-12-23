/**
 * One against one.
 *
 * Both players plan in secret. When both have pressed GO the orders are swapped
 * and each computer runs the same fight from the same dice, so nothing has to be
 * sent but the orders. You swap attack and defence, and a neutral objective
 * settles it if you are level.
 *
 * For now the two players are two windows on one computer. Everything goes through
 * `send` and `hear`, so an online connection only has to replace those two.
 */

import type { Faction, Unit, Vec } from '../engine/types';
import { other, type Kit, type Mode, type World } from '../engine/world';
import { drawnKeys } from '../map/maps';
import { loadPlaces, SHORTLIST, type Mission } from '../map/places';
import { dollars } from './bank';
import { teamCards } from './ops';
import { loadTeam } from './team';
import { esc } from './words';

export const SEATS: Record<Faction, string> = { blue: 'ALPHA', red: 'BRAVO' };
/** Seconds to plan a turn in. */
export const PLAN_TIME = 90;
const PURSE = { win: 450_000, draw: 225_000, lose: 150_000 };

interface Card { elo: number; money: number; won: number; lost: number; drawn: number; /** 2 since the pay went up. */ v?: number }
const KEY = 'cc.duel';
export function record(seat: Faction): Card {
  try {
    const c = (JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<Faction, Card> | null)?.[seat];
    if (c && Number.isFinite(c.elo)) return c.v === 2 ? c : { ...c, v: 2, money: c.money * 300 };
  } catch { /* A new player. */ }
  return { elo: 1000, money: 0, won: 0, lost: 0, drawn: 0, v: 2 };
}

export interface TurnOrders {
  /** Whole orders, with how far into them each man is, or the two windows drift apart. */
  men: Record<string, { orders: Unit['orders']; pos: Vec; heading: number }>;
  /** A short sum of the whole battle, to notice at once if the two drift apart. */
  print: string;
}

export function printOf(w: World): string {
  let h = (w.rng.state ^ w.civDice.state) >>> 0;
  for (const u of w.units) h = Math.imul(h ^ Math.round(u.pos.x * 100) ^ (Math.round(u.pos.y * 100) << 12) ^ u.ammo ^ (Math.round(u.suppression * 1000) << 20) ^ u.condition.length, 16777619) >>> 0;
  for (const c of w.grid.cars) if (c.wear) h = Math.imul(h ^ Math.round(c.wear * 1e6), 16777619) >>> 0;
  return h.toString(36);
}

/** Everything the fight depends on, for putting a stray window back in step. */
export function pack(w: World): string {
  const side = (f: Faction) => ({ contacts: [...w.intel[f].contacts], hints: [...w.intel[f].hints], seq: w.intel[f].seq });
  return JSON.stringify({ units: w.units, blue: side('blue'), red: side('red'), hold: w.hold, time: w.time, winner: w.winner, smoke: w.grid.smoke, cars: w.grid.cars.map((c) => c.wear), nades: w.nades, dice: w.rng.state, civs: w.civs, panic: w.panic, civDice: w.civDice.state });
}
export function unpack(w: World, text: string): void {
  const s = JSON.parse(text);
  Object.assign(w, { units: s.units, hold: s.hold, time: s.time, winner: s.winner });
  w.grid.smoke = s.smoke;
  w.grid.cars.forEach((c, i) => { c.wear = s.cars[i] ?? 0; });
  w.nades = s.nades;
  w.rng.state = s.dice;
  Object.assign(w, { civs: s.civs, panic: s.panic });
  w.civDice.state = s.civDice;
  w.grid.crowd = w.panic ? [] : w.civs.filter((c) => !c.gone).map((c) => c.pos);
  for (const f of ['blue', 'red'] as const) w.intel[f] = { contacts: new Map(s[f].contacts), hints: new Map(s[f].hints), seq: s[f].seq };
}

type Setup = { mission: Mission; seed: number; kits: Record<Faction, Kit[]>; elo: Record<Faction, number> };
type Message =
  | { k: 'here'; id: string; born: number; ready: boolean; kits: Kit[]; map: string; elo: number; reply: boolean }
  | { k: 'start'; to: string; setup: Setup }
  | { k: 'orders'; round: number; turn: number; orders: TurnOrders }
  | { k: 'state'; round: number; turn: number; text: string }
  | { k: 'next'; round: number }
  | { k: 'bye'; id: string };

export class Match {
  round = 1;
  score: Record<Faction, number> = { blue: 0, red: 0 };
  /** The other player has closed the window or walked away. */
  gone = false;
  private got = new Map<string, TurnOrders>();
  private states = new Map<string, string>();
  private asked = 0;
  private wantNext = false;
  onOrders: () => void = () => {};
  onNext: () => void = () => {};
  onGone: () => void = () => {};

  constructor(readonly seat: Faction, readonly practice: boolean, readonly setup: Setup, private send: (m: Message) => void) {}

  get mode(): Mode { return this.round === 3 ? 'secure' : 'attack'; }
  get attacker(): Faction { return this.round === 2 ? 'red' : 'blue'; }
  get name(): string { return this.practice && this.seat === 'blue' ? 'YOU' : SEATS[this.seat]; }
  get them(): string { return this.practice ? 'COMPUTER' : SEATS[other(this.seat)]; }

  commit(turn: number, orders: TurnOrders): void { this.send({ k: 'orders', round: this.round, turn, orders }); }
  theirs(turn: number): TurnOrders | null { return this.got.get(`${this.round}:${turn}`) ?? null; }
  sendState(turn: number, text: string): void { this.send({ k: 'state', round: this.round, turn, text }); }
  state(turn: number): string | null { return this.states.get(`${this.round}:${turn}`) ?? null; }

  hear(m: Message): void {
    if (m.k === 'orders') { this.got.set(`${m.round}:${m.turn}`, m.orders); this.onOrders(); }
    if (m.k === 'state') { this.states.set(`${m.round}:${m.turn}`, m.text); this.onOrders(); }
    if (m.k === 'next') { this.asked = Math.max(this.asked, m.round); this.advance(); }
    if (m.k === 'bye' && !this.gone) { this.gone = true; this.onGone(); }
  }

  roundOver(winner: World['winner']): void {
    if (winner === 'blue' || winner === 'red') this.score[winner]++;
  }

  /** Two rounds won, or all three played. */
  get over(): boolean {
    return this.score.blue === 2 || this.score.red === 2 || this.round === 3 || (this.round === 2 && this.score.blue !== this.score.red);
  }

  /** Ready for the next round. It starts when both have said so. */
  next(): void {
    this.wantNext = true;
    this.send({ k: 'next', round: this.round + 1 });
    if (this.practice) this.asked = this.round + 1;
    this.advance();
  }
  private advance(): void {
    if (!this.wantNext || this.asked < this.round + 1) return;
    this.wantNext = false;
    this.round++;
    this.onNext();
  }

  /** Ratings and money, once, at the end. Each window only writes its own player. */
  settle(): { result: 'won' | 'lost' | 'drew'; elo: number; by: number; money: number } {
    const me = this.score[this.seat];
    const they = this.score[other(this.seat)];
    const got = me > they ? 1 : me < they ? 0 : 0.5;
    const result = got === 1 ? 'won' : got === 0 ? 'lost' : 'drew';
    const card = record(this.seat);
    if (this.practice) return { result, elo: card.elo, by: 0, money: 0 };
    const expected = 1 / (1 + 10 ** ((this.setup.elo[other(this.seat)] - this.setup.elo[this.seat]) / 400));
    const by = Math.round(32 * (got - expected));
    const money = got === 1 ? PURSE.win : got === 0 ? PURSE.lose : PURSE.draw;
    const next: Card = { ...card, elo: card.elo + by, money: card.money + money, won: card.won + Number(got === 1), lost: card.lost + Number(got === 0), drawn: card.drawn + Number(got === 0.5) };
    try { localStorage.setItem(KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), [this.seat]: next })); } catch { /* Not kept. */ }
    return { result, elo: next.elo, by, money };
  }

  leave(id: string): void { this.send({ k: 'bye', id }); }
}

export function createDuel(root: HTMLElement, hooks: { play(m: Match): void; home(): void }): { show(): void; hide(): void; leave(): void } {
  const id = Math.random().toString(36).slice(2);
  let born = 0;
  let wire: BroadcastChannel | null = null;
  let peer: Extract<Message, { k: 'here' }> | null = null;
  let ready = false;
  let match: Match | null = null;
  let maps: Mission[] = [];
  let map = '';
  let computer = false;

  /** Whoever opened the page first is ALPHA and chooses the map. */
  const first = () => !peer || born < peer.born || (born === peer.born && id < peer.id);
  const seat = (): Faction => (first() ? 'blue' : 'red');
  const send = (m: Message) => wire?.postMessage(m);
  const here = (reply = false) => send({ k: 'here', id, born, ready, kits: loadTeam(`.${seat()}`), map, elo: record(seat()).elo, reply });

  const begin = (setup: Setup, practice: boolean, as: Faction) => {
    match = new Match(as, practice, setup, practice ? () => {} : send);
    root.hidden = true;
    hooks.play(match);
  };

  const tryStart = () => {
    if (!ready || !first() || match) return;
    const mission = maps.find((m) => m.key === map);
    if (!mission) return;
    const seed = (Math.random() * 2 ** 32) >>> 0;
    if (computer) {
      begin({ mission, seed, kits: { blue: loadTeam('.blue'), red: loadTeam('.computer') }, elo: { blue: record('blue').elo, red: 1000 } }, true, 'blue');
      return;
    }
    if (!peer?.ready) return;
    const setup: Setup = { mission, seed, kits: { blue: loadTeam('.blue'), red: peer.kits }, elo: { blue: record('blue').elo, red: peer.elo } };
    send({ k: 'start', to: peer.id, setup });
    begin(setup, false, 'blue');
  };

  const draw = () => {
    if (root.hidden) return;
    const me = seat();
    const card = record(me);
    const row = (who: Faction, text: string, on: boolean) => `<div class="${on ? 'on' : ''}"><b>${SEATS[who]}</b><span>${text}</span></div>`;
    root.innerHTML = `
      <header class="ops-head"><button data-a="home">← GLOBE</button><div><h1>ONE AGAINST ONE</h1>
        <p>Attack, then defend, then a neutral objective if you are level. You both plan at once and nobody sees the other's orders.</p></div></header>
      <div class="duel-row">
        <div class="duel-seats">${row(me, `You · rating ${card.elo} · ${card.won} won, ${card.lost} lost · ${dollars(card.money)}`, ready)}
          ${peer ? row(other(me), `Rating ${peer.elo}${peer.ready ? ' · ready' : ' · choosing'}`, peer.ready) : `<div class="wait"><b>NO OPPONENT YET</b><span>Open the game in a second window and choose 1 V 1 there too</span></div>`}</div>
        <label class="duel-map">MAP ${first() ? `<select>${maps.map((m) => `<option value="${m.key}" ${m.key === map ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>` : `<b>${esc(maps.find((m) => m.key === peer?.map)?.name ?? 'ALPHA chooses')}</b>`}</label>
      </div>
      <div class="ops-men"></div>
      <footer class="ops-foot"><button class="plain" data-a="computer">PRACTISE AGAINST THE COMPUTER</button><button class="go" data-a="ready" ${peer ? '' : 'disabled'}>${ready ? 'WAITING FOR THEM' : 'READY'}</button></footer>`;
    teamCards(root.querySelector('.ops-men')!, `.${me}`, () => { if (ready) { ready = false; draw(); } here(); });
    const select = root.querySelector('select');
    if (select) select.onchange = () => { map = select.value; here(); };
    root.querySelector<HTMLElement>('[data-a=home]')!.onclick = () => { leave(); hooks.home(); };
    root.querySelector<HTMLElement>('[data-a=ready]')!.onclick = () => { ready = !ready; draw(); here(); tryStart(); };
    root.querySelector<HTMLElement>('[data-a=computer]')!.onclick = () => {
      computer = true;
      ready = true;
      if (peer) { send({ k: 'bye', id }); peer = null; }
      tryStart();
    };
  };

  const listen = () => {
    wire?.close();
    wire = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('cc-duel');
    if (wire) wire.onmessage = (e: MessageEvent<Message>) => {
      const m = e.data;
      if (match) { if (m.k !== 'bye' || m.id === peer?.id) match.hear(m); return; }
      if (root.hidden) return;
      if (m.k === 'here') {
        const fresh = peer?.id !== m.id;
        if (fresh && peer) return;
        peer = m;
        if (!m.reply) here(true);
        draw();
        tryStart();
      }
      if (m.k === 'bye' && m.id === peer?.id) { peer = null; ready = false; draw(); }
      if (m.k === 'start' && m.to === id) begin(m.setup, false, 'red');
    };
  };

  const leave = () => {
    send({ k: 'bye', id });
    wire?.close();
    wire = null;
    match = null;
    peer = null;
    ready = false;
    computer = false;
  };
  addEventListener('pagehide', () => { if (wire) send({ k: 'bye', id }); });

  return {
    show() {
      leave();
      born = Date.now();
      root.hidden = false;
      listen();
      draw();
      void (async () => {
        const all = [...(await loadPlaces()), ...SHORTLIST];
        const has = await drawnKeys();
        maps = all.filter((m) => has.has(m.key));
        map = maps.some((m) => m.key === map) ? map : maps[0]?.key ?? '';
        draw();
        here();
      })();
    },
    hide() { root.hidden = true; },
    leave,
  };
}
