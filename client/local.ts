// Partita offline nel browser: input tastiera/touch, passi fissi a 60 Hz,
// interpolazione visiva, pagine sul canvas e aree cliccabili nel DOM.

import { Keyboard } from "@typeonce/ritmo-browser";
import { TICK_RATE, type GameEvent, type Input } from "../shared/game.ts";
import type { MatchReport } from "../shared/protocol.ts";
import type { RenderState } from "./predict.ts";
import { LocalMatch, type LocalSetup } from "./local-match.ts";
import { expand, onSoundChange, prepare, soundOn, toggleSound } from "./prefs.ts";
import { lang, t } from "./i18n.ts";
import type { GameScene, LocalFrame, LocalOverlay } from "./scene.ts";
import type { Hover, HudView } from "./paint/hud.ts";
import type { Choice } from "./paint/panels.ts";
import { reportView } from "./local-view.ts";
import { $ } from "./dom.ts";

const STEP = 1 / TICK_RATE;
const MAX_STEPS = 5;
const GOAL_STEPS = 90;
const DEMO_SKIP = 305;

const text = (en: string, it: string) => (lang === "it" ? it : en);

const soloKeys = {
  up: [Keyboard.code("KeyW"), Keyboard.code("ArrowUp")],
  down: [Keyboard.code("KeyS"), Keyboard.code("ArrowDown")],
  left: [Keyboard.code("KeyA"), Keyboard.code("ArrowLeft")],
  right: [Keyboard.code("KeyD"), Keyboard.code("ArrowRight")],
  kick: [Keyboard.code("Space"), Keyboard.code("KeyX")],
} as const;

const duoKeys = {
  p1Up: [Keyboard.code("KeyW")],
  p1Down: [Keyboard.code("KeyS")],
  p1Left: [Keyboard.code("KeyA")],
  p1Right: [Keyboard.code("KeyD")],
  p1Kick: [Keyboard.code("Space"), Keyboard.code("KeyX")],
  p2Up: [Keyboard.code("ArrowUp")],
  p2Down: [Keyboard.code("ArrowDown")],
  p2Left: [Keyboard.code("ArrowLeft")],
  p2Right: [Keyboard.code("ArrowRight")],
  p2Kick: [Keyboard.code("Enter"), Keyboard.code("ControlRight")],
} as const;

type Page = "play" | "pause" | "goal" | "report";
type Action = "pause" | "sound" | "full" | "resume" | "restart" | "menu" | "rematch" | "skip";

interface ActionBox {
  action: Action;
  x: number;
  y: number;
  w: number;
  h: number;
}

const PAGES: Record<Page, ActionBox[]> = {
  play: [
    { action: "pause", x: 1424, y: 26, w: 142, h: 60 },
    { action: "sound", x: 1280, y: 26, w: 60, h: 60 },
    { action: "full", x: 1352, y: 26, w: 60, h: 60 },
  ],
  pause: [
    { action: "resume", x: 590, y: 380, w: 420, h: 70 },
    { action: "restart", x: 590, y: 465, w: 420, h: 70 },
    { action: "menu", x: 590, y: 550, w: 420, h: 70 },
  ],
  goal: [{ action: "skip", x: 0, y: 0, w: 1600, h: 900 }],
  report: [
    { action: "rematch", x: 484, y: 673, w: 302, h: 70 },
    { action: "menu", x: 814, y: 673, w: 302, h: 70 },
  ],
};

const toAxis = (v: number) =>
  Math.round(Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)) * 100);

function actionLabel(action: Action): string {
  switch (action) {
    case "pause": return text("Pause", "Pausa");
    case "resume": return text("Resume", "Riprendi");
    case "restart": return text("Restart", "Ricomincia");
    case "menu": return text("Main menu", "Menù");
    case "rematch": return t("sum.rematch");
    case "skip": return text("Show results", "Mostra risultati");
    case "full": return t("hud.fullscreen");
    case "sound": return t(soundOn() ? "hud.audio.on" : "hud.audio.off");
  }
}

function choiceOf(action: Action): Choice {
  if (action === "resume") return "resume";
  if (action === "restart" || action === "rematch") return "rematch";
  if (action === "menu") return "menu";
  return "none";
}

