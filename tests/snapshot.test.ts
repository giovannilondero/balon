import { test } from "node:test";
import assert from "node:assert/strict";
import type { RoomInfo, Snapshot, SnapshotPlayer } from "../shared/protocol.ts";
import { decodeSnapshot, encodeSnapshot } from "../shared/snapshot.ts";

type Roster = NonNullable<RoomInfo["roster"]>;

function player(n: number, extra: Partial<SnapshotPlayer> = {}): SnapshotPlayer {
  return {
    id: `p${n}`, name: `Giocatore ${n}`, team: n % 2 ? "blue" : "red",
    x: 12.5 * n, y: -3.25 * n, vx: 0.5, vy: -0.75,
    i: [n * 10 - 50, -100, (n % 2) as 0 | 1],
    pk: n % 3 === 0, ka: n % 2 === 0, away: n === 4, bot: n > 6,
    ...extra,
  };
}

function snapshot(players: SnapshotPlayer[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    t: "snap", tick: 123456, ball: [1.5, -2.25, 3.125, -0.5], players, score: [3, 2],
    match: "running", phase: "play", phaseTimer: 90, kickoffTeam: "blue", timeLeft: 7200, golden: false, events: [],
    ...extra,
  };
}

const rosterOf = (s: Snapshot): Roster => s.players.map(({ id, name, bot }) => ({ id, name, bot }));
const roundtrip = (s: Snapshot) => decodeSnapshot(encodeSnapshot(s), rosterOf(s));

test("roundtrip con 10 giocatori, ack e comandi futuri", () => {
  const players = Array.from({ length: 10 }, (_, n) => player(n));
  players[0]!.ack = 4_000_000_000;
  players[1]!.future = [[1, 100, -100, 1], [121, 0, 5, 0]];
  const s = snapshot(players);
  assert.deepEqual(roundtrip(s), s);
});

test("roundtrip con eventi e stato di reset", () => {
  const s = snapshot([player(1), player(2)], {
    match: "ended", phase: "goal", kickoffTeam: "red", golden: true, timeLeft: 0, phaseTimer: 0, score: [0, 0], tick: 0,
    events: [
      { type: "goal", tick: 5, team: "red", scorer: null },
      { type: "kick", tick: 5, id: "p1", x: 1.5, y: 2 },
      { type: "end", tick: 6, winner: "blue" },
    ],
  });
  assert.deepEqual(roundtrip(s), s);

  const reset = snapshot([], { match: "warmup", phase: "kickoff", ball: [0, 0, 0, 0] });
  assert.deepEqual(roundtrip(reset), reset);
});

test("dimensione compatta", () => {
  const players = Array.from({ length: 10 }, (_, n) => player(n));
  const s = snapshot(players);
  assert.equal(encodeSnapshot(s).byteLength, 37 + 24 * 10);
  players[0]!.future = [[1, 0, 0, 0], [2, 0, 0, 0]];
  assert.equal(encodeSnapshot(s).byteLength, 37 + 24 * 10 + 6);
  assert.ok(encodeSnapshot(s).byteLength < JSON.stringify(s).length / 4);
});

test("posizioni e velocità in float32", () => {
  const s = snapshot([player(1, { x: 412.3456789, y: -187.000123, vx: 0.000123456, vy: -7.654321 })], {
    ball: [-399.99999, 200.12345, 12.3456789, -0.0001],
  });
  const d = roundtrip(s)!;
  const p = d.players[0]!;
  for (const [got, want] of [[p.x, 412.3456789], [p.y, -187.000123], [p.vx, 0.000123456], [p.vy, -7.654321], ...d.ball.map((b, k) => [b, s.ball[k]!])] as [number, number][]) {
    assert.equal(got, Math.fround(want));
    assert.ok(Math.abs(got - want) <= Math.abs(want) * 2 ** -23);
  }
});

test("rifiuta dati malformati o rosa diversa", () => {
  const s = snapshot([player(1), player(2)], { events: [{ type: "start", tick: 1 }] });
  const buf = encodeSnapshot(s);
  const roster = rosterOf(s);
  const plain = encodeSnapshot(snapshot([player(1), player(2)]));
  const patched = (src: ArrayBuffer, at: number, value: number) => {
    const copy = src.slice(0);
    new Uint8Array(copy)[at] = value;
    return copy;
  };

  assert.equal(decodeSnapshot(encodeSnapshot(s, 42), roster, 43), null);
  assert.deepEqual(decodeSnapshot(encodeSnapshot(s, 42), roster, 42), s);
  assert.equal(decodeSnapshot(buf, undefined), null);
  assert.equal(decodeSnapshot(buf, roster.slice(1)), null);
  assert.equal(decodeSnapshot(new ArrayBuffer(0), roster), null);
  assert.equal(decodeSnapshot(plain.slice(0, plain.byteLength - 1), roster), null);
  assert.equal(decodeSnapshot(plain.slice(0, 20), roster), null);
  // Byte in più senza il flag degli eventi.
  const longer = new Uint8Array(plain.byteLength + 1);
  longer.set(new Uint8Array(plain));
  assert.equal(decodeSnapshot(longer.buffer, roster), null);
  assert.equal(decodeSnapshot(patched(plain, 0, 2), roster), null); // versione
  assert.equal(decodeSnapshot(patched(plain, 25, 3), roster), null); // match fuori scala
  assert.equal(decodeSnapshot(patched(plain, 37 + 16, 101), roster), null); // mx fuori scala
  assert.equal(decodeSnapshot(patched(plain, 37 + 18, 255), roster), null); // flag giocatore
  // Eventi troncati o non validi.
  assert.equal(decodeSnapshot(buf.slice(0, buf.byteLength - 1), roster), null);
  const bad = (events: unknown) =>
    encodeSnapshot(snapshot([player(1), player(2)], { events: events as Snapshot["events"] }));
  assert.equal(decodeSnapshot(bad([{ type: "boom", tick: 1 }]), roster), null);
  assert.equal(decodeSnapshot(bad([{ type: "start" }]), roster), null);
  assert.equal(decodeSnapshot(bad([null]), roster), null);
  // Delta dei comandi futuri fuori da 1..121.
  assert.throws(() => encodeSnapshot(snapshot([player(1, { future: [[0, 0, 0, 0]] })])));
  const future = encodeSnapshot(snapshot([player(1, { future: [[1, 0, 0, 0]] })]));
  assert.equal(decodeSnapshot(patched(future, 37 + 25, 122), [roster[0]!]), null);
});
