import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { GameEvent } from "../shared/game.ts";
import { parseClientMessage } from "../shared/messages.ts";
import type { ClientMessage, RoomInfo, ServerMessage, Snapshot, SnapshotPlayer } from "../shared/protocol.ts";
import { encodeSnapshot, SNAPSHOT_VERSION } from "../shared/snapshot.ts";

// ---- globali minimi del browser, prima di importare il client ----

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  sent: ClientMessage[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null;

  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(raw: string) {
    const msg = parseClientMessage(raw);
    assert.ok(msg, `messaggio client non valido: ${raw}`);
    this.sent.push(msg);
  }
  close(code = 1000) {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.closedWith = code;
    this.drop(code);
  }
  // ---- lato test ----
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
  receive(msg: ServerMessage | string) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  frame(data: ArrayBuffer) {
    this.onmessage?.({ data });
  }
  of<T extends ClientMessage["t"]>(t: T) {
    return this.sent.filter((m): m is Extract<ClientMessage, { t: T }> => m.t === t);
  }
}

const sessionStore = new MemoryStorage();
const define = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define("sessionStorage", sessionStore);
define("localStorage", new MemoryStorage());
define("navigator", { languages: ["it"], language: "it" });
define("document", { documentElement: { lang: "" } });
define("location", { protocol: "http:", host: "balon.test" });
define("WebSocket", FakeSocket);

const { NetClient } = await import("../client/net.ts");
const { t } = await import("../client/i18n.ts");
type Client = InstanceType<typeof NetClient>;

// ---- fixture ----

const roster = [
  { id: "me", name: "Ada", bot: false },
  { id: "cpu", name: "CPU", bot: true },
];
const room: RoomInfo = {
  code: "ABCD", host: "Ada", kind: "online", players: 2, cpu: 1, max: 8, match: "running",
  rosterVersion: 7, roster, hostId: "me", minutes: 3, bots: { red: 0, blue: 1 }, botLevel: "easy", lastMatch: null,
};

function player(id: string, team: SnapshotPlayer["team"], x: number): SnapshotPlayer {
  const r = roster.find((p) => p.id === id)!;
  return { ...r, team, x, y: 0, vx: 0, vy: 0, i: [0, 0, 0], pk: false, ka: true, away: false };
}

function snap(tick: number, events: GameEvent[] = []): Snapshot {
  return {
    t: "snap", tick, ball: [0, 0, 0, 0], players: [player("me", "red", -100), player("cpu", "blue", 100)],
    score: [0, 0], match: "running", phase: "play", phaseTimer: 0, kickoffTeam: "red", timeLeft: 3600, golden: false, events,
  };
}
const binary = (tick: number, events: GameEvent[] = []) => encodeSnapshot(snap(tick, events), room.rosterVersion);

const sockets = () => FakeSocket.all;
const last = () => FakeSocket.all.at(-1)!;

/** Avanza a passi di 1 ms: Date (e quindi performance.now) segue ogni timer. */
function advance(ms: number) {
  for (let i = 0; i < ms; i++) mock.timers.tick(1);
}

function online(client: Client, ws = last()) {
  ws.open();
  ws.receive({ t: "welcome", id: "me" });
  assert.equal(client.status, "online");
  return ws;
}

function inMatch(client: Client) {
  const ws = online(client);
  ws.receive({ t: "joined", room });
  ws.frame(binary(100));
  return ws;
}

let statuses: string[];
let rooms: (RoomInfo | null)[];
let errors: string[];
let events: [GameEvent, boolean][];

function create() {
  const client = new NetClient();
  statuses = [client.status];
  rooms = [];
  errors = [];
  events = [];
  client.onStatus = (s) => statuses.push(s);
  client.onRoom = (r) => rooms.push(r);
  client.onError = (e) => errors.push(e);
  client.onEvent = (e, predicted) => events.push([e, predicted]);
  return client;
}

beforeEach(() => {
  FakeSocket.all = [];
  sessionStore.clear();
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 10_000 });
  mock.method(performance, "now", () => Date.now());
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

// ---- test ----