export class LocalGame {
  onEvent: (e: GameEvent) => void = () => {};
  onMenu: () => void = () => {};

  private readonly touch: boolean;
  private readonly scene: GameScene;
  private match: LocalMatch | null = null;
  private setupValue: LocalSetup | null = null;
  private pausedValue = false;
  private acc = 0;
  private prevFrame: RenderState | null = null;
  private curFrame: RenderState | null = null;
  private lastState: RenderState | null = null;
  private page: Page = "play";
  private selected: Choice = "none";
  private hover: Hover = "none";
  private renderedPage: Page | null = null;
  private goalSteps = 0;
  private demo: LocalMatch | null = null;
  private demoAcc = 0;
  private demoPrev: RenderState | null = null;
  private demoCur: RenderState | null = null;
  private stick = { x: 0, y: 0 };
  private touchKick = false;
  private latch1 = false;
  private latch2 = false;
  private solo: Keyboard.Actions<typeof soloKeys> | null = null;
  private duo: Keyboard.Actions<typeof duoKeys> | null = null;

  constructor(touch: boolean, scene: GameScene) {
    this.touch = touch;
    this.scene = scene;
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("blur", this.autoPause);
    document.addEventListener("visibilitychange", this.onVisibility);
    onSoundChange(() => {
      this.syncSound();
      this.scene.requestFrame();
    });
    this.syncUi();
  }

  get active(): boolean {
    return this.match !== null;
  }

  get setup(): LocalSetup | null {
    return this.setupValue;
  }

  get paused(): boolean {
    return this.pausedValue;
  }

  start(setup: LocalSetup) {
    prepare(this.touch);
    this.stop();
    this.setupValue = setup;
    this.match = new LocalMatch(setup);
    const frame = this.match.render();
    this.prevFrame = frame;
    this.curFrame = frame;
    this.lastState = frame;
    this.attachKeyboard(setup.mode);
    this.syncUi();
    this.scene.requestFrame();
  }

  restart() {
    const setup = this.setupValue;
    if (!setup) return;
    this.scene.reset();
    this.start(setup);
  }

  stop() {
    this.detachKeyboard();
    this.match = null;
    this.setupValue = null;
    this.pausedValue = false;
    this.acc = 0;
    this.prevFrame = null;
    this.curFrame = null;
    this.lastState = null;
    this.page = "play";
    this.selected = "none";
    this.hover = "none";
    this.goalSteps = 0;
    this.clearDemo();
    this.resetInput();
    this.syncUi();
    this.scene.requestFrame();
  }

  /** Il menu torna in campo: la prossima demo riparte da zero. */
  clearDemo() {
    this.demo = null;
    this.demoAcc = 0;
    this.demoPrev = null;
    this.demoCur = null;
  }

  pause() {
    const match = this.match;
    if (!match || this.pausedValue || match.state.match === "ended") return;
    this.pausedValue = true;
    this.resetInput();
    this.page = "pause";
    this.syncUi();
  }

  resume() {
    if (!this.pausedValue) return;
    this.pausedValue = false;
    this.page = "play";
    this.syncUi();
    this.scene.requestFrame();
  }

  setStick(x: number, y: number) {
    this.stick.x = Math.max(-1, Math.min(1, Number.isFinite(x) ? x : 0));
    this.stick.y = Math.max(-1, Math.min(1, Number.isFinite(y) ? y : 0));
  }

  setKick(down: boolean) {
    if (down && !this.touchKick) this.latch1 = true;
    this.touchKick = down;
  }

  frame(dt: number) {
    const match = this.match;
    if (!match) {
      this.frameDemo(dt);
      return;
    }

    this.processEvents(match.drain());
    if (this.match !== match) return;

    let state: RenderState;
    let steps = 0;
    if (this.pausedValue) {
      state = this.lastState ?? match.render();
    } else {
      this.acc += Math.max(0, dt);
      while (this.acc >= STEP && steps < MAX_STEPS && this.match === match) {
        this.acc -= STEP;
        steps += 1;
        // A partita finita la simulazione si ferma, ma la festa continua a sfumare.
        if (match.state.match === "ended") continue;
        const inputs = this.readInputs();
        const events = match.step(inputs);
        this.prevFrame = this.curFrame;
        this.curFrame = match.render();
        this.latch1 = false;
        this.latch2 = false;
        this.processEvents(events);
        if (this.match !== match) return;
      }
      // Un frame troppo lungo non deve accumulare ritardo da smaltire nei frame seguenti.
      if (this.acc >= STEP) this.acc = 0;
      if (this.match !== match) return;
      const ended = match.state.match === "ended";
      const cur = this.curFrame ?? match.render();
      state = ended ? cur : this.interpolate(this.prevFrame ?? cur, cur, Math.min(1, this.acc / STEP));
      this.lastState = state;
      if (ended) this.handleEnded(steps);
    }

    this.syncUi();
    if (this.match !== match) return;
    const report = match.report();
    this.scene.local(this.makeFrame(match, state, steps, report));
  }

