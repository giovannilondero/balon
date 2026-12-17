import { test } from "node:test";
import assert from "node:assert/strict";
import { isClientMessage, isServerMessage, parseClientMessage, parseServerMessage } from "../shared/messages.ts";
import type { ClientMessage, RoomInfo, ServerMessage, Snapshot } from "../shared/protocol.ts";

const roundTripClient = (msg: ClientMessage) => assert.deepEqual(parseClientMessage(JSON.stringify(msg)), msg);
const roundTripServer = (msg: ServerMessage) => assert.deepEqual(parseServerMessage(JSON.stringify(msg)), msg);

const room: RoomInfo = {
  code: "ABCD",
  host: "Ada",
  kind: "online",
  players: 2,
  cpu: 1,
  max: 8,
  match: "ended",
  roster: [
    { id: "p1", name: "Ada", bot: false },
    { id: "b1", name: "CPU", bot: true },
  ],
  hostId: "p1",
  minutes: 3,
  bots: { red: 0, blue: 1 },
  botLevel: "hard",
  lastMatch: {
    winner: "red",
    score: [2, 1],
    golden: false,
    duration: 180,
    goals: [{ time: 12, team: "red", scorerId: "p1", scorerName: "Ada", own: false }],
    players: [{ id: "p1", name: "Ada", team: "red", goals: 2, ownGoals: 0, kicks: 9, touches: 20, bot: false }],
    possessionRed: 55,
    mvpId: null,
  },
};

const snap: Snapshot = {
  t: "snap",
  tick: 120,
  ball: [550, 320, 0.5, -1],
  players: [
    {
      id: "p1",
      name: "Ada",
      team: "red",
      x: 100,
      y: 200,
      vx: 0,
      vy: 1,
      i: [100, -100, 1],
      pk: true,
      ack: 42,
      future: [[1, 0, 50, 0]],
      ka: false,
      away: false,
      bot: false,
    },
    { id: "b1", name: "CPU", team: "blue", x: 1, y: 2, vx: 0, vy: 0, i: [0, 0, 0], pk: false, ka: true, away: false, bot: true },
  ],
  score: [0, 0],
  match: "running",
  phase: "play",
  phaseTimer: 0,
  kickoffTeam: "blue",
  timeLeft: 3000,
  golden: false,
  events: [
    { type: "kick", tick: 119, id: "p1", x: 1, y: 2 },
    { type: "goal", tick: 119, team: "red", scorer: null },
    { type: "end", tick: 120, winner: null },
  ],
};

test("accetta ogni messaggio del client", () => {
  const all: ClientMessage[] = [
    { t: "hello", token: "abc" },
    { t: "hello", token: "abc", binary: 1 },
    { t: "list" },
    { t: "create", name: "Ada", kind: "local", minutes: 2 },
    { t: "create", name: "Ada", kind: "online", minutes: 2, cpu: "easy" },
    { t: "join", name: "Ada", code: "ABCD" },
    { t: "leave" },
    { t: "input", i: [100, -100, 1] },
    { t: "input", i: [0, 0, 0], k: 10, seq: 7 },
    { t: "team" },
    { t: "start" },
    { t: "start", minutes: 5 },
    { t: "warmup" },
    { t: "bot", team: "blue", delta: -1 },
    { t: "botLevel", level: "medium" },
    { t: "ping", c: 123.5 },
  ];
  for (const msg of all) roundTripClient(msg);
});

test("accetta ogni messaggio del server", () => {
  const { roster: _roster, ...noRoster } = room;
  const all: ServerMessage[] = [
    { t: "welcome", id: "p1" },
    { t: "rooms", rooms: [room], network: "lan" },
    { t: "joined", room },
    { t: "room", room: { ...noRoster, lastMatch: null } },
    { t: "left" },
    { t: "error", code: "room-full" },
    { t: "pong", c: 1 },
    { t: "pong", c: 1, a: 99 },
    snap,
  ];
  // JSON.stringify toglie le chiavi undefined: il confronto è sul testo riletto.
  for (const msg of all) assert.deepEqual(parseServerMessage(JSON.stringify(msg)), JSON.parse(JSON.stringify(msg)));
  roundTripServer(snap);
});

