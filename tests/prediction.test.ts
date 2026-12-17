import { test } from "node:test";
import assert from "node:assert/strict";
import { Room } from "../server/rooms.ts";
import { MatchClock } from "../client/clock.ts";
import { Predictor } from "../client/predict.ts";
import { NO_INPUT, TICK_RATE, type Input } from "../shared/game.ts";
import { MAX_AHEAD } from "../shared/inputs.ts";
import { encodeSnapshot, decodeSnapshot } from "../shared/snapshot.ts";

const press = { ...NO_INPUT, kick: true };
const dt = 1 / TICK_RATE;

function setup() {
  const room = new Room("TEST", "Ada", "online", "test", 2, "a");
  room.add("a", "Ada");
  room.add("b", "Ben");
  room.player("a")!.x = -34;
  const predictor = new Predictor();
  const snap = () => decodeSnapshot(encodeSnapshot(room.snapshot(), room.rosterVersion), room.info().roster, room.rosterVersion)!;
  predictor.receive(snap());
  const sample = (tick: number) => predictor.sample(tick, "a", dt)!;
  return { room, snap, sample, predictor };
}

test("un tap fra due frame muove la palla e genera un solo effetto anche durante il replay", () => {
  const { room, snap, sample, predictor } = setup();
  const rings: number[] = [];
  predictor.onKick = (kick) => rings.push(kick.tick);
  sample(2.2); // il terzo tick è già stato simulato per interpolare
  for (const [seq, input] of [press, NO_INPUT].entries()) {
    const k = predictor.record(3, input, seq + 1);
    assert.equal(k, seq + 3);
    room.queueInput("a", input, k, seq + 1);
  }
  assert.ok(sample(3).ball.x > 0);
  assert.deepEqual(rings, [3]);
  room.tick();
  const early = snap();
  assert.equal(early.players[0].ack, undefined);
  predictor.receive(early);
  sample(4);
  room.tick();
  room.tick();
  const confirmed = snap();
  assert.equal(confirmed.players[0].ack, 1);
  assert.deepEqual(confirmed.events.map((e) => e.type), ["kick"]);
  assert.equal(predictor.confirmKick(3), true);
  assert.equal(predictor.confirmKick(3), false);
  predictor.receive(confirmed);
  room.tick();
  const released = snap();
  assert.equal(released.players[0].ack, 2);
  assert.equal(released.players[0].i[2], 0);
  assert.ok(Math.abs(sample(4).ball.x - released.ball[0]) < 0.001);
  assert.deepEqual(rings, [3]);
});

test("press e release in ritardo si spostano insieme finché arriva la conferma", () => {
  const { room, snap, sample, predictor } = setup();
  let rings = 0;
  predictor.onKick = () => rings++;
  predictor.record(2, press, 1);
  predictor.record(3, NO_INPUT, 2);
  sample(3);
  for (let tick = 1; tick <= 6; tick++) {
    room.tick();
    predictor.receive(snap());
    assert.ok(sample(tick + 3).ball.x > 0);
  }
  room.queueInput("a", press, 2, 1);
  room.queueInput("a", NO_INPUT, 3, 2);
  room.tick();
  const hit = snap();
  assert.equal(hit.events[0].type, "kick");
  assert.equal(hit.players[0].ack, 1);
  assert.equal(predictor.confirmKick(7), true);
  predictor.receive(hit);
  room.tick();
  const after = snap();
  predictor.receive(after);
  sample(10);
  assert.equal(after.players[0].ack, 2);
  assert.equal(rings, 1);
});

test("le direzioni si accorpano, ogni pressione e rilascio sopravvive a un arrivo in blocco", () => {
  for (let edges = 1; edges <= 12; edges++) {
    const { room } = setup();
    for (let i = 0; i < edges; i++) {
      const input = { ...NO_INPUT, kick: i % 2 === 0 };
      room.queueInput("a", input, 1, i * 2 + 1);
      room.queueInput("a", { ...input, mx: 85 }, 1, i * 2 + 2);
    }
    for (let i = 0; i < edges; i++) {
      room.tick();
      const p = room.snapshot().players[0];
      assert.deepEqual(p.i, [85, 0, (i + 1) % 2]);
      assert.equal(p.ack, i * 2 + 2);
    }
  }
});

test("dopo un lungo stallo si scartano i tap obsoleti, ma vale l'ultimo movimento", () => {
  const { room, snap } = setup();
  for (let i = 0; i < 40; i++) room.tick();
  room.queueInput("a", press, 1, 1);
  room.queueInput("a", { ...NO_INPUT, mx: 80 }, 2, 2);
  room.queueInput("a", press, 1, 1); // sequenza già superata
  room.tick();
  const latest = snap();
  assert.equal(latest.players[0].ack, 2);
  assert.deepEqual(latest.players[0].i, [80, 0, 0]);
  assert.deepEqual(latest.events, []);
});

