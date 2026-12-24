// Un frame identico all'ultimo disegnato non va ridisegnato. Qui gira la vera
// GameScene su una Surface finta, e LocalGame su un DOM ridotto all'osso.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { LocalFrame, LocalOverlay } from "../client/scene.ts";
import type { RenderPlayer, RenderState } from "../client/predict.ts";
import type { HudView } from "../client/paint/hud.ts";
import type { ReportView } from "../client/paint/panels.ts";
import { WHITE, type Surface } from "../client/paint/draw.ts";
import { labels, textWidth, type Op } from "./recorder.ts";

class FakeElement extends EventTarget {
  hidden = false;
  textContent = "";
  tagName = "BUTTON";
  type = "";
  lang = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  items: FakeElement[] = [];
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  replaceChildren(...items: FakeElement[]) {
    this.items = items;
  }
  querySelector(selector: string) {
    const action = /data-action="(\w+)"/.exec(selector)?.[1];
    return this.items.find((item) => !action || item.dataset.action === action) ?? null;
  }
  focus() {
    this.dispatchEvent(new Event("focus"));
  }
  blur() {}
}

class FakeDocument extends EventTarget {
  documentElement = new FakeElement();
  activeElement = null;
  visibilityState: "visible" | "hidden" = "visible";
  elements = new Map<string, FakeElement>();
  getElementById(id: string) {
    let element = this.elements.get(id);
    if (!element) this.elements.set(id, (element = new FakeElement()));
    return element;
  }
  createElement() {
    return new FakeElement();
  }
}