  private handleEnded(steps: number) {
    if (this.page === "play") {
      this.page = this.scene.celebration > 0 ? "goal" : "report";
      this.goalSteps = 0;
    }
    if (this.page === "goal") {
      this.goalSteps += steps;
      if (this.goalSteps >= GOAL_STEPS) this.page = "report";
    }
  }

  private makeFrame(
    match: LocalMatch,
    state: RenderState,
    steps: number,
    report: MatchReport | null,
  ): LocalFrame {
    const setup = match.setup;
    const italian = lang === "it";
    const hud: HudView = {
      italian,
      kind: setup.mode,
      size: setup.size,
      sound: soundOn(),
      hover: this.hover,
      warmup: state.match === "warmup",
      red: state.score[0],
      blue: state.score[1],
      golden: state.golden,
      remaining: state.time * 60,
      kickoff: state.phase === "kickoff" ? state.kickoffTeam : null,
    };
    let overlay: LocalOverlay;
    if (this.page === "play") overlay = { page: "play" };
    else if (this.page === "goal") overlay = { page: "goal" };
    else if (this.page === "pause") overlay = { page: "pause", selected: this.selected };
    else if (report) overlay = { page: "report", view: reportView(report, setup, italian, this.selected) };
    else overlay = { page: "goal" };
    return { state, steps, duo: setup.mode === "duo", hud, overlay };
  }

  private processEvents(events: GameEvent[]) {
    const match = this.match;
    if (!match) return;
    for (const e of events) {
      if (e.type === "kick") {
        this.scene.flash(e.x, e.y, false);
      } else if (e.type === "post") {
        this.scene.flash(e.x, e.y, true);
      } else if (e.type === "goal") {
        const players = match.state.players;
        const scorer = e.scorer === null ? undefined : players.find((p) => p.id === e.scorer);
        let own = false;
        let shirt = "";
        if (scorer) {
          own = scorer.team !== e.team;
          const mates = players.filter((p) => p.team === scorer.team);
          shirt = "#" + (mates.findIndex((p) => p.id === scorer.id) + 1);
        }
        this.scene.goal(e.team, own, shirt);
      }
      this.onEvent(e);
    }
  }

  private interpolate(prev: RenderState, cur: RenderState, alpha: number): RenderState {
    const before = new Map(prev.players.map((p) => [p.id, p]));
    return {
      ...cur,
      ball: {
        x: prev.ball.x + (cur.ball.x - prev.ball.x) * alpha,
        y: prev.ball.y + (cur.ball.y - prev.ball.y) * alpha,
      },
      players: cur.players.map((p) => {
        const from = before.get(p.id);
        if (!from) return p;
        return {
          ...p,
          x: from.x + (p.x - from.x) * alpha,
          y: from.y + (p.y - from.y) * alpha,
        };
      }),
    };
  }

  private frameDemo(dt: number) {
    if (!this.demo) this.startDemo();
    const match = this.demo!;
    this.demoAcc += Math.max(0, dt);
    let steps = 0;
    while (this.demoAcc >= STEP && steps < MAX_STEPS) {
      this.demoAcc -= STEP;
      steps += 1;
      if (match.state.match === "ended") continue;
      const events = match.step({});
      this.demoPrev = this.demoCur;
      this.demoCur = match.render();
      for (const e of events) {
        if (e.type === "kick") this.scene.flash(e.x, e.y, false);
        else if (e.type === "post") this.scene.flash(e.x, e.y, true);
      }
      this.scene.track(match.state.ball);
    }
    if (this.demoAcc >= STEP) this.demoAcc = 0;
    if (match.state.match === "ended") this.startDemo();
    const alpha = Math.min(1, this.demoAcc / STEP);
    const state = this.interpolate(this.demoPrev ?? this.demoCur!, this.demoCur!, alpha);
    this.scene.title(state, steps);
  }

