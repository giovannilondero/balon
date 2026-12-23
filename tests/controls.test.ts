import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { Controls, type InputTuple } from "../client/input.ts";
import { setupTouch } from "../client/touch.ts";

/** DOM minimo: EventTarget nativi di Node con le poche proprietà usate dai controlli. */
class FakeDocument extends EventTarget {
  visibilityState: "visible" | "hidden" = "visible";
}

class FakeElement extends EventTarget {
  hidden = false;
  style: Record<string, string> = {};
  classes = new Set<string>();
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
  };
  captured = new Set<number>();
  children = new Map<string, FakeElement>();
  getBoundingClientRect() {
    return { left: 0, top: 100, width: 400, height: 300 };
  }
  setPointerCapture(id: number) {
    this.captured.add(id);
  }
  hasPointerCapture(id: number) {
    return this.captured.has(id);
  }
  releasePointerCapture(id: number) {
    this.captured.delete(id);
  }
  querySelector(sel: string) {
    return this.children.get(sel) ?? null;
  }
}

const g = globalThis as Record<string, unknown>;
let win: EventTarget;
let doc: FakeDocument;

beforeEach(() => {
  win = new EventTarget();
  doc = new FakeDocument();
  g.window = win;
  g.document = doc;
});

const pointer = (type: string, pointerId: number, clientX = 0, clientY = 0) =>
  Object.assign(new Event(type, { cancelable: true }), { pointerId, clientX, clientY });

const key = (type: string, code: string) => Object.assign(new Event(type, { cancelable: true }), { code, key: code === "Space" ? " " : code, repeat: false });

function setup() {
  const inputs: InputTuple[] = [];
  const controls = new Controls(
    (i) => inputs.push(i),
    () => {},
  );
  controls.enabled = true;
  const root = new FakeElement();
  const zone = new FakeElement();
  const kick = new FakeElement();
  root.children.set("#stick-zone", zone);
  root.children.set("#stick-base", new FakeElement());
  root.children.set("#stick-knob", new FakeElement());
  root.children.set("#kick-btn", kick);
  const cleanup = setupTouch(root as unknown as HTMLElement, controls);
  const last = () => inputs.at(-1) ?? [0, 0, 0];
  /** Pollice giù sullo stick e trascinato tutto a destra. */
  const pushRight = (id = 1) => {
    zone.dispatchEvent(pointer("pointerdown", id, 100, 200));
    zone.dispatchEvent(pointer("pointermove", id, 200, 200));
  };
  return { controls, root, zone, kick, cleanup, last, pushRight };
}

describe("touch stick", () => {
  test("pointerup stops movement", () => {
    const t = setup();
    t.pushRight();
    assert.deepEqual(t.last(), [100, 0, 0]);
    t.zone.dispatchEvent(pointer("pointerup", 1));
    assert.deepEqual(t.last(), [0, 0, 0]);
  });

  test("lostpointercapture stops movement", () => {
    const t = setup();
    t.pushRight();
    t.zone.dispatchEvent(pointer("lostpointercapture", 1));
    assert.deepEqual(t.last(), [0, 0, 0]);
  });

  for (const [name, fire] of [
    ["window blur", () => win.dispatchEvent(new Event("blur"))],
    ["pagehide", () => win.dispatchEvent(new Event("pagehide"))],
    ["resize/rotation", () => win.dispatchEvent(new Event("resize"))],
    [
      "page hidden",
      () => {
        doc.visibilityState = "hidden";
        doc.dispatchEvent(new Event("visibilitychange"));
      },
    ],
  ] as const) {
    test(`${name} releases stick and kick, and the stick works again afterwards`, () => {
      const t = setup();
      t.pushRight();
      t.kick.dispatchEvent(pointer("pointerdown", 2));
      assert.deepEqual(t.last(), [100, 0, 1]);
      fire();
      assert.deepEqual(t.last(), [0, 0, 0]);
      assert.equal(t.kick.classes.has("pressed"), false);
      doc.visibilityState = "visible";
      t.pushRight(3);
      assert.deepEqual(t.last(), [100, 0, 0]);
    });
  }

  test("a stale pointer without capture does not block a new thumb", () => {
    const t = setup();
    t.pushRight(1);
    t.zone.captured.clear(); // il browser ha perso il dito senza dirlo
    t.zone.dispatchEvent(pointer("pointerdown", 5, 100, 200));
    t.zone.dispatchEvent(pointer("pointermove", 5, 100, 100));
    assert.deepEqual(t.last(), [0, -100, 0]);
  });

  test("a second finger on the zone does not steal a live stick", () => {
    const t = setup();
    t.pushRight(1);
    t.zone.dispatchEvent(pointer("pointerdown", 5, 300, 300));
    t.zone.dispatchEvent(pointer("pointerup", 5));
    assert.deepEqual(t.last(), [100, 0, 0]);
  });
});

