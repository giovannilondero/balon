// Predizione: invece di aspettare che il server confermi ogni tasto, il client
// simula la partita in anticipo con la stessa fisica del server (`shared/game.ts`),
// ripartendo dall'ultimo stato ricevuto. I propri comandi sono quelli veri, quelli
// degli altri includono i prossimi comandi già noti. A ogni stato nuovo si risimula da lì, e lo
// scarto rispetto a quanto già mostrato si riassorbe in pochi frame invece di saltare.
import { createState, step, TICK_RATE, type GameEvent, type GameState, type Input, type Team } from "../shared/game.ts";
import type { Snapshot } from "../shared/protocol.ts";
import { enqueue, MAX_AHEAD, type Command } from "../shared/inputs.ts";

const BALL_KEY = " ball";
type Kick = Extract<GameEvent, { type: "kick" }>;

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
  private state: GameState | null = null;
  private previous: Point[] = [];
  private error = new Map<string, Point>();
  private inputs: Command[] = [];
  private scratch: GameEvent[] = [];
  private lastFrame: RenderState | null = null;
  private fraction = 1;
  private predictedPress = 0;
  private activePress = 0;
  private appliedPress = 0;
  private predictedKicks: number[] = [];
  onKick: (event: Kick) => void = () => {};

  get ready() {
    return this.base !== null;
  }

  reset() {
    this.base = null;
    this.state = null;
    this.lastFrame = null;
    this.error.clear();
    this.inputs = [];
    this.predictedPress = this.activePress = this.appliedPress = 0;
    this.predictedKicks = [];
  }

  receive(snap: Snapshot, legacy = false) {
    if (this.base && snap.tick <= this.base.tick) return;
    if (legacy) this.inputs = this.inputs.filter((cmd) => cmd.tick > snap.tick);
    this.base = snap;
    this.fresh = true;
  }

  record(tick: number, input: Input, seq: number) {
    const at = enqueue(this.inputs, { tick, input, seq }, this.base?.tick ?? 0);
    if (this.state && at <= this.state.tick) this.fresh = true;
    return at;
  }

  /** L'anello locale è già partito? Il suono aspetta sempre la conferma. */
  confirmKick(tick: number) {
    const i = this.predictedKicks.findIndex((t) => Math.abs(t - tick) <= 12);
    if (i < 0) return false;
    this.predictedKicks.splice(i, 1);
    return true;
  }

  sample(target: number, meId: string | null, dt: number): RenderState | null {
    const base = this.base;
    if (!base) return null;
    if (this.fresh || !this.state) this.rebase(base, meId);
    const state = this.state!;
    const goal = Math.min(Math.ceil(target), base.tick + MAX_AHEAD);
    this.advance(state, goal, meId);
    this.fraction = state.tick === Math.ceil(target) ? 1 + target - state.tick : 1;

    // Un errore visivo di 5 unità basta a falsare la portata del tiro.
    // In prossimità della palla privilegiamo il contatto rispetto alla morbidezza.
    const me = state.players.find((p) => p.id === meId);
    const close = me && Math.hypot(me.x - state.ball.x, me.y - state.ball.y) < 70;
    const shown = (key: string, index: number, point: Point) => {
      const result = this.interpolate(index, point);
      const e = this.error.get(key);
      if (!e) return result;
      const contact = close && (key === meId || key === BALL_KEY);
      const decay = Math.exp(-(contact ? 55 : key === BALL_KEY ? 26 : 16) * dt);
      const scale = Math.min(decay, (contact ? 1 : 12) / Math.hypot(e.x, e.y));
      e.x *= scale;
      e.y *= scale;
      result.x += e.x;
      result.y += e.y;
      return result;
    };
    this.lastFrame = {
      ball: shown(BALL_KEY, 0, state.ball),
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
    return { x: lerp(before.x, point.x, this.fraction), y: lerp(before.y, point.y, this.fraction) };
  }

  private rebase(base: Snapshot, meId: string | null) {
    this.fresh = false;
    const old = this.state;
    const frame = this.lastFrame;
    const next = fromSnapshot(base);
    this.state = next;
    this.error.clear();
    this.remember(next);
    const me = base.players.find((p) => p.id === meId);
    const ack = me?.ack ?? 0;
    // Un comando tardivo resta in previsione finché il server non lo applica.
    // Un ack cumulativo copre anche i movimenti sostituiti nello stesso tick.
    const pending = this.inputs;
    this.inputs = [];
    for (const cmd of pending) {
      if (cmd.seq <= ack) {
        this.appliedPress = cmd.input.kick ? this.appliedPress || cmd.seq : 0;
        continue;
      }
      enqueue(this.inputs, cmd, base.tick);
    }
    this.activePress = me?.i[2] ? this.appliedPress || ack : 0;
    if (!frame || !old || old.tick <= base.tick || old.tick - base.tick > MAX_AHEAD || frame.match !== base.match) return;

    // Confronta le posizioni alla stessa frazione dell'ultimo tick mostrato.
    const kicked = this.advance(next, old.tick, meId);
    const correct = (key: string, index: number, point: Point, before: Point) => {
      const now = this.interpolate(index, point);
      const x = before.x - now.x, y = before.y - now.y;
      const distance = Math.hypot(x, y);
      if (distance > 0.01 && distance < 60) this.error.set(key, { x, y });
    };
    if (!kicked) correct(BALL_KEY, 0, next.ball, frame.ball);
    next.players.forEach((p, index) => {
      const before = frame.players.find((other) => other.id === p.id);
      if (before && before.team === p.team) correct(p.id, index + 1, p, before);
    });
  }

  /** Conserva una sola coppia di posizioni per disco, anche durante il replay. */
  private remember(state: GameState) {
    for (let i = 0; i <= state.players.length; i++) {
      const p = i === 0 ? state.ball : state.players[i - 1];
      const prev = this.previous[i] ??= { x: 0, y: 0 };
      prev.x = p.x;
      prev.y = p.y;
    }
  }

  private advance(state: GameState, to: number, meId: string | null) {
    const base = this.base!;
    let kicked = false;
    while (state.tick < to) {
      if (state.tick + 1 === to) this.remember(state);
      const tick = state.tick + 1;
      for (let i = 0; i < state.players.length; i++) {
        const p = state.players[i];
        if (p.id === meId) {
          for (const cmd of this.inputs) {
            if (cmd.tick > tick) break;
            if (cmd.tick === tick) {
              p.input = cmd.input;
              this.activePress = cmd.input.kick ? this.activePress || cmd.seq : 0;
            }
          }
        } else {
          const future = base.players[i].future;
          if (!future) continue;
          for (const [delta, mx, my, kick] of future) {
            if (base.tick + delta === tick) p.input = { mx, my, kick: kick === 1 };
          }
        }
      }
      step(state, this.scratch);
      for (const event of this.scratch) {
        if (event.type !== "kick" || event.id !== meId) continue;
        kicked = true;
        this.error.delete(BALL_KEY);
        // Un solo effetto per pressione, anche se la correzione cambia il tick del calcio.
        if (this.activePress <= this.predictedPress) continue;
        this.predictedPress = this.activePress;
        this.predictedKicks = this.predictedKicks.filter((t) => t >= tick - MAX_AHEAD);
        this.predictedKicks.push(tick);
        this.onKick(event);
      }
      this.scratch.length = 0;
    }
    return kicked;
  }
}

function fromSnapshot(s: Snapshot): GameState {
  const state = createState();
  state.tick = s.tick;
  state.ball = { x: s.ball[0], y: s.ball[1], vx: s.ball[2], vy: s.ball[3] };
  state.players = s.players.map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    input: { mx: p.i[0], my: p.i[1], kick: p.i[2] === 1 },
    prevKick: p.pk,
    kickArmed: p.ka,
    away: p.away,
  }));
  state.score = { red: s.score[0], blue: s.score[1] };
  state.match = s.match;
  state.phase = s.phase;
  state.phaseTimer = s.phaseTimer;
  state.kickoffTeam = s.kickoffTeam;
  state.timeLeft = s.timeLeft;
  state.golden = s.golden;
  return state;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