  private startDemo() {
    const match = new LocalMatch({ mode: "watch", size: 3, level: "hard", minutes: 2 }, 42);
    match.drain();
    for (let i = 0; i < DEMO_SKIP && match.state.match !== "ended"; i++) {
      const events = match.step({});
      for (const e of events) {
        if (e.type === "kick") this.scene.flash(e.x, e.y, false);
        else if (e.type === "post") this.scene.flash(e.x, e.y, true);
      }
      this.scene.track(match.state.ball);
    }
    const frame = match.render();
    this.demo = match;
    this.demoPrev = frame;
    this.demoCur = frame;
    this.demoAcc = 0;
  }

  private readInputs(): { p1?: Input; p2?: Input } {
    const mode = this.setupValue?.mode;
    if (!mode || mode === "watch") return {};

    if (mode === "duo") {
      const keys = this.duo?.snapshot().actions;
      if (!keys) return {};
      return {
        p1: this.inputFor(keys.p1Kick, keys.p1Left.held, keys.p1Right.held, keys.p1Up.held, keys.p1Down.held, true, 1),
        p2: this.inputFor(keys.p2Kick, keys.p2Left.held, keys.p2Right.held, keys.p2Up.held, keys.p2Down.held, false, 2),
      };
    }

    const keys = this.solo?.snapshot().actions;
    if (!keys) return {};
    return {
      p1: this.inputFor(keys.kick, keys.left.held, keys.right.held, keys.up.held, keys.down.held, true, 1),
    };
  }

  private inputFor(
    kickKey: { readonly held: boolean; readonly pressed: boolean },
    left: boolean,
    right: boolean,
    up: boolean,
    down: boolean,
    touch: boolean,
    player: 1 | 2,
  ): Input {
    const kx = Number(right) - Number(left);
    const ky = Number(down) - Number(up);
    const keys = kx !== 0 || ky !== 0;
    const x = keys ? kx : touch ? this.stick.x : 0;
    const y = keys ? ky : touch ? this.stick.y : 0;
    const latch = player === 1 ? this.latch1 : this.latch2;
    if (kickKey.pressed) {
      if (player === 1) this.latch1 = true;
      else this.latch2 = true;
    }
    const kick = kickKey.held || kickKey.pressed || latch || (touch && this.touchKick);
    return { mx: toAxis(x), my: toAxis(y), kick };
  }

  private attachKeyboard(mode: LocalSetup["mode"]) {
    this.detachKeyboard();
    if (mode === "duo") this.duo = Keyboard.actions(window, duoKeys);
    else if (mode !== "watch") this.solo = Keyboard.actions(window, soloKeys);
  }

  private detachKeyboard() {
    this.solo?.dispose();
    this.duo?.dispose();
    this.solo = null;
    this.duo = null;
  }

  private resetInput() {
    this.stick.x = 0;
    this.stick.y = 0;
    this.touchKick = false;
    this.latch1 = false;
    this.latch2 = false;
  }

  private syncUi() {
    const root = $("local-actions");
    const status = $("local-status");
    const match = this.match;
    if (!match) {
      root.hidden = true;
      if (this.renderedPage !== null) {
        this.renderedPage = null;
        root.replaceChildren();
        root.removeAttribute("data-page");
      }
      $("touch").hidden = true;
      if (status.textContent) status.textContent = "";
      return;
    }

    if (this.renderedPage !== this.page) {
      const page = this.page;
      this.renderedPage = page;
      this.hover = "none";
      if (page === "pause") this.selected = "resume";
      else if (page === "report") this.selected = "rematch";
      else this.selected = "none";
      root.hidden = false;
      root.dataset.page = page;
      root.replaceChildren(...PAGES[page].map((box) => this.makeButton(box)));
      if (page === "pause" || page === "report") {
        root.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
      }
      this.syncSound();
    } else if (root.hidden) {
      root.hidden = false;
    }

    let textStatus = "";
    if (this.page === "pause") {
      textStatus = text("Pause", "Pausa");
    } else if (this.page === "report") {
      const report = match.report();
      if (report) {
        textStatus = t("clock.final") + " · " + t("team.red") + " " + report.score[0]
          + " – " + report.score[1] + " " + t("team.blue") + " · " + t("sum.possession")
          + " " + report.possessionRed + "%";
      }
    }
    if (status.textContent !== textStatus) status.textContent = textStatus;
    $("touch").hidden = !(this.touch && this.page === "play" && match.setup.mode !== "watch");
  }

