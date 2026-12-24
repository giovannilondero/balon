// Se il browser perde la grafica, i canvas tornano vuoti: la Surface rimette lo
// stato dei contesti e la scena ridisegna lo stadio una volta sola.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { LocalFrame } from "../client/scene.ts";
import { HEIGHT, WIDTH, type Surface } from "../client/paint/draw.ts";
import { stadium } from "../client/paint/pitch.ts";
import { record, textWidth, type Op } from "./recorder.ts";

/** Un contesto che ricorda solo lo stato rimesso dopo un ripristino. */
class FakeContext {
  lost = false;
  lineJoin = "miter";
  lineCap = "butt";
  matrix = [1, 0, 0, 1, 0, 0];
  calls: string[] = [];
  readonly canvas: FakeCanvas;
  constructor(canvas: FakeCanvas) {
    this.canvas = canvas;
  }
  isContextLost() {
    return this.lost;
  }
  setTransform(...matrix: number[]) {
    this.matrix = matrix;
  }
  createLinearGradient() {
    this.calls.push("gradient");
    return { addColorStop() {} };
  }
  save() {}
  transform() {}
  beginPath() {}
  fill() {
    this.calls.push("fill");
  }
  clearRect() {
    this.calls.push("clear");
  }
}

class FakeCanvas extends EventTarget {
  width = 0;
  height = 0;
  context = new FakeContext(this);
  getContext() {
    return this.context;
  }
}

class FakeDocument extends EventTarget {
  documentElement = {};
  visibilityState = "visible";
  fonts = new EventTarget();
  canvases: FakeCanvas[] = [];
  createElement() {
    const canvas = new FakeCanvas();
    this.canvases.push(canvas);
    return canvas;
  }
}

let doc: FakeDocument;
for (const [name, value] of Object.entries({
  innerWidth: WIDTH,
  innerHeight: HEIGHT,
  devicePixelRatio: 1,
  localStorage: { getItem: () => "en", setItem() {} },
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
Object.defineProperty(globalThis, "document", { get: () => doc, configurable: true });
doc = new FakeDocument();

const { GameScene } = await import("../client/scene.ts");
const { createSurface } = await import("../client/paint/surface.ts");

let contexts: FakeContext[];
let surface: Surface;
let notices: number;

beforeEach(() => {
  doc = new FakeDocument();
  notices = 0;
  surface = createSurface(doc.createElement() as unknown as HTMLCanvasElement, () => notices++);
  contexts = doc.canvases.map((canvas) => canvas.context);
});

function lose() {
  for (const context of contexts) {
    context.lost = true;
    const event = new Event("contextlost", { cancelable: true });
    context.canvas.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "preventDefault impedirebbe il ripristino");
  }
}

/** Il browser ridà contesti nuovi, con lo stato iniziale. */
function recover() {
  for (const context of contexts) {
    context.lost = false;
    context.lineJoin = "miter";
    context.lineCap = "butt";
    context.matrix = [1, 0, 0, 1, 0, 0];
    context.calls = [];
  }
}

const setup = () => contexts.map((c) => [c.matrix, c.lineJoin, c.lineCap]);

function show(visibility: "visible" | "hidden") {
  doc.visibilityState = visibility;
  doc.dispatchEvent(new Event("visibilitychange"));
}

test("il ripristino di un canvas qualsiasi rimette lo stato di tutti e tre", () => {
  const before = setup();
  assert.equal(contexts.length, 3);
  assert.notDeepEqual(before[2], before[0], "la striscia delle porte è spostata");
  for (const { canvas } of contexts) {
    lose();
    recover();
    notices = 0;
    canvas.dispatchEvent(new Event("contextrestored"));
    assert.deepEqual(setup(), before);
    assert.equal(notices, 1);
    assert.deepEqual(contexts[2].calls, ["clear"], "le porte non si sommano a un disegno rimasto");
  }
});

test("il ripristino torna allo schermo e butta le sfumature in memoria", () => {
  const paint = () => surface.gradient(0, 0, 10, 0, 0, 1, 1, 2, 1);
  paint();
  paint();
  assert.deepEqual(contexts[0].calls, ["gradient", "fill", "fill"]);
  surface.layer(2);
  surface.save();
  lose();
  recover();
  contexts[0].canvas.dispatchEvent(new Event("contextrestored"));
  paint();
  paint();
  assert.deepEqual(contexts[0].calls, ["gradient", "fill", "fill"]);
});

test("al ritorno in primo piano si recupera un ripristino mai annunciato", () => {
  show("hidden");
  show("visible");
  assert.equal(notices, 0, "nessuna perdita, nessun lavoro");

  const before = setup();
  show("hidden");
  lose();
  show("visible");
  assert.equal(notices, 0, "ancora perso: si aspetta");
  show("hidden");
  recover();
  assert.equal(notices, 0);
  show("visible");
  assert.equal(notices, 1);
  assert.deepEqual(setup(), before);
  show("hidden");
  show("visible");
  assert.equal(notices, 1, "già gestito");
});

test("anche a scena ferma, tre avvisi rifanno lo stadio una volta e un solo frame", () => {
  let ops: Op[] = [];
  const recorder = new Proxy({} as Surface, {
    get: (_, name: string) => name === "width"
      ? textWidth
      : (...args: (number | string)[]) => void ops.push([name, ...args]),
  });
  const scene = new GameScene(recorder);
  let asked = 0;
  scene.requestFrame = () => asked++;
  const paused: LocalFrame = {
    state: {
      ball: { x: 0, y: 0 }, players: [], score: [0, 0], match: "running",
      phase: "play", kickoffTeam: "red", time: 0, golden: false,
    },
    steps: 0,
    duo: false,
    hud: {
      italian: false, kind: "solo", size: 3, sound: true, hover: "none", warmup: false,
      red: 0, blue: 0, golden: false, remaining: 600, kickoff: null,
    },
    overlay: { page: "pause", selected: "resume" },
  };
  scene.local(paused);
  assert.ok(scene.resting);
  const painted = scene.painted;

  for (let i = 0; i < 3; i++) scene.restored();
  assert.ok(asked > 0, "l'animazione va risvegliata");
  assert.equal(scene.resting, false);

  ops = [];
  for (let i = 0; i < 5; i++) scene.local(paused);
  assert.equal(scene.painted, painted + 1);
  assert.ok(scene.resting);
  const bake = record(stadium);
  assert.deepEqual(ops.slice(0, bake.length), bake, "prima lo stadio, poi il frame");
  assert.equal(ops.filter((op) => op[0] === "layer" && op[1] === 1).length, 1);
});