test("apre il socket, chiede gli snapshot binari e passa online al welcome", () => {
  const client = create();
  const ws = last();
  assert.equal(ws.url, "ws://balon.test/ws");
  assert.equal(ws.binaryType, "arraybuffer");
  assert.equal(client.status, "connecting");

  ws.open();
  const [hello] = ws.of("hello");
  assert.equal(hello?.binary, SNAPSHOT_VERSION);
  assert.equal(hello?.token, sessionStore.getItem("balon:token"));
  assert.match(hello!.token, /^[0-9a-f]{32}$/);

  ws.receive({ t: "welcome", id: "me" });
  assert.equal(client.id, "me");
  assert.equal(client.status, "online");
  assert.equal(ws.of("ping").length, 1);

  ws.receive({ t: "pong", c: ws.of("ping")[0]!.c - 42 });
  assert.equal(client.ping, 42);
});

test("decodifica snapshot binari con la rosa e consegna gli eventi in ordine, una volta", () => {
  const client = create();
  const ws = inMatch(client);
  const first: GameEvent[] = [{ type: "post", tick: 101, x: 1, y: 2 }, { type: "kick", tick: 101, id: "cpu", x: 3, y: 4 }];
  const second: GameEvent[] = [{ type: "goal", tick: 102, team: "blue", scorer: "cpu" }];
  ws.frame(binary(101, first));
  ws.receive(snap(102, second)); // anche il JSON resta accettato
  ws.frame(binary(102, second)); // duplicato: scartato
  ws.frame(binary(99, first)); // vecchio: scartato

  const state = client.sample(performance.now(), 1 / 60);
  assert.ok(state);
  assert.deepEqual(state.players.map((p) => p.id), ["me", "cpu"]);
  assert.deepEqual(events, [...first, ...second].map((e) => [e, false]));
  client.sample(performance.now(), 1 / 60);
  assert.equal(events.length, 3);
});

test("tre frame binari non validi di fila: chiusura 4002 e ripiego su JSON", () => {
  const client = create();
  const ws = inMatch(client);
  const bad = new ArrayBuffer(10);
  const corrupt = binary(101);
  new DataView(corrupt).setUint32(33, 999, true); // versione rosa sbagliata

  ws.frame(bad);
  ws.frame(corrupt);
  ws.frame(binary(101)); // valido: azzera il conteggio
  ws.frame(bad);
  ws.frame(bad);
  const warn = mock.method(console, "warn", () => {});
  ws.receive("{non json");
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(ws.closedWith, null);

  ws.frame(bad);
  assert.equal(ws.closedWith, 4002);
  assert.equal(client.status, "offline");

  advance(300);
  assert.equal(sockets().length, 2);
  last().open();
  const [hello] = last().of("hello");
  assert.ok(hello);
  assert.equal(hello.binary, undefined);
  assert.equal(hello.token, ws.of("hello")[0]!.token);
});

test("input: solo in stanza e online, seq locale crescente, ripartenza dopo la riconnessione", () => {
  const client = create();
  client.input([10, 0, 0]);
  assert.equal(last().sent.length, 0);

  const ws = online(client);
  client.input([20, 0, 0]);
  assert.equal(ws.of("input").length, 0);

  ws.receive({ t: "joined", room });
  assert.deepEqual(ws.of("input").map((m) => [m.i, m.seq, m.k]), [[[20, 0, 0], 1, undefined]]);
  ws.frame(binary(100));
  client.input([30, 0, 1]);
  client.input([40, 0, 0]);
  const inputs = ws.of("input");
  assert.deepEqual(inputs.map((m) => m.seq), [1, 2, 3]);
  assert.ok(inputs.slice(1).every((m) => typeof m.k === "number" && m.k > 100));

  ws.drop();
  assert.equal(client.status, "offline");
  client.input([50, 0, 0]);
  assert.equal(ws.of("input").length, 3);

  advance(300);
  const ws2 = online(client);
  assert.ok(client.room, "la stanza resta in attesa del rientro");
  ws2.receive({ t: "joined", room });
  ws2.frame(binary(140));
  client.input([60, 0, 0]);
  assert.deepEqual(ws2.of("input").map((m) => [m.i, m.seq]), [[[50, 0, 0], 1], [[60, 0, 0], 2]]);

  advance(1500);
  assert.deepEqual(errors, []);
  assert.deepEqual(statuses, ["connecting", "online", "offline", "connecting", "online"]);
});

test("se il server non ci rimette in partita entro 1,5 s la stanza è persa", () => {
  const client = create();
  const ws = inMatch(client);
  ws.drop();
  advance(300);
  const ws2 = online(client);
  ws2.receive({ t: "pong", c: performance.now() });
  advance(1499);
  assert.ok(client.room);
  advance(1);
  assert.equal(client.room, null);
  assert.deepEqual(rooms, [room, null]);
  assert.deepEqual(errors, [t("conn.roomGone")]);
});

