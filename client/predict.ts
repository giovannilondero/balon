// Ritmo simula anche la palla per calcolare urti e movimento dei giocatori.
// Solo Playback decide la posizione visibile della palla e il tempo degli effetti.
import { Vec2 } from "@typeonce/ritmo-math";
import { createPrediction, type StateView } from "../shared/sim/prediction.ts";
import type { ConfirmedState } from "../shared/sim/schema.ts";
import { TICK_RATE, type GameState, type Input, type Team } from "../shared/game.ts";
import type { Snapshot } from "../shared/protocol.ts";
import { enqueue, MAX_AHEAD, type Command } from "../shared/inputs.ts";

export interface RenderPlayer {
  id: string;
  name: string;
  team: Team;
  x: number;
  y: number;
  /** Tasto calcio premuto. */
  k: boolean;
  away: boolean;
  bot: boolean;
}

export interface RenderState {
  ball: { x: number; y: number };
  players: RenderPlayer[];
  score: [number, number];
  match: GameState["match"];
  phase: GameState["phase"];
  kickoffTeam: Team;
  /** Secondi rimanenti. */
  time: number;
  golden: boolean;
}

type Point = { x: number; y: number };

export class Predictor {
  private base: Snapshot | null = null;
  private fresh = false;
  private sim: ReturnType<typeof createPrediction> | null = null;
  private rewind: (() => void) | null = null;

  private get state(): StateView | undefined {
    return this.sim?.view().state;
  }
  private previous: Point[] = [];
  private error = new Map<string, Point>();
  private inputs: Command[] = [];
  private lastFrame: RenderState | null = null;
  private fraction = 1;
  get ready() {
    return this.base !== null;
  }

  reset() {
    this.base = null;
    this.sim = null;
    this.rewind = null;
    this.lastFrame = null;
    this.error.clear();
    this.inputs = [];
  }

  receive(snap: Snapshot, legacy = false) {
    if (this.base && snap.tick <= this.base.tick) return;
    if (legacy) this.inputs = this.inputs.filter((cmd) => cmd.tick > snap.tick);
    this.base = snap;
    this.rewind = null;
    this.fresh = true;
  }

  record(tick: number, input: Input, seq: number) {
    const at = enqueue(this.inputs, { tick, input, seq }, this.base?.tick ?? 0);
    if (this.state && at <= this.state.tick) this.fresh = true;
    return at;
  }

  sample(target: number, meId: string | null, dt: number): RenderState | null {
    const base = this.base;
    if (!base) return null;
    if (this.fresh || !this.state) this.rebase(base, meId);
    const goal = Math.min(Math.ceil(target), base.tick + MAX_AHEAD);
    this.advance(goal, meId);
    const state = this.state!;
    this.fraction = state.tick === Math.ceil(target) ? 1 + target - state.tick : 1;

    const shown = (key: string, index: number, point: Point) => {
      const result = this.interpolate(index, point);
      const e = this.error.get(key);
      if (!e) return result;
      // Vicino al pallone pochi pixel cambiano la percezione della portata.
      // Riprendi subito la posizione locale corretta, senza anticipare il tiro.
      const close = key === meId && Vec2.distance(point, state.ball) < 70;
      const correction = Vec2.clampLength(Vec2.decayToward(e, Vec2.zero, close ? 55 : 16, dt), close ? 1 : 12);
      this.error.set(key, correction);
      return Vec2.add(result, correction);
    };
    this.lastFrame = {
      ball: this.interpolate(0, state.ball),
      players: state.players.map((p, index) => ({
        id: p.id, name: p.name, team: p.team,
        ...shown(p.id, index + 1, p),
        k: p.input.kick, away: p.away, bot: base.players[index].bot,
      })),
      score: base.score,
      match: base.match,
      phase: base.phase,
      kickoffTeam: base.kickoffTeam,
      time: Math.ceil(base.timeLeft / TICK_RATE),
      golden: base.golden,
    };
    return this.lastFrame;
  }

