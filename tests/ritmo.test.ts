import { test } from "node:test";
import assert from "node:assert/strict";
import { Events, Inspector, Snapshot } from "@typeonce/ritmo";
import { checked } from "../shared/sim/runtime.ts";
import { createPrediction } from "../shared/sim/prediction.ts";
import { createSimulation } from "../shared/sim/index.ts";
import { lintTarget } from "../shared/sim/lint.ts";
import { View } from "../shared/sim/field.ts";
import { lobby, simulate } from "../shared/sim/schedule.ts";
import { Control, Out, Request, type Intent } from "../shared/sim/schema.ts";
import { addPlayer, createState, startMatch, step, type GameEvent } from "../shared/game.ts";

test("ripristino Ritmo: i bot riprendono dallo stesso tick, inclusi mira, input e sorteggio", () => {
  // Il runtime di debug congela ogni scrittura, incluse le statistiche annidate.
  const a = lintTarget().runtime;
  const b = lintTarget().runtime;
  const request = (intent: Intent) => {
    Events.send(a, Request, intent);
    checked(a.tick(lobby));
  };
  request({ type: "join", id: "cpu-a", name: "R", cpuTeam: "red" });
  request({ type: "join", id: "cpu-b", name: "B", cpuTeam: "blue" });
  request({ type: "join", id: "me", name: "Ada" });
  request({ type: "level", level: "hard" });
  request({ type: "start", minutes: 2 });
  for (let i = 0; i < 180; i++) checked(a.tick(simulate));
  Events.send(a, Control, { id: "me", input: { mx: 100, my: 10, kick: true } });
  // Come in Room, il confine del salvataggio è dopo l'applicazione degli input.
  checked(a.tick(simulate));
  const saved = Snapshot.save(a);
  assert.ok(saved.ok);
  checked(Snapshot.restore(b, JSON.parse(JSON.stringify(saved.value))));
  const left = Events.reader(a, Out);
  const right = Events.reader(b, Out);
  for (let i = 0; i < 600; i++) {
    checked(a.tick(simulate));
    checked(b.tick(simulate));
    assert.deepEqual(left.take().map(e => e.value), right.take().map(e => e.value));
  }
  const first = Snapshot.checksum(a);
  const second = Snapshot.checksum(b);
  assert.ok(first.ok && second.ok);
  assert.equal(first.value, second.value);
  assert.deepEqual(Inspector.run(a, View), Inspector.run(b, View));
  const { state, level } = Inspector.run(b, View);
  assert.equal(level, "hard");
  assert.equal(state.tick, 781);
  assert.equal(state.players[2].input.kick, true);
  assert.ok(state.stats.playTicks > 0);
});

test("l'ordine della rosa sopravvive a ingressi, uscite e sostituzioni durante la partita", () => {
  const sim = createSimulation(4);
  const join = (id: string, cpuTeam?: "red" | "blue") => sim.request({ type: "join", id, name: id, cpuTeam });
  join("a");
  join("cpu-1", "blue");
  join("b");
  join("cpu-2", "red");
  sim.request({ type: "start", minutes: 2 });
  sim.tick();
  sim.request({ type: "leave", id: "cpu-1" });
  join("c");
  sim.request({ type: "leave", id: "a" });
  join("cpu-3", "blue");
  assert.equal(sim.view().state.tick, 1);
  assert.deepEqual(sim.events(), [{ type: "start", tick: 1 }]);
  sim.tick();
  assert.deepEqual(sim.view().state.players.map(p => p.id), ["b", "cpu-2", "c", "cpu-3"]);
  assert.deepEqual(sim.view().bots.toSorted(), ["cpu-2", "cpu-3"]);
});

test("il gol all'ultimo tick chiude la partita una volta sola anche dopo un rewind", () => {
  const sim = createPrediction("running");
  sim.correct({ ...createState(), match: "running", timeLeft: 1, ball: { x: 559, y: 0, vx: 4, vy: 0 } });
  const rewind = sim.checkpoint();
  for (let i = 0; i < 3; i++) {
    if (i) rewind();
    assert.equal(sim.view().state.match, "running");
    sim.predict();
    assert.deepEqual(sim.events().map(e => e.type), ["goal", "end"]);
    assert.equal(sim.view().state.match, "ended");
    assert.deepEqual(sim.view().state.summary?.score, [1, 0]);
    sim.predict();
    assert.deepEqual(sim.events(), []);
  }
});

test("a parità di comandi il server e il replay producono gli stessi dischi ed eventi", () => {
  const server = createSimulation(7);
  for (const id of ["a", "b", "c"]) server.request({ type: "join", id, name: id });
  server.request({ type: "start", minutes: 2 });
  server.events();
  const client = createPrediction("running");
  const reference = createState();
  for (const id of ["a", "b", "c"]) addPlayer(reference, id, id);
  startMatch(reference, 2, server.view().state.kickoffTeam);
  client.correct(server.view().state);
  const events: GameEvent[] = [];
  for (let tick = 0; tick < 800; tick++) {
    if (tick % 9 === 0) {
      for (const p of reference.players) {
        const input = { mx: p.team === "red" ? 100 : -100, my: 0, kick: tick % 18 === 0 };
        p.input = input;
        server.input(p.id, input);
        client.input(p.id, input);
      }
    }
    server.tick();
    client.predict();
    step(reference, events);
    const predicted = client.view().state;
    assert.deepEqual(predicted.players, reference.players);
    assert.deepEqual(predicted.ball, reference.ball);
    assert.deepEqual(predicted.score, reference.score);
    assert.equal(predicted.phase, reference.phase);
    assert.equal(predicted.timeLeft, reference.timeLeft);
    assert.deepEqual(server.view().state, reference);
    assert.deepEqual(server.events(), events);
    assert.deepEqual(client.events(), events);
    events.length = 0;
  }
});

test("una correzione non può lasciare il runtime nella partita sbagliata", () => {
  const sim = createPrediction("warmup");
  assert.throws(() => sim.correct({ ...createState(), match: "running" }), /runtime di predizione/);
  assert.equal(sim.view().state.match, "warmup");
});