test("l'orizzonte lascia spazio al rilascio e una raffica non blocca il tasto", () => {
  for (const count of [2, 2000]) {
    const { room } = setup();
    for (let i = 0; i < count; i++) room.queueInput("a", i % 2 === 0 ? press : NO_INPUT, 1e9, i + 1);
    for (let i = 0; i < MAX_AHEAD; i++) room.tick();
    assert.equal(room.snapshot().events[0]?.type, "kick");
    room.tick();
    room.tick();
    const p = room.snapshot().players[0];
    assert.equal(p.ack, count);
    assert.equal(p.i[2], 0);
  }
});

test("contrasto simultaneo sulla palla: i due client simulano lo stesso tiro del server", () => {
  const { room, predictor, snap } = setup();
  room.player("b")!.x = 34;
  const other = new Predictor();
  for (const [id, client] of [["a", predictor], ["b", other]] as const) {
    room.queueInput(id, press, 3, 1);
    room.queueInput(id, NO_INPUT, 4, 2);
    client.record(3, press, 1);
    client.record(4, NO_INPUT, 2);
  }
  room.tick();
  const ahead = snap();
  assert.equal(ahead.players[0].future?.length, 2);
  predictor.receive(ahead);
  other.receive(ahead);
  for (let i = 2; i <= 8; i++) {
    room.tick();
    const a = predictor.sample(i, "a", dt)!;
    const b = other.sample(i, "b", dt)!;
    assert.deepEqual(a.ball, b.ball);
    assert.equal(a.ball.x, room.state.ball.x);
    assert.equal(a.ball.y, room.state.ball.y);
    assert.equal(a.players[0].k, i === 3);
    assert.equal(b.players[1].k, i === 3);
  }
  assert.equal(snap().events.filter((e) => e.type === "kick").length, 2);
});

test("intercettazione: calcio tenuto, palla in corsa, stesso tick di contatto sui due lati", () => {
  const { room, snap, sample, predictor } = setup();
  Object.assign(room.state.ball, { x: 60, vx: -5 });
  room.tick();
  predictor.receive(snap());
  const rings: number[] = [];
  predictor.onKick = (kick) => rings.push(kick.tick);
  room.queueInput("a", press, 3, 1);
  predictor.record(3, press, 1);
  for (let i = 2; i <= 18; i++) {
    room.tick();
    const shown = sample(i);
    assert.ok(Math.abs(shown.ball.x - room.state.ball.x) < 0.001);
  }
  const hits = snap().events.filter((e) => e.type === "kick");
  assert.equal(hits.length, 1);
  assert.deepEqual(rings, [hits[0].tick]);
});

test("una correzione vicino al tiro lascia al massimo un'unità di errore visivo", () => {
  const { room, snap, sample, predictor } = setup();
  sample(6.5);
  room.tick();
  room.state.ball.x = 18;
  predictor.receive(snap());
  assert.ok(Math.abs(sample(7).ball.x - 18) <= 1);
});

test("un gol simulato non modifica il risultato prima della conferma", () => {
  const { room, snap, sample, predictor } = setup();
  room.state.match = "running";
  room.state.timeLeft = 100;
  room.tick();
  Object.assign(room.state.ball, { x: 558, vx: 4 });
  predictor.receive(snap());
  assert.deepEqual(sample(3).score, [0, 0]);
  room.tick();
  predictor.receive(snap());
  assert.deepEqual(sample(4).score, [1, 0]);
});

test("l'orologio usa l'istante del comando, ignora i duplicati e limita le pause di rete", () => {
  const clock = new MatchClock();
  assert.equal(clock.sample(0), null);
  clock.snapshot(10, 0, 60);
  const first = clock.sample(0)!;
  assert.equal(clock.inputTick(32), Math.floor(first + 32 * 0.06) + 1);
  assert.equal(clock.snapshot(10, 100, 60), false);
  assert.equal(clock.snapshot(9, 100, 60), false);
  assert.ok(clock.sample(300)! <= 10 + MAX_AHEAD);
  assert.equal(clock.inputTick(301), undefined);
  assert.equal(clock.sample(1000), clock.sample(2000));
  clock.snapshot(130, 2000, 60);
  assert.ok(clock.sample(2000)! >= 130);
});

test("un singolo picco non cambia l'anticipo per i dieci secondi successivi", () => {
  const clock = new MatchClock();
  let last = 0;
  for (let i = 0; i < 60; i++) {
    const now = 250 * i;
    const tick = i * 15;
    clock.snapshot(tick, now, 60);
    const late = i === 24 ? 200 : 60;
    clock.pong(now - late, now, tick);
    const shown = clock.sample(now)!;
    assert.ok(shown >= last);
    assert.ok(Math.abs(shown - tick - 4.6) < 0.001);
    last = shown;
  }
});
