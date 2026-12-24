// Il loop vero dell'Hub con orologio e setTimeout finti, a millisecondi interi come workerd.
import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Hub, type Peer } from "../server/hub.ts";
import { Room } from "../server/rooms.ts";
import { TICK_RATE } from "../shared/game.ts";
import { parseServerMessage } from "../shared/messages.ts";

const DT = 1000 / TICK_RATE;

function setup(t: TestContext) {
  t.mock.method(console, "log", () => {});
  // Uno stato a ogni tick: misuriamo l'orologio, non la cadenza degli invii.
  t.mock.getter(Room.prototype, "needsSnapshot", () => true);

  let now = 0;
  let nextId = 1;
  const armed = new Map<number, { at: number; run: () => void }>();
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms: number) => {
    armed.set(nextId, { at: now + Math.trunc(ms), run });
    return nextId++;
  }) as unknown as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", ((id: number) => void armed.delete(id)) as unknown as typeof clearTimeout);
  t.mock.method(globalThis, "setInterval", () => assert.fail("il loop non deve usare setInterval"));

  /** I timer scaduti scattano una volta; quelli armati nel frattempo aspettano il giro dopo. */
  const fire = () => {
    const due = [...armed].filter(([, timer]) => timer.at <= now);
    for (const [id, timer] of due) if (armed.delete(id)) timer.run();
  };
  const advance = (ms: number) => {
    for (; ms > 0; ms--) {
      now++;
      fire();
    }
  };
  /** Processo fermo: il tempo passa, i timer scattano solo alla fine. */
  const stall = (ms: number) => {
    now += ms;
    fire();
  };

  const hub = new Hub();
  let published: { tick: number; late: number }[] = [];
  let pong: number | undefined;
  const peer: Peer = {
    network: { key: "203.0.113.7", lan: false },
    session: null,
    send: (data) => {
      const msg = parseServerMessage(data as string);
      assert.ok(msg);
      if (msg.t === "pong") pong = msg.a;
      if (msg.t !== "snap") return;
      // Il pong dice a che tick siamo, con la frazione: quella è il ritardo dell'invio.
      hub.message(peer, JSON.stringify({ t: "ping", c: 1 }));
      published.push({ tick: msg.tick, late: (pong! - msg.tick) * DT });
    },
    close: () => {},
  };
  const say = (body: unknown) => hub.message(peer, JSON.stringify(body));
  say({ t: "hello", token: "token-loop-0123456789abcdef" });
  const create = () => say({ t: "create", name: "Host", kind: "local", minutes: 3 });
  const leave = () => say({ t: "leave" });
  const record = (ms: number) => {
    published = [];
    advance(ms);
    return published;
  };
  return { armed, advance, stall, create, leave, record, peer };
}

describe("scadenze del loop", () => {
  for (const ms of [0, 190, 250]) {
    test(ms ? `dopo un blocco di ${ms} ms tornano 60 invii al secondo, puntuali` : "senza blocchi: 60 invii al secondo, puntuali", (t) => {
      const { armed, advance, stall, create, record } = setup(t);
      create();
      advance(1_000);
      if (ms) stall(ms);
      // Un giro per riprendere il passo, poi il ritmo deve valere per dieci secondi.
      advance(20);
      const states = record(10_000);
      const worst = Math.max(...states.map((s) => s.late));
      assert.ok(Math.abs(states.length - 10 * TICK_RATE) <= 1, `${states.length} invii in 10 s`);
      assert.ok(worst < 1, `ritardo massimo ${worst.toFixed(2)} ms`);
      states.forEach((s, i) => assert.equal(s.tick, states[0]!.tick + i, "un tick per invio"));
      assert.equal(armed.size, 1);
      t.diagnostic(`${states.length / 10} invii/s, ritardo massimo ${worst.toFixed(2)} ms`);
    });
  }

  test("chiusa l'ultima stanza non restano timer; una stanza nuova ne arma uno solo", (t) => {
    const { armed, advance, create, leave, record } = setup(t);
    assert.equal(armed.size, 0);
    for (let round = 0; round < 3; round++) {
      create();
      assert.equal(armed.size, 1);
      advance(500);
      assert.equal(armed.size, 1);
      leave();
      advance(50);
      assert.equal(armed.size, 0);
    }
    // Riaperta prima che il loop si accorga di essere vuoto: si riusa quello in corso.
    create();
    advance(100);
    leave();
    create();
    assert.equal(armed.size, 1);
    advance(20);
    assert.ok(Math.abs(record(1_000).length - TICK_RATE) <= 1);
    assert.equal(armed.size, 1);
  });

  test("un'eccezione durante il tick non ferma il loop", (t) => {
    const { armed, advance, create, record, peer } = setup(t);
    create();
    advance(500);
    // forEachRoom assorbe gli errori delle stanze: qui fallisce anche il log.
    t.mock.method(console, "error", () => { throw new Error("log fallito"); });
    t.mock.method(peer.session!.room!, "tick", () => { throw new Error("tick fallito"); }, { times: 1 });
    assert.throws(() => advance(20), /log fallito/);
    assert.equal(armed.size, 1);
    advance(20);
    assert.ok(Math.abs(record(1_000).length - TICK_RATE) <= 1);
  });
});