  private makeButton(box: ActionBox): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = box.action;
    if (box.action === "sound") {
      const on = soundOn();
      button.setAttribute("aria-label", actionLabel("sound"));
      button.setAttribute("aria-pressed", String(on));
    } else {
      button.setAttribute("aria-label", actionLabel(box.action));
    }
    button.style.left = box.x / 16 + "%";
    button.style.top = box.y / 9 + "%";
    button.style.width = box.w / 16 + "%";
    button.style.height = box.h / 9 + "%";
    button.addEventListener("pointerenter", () => this.highlight(box.action));
    button.addEventListener("focus", () => this.highlight(box.action));
    if (this.page === "play") {
      button.addEventListener("pointerleave", () => {
        this.hover = "none";
      });
    }
    button.addEventListener("click", () => {
      button.blur();
      this.act(box.action);
    });
    return button;
  }

  private highlight(action: Action) {
    if (this.page === "play") {
      if (action === "pause" || action === "sound" || action === "full") this.hover = action;
    } else if (this.page === "pause" || this.page === "report") {
      const choice = choiceOf(action);
      if (choice !== "none") this.selected = choice;
    }
    this.scene.requestFrame();
  }

  private syncSound() {
    const button = $("local-actions").querySelector<HTMLButtonElement>('[data-action="sound"]');
    if (!button) return;
    const on = soundOn();
    button.setAttribute("aria-label", t(on ? "hud.audio.on" : "hud.audio.off"));
    button.setAttribute("aria-pressed", String(on));
  }

  private act(action: Action) {
    switch (action) {
      case "pause": this.pause(); return;
      case "resume": this.resume(); return;
      case "restart":
      case "rematch": this.restart(); return;
      case "menu": this.toMenu(); return;
      case "skip": this.skipGoal(); return;
      case "sound": toggleSound(); return;
      case "full": void expand(); return;
    }
  }

  private skipGoal() {
    if (this.page !== "goal") return;
    this.page = "report";
    this.syncUi();
  }

  private toMenu() {
    if (!this.match) return;
    this.stop();
    this.onMenu();
  }

  private onKey = (e: KeyboardEvent) => {
    const match = this.match;
    if (!match) return;
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
      return;
    }
    const focused = document.activeElement;
    if ((e.code === "Enter" || e.code === "Space") && focused instanceof HTMLButtonElement) return;

    if (this.page === "goal") {
      if (e.code === "Escape" || e.code === "KeyP" || e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        this.skipGoal();
      }
      return;
    }
    const back = e.code === "Escape" || e.code === "KeyP";
    if (this.page === "play") {
      if (back) this.pause();
      return;
    }
    if (e.code === "KeyR") return this.restart();
    if (back) {
      if (this.page === "pause") this.resume();
      else this.toMenu();
      return;
    }
    if (e.code === "ArrowDown" || e.code === "ArrowUp" || e.code === "ArrowLeft" || e.code === "ArrowRight") {
      e.preventDefault();
      const items = [...$("local-actions").querySelectorAll<HTMLButtonElement>("button")];
      if (!items.length) return;
      const current = items.indexOf(focused as HTMLButtonElement);
      const delta = e.code === "ArrowUp" || e.code === "ArrowLeft" ? -1 : 1;
      const next = current < 0
        ? delta === 1 ? 0 : items.length - 1
        : (current + delta + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    }
  };

  private autoPause = () => {
    const match = this.match;
    if (match && !this.pausedValue && match.state.match !== "ended") this.pause();
  };

  private onVisibility = () => {
    if (document.visibilityState === "hidden") this.autoPause();
    // Al ritorno il browser può aver buttato il contenuto del canvas.
    else this.scene.invalidate();
  };
}
