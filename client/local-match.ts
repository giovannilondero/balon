// Partita locale senza rete: stessa simulazione deterministica del server.
// Niente DOM né storage, così i test possono istanziarla direttamente in Node.

import { createSimulation, type StateView } from "../shared/sim/index.ts";
import { TICK_RATE, type BotLevel, type GameEvent, type Input } from "../shared/game.ts";
import type { MatchReport } from "../shared/protocol.ts";
import type { RenderState } from "./predict.ts";

export type LocalMode = "solo" | "duo" | "watch" | "practice";

export interface LocalSetup {
  mode: LocalMode;
  size: number;
  level: BotLevel;
  minutes: number;
  names?: { p1?: string; p2?: string };
}

export const P1 = "p1";
export const P2 = "p2";

const BOT_PREFIX = "cpu-";

export class LocalMatch {
  readonly setup: LocalSetup;
  readonly meId: string | null;
  private readonly sim: ReturnType<typeof createSimulation>;
  private pending: GameEvent[] = [];

  constructor(setup: LocalSetup, seed?: number) {
    this.setup = setup;
    this.meId = setup.mode === "watch" ? null : P1;
    this.sim = createSimulation(seed ?? crypto.getRandomValues(new Uint32Array(1))[0]);

    this.sim.request({ type: "level", level: setup.level });
    const names = setup.names ?? {};
    const seats = setup.mode === "practice" ? 1 : setup.size * 2;
    const cpuCount = { red: 0, blue: 0 };

    for (let i = 0; i < seats; i++) {
      const team = i % 2 === 0 ? "red" : "blue";
      const human =
        setup.mode === "practice" || setup.mode === "solo" ? (i === 0 ? P1 : null)
        : setup.mode === "duo" ? (i === 0 ? P1 : i === 1 ? P2 : null)
        : null;

      if (human) {
        const name = human === P1 ? names.p1 ?? "P1" : names.p2 ?? "P2";
        this.sim.request({ type: "join", id: human, name });
      } else {
        const n = ++cpuCount[team];
        const name = `CPU ${team === "red" ? "R" : "B"}${n}`;
        this.sim.request({ type: "join", id: `${BOT_PREFIX}local-${i}`, name, cpuTeam: team });
      }
    }

    if (setup.mode !== "practice") this.sim.request({ type: "start", minutes: setup.minutes });
    this.pending = this.sim.events();
  }

  /** Applica gli input umani presenti e avanza di un tick. */
  step(inputs: { p1?: Input; p2?: Input }): GameEvent[] {
    if (inputs.p1) this.sim.input(P1, inputs.p1);
    if (inputs.p2) this.sim.input(P2, inputs.p2);
    this.sim.tick();
    return this.sim.events();
  }

  /** Eventi prodotti fuori dai tick, come il fischio d'inizio. */
  drain(): GameEvent[] {
    const events = this.pending;
    this.pending = [];
    return events;
  }

  get state(): StateView {
    return this.sim.view().state;
  }

  render(): RenderState {
    const view = this.sim.view();
    const s = view.state;
    const bots = new Set(view.bots);
    return {
      ball: { x: s.ball.x, y: s.ball.y },
      players: s.players.map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        x: p.x,
        y: p.y,
        k: p.input.kick,
        away: p.away,
        bot: bots.has(p.id),
      })),
      score: [s.score.red, s.score.blue],
      match: s.match,
      phase: s.phase,
      kickoffTeam: s.kickoffTeam,
      time: Math.ceil(s.timeLeft / TICK_RATE),
      golden: s.golden,
    };
  }

  report(): MatchReport | null {
    const state = this.state;
    const summary = state.summary;
    if (state.match !== "ended" || !summary) return null;
    return {
      ...summary,
      score: [...summary.score],
      goals: [...summary.goals],
      players: summary.players.map((p) => ({ ...p, bot: p.id.startsWith(BOT_PREFIX) })),
    };
  }
}