test("backoff di riconnessione, azzerato all'apertura", () => {
  const client = create();
  last().drop();
  advance(299);
  assert.equal(sockets().length, 1);
  advance(1);
  assert.equal(sockets().length, 2);
  last().drop();
  advance(599);
  assert.equal(sockets().length, 2);
  advance(1);
  assert.equal(sockets().length, 3);
  online(client).drop();
  advance(300);
  assert.equal(sockets().length, 4);
});

test("chiusura 4000: nuovo token e stanza abbandonata", () => {
  const client = create();
  const ws = inMatch(client);
  const token = ws.of("hello")[0]!.token;
  ws.drop(4000);
  assert.equal(client.room, null);
  assert.deepEqual(rooms, [room, null]);
  const fresh = sessionStore.getItem("balon:token");
  assert.ok(fresh);
  assert.notEqual(fresh, token);

  advance(300);
  last().open();
  assert.equal(last().of("hello")[0]!.token, fresh);
});

test("stallo di 300 ms: gli input partono subito e il comando corrente viene risincronizzato", () => {
  const client = create();
  const ws = inMatch(client);
  client.input([10, 0, 0]);
  assert.equal(ws.of("input").length, 1);

  ws.close = () => assert.fail("nessun timeout di heartbeat atteso");
  advance(301);
  const pings = ws.of("ping").length;
  client.input([20, 0, 1]);
  assert.deepEqual(ws.of("input")[1], { t: "input", i: [20, 0, 1], k: 119, seq: 2 });

  ws.frame(binary(120, [{ type: "start", tick: 120 }]));
  const inputs = ws.of("input");
  assert.equal(inputs.length, 3);
  assert.deepEqual(inputs[2]!.i, [20, 0, 1]);
  assert.equal(inputs[2]!.seq, 3);
  assert.ok(typeof inputs[2]!.k === "number" && inputs[2]!.k > 120);
  assert.equal(ws.of("ping").length, pings + 1);

  ws.frame(binary(120, [{ type: "start", tick: 120 }])); // duplicato dopo la ripresa
  client.sample(performance.now(), 1 / 60);
  assert.deepEqual(events, [[{ type: "start", tick: 120 }, false]]);
});

test("heartbeat: senza pong per 8 s il socket si chiude con 4001", () => {
  const client = create();
  const ws = online(client);
  advance(8000);
  assert.equal(ws.closedWith, null);
  advance(250);
  assert.equal(ws.closedWith, 4001);
  assert.equal(client.status, "offline");
});

test("una scheda in background non entra in un ciclo di riconnessioni", () => {
  const client = create();
  const ws = inMatch(client);
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  try {
    advance(9000);
    assert.equal(ws.closedWith, null);
    assert.equal(client.stalled, true);
    ws.frame(binary(640));
    assert.equal(client.stalled, false);
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }
});

test("dopo un frame sospeso rimangono solo gli effetti recenti", () => {
  const client = create();
  const ws = inMatch(client);
  ws.frame(binary(101, [{ type: "kick", tick: 101, x: 1, y: 1, id: "cpu" }]));
  ws.frame(binary(200, [{ type: "end", tick: 200, winner: "red" }]));
  client.sample(performance.now(), 1 / 60);
  assert.deepEqual(events, [[{ type: "end", tick: 200, winner: "red" }, false]]);
});

test("il rilascio totale arriva al server anche se gli snapshot si interrompono", () => {
  const client = create();
  const ws = inMatch(client);
  client.input([100, 0, 1]);
  advance(350);
  client.input([0, 0, 0]);
  assert.deepEqual(ws.of("input").at(-1), { t: "input", i: [0, 0, 0], k: 122, seq: 2 });
});

test("un tap fra due snapshot distanti non perde né la pressione né il rilascio", () => {
  const client = create();
  const ws = inMatch(client);
  advance(500);
  assert.equal(client.stalled, true);
  client.input([-100, 0, 0]);
  client.input([-100, 0, 1]);
  advance(10);
  client.input([-100, 0, 0]);
  client.input([0, 0, 0]);
  assert.deepEqual(ws.of("input").map(({ seq, k, i }) => [seq, k, i]), [
    [1, 131, [-100, 0, 0]],
    [2, 131, [-100, 0, 1]],
    [3, 131, [-100, 0, 0]],
    [4, 131, [0, 0, 0]],
  ]);
  ws.frame(binary(132));
  assert.deepEqual(ws.of("input").at(-1)?.i, [0, 0, 0]);
});
