// Giocatori controllati dal computer. Il bot non tocca la fisica: produce lo
// stesso Input [mx, my, kick] di un giocatore umano, quindi gioca con le stesse regole.

import { BALL, BOT_LEVELS, FIELD, PLAYER, type BotLevel, type GameState, type PlayerState } from "./rules.ts";
import { Ops, Random } from "@typeonce/ritmo";
import { Vec2 } from "@typeonce/ritmo-math";

export type BotView = Pick<GameState, "players" | "ball" | "tick" | "phase" | "kickoffTeam">;

interface LevelParams {
  /** Ogni quanti tick il bot ricalcola la decisione (tempo di reazione). */
  thinkEvery: number;
  /** Frazione della velocità massima. */
  speed: number;
  /** Errore di mira, in radianti. */
  aimNoise: number;
  /** Quanto deve essere allineato alla porta per tirare (coseno). */
  shootAlign: number;
  /** Quanti tick avanti prevede la traiettoria della palla. */
  lookahead: number;
}

/** Sorgente di numeri casuali in [0, 1); iniettabile per test riproducibili. */
export type RandomSource = () => number;

const LEVELS: Record<BotLevel, LevelParams> = {
  easy: { thinkEvery: 14, speed: 0.68, aimNoise: 0.35, shootAlign: 0.6, lookahead: 4 },
  medium: { thinkEvery: 7, speed: 0.86, aimNoise: 0.15, shootAlign: 0.8, lookahead: 10 },
  hard: { thinkEvery: 2, speed: 1, aimNoise: 0.05, shootAlign: 0.9, lookahead: 18 },
};

/** Spostamento della palla in `lookahead` tick, con l'attrito: precalcolato per livello. */
const TRAVEL = Object.fromEntries(
  BOT_LEVELS.map((l) => [l, (1 - Ops.pow(BALL.damping, LEVELS[l].lookahead)) / (1 - BALL.damping)]),
) as Record<BotLevel, number>;

const CONTACT = PLAYER.r + BALL.r;
const HW = FIELD.w / 2;

/** Tutta la memoria da ripristinare insieme al giocatore. */
export function idleBrain() {
  return { nextThink: 0, input: { mx: 0, my: 0, kick: false }, wantsKick: false, aimY: 0, contactTicks: 0 };
}
export type Brain = ReturnType<typeof idleBrain>;

export class BotBrain {
  readonly memory: Brain;
  readonly id: string;
  level: BotLevel;
  private readonly random: RandomSource;

  // Niente parameter properties: `node --test` (type stripping) non le supporta.
  constructor(id: string, level: BotLevel, random: RandomSource = defaultRandom(), memory = idleBrain()) {
    this.memory = memory;
    this.id = id;
    this.level = level;
    this.random = random;
  }

  /** Da chiamare a ogni tick, prima della simulazione. */
  update(state: BotView, me: PlayerState) {
    const params = LEVELS[this.level];
    if (state.tick >= this.memory.nextThink) {
      // Un po' di variazione nel tempo di reazione, così più bot non si muovono all'unisono.
      this.memory.nextThink = state.tick + params.thinkEvery + Math.floor(this.random() * 3);
      if (isFiniteDisc(state.ball) && isFiniteDisc(me)) this.decide(state, me, params);
      else this.stop();
    }
    // Il calcio parte sulla pressione: un tick premuto, poi rilasciato.
    const kick = this.memory.wantsKick && !me.input.kick;
    if (kick) this.memory.wantsKick = false;
    me.input = { ...this.memory.input, kick };
  }

