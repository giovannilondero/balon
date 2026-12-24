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

/** Uno spostamento più piccolo, in unità di campo, non merita un nuovo frame. */
const STILL = 0.01;
/** Tick di vita di un'increspatura, gli stessi di Arena.flash. */
const RIPPLE_STEPS = 19;

type Value = string | number | boolean | null;

/** Tutto ciò che decide i pixel di un frame, a parte increspature e festa. */
interface PaintKey {
  /** Da confrontare con tolleranza: palla e giocatori, x e y alternate. */
  positions: number[];
  exact: Value[];
}

/** Appiattisce una vista: così ogni suo campo, anche futuro, entra nel confronto. */
function flatten(value: unknown, into: Value[]) {
  if (typeof value !== "object" || value === null) {
    into.push(value as Value);
    return;
  }
  if (Array.isArray(value)) into.push(value.length);
  for (const item of Object.values(value)) flatten(item, into);
}

function paintKey(
  mode: "online" | "local",
  ball: { x: number; y: number },
  players: ScenePlayer[],
  scorer: string,
  frame?: LocalFrame,
): PaintKey {
  const positions = [ball.x, ball.y];
  // L'ordine dei giocatori conta: decide i numeri di maglia.
  const exact: Value[] = [mode, scorer, players.length];
  for (const p of players) {
    positions.push(p.x, p.y);
    exact.push(p.team, p.own, p.armed, p.away, p.name);
  }
  if (frame) {
    exact.push(frame.duo);
    flatten(frame.hud, exact);
    flatten(frame.overlay, exact);
  }
  return { positions, exact };
}

function sameKey(a: PaintKey, b: PaintKey) {
  return a.exact.length === b.exact.length
    && a.positions.length === b.positions.length
    && a.exact.every((value, i) => value === b.exact[i])
    && a.positions.every((value, i) => Math.abs(value - b.positions[i]) <= STILL);
}

export class GameScene {
  private readonly surface: Surface;
  private readonly arena = new Arena();
  private scorer = "";
  private phase: RenderState["phase"] = "play";
  private accumulated = 0;
  /** L'ultimo frame disegnato. null: il prossimo va disegnato comunque. */
  private last: PaintKey | null = null;
  /** Tick che mancano alla fine dell'ultima increspatura. */
  private rippling = 0;
  private paintedValue = 0;
  private restingValue = false;
  /** Lo stadio fuori schermo è andato perso: va rifatto prima del prossimo frame. */
  private stale = false;

  /** Chiede un frame a chi anima la scena, che potrebbe essersi fermato. */
  requestFrame: () => void = () => {};

  /** Aspetta le facce: i cartelloni dello stadio hanno del testo. */
  static async create(canvas: HTMLCanvasElement) {
    await loadFaces();
    const scene: GameScene = new GameScene(createSurface(canvas, () => scene.restored()));
    // Dopo l'ascoltatore di createSurface, che butta le larghezze misurate
    // con la faccia di ripiego.
    document.fonts.addEventListener("loadingdone", () => scene.invalidate());
    return scene;
  }

  /** Per i test basta una Surface qualsiasi; nel browser si passa da create(). */
  constructor(surface: Surface) {
    this.surface = surface;
    provide(this.surface, stadium);
  }

  /** Frame disegnati finora, senza quelli saltati perché identici. */
  get painted() {
    return this.paintedValue;
  }

  /** Pausa o referto già sullo schermo: finché nulla lo tocca, l'animazione può fermarsi. */
  get resting() {
    return this.restingValue;
  }

  /** Il prossimo frame va disegnato anche se nulla sembra cambiato. */
  invalidate() {
    this.last = null;
    this.restingValue = false;
    this.requestFrame();
  }

  /**
   * I canvas sono tornati vuoti. Lo stadio si rifà una volta sola, al prossimo
   * frame, anche se l'avviso arriva da tutti e tre.
   */
  restored() {
    this.stale = true;
    this.invalidate();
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
    this.rippling = 0;
    this.invalidate();
  }

  /** Increspatura di un tiro (bianca) o di un palo (gialla). */
  flash(x: number, y: number, post: boolean) {
    this.arena.flash(x, y, post);
    this.rippling = RIPPLE_STEPS;
    this.invalidate();
  }

  /** `scorer` segue la squadra nel cartellone: un nome, "#3" oppure "". */
  goal(team: Team, own: boolean, scorer: string) {
    this.scorer = scorer;
    this.arena.goal(team, own);
    this.invalidate();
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
    this.restingValue = false;
    this.paint(paintKey("online", state.ball, players, this.scorer), () => {
      this.arena.paint(state.ball, players, { italian, local: false });
      if (this.arena.celebration > 0) this.arena.banner(italian, this.scorer);
    });
  }

  /** Frame di una partita locale: campo, tabellone e l'eventuale pannello. */
  local(frame: LocalFrame) {
    this.settle(frame.state, frame.steps);
    const players = this.locals(frame.state);
    const overlay = frame.overlay;
    this.paint(paintKey("local", frame.state.ball, players, this.scorer, frame), () => {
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
    // In pausa gli effetti sono fermi. Sotto il referto invece finiscono di sfumare.
    this.restingValue = overlay.page === "pause" || (overlay.page === "report" && !this.animating);
  }

  /** La partita dimostrativa ingrandita dietro al menu. */
  title(state: RenderState, steps: number) {
    this.fade(steps);
    this.restingValue = false;
    const players = this.locals(state);
    // La camera si muove anche a dischi fermi: qui non si salta mai un frame.
    this.paint(null, () => this.arena.title(state.ball, players, { italian, local: false }));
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

  /** Un'increspatura o la festa sono ancora in corso. */
  private get animating() {
    return this.rippling > 0 || this.arena.celebration > 0;
  }

  /**
   * Disegna, a meno che il frame sia identico all'ultimo disegnato. Un frame
   * saltato non tocca l'arena: la palla rotola dall'ultima posizione disegnata.
   */
  private paint(key: PaintKey | null, body: () => void) {
    const animating = this.animating;
    if (key && !animating && this.last && sameKey(this.last, key)) return;
    if (this.stale) {
      this.stale = false;
      provide(this.surface, stadium);
    }
    provide(this.surface, body);
    this.paintedValue += 1;
    // Un frame con effetti non fa testo: finiti quelli, ne serve uno pulito.
    this.last = animating ? null : key;
  }

  private fade(steps: number) {
    this.arena.fade(steps);
    this.rippling = Math.max(0, this.rippling - steps);
  }

  /** Gira anche sui frame saltati: fa invecchiare gli effetti. */
  private settle(state: RenderState, steps: number) {
    this.fade(steps);
    // Al calcio d'inizio la festa è finita, anche se il contatore non è a zero.
    if (this.phase === "goal" && state.phase !== "goal") this.arena.celebration = 0;
    this.phase = state.phase;
  }
}
