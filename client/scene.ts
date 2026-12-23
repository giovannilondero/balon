// La scena di gioco: un canvas 2D a 1600 × 900 su cui il painter disegna
// stadio, dischi, palla e, nelle partite locali, anche tabellone e pannelli.

import type { Team } from "../shared/game.ts";
import type { RenderState } from "./predict.ts";
import { lang } from "./i18n.ts";
import { Arena, type ScenePlayer } from "./paint/arena.ts";
import { provide, type Surface } from "./paint/draw.ts";
import { hud, type HudView } from "./paint/hud.ts";
import { pausePanel, report, type Choice, type ReportView } from "./paint/panels.ts";
import { stadium } from "./paint/pitch.ts";
import { createSurface, loadFaces } from "./paint/surface.ts";

/** Cosa copre il campo in una partita locale. */
export type LocalOverlay =
  | { page: "play" }
  /** L'ultimo gol prima dei risultati: solo la festa. */
  | { page: "goal" }
  | { page: "pause"; selected: Choice }
  | { page: "report"; view: ReportView };

export interface LocalFrame {
  state: RenderState;
  /** Passi di simulazione trascorsi dall'ultimo frame: 0 in pausa. */
  steps: number;
  /** Due persone sulla stessa tastiera: targhette P1 / P2. */
  duo: boolean;
  hud: HudView;
  overlay: LocalOverlay;
}

const italian = lang === "it";

export class GameScene {
  private readonly surface: Surface;
  private readonly arena = new Arena();
  private scorer = "";
  private phase: RenderState["phase"] = "play";
  private accumulated = 0;

  /** Aspetta le facce: i cartelloni dello stadio hanno del testo. */
  static async create(canvas: HTMLCanvasElement) {
    await loadFaces();
    return new GameScene(canvas);
  }

  private constructor(canvas: HTMLCanvasElement) {
    this.surface = createSurface(canvas);
    provide(this.surface, stadium);
  }

  /** Tick di festa rimasti dopo un gol. */
  get celebration() {
    return this.arena.celebration;
  }

  /** Una partita nuova non eredita rotazione, increspature e festa. */
  reset() {
    this.arena.reset();
    this.scorer = "";
    this.phase = "play";
    this.accumulated = 0;
  }

  /** Increspatura di un tiro (bianca) o di un palo (gialla). */
  flash(x: number, y: number, post: boolean) {
    this.arena.flash(x, y, post);
  }

  /** `scorer` segue la squadra nel cartellone: un nome, "#3" oppure "". */
  goal(team: Team, own: boolean, scorer: string) {
    this.scorer = scorer;
    this.arena.goal(team, own);
  }

  /** Un passo della camera lenta che segue la palla dietro al menu. */
  track(ball: { x: number; y: number }) {
    this.arena.track(ball);
  }

  /** Frame di una stanza: i tempi arrivano dal server, qui si sfumano solo gli effetti. */
  online(state: RenderState, meId: string | null, dt: number) {
    this.accumulated += Math.min(0.125, dt) * 60;
    const steps = Math.floor(this.accumulated);
    this.accumulated -= steps;
    this.settle(state, Math.min(steps, 8));
    const players = state.players.map((p): ScenePlayer => ({
      x: p.x,
      y: p.y,
      team: p.team,
      own: p.id === meId,
      armed: p.k,
      away: p.away,
      name: p.id === meId || p.bot ? "" : p.name + (p.away ? " ···" : ""),
    }));
    provide(this.surface, () => {
      this.arena.paint(state.ball, players, { italian, local: false });
      if (this.arena.celebration > 0) this.arena.banner(italian, this.scorer);
    });
  }

  /** Frame di una partita locale: campo, tabellone e l'eventuale pannello. */
  local(frame: LocalFrame) {
    this.settle(frame.state, frame.steps);
    const players = this.locals(frame.state);
    const overlay = frame.overlay;
    provide(this.surface, () => {
      this.arena.paint(frame.state.ball, players, { italian, local: frame.duo });
      hud(frame.hud);
      if (overlay.page === "goal" || (overlay.page === "play" && this.arena.celebration > 0)) {
        this.arena.banner(italian, this.scorer);
      } else if (overlay.page === "pause") {
        pausePanel(italian, overlay.selected);
      } else if (overlay.page === "report") {
        report(overlay.view);
      }
    });
  }

  /** La partita dimostrativa ingrandita dietro al menu. */
  title(state: RenderState, steps: number) {
    this.arena.fade(steps);
    const players = this.locals(state);
    provide(this.surface, () => this.arena.title(state.ball, players, { italian, local: false }));
  }

  private locals(state: RenderState) {
    return state.players.map((p): ScenePlayer => ({
      x: p.x,
      y: p.y,
      team: p.team,
      own: !p.bot,
      armed: p.k,
      away: false,
      name: "",
    }));
  }

  private settle(state: RenderState, steps: number) {
    this.arena.fade(steps);
    // Al calcio d'inizio la festa è finita, anche se il contatore non è a zero.
    if (this.phase === "goal" && state.phase !== "goal") this.arena.celebration = 0;
    this.phase = state.phase;
  }
}