  private decide(state: BotView, me: PlayerState, params: LevelParams) {
    const dir = me.team === "red" ? 1 : -1; // verso cui attacca
    const ball = state.ball;
    const mates = state.players.filter((p) => p.team === me.team);

    if (state.phase === "goal") return this.moveTo(me, homeSpot(me, mates), params, 0.6);

    const kickoffWait = state.phase === "kickoff" && state.kickoffTeam !== me.team;
    const chaser = closestTo(mates, ball);
    if (kickoffWait || chaser !== me) return this.support(state, me, mates, chaser, params);

    // Palla prevista tra qualche tick (con l'attrito della palla).
    const travel = TRAVEL[this.level];
    const bx = ball.x + ball.vx * travel;
    const by = ball.y + ball.vy * travel;

    // Dove mirare: dentro la porta, con un errore che dipende dal livello.
    if (Math.abs(ball.x - me.x) > 200 || this.random() < 0.05) {
      this.memory.aimY = (this.random() - 0.5) * FIELD.goalW * 0.55;
    }
    let ax = dir * HW - bx;
    let ay = this.memory.aimY - by;
    // Vicino alla propria porta conta allontanare la palla, non tirare.
    const fromOwnX = bx + dir * HW;
    const fromOwnD = Ops.hypot(fromOwnX, by);
    if (fromOwnD < 300) {
      const len = Ops.hypot(ax, ay);
      // Palla esattamente sul punto di mira o sulla propria porta: niente divisioni per zero.
      const ux = len > 0 ? ax / len : dir;
      const uy = len > 0 ? ay / len : 0;
      const ox = fromOwnD > 0 ? fromOwnX / fromOwnD : dir;
      const oy = fromOwnD > 0 ? by / fromOwnD : 0;
      ax = ux + ox * 1.5;
      ay = uy + oy * 1.5;
    }
    const noise = (this.random() - 0.5) * 2 * params.aimNoise;
    ({ x: ax, y: ay } = Vec2.rotate({ x: ax, y: ay }, noise));
    const alen = Ops.hypot(ax, ay);
    if (alen > 0) {
      ax /= alen;
      ay /= alen;
    } else {
      // Mira degenere (palla già sul punto di mira): verso la porta avversaria.
      ax = dir;
      ay = 0;
    }

    // Punto dietro la palla, sulla linea palla → porta.
    const behindX = bx - ax * (CONTACT + 3);
    const behindY = by - ay * (CONTACT + 3);

    // Se sono davanti alla palla devo girarle attorno, altrimenti la spingo verso la mia porta.
    const relX = me.x - bx;
    const relY = me.y - by;
    const ahead = relX * ax + relY * ay;
    if (ahead > -CONTACT * 0.5) {
      const side = relX * -ay + relY * ax >= 0 ? 1 : -1;
      const off = CONTACT + 26;
      this.moveTo(me, { x: bx - ax * off - ay * off * side, y: by - ay * off + ax * off * side }, params, 1);
      this.memory.wantsKick = false;
      return;
    }
    this.moveTo(me, { x: behindX + ax * 6, y: behindY + ay * 6 }, params, 1);

    // Tiro: abbastanza vicino, allineato con la porta e nella metà giusta.
    const dx = ball.x - me.x;
    const dy = ball.y - me.y;
    const d = Ops.hypot(dx, dy);
    const inReach = d <= CONTACT + PLAYER.kickReach - 1;
    const align = (dx * ax + dy * ay) / (d || 1);
    const distToGoal = Math.abs(dir * HW - ball.x);
    const shoot = inReach && align > params.shootAlign && distToGoal < FIELD.w * 0.6;
    this.memory.contactTicks = inReach ? this.memory.contactTicks + params.thinkEvery : 0;
    const unstick = this.memory.contactTicks > 45 && dx * dir > 0;
    // Rinvio: palla vicina alla propria porta, basta che vada nella direzione giusta.
    const clear = inReach && Math.abs(-dir * HW - ball.x) < FIELD.w * 0.25 && dx * dir > 0 && align > 0.3;
    this.memory.wantsKick = shoot || clear || unstick;
    if (this.memory.wantsKick) this.memory.contactTicks = 0;
  }

  /** Chi non va sulla palla copre: un difensore tra palla e porta, gli altri di appoggio. */
  private support(
    state: BotView,
    me: PlayerState,
    mates: PlayerState[],
    chaser: PlayerState | undefined,
    params: LevelParams,
  ) {
    const dir = me.team === "red" ? 1 : -1;
    const ball = state.ball;
    const others = mates.filter((p) => p !== chaser).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const role = Math.max(0, others.indexOf(me));
    this.memory.wantsKick = false;

    if (role === 0) {
      // Difensore: sul segmento porta → palla, a un terzo della distanza.
      const gx = -dir * HW;
      const k = 0.32;
      let x = gx + (ball.x - gx) * k;
      const y = ball.y * k;
      x = dir > 0 ? Math.min(x, -40) : Math.max(x, 40);
      return this.moveTo(me, { x, y }, params, 0.9);
    }
    // Appoggio: un po' dietro la palla, sulle fasce.
    const lane = role % 2 === 1 ? -1 : 1;
    return this.moveTo(me, { x: ball.x - dir * 160, y: lane * FIELD.h * 0.28 }, params, 0.8);
  }

  private stop() {
    this.memory.input = { mx: 0, my: 0, kick: false };
    this.memory.wantsKick = false;
  }

  /** Steering con frenata: punta al bersaglio tenendo conto della velocità attuale. */
  private moveTo(me: PlayerState, target: { x: number; y: number }, params: LevelParams, urgency: number) {
    const brake = 10;
    const dx = target.x - (me.x + me.vx * brake);
    const dy = target.y - (me.y + me.vy * brake);
    const d = Ops.hypot(dx, dy);
    // Anche un bersaglio non finito (NaN/Infinity) ferma il bot invece di propagare NaN negli input.
    if (!(d >= 3) || !Number.isFinite(d)) {
      this.memory.input = { mx: 0, my: 0, kick: false };
      return;
    }
    const mag = Math.min(1, d / 30) * params.speed * urgency;
    this.memory.input = { mx: Math.round((dx / d) * mag * 100), my: Math.round((dy / d) * mag * 100), kick: false };
  }
}

function closestTo(players: PlayerState[], ball: { x: number; y: number }) {
  let best: PlayerState | undefined;
  let bestD = Number.MAX_VALUE;
  for (const p of players) {
    if (p.away) continue;
    const d = Vec2.distance(p, ball);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

function isFiniteDisc(d: { x: number; y: number; vx: number; vy: number }) {
  return Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.vx) && Number.isFinite(d.vy);
}

function homeSpot(me: PlayerState, mates: PlayerState[]) {
  const side = me.team === "red" ? -1 : 1;
  const i = mates.indexOf(me);
  return { x: side * FIELD.w * 0.25, y: (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 120 };
}

function defaultRandom() {
  const rng = Random.make(Random.seed(1));
  return () => rng.next();
}