describe("touch kick", () => {
  test("multitouch: kick holds until every finger is lifted", () => {
    const t = setup();
    t.kick.dispatchEvent(pointer("pointerdown", 1));
    t.kick.dispatchEvent(pointer("pointerdown", 2));
    t.kick.dispatchEvent(pointer("pointerup", 1));
    assert.deepEqual(t.last(), [0, 0, 1]);
    t.kick.dispatchEvent(pointer("pointercancel", 2));
    assert.deepEqual(t.last(), [0, 0, 0]);
    assert.equal(t.kick.classes.has("pressed"), false);
  });

  test("lostpointercapture releases the kick", () => {
    const t = setup();
    t.kick.dispatchEvent(pointer("pointerdown", 1));
    t.kick.dispatchEvent(pointer("lostpointercapture", 1));
    assert.deepEqual(t.last(), [0, 0, 0]);
  });

  test("unknown pointerup does not release a held kick", () => {
    const t = setup();
    t.kick.dispatchEvent(pointer("pointerdown", 1));
    t.kick.dispatchEvent(pointer("pointerup", 9));
    assert.deepEqual(t.last(), [0, 0, 1]);
  });
});

describe("touch controls hidden", () => {
  test("hiding the controls mid-gesture releases stick and kick", () => {
    const observers: (() => void)[] = [];
    g.MutationObserver = class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observers.push(this.cb);
      }
      disconnect() {}
    };
    try {
      const t = setup();
      t.pushRight();
      t.kick.dispatchEvent(pointer("pointerdown", 2));
      t.root.hidden = true;
      for (const cb of observers) cb();
      assert.deepEqual(t.last(), [0, 0, 0]);
      assert.equal(t.kick.classes.has("pressed"), false);
      t.root.hidden = false;
      for (const cb of observers) cb();
      t.pushRight(3);
      assert.deepEqual(t.last(), [100, 0, 0]);
    } finally {
      delete g.MutationObserver;
    }
  });
});

describe("touch cleanup", () => {
  test("cleanup releases everything and detaches listeners", () => {
    const t = setup();
    t.pushRight();
    t.kick.dispatchEvent(pointer("pointerdown", 2));
    t.cleanup();
    assert.deepEqual(t.last(), [0, 0, 0]);
    t.pushRight(3);
    t.kick.dispatchEvent(pointer("pointerdown", 4));
    assert.deepEqual(t.last(), [0, 0, 0]);
  });
});

describe("keyboard controls", () => {
  test("page hidden releases held keys", () => {
    const t = setup();
    win.dispatchEvent(key("keydown", "KeyD"));
    win.dispatchEvent(key("keydown", "Space"));
    assert.deepEqual(t.last(), [100, 0, 1]);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.deepEqual(t.last(), [0, 0, 0]);
  });

  test("keyboard overrides the stick and falls back to it", () => {
    const t = setup();
    t.pushRight();
    win.dispatchEvent(key("keydown", "KeyW"));
    assert.deepEqual(t.last(), [0, -100, 0]);
    win.dispatchEvent(key("keyup", "KeyW"));
    assert.deepEqual(t.last(), [100, 0, 0]);
  });
});

test("la tastiera lascia le scorciatoie al browser e invia un solo cambio squadra per pressione", () => {
  let switches = 0;
  const controls = new Controls(() => {}, () => switches++);
  controls.enabled = true;
  const shortcut = Object.assign(key("keydown", "KeyT"), { ctrlKey: true });
  win.dispatchEvent(shortcut);
  assert.equal(shortcut.defaultPrevented, false);
  assert.equal(switches, 0);
  win.dispatchEvent(key("keyup", "KeyT"));
  win.dispatchEvent(key("keydown", "KeyT"));
  win.dispatchEvent(Object.assign(key("keydown", "KeyT"), { repeat: true }));
  assert.equal(switches, 1);
  controls.enabled = false;
  win.dispatchEvent(key("keydown", "KeyT"));
  assert.equal(switches, 1);
});