const win = new EventTarget();
const doc = new FakeDocument();
const storage = new Map<string, string>([["balon:lang", "en"], ["balon:sound", "off"]]);
for (const [name, value] of Object.entries({
  window: win,
  document: doc,
  HTMLButtonElement: FakeElement,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  },
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

// i18n legge la lingua appena caricato: il DOM finto deve esistere già.
const { GameScene } = await import("../client/scene.ts");
const { LocalGame } = await import("../client/local.ts");
const { toggleSound } = await import("../client/prefs.ts");

function makeScene() {
  let ops: Op[] = [];
  const surface = new Proxy({} as Surface, {
    get: (_, name: string) => name === "width"
      ? textWidth
      : (...args: (number | string)[]) => void ops.push([name, ...args]),
  });
  const scene = new GameScene(surface);
  return {
    scene,
    /** Quanti frame ha disegnato body, e con quali operazioni. */
    during(body: () => void) {
      ops = [];
      const before = scene.painted;
      body();
      const painted = scene.painted - before;
      assert.equal(ops.length > 0, painted > 0, "il contatore segue le operazioni");
      return { painted, ops };
    },
  };
}

const DT = 1 / 60;

const player = (id: string, over: Partial<RenderPlayer> = {}): RenderPlayer => ({
  id, name: id, team: "red", x: 0, y: 0, k: false, away: false, bot: false, ...over,
});

const state = (over: Partial<RenderState> = {}): RenderState => ({
  ball: { x: 10, y: 20 },
  players: [player("a", { x: -100 }), player("b", { x: 100, team: "blue" }), player("c", { y: 90 })],
  score: [0, 0],
  match: "warmup",
  phase: "play",
  kickoffTeam: "red",
  time: 0,
  golden: false,
  ...over,
});

const withPlayer = (over: Partial<RenderPlayer>, base = state()): RenderState => ({
  ...base,
  players: base.players.map((p, i) => i === 1 ? { ...p, ...over } : p),
});

const hud: HudView = {
  italian: false, kind: "solo", size: 3, sound: true, hover: "none", warmup: false,
  red: 2, blue: 1, golden: false, remaining: 600, kickoff: null,
};

const view: ReportView = {
  italian: false, red: 3, blue: 1, seconds: 125, goldenGoal: false, share: 52,
  rows: [
    { team: "red", label: "You", mvp: true, goals: 2, own: 0, kicks: 10, touches: 20 },
    { team: "blue", label: "CPU 1", mvp: false, goals: 1, own: 0, kicks: 8, touches: 15 },
  ],
  last: { own: false, second: 125, team: "red", who: "You" },
  selected: "rematch",
};

const frame = (over: Partial<LocalFrame> = {}): LocalFrame => ({
  state: state(), steps: 1, duo: false, hud, overlay: { page: "play" }, ...over,
});

/** Da `from` a `to` un solo frame; poi nessuno finché resta uguale. */
function onlineChange(name: string, to: RenderState, me = "a", from = state()) {
  test(`online: ${name}`, () => {
    const { scene, during } = makeScene();
    scene.online(from, "a", DT);
    assert.equal(during(() => scene.online(structuredClone(from), "a", DT)).painted, 0);
    assert.equal(during(() => {
      for (let i = 0; i < 5; i++) scene.online(structuredClone(to), me, DT);
    }).painted, 1);
  });
}

function localChange(name: string, to: LocalFrame, from = frame()) {
  test(`locale: ${name}`, () => {
    const { scene, during } = makeScene();
    scene.local(from);
    assert.equal(during(() => scene.local(structuredClone(from))).painted, 0);
    assert.equal(during(() => {
      for (let i = 0; i < 5; i++) scene.local(structuredClone(to));
    }).painted, 1);
  });
}

describe("ogni campo che si vede fa ridisegnare una volta", () => {
  onlineChange("palla x", state({ ball: { x: 10.02, y: 20 } }));
  onlineChange("palla y", state({ ball: { x: 10, y: 20.02 } }));
  onlineChange("giocatore x", withPlayer({ x: 100.02 }));
  onlineChange("giocatore y", withPlayer({ y: 0.02 }));
  onlineChange("squadra", withPlayer({ team: "red" }));
  onlineChange("tiro premuto", withPlayer({ k: true }));
  onlineChange("nome", withPlayer({ name: "z" }));
  // Per il proprio disco il nome non c'è: resta solo il campo away.
  onlineChange("assente", {
    ...state(), players: state().players.map((p) => p.id === "a" ? { ...p, away: true } : p),
  });
  onlineChange("chi sono io", state(), "z");
  onlineChange("un giocatore in meno", state({ players: state().players.slice(0, 2) }));
  const pair = [player("a"), player("b", { bot: true }), player("c", { bot: true, x: 50 })];
  onlineChange("ordine dei giocatori", state({ players: [pair[0], pair[2], pair[1]] }), "a", state({ players: pair }));

  localChange("palla", frame({ state: state({ ball: { x: 10, y: 21 } }) }));
  localChange("persona o CPU", frame({ state: withPlayer({ bot: true }) }));
  localChange("due persone", frame({ duo: true }));

  const hudChanges: { [K in keyof HudView]: HudView[K] } = {
    italian: true, kind: "watch", size: 2, sound: false, hover: "pause", warmup: true,
    red: 3, blue: 2, golden: true, remaining: 540, kickoff: "blue",
  };
  for (const [key, value] of Object.entries(hudChanges)) {
    localChange(`hud.${key}`, frame({ hud: { ...hud, [key]: value } }));
  }

  const pause: LocalOverlay = { page: "pause", selected: "resume" };
  localChange("pagina", frame({ overlay: pause }));
  localChange("scelta in pausa", frame({ overlay: { page: "pause", selected: "menu" } }), frame({ overlay: pause }));

  const report = (over: Partial<ReportView> = {}) => frame({ overlay: { page: "report", view: { ...view, ...over } } });
  const reportChanges: { [K in keyof ReportView]: ReportView[K] } = {
    italian: true, red: 4, blue: 2, seconds: 126, goldenGoal: true, share: 53,
    rows: view.rows.slice(0, 1), last: { ...view.last, who: null }, selected: "menu",
  };
  for (const [key, value] of Object.entries(reportChanges)) {
    localChange(`referto.${key}`, report({ [key]: value }), report());
  }
  const rowChanges: ReportView["rows"][number] = {
    team: "blue", label: "P1", mvp: false, goals: 3, own: 1, kicks: 11, touches: 21,
  };
  for (const [key, value] of Object.entries(rowChanges)) {
    localChange(`riga.${key}`, report({ rows: [{ ...view.rows[0], [key]: value }, view.rows[1]] }), report());
  }
  for (const [key, value] of Object.entries({ own: true, second: 9, team: "blue" })) {
    localChange(`ultimo gol.${key}`, report({ last: { ...view.last, [key]: value } }), report());
  }

  test("dalla rete alla partita locale", () => {
    const { scene, during } = makeScene();
    scene.online(state(), "a", DT);
    assert.equal(during(() => scene.local(frame())).painted, 1);
    assert.equal(during(() => scene.online(state(), "a", DT)).painted, 1);
  });
});

test("uno spostamento lento si misura dall'ultimo frame disegnato", () => {
  const { scene, during } = makeScene();
  const at = (x: number) => scene.online(state({ ball: { x, y: 0 } }), "a", DT);
  at(0);
  assert.equal(during(() => { at(0.004); at(0.008); }).painted, 0);
  assert.equal(during(() => at(0.012)).painted, 1);
  assert.equal(during(() => at(0.02)).painted, 0);
});

const rings = (ops: Op[]) => ops.filter((op) => op[0] === "stroke" && op[1] === WHITE).length;

test("un'increspatura si disegna fino alla fine, più un frame pulito", () => {
  const { scene, during } = makeScene();
  // Nessun disco proprio: gli unici tratti bianchi in più sono l'increspatura.
  const step = () => scene.local(frame({ state: state({ players: [] }) }));
  step();
  const clean = rings(during(() => { scene.invalidate(); step(); }).ops);
  scene.flash(0, 0, false);
  for (let i = 1; i <= 18; i++) {
    const { painted, ops } = during(step);
    assert.equal(painted, 1, `tick ${i}`);
    assert.equal(rings(ops), clean + 1);
  }
  const { painted, ops } = during(step);
  assert.equal(painted, 1);
  assert.equal(rings(ops), clean);
  assert.equal(during(() => { for (let i = 0; i < 30; i++) step(); }).painted, 0);
});

test("la festa si disegna fino alla fine, più un frame senza cartellone", () => {
  const { scene, during } = makeScene();
  const step = () => scene.local(frame());
  step();
  scene.goal("red", false, "#1");
  for (let i = 1; i <= 149; i++) {
    const { painted, ops } = during(step);
    assert.equal(painted, 1, `tick ${i}`);
    assert.ok(labels(ops).includes("GOAL!"));
  }
  const { painted, ops } = during(step);
  assert.equal(painted, 1);
  assert.ok(!labels(ops).includes("GOAL!"));
  assert.equal(during(() => { for (let i = 0; i < 30; i++) step(); }).painted, 0);
});

test("il calcio d'inizio chiude la festa con un ultimo frame", () => {
  const { scene, during } = makeScene();
  scene.goal("red", false, "Ada");
  scene.online(state({ phase: "goal" }), "a", DT);
  const { painted, ops } = during(() => scene.online(state({ phase: "kickoff" }), "a", DT));
  assert.equal(painted, 1);
  assert.ok(!labels(ops).includes("GOAL!"));
  assert.equal(during(() => scene.online(state({ phase: "kickoff" }), "a", DT)).painted, 0);
});

test("i frame saltati aggiornano comunque la fase della partita", () => {
  const { scene, during } = makeScene();
  scene.online(state({ phase: "play" }), "a", DT);
  assert.equal(during(() => scene.online(state({ phase: "goal" }), "a", DT)).painted, 0);
  scene.goal("red", false, "");
  scene.online(state({ phase: "kickoff" }), "a", DT);
  assert.equal(scene.celebration, 0);
});

test("flash, goal, reset, invalidate e marcatore sporcano la scena", () => {
  for (const act of ["flash", "goal", "reset", "invalidate"] as const) {
    const { scene, during } = makeScene();
    let asked = 0;
    scene.requestFrame = () => asked++;
    scene.local(frame({ steps: 0 }));
    if (act === "flash") scene.flash(0, 0, true);
    else if (act === "goal") scene.goal("red", false, "#2");
    else scene[act]();
    assert.equal(asked, 1, act);
    assert.equal(during(() => scene.local(frame({ steps: 0 }))).painted, 1, act);
  }
  // Il marcatore resta nella chiave anche a festa finita.
  const { scene, during } = makeScene();
  scene.goal("red", false, "Ada");
  scene.local(frame({ steps: 200 }));
  assert.equal(during(() => scene.local(frame())).painted, 0);
  scene.goal("red", false, "Bo");
  assert.equal(during(() => scene.local(frame({ steps: 200 }))).painted, 1);
});

test("dietro al menu non si salta mai un frame", () => {
  const { scene, during } = makeScene();
  assert.equal(during(() => { for (let i = 0; i < 10; i++) scene.title(state(), 0); }).painted, 10);
  assert.equal(during(() => scene.online(state(), "a", DT)).painted, 1);
});

describe("LocalGame ferma e risveglia l'animazione", () => {
  /** Lo stesso ciclo di client/main.ts, un frame alla volta. */
  function setup() {
    const { scene, during } = makeScene();
    const game = new LocalGame(false, scene);
    let running = false;
    scene.requestFrame = () => void (running = true);
    const tick = () => {
      if (!running) return false;
      game.frame(DT);
      if (game.active && scene.resting) running = false;
      return true;
    };
    const settle = (max = 400) => {
      let frames = 0;
      while (tick()) assert.ok(++frames < max, "l'animazione non si ferma");
      return frames;
    };
    const button = (action: string) =>
      doc.getElementById("local-actions").items.find((item) => item.dataset.action === action)!;
    game.start({ mode: "watch", size: 1, level: "easy", minutes: 1 });
    return { scene, game, during, tick, settle, button, running: () => running };
  }

  test("in pausa disegna il pannello e poi si ferma", () => {
    const { game, during, tick, settle, running, scene } = setup();
    for (let i = 0; i < 30; i++) tick();
    // Anche con un effetto a metà: in pausa è fermo.
    scene.flash(0, 0, false);
    win.dispatchEvent(new Event("blur"));
    assert.ok(game.paused);
    const { painted, ops } = during(() => assert.equal(settle(), 1));
    assert.equal(painted, 1);
    assert.ok(labels(ops).includes("PAUSED"));
    assert.equal(running(), false);
    game.stop();
  });

  test("evidenziare, audio, ritorno in primo piano e ripresa la risvegliano", () => {
    const { scene, game, during, tick, settle, button, running } = setup();
    // Acceso solo adesso: così il pulsante lo spegne, senza aprire un AudioContext.
    storage.set("balon:sound", "on");
    tick();
    game.pause();
    settle();
    const wakes: [string, () => void][] = [
      ["puntatore", () => button("menu").dispatchEvent(new Event("pointerenter"))],
      ["focus", () => button("restart").focus()],
      ["audio", () => void toggleSound()],
      ["visibilità", () => doc.dispatchEvent(new Event("visibilitychange"))],
      ["font", () => scene.invalidate()],
    ];
    for (const [name, wake] of wakes) {
      wake();
      assert.ok(running(), name);
      assert.equal(during(() => settle()).painted, 1, name);
    }
    game.resume();
    assert.ok(running());
    for (let i = 0; i < 20; i++) assert.ok(tick());

    game.pause();
    settle();
    game.restart();
    assert.ok(running());
    assert.ok(tick());

    game.pause();
    settle();
    game.stop();
    assert.ok(running(), "stop");
  });

  test("la festa dell'ultimo gol resta animata, poi il referto si ferma", () => {
    const { scene, game, during, tick, settle, running } = setup();
    const match = (game as unknown as { match: { state: { match: string } } }).match;
    let guard = 0;
    // A gol d'oro la partita può andare avanti a lungo: mezz'ora basta.
    while (match.state.match !== "ended" && guard++ < 108000) game.frame(DT);
    assert.equal(match.state.match, "ended");
    // Come se l'ultimo gol fosse appena entrato.
    Object.assign(game, { page: "play" });
    scene.goal("red", false, "#1");
    const { painted, ops } = during(() => { for (let i = 0; i < 60; i++) assert.ok(tick()); });
    assert.equal(painted, 60);
    assert.ok(labels(ops).includes("GOAL!"));
    const last = during(() => settle());
    assert.equal(running(), false);
    assert.equal(scene.celebration, 0);
    assert.ok(labels(last.ops).some((text) => text.startsWith("FULL TIME") || text.startsWith("GOLDEN GOAL")));
    game.stop();
  });
});