  private interpolate(index: number, point: Point) {
    const before = this.previous[index];
    return Vec2.lerp(before, point, this.fraction);
  }

  private rebase(base: Snapshot, meId: string | null) {
    this.fresh = false;
    const old = this.state;
    const frame = this.lastFrame;
    // Per un comando arrivato dopo il frame riavvolgiamo la stessa base.
    // Una nuova conferma sostituisce invece i dischi e il tempo. Si ricrea
    // il runtime solo al cambio di stato della partita, anche dopo un salto.
    if (this.rewind) this.rewind();
    else {
      if (!this.sim || old?.match !== base.match) this.sim = createPrediction(base.match);
      this.sim.correct(fromSnapshot(base));
      this.rewind = this.sim.checkpoint();
    }
    this.error.clear();
    this.remember(this.state!);
    const me = base.players.find((p) => p.id === meId);
    const ack = me?.ack ?? 0;
    // Un comando tardivo resta in previsione finché il server non lo applica.
    // Un ack cumulativo copre anche i movimenti sostituiti nello stesso tick.
    const pending = this.inputs;
    this.inputs = [];
    for (const cmd of pending) {
      if (cmd.seq > ack) enqueue(this.inputs, cmd, base.tick);
    }
    if (!frame || !old || old.tick <= base.tick || old.tick - base.tick > MAX_AHEAD || frame.match !== base.match) return;

    // Confronta le posizioni alla stessa frazione dell'ultimo tick mostrato.
    this.advance(old.tick, meId);
    const next = this.state!;
    const correct = (key: string, index: number, point: Point, before: Point) => {
      const now = this.interpolate(index, point);
      const error = Vec2.subtract(before, now);
      const distance = Vec2.length(error);
      if (distance > 0.01 && distance < 60) this.error.set(key, error);
    };
    next.players.forEach((p, index) => {
      const before = frame.players.find((other) => other.id === p.id);
      if (before && before.team === p.team) correct(p.id, index + 1, p, before);
    });
  }

  /** Conserva una sola coppia di posizioni per disco, anche durante il replay. */
  private remember(state: StateView) {
    for (let i = 0; i <= state.players.length; i++) {
      const p = i === 0 ? state.ball : state.players[i - 1];
      const prev = this.previous[i] ??= { x: 0, y: 0 };
      prev.x = p.x;
      prev.y = p.y;
    }
  }

  private advance(to: number, meId: string | null) {
    const sim = this.sim!;
    let state: StateView = sim.view().state;
    const base = this.base!;
    while (state.tick < to) {
      if (state.tick + 1 === to) this.remember(state);
      const tick = state.tick + 1;
      for (let i = 0; i < state.players.length; i++) {
        const p = state.players[i];
        if (p.id === meId) {
          for (const cmd of this.inputs) {
            if (cmd.tick > tick) break;
            if (cmd.tick === tick) sim.input(p.id, cmd.input);
          }
        } else {
          const future = base.players[i].future;
          if (!future) continue;
          for (const [delta, mx, my, kick] of future) {
            if (base.tick + delta === tick) sim.input(p.id, { mx, my, kick: kick === 1 });
          }
        }
      }
      sim.predict();
      state = sim.view().state;
    }
  }
}

function fromSnapshot(s: Snapshot): ConfirmedState {
  return {
    tick: s.tick,
    ball: { x: s.ball[0], y: s.ball[1], vx: s.ball[2], vy: s.ball[3] },
    players: s.players.map((p) => ({
      id: p.id, name: p.name, team: p.team, x: p.x, y: p.y, vx: p.vx, vy: p.vy,
      input: { mx: p.i[0], my: p.i[1], kick: p.i[2] === 1 },
      prevKick: p.pk, kickArmed: p.ka, away: p.away,
    })),
    score: { red: s.score[0], blue: s.score[1] },
    match: s.match, phase: s.phase, phaseTimer: s.phaseTimer,
    kickoffTeam: s.kickoffTeam, timeLeft: s.timeLeft, golden: s.golden,
  };
}