test("scarta testo non JSON senza lanciare eccezioni", () => {
  for (const raw of ["", "{", "nope", "null", "42", "[]", '"hello"']) {
    assert.equal(parseClientMessage(raw), null);
    assert.equal(parseServerMessage(raw), null);
  }
});

test("scarta messaggi del client non validi", () => {
  const bad = [
    { t: "unknown" },
    { token: "abc" },
    { t: "hello" },
    { t: "hello", token: 1 },
    { t: "hello", token: "abc", binary: 2 },
    { t: "create", name: "Ada", kind: "lan", minutes: 2 },
    { t: "create", name: "Ada", kind: "local" },
    { t: "create", name: "Ada", kind: "local", minutes: 2, cpu: "insane" },
    { t: "join", name: "Ada" },
    { t: "input", i: [0, 0] },
    { t: "input", i: [0, 0, 2] },
    { t: "input", i: [0, "0", 1] },
    { t: "input", i: [0, 0, 1, 1] },
    { t: "input", i: [0, 0, 1], seq: "1" },
    { t: "input", i: [0, 0, 1], seq: 0 },
    { t: "input", i: [0, 0, 1], seq: 1.5 },
    { t: "input", i: [0, 0, 1], seq: 2 ** 32 },
    { t: "bot", team: "green", delta: 1 },
    { t: "bot", team: "red", delta: 2 },
    { t: "ping" },
  ];
  for (const msg of bad) assert.equal(parseClientMessage(JSON.stringify(msg)), null, JSON.stringify(msg));
  // JSON non rappresenta NaN e Infinity (diventano null), ma un oggetto già decodificato sì.
  assert.equal(parseClientMessage('{"t":"ping","c":NaN}'), null);
  assert.equal(parseClientMessage('{"t":"ping","c":1e999}'), null);
  assert.equal(isClientMessage({ t: "ping", c: NaN }), false);
  assert.equal(isClientMessage({ t: "input", i: [Infinity, 0, 0] }), false);
  assert.equal(isClientMessage({ t: "input", i: [0, 0, 0], k: NaN }), false);
});

test("scarta messaggi del server non validi", () => {
  const { ack: _ack, ...noAck } = snap.players[0]!;
  const bad: unknown[] = [
    { t: "welcome" },
    { t: "rooms", rooms: [room] },
    { t: "rooms", rooms: [{ ...room, kind: "x" }], network: "lan" },
    { t: "joined", room: { ...room, hostId: undefined } },
    { t: "room", room: { ...room, bots: { red: 1 } } },
    { t: "room", room: { ...room, roster: [{ id: "p1", name: "Ada" }] } },
    { t: "room", room: { ...room, lastMatch: { ...room.lastMatch, score: [1] } } },
    { t: "error", code: "boom" },
    { t: "pong", c: "1" },
    { ...snap, ball: [1, 2, 3] },
    { ...snap, players: [{ ...noAck, future: [[1, 0, 0, 3]] }] },
    { ...snap, players: [{ ...snap.players[0], pk: undefined }] },
    { ...snap, events: [{ type: "goal", tick: 1, team: "red" }] },
    { ...snap, phase: "halftime" },
  ];
  for (const msg of bad) assert.equal(parseServerMessage(JSON.stringify(msg)), null, JSON.stringify(msg));
  assert.equal(isServerMessage({ ...snap, tick: NaN }), false);
  assert.equal(isServerMessage({ ...snap, ball: [NaN, 0, 0, 0] }), false);
  assert.equal(isServerMessage({ t: "pong", c: 1, a: NaN }), false);
});
