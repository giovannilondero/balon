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
let events: GameEvent[];

function create() {
  const client = new NetClient();
  statuses = [client.status];
  rooms = [];
  errors = [];
  events = [];
  client.onStatus = (s) => statuses.push(s);
  client.onRoom = (r) => rooms.push(r);
  client.onError = (e) => errors.push(e);
  client.onEvent = e => events.push(e);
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
  advance(40);
  client.sample(performance.now(), 1 / 60);
  assert.deepEqual(events, [...first, ...second]);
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
  assert.deepEqual(events, [{ type: "start", tick: 120 }]);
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
  assert.deepEqual(events, [{ type: "end", tick: 200, winner: "red" }]);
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

test("due calci opposti si annullano senza mostrare il tiro locale né duplicare gli effetti", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  const contact = (tick: number, hits: GameEvent[] = []) => ({
    ...snap(tick, hits), players: [player("me", "red", -34), player("cpu", "blue", 34)],
  });
  ws.receive(contact(100));
  const frame = () => client.sample(performance.now(), 1 / 60)!;
  frame();
  client.input([0, 0, 1]);
  advance(17);
  assert.ok(frame().players[0].k);
  assert.equal(frame().ball.x, 0);
  assert.deepEqual(events, []);
  const hits: GameEvent[] = ["me", "cpu"].map(id => ({ type: "kick", id, x: 0, y: 0, tick: 104 }));
  advance(17);
  ws.receive(contact(102));
  assert.equal(frame().ball.x, 0);
  advance(33);
  ws.frame(encodeSnapshot(contact(104, hits), room.rosterVersion));
  assert.equal(frame().ball.x, 0);
  assert.deepEqual(events, []);
  for (let i = 0; i < 10; i++) {
    advance(9);
    assert.deepEqual(frame().ball, { x: 0, y: 0 });
  }
  assert.deepEqual(events, hits);
});

test("la palla parte al contatto confermato, si ferma senza dati e recupera senza saltare", () => {
  const client = create();
  const ws = inMatch(client);
  const x = () => client.sample(performance.now(), 1 / 60)!.ball.x;
  assert.equal(x(), 0);
  advance(34);
  ws.receive({ ...snap(102, [{ type: "kick", tick: 102, id: "cpu", x: 0, y: 0 }]), ball: [5, 0, 5, 0] });
  assert.equal(x(), 0);
  advance(18);
  const first = x();
  assert.ok(first > 0 && first < 1);
  advance(17);
  assert.equal(x(), 5);
  assert.equal(events.length, 1);
  for (let i = 0; i < 6; i++) {
    advance(17);
    assert.equal(x(), 5);
  }
  for (let tick = 104; tick <= 110; tick += 2) ws.receive({ ...snap(tick), ball: [5 * (tick - 101), 0, 5, 0] });
  let before = x();
  assert.equal(before, 5);
  for (let i = 0; i < 12; i++) {
    advance(17);
    const after = x();
    assert.ok(after >= before && after - before <= 5.7);
    before = after;
  }
  assert.equal(before, 45);
});

test("una raffica conserva il cambio di direzione fra due tiri consecutivi", () => {
  const client = create();
  const ws = inMatch(client);
  const x = () => client.sample(performance.now(), 1 / 60)!.ball.x;
  assert.equal(x(), 0);
  advance(50);
  const hits: GameEvent[] = [
    { type: "kick", id: "me", tick: 102, x: 0, y: 0 },
    { type: "kick", id: "cpu", tick: 103, x: 5, y: 0 },
  ];
  ws.receive({ ...snap(103, hits), ball: [4, 0, -1, 0] });
  assert.equal(x(), 0);
  advance(33);
  assert.ok(x() > 4.8);
  advance(17);
  assert.equal(x(), 4);
  assert.deepEqual(events, hits);
});

test("dopo un gol il pallone ricompare a centrocampo senza passare attraverso i giocatori", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  ws.receive({ ...snap(200), phase: "goal", phaseTimer: 2, ball: [570, 0, 0, 0] });
  const x = () => client.sample(performance.now(), 1 / 60)!.ball.x;
  assert.equal(x(), 570);
  advance(34);
  ws.receive({ ...snap(202), phase: "kickoff", players: [player("me", "red", -275), player("cpu", "blue", 275)] });
  assert.equal(x(), 570);
  advance(17);
  assert.equal(x(), 570);
  advance(17);
  const kickoff = client.sample(performance.now(), 1 / 60)!;
  assert.equal(kickoff.ball.x, 0);
  assert.deepEqual(kickoff.players.map(p => p.x), [-275, 275]);
});

test("a portata di tiro il movimento laterale risponde senza attendere il prossimo snapshot", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  ws.receive({ ...snap(100), players: [player("me", "red", -34), player("cpu", "blue", 34)] });
  const frame = () => client.sample(performance.now(), 1 / 60)!;
  frame();
  client.input([0, 100, 0]);
  advance(17);
  const moved = frame();
  assert.ok(moved.players[0].y > 0.1);
  assert.equal(moved.players[1].y, 0);
  assert.deepEqual(moved.ball, { x: 0, y: 0 });
});

test("un tap fra due frame illumina subito il disco senza inventare un impatto", () => {
  const client = create();
  inMatch(client);
  const frame = () => client.sample(performance.now(), 1 / 60)!;
  frame();
  client.input([0, 0, 1]);
  advance(4);
  client.input([0, 0, 0]);
  advance(12);
  assert.equal(frame().players[0].k, true);
  advance(80);
  assert.equal(frame().players[0].k, false);
  assert.deepEqual(events, []);
});

test("in corsa il disco locale non supera il pallone ancora in attesa di conferma", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  ws.receive({ ...snap(100), players: [{ ...player("me", "red", -34), vx: 3 }, player("cpu", "blue", 200)] });
  client.sample(performance.now(), 1 / 60);
  client.input([100, 0, 1]);
  for (let i = 0; i < 6; i++) {
    advance(17);
    const frame = client.sample(performance.now(), 1 / 60)!;
    assert.equal(frame.ball.x, 0);
    assert.ok(frame.players[0].x <= -31);
  }
});

test("dopo un tiro la posizione locale recupera senza balzare in avanti", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  const state = (tick: number) => ({
    ...snap(tick), players: [{ ...player("me", "red", -34 + 3 * (tick - 100)), vx: 3 }, player("cpu", "blue", 200)],
  });
  ws.receive(state(100));
  const frame = () => client.sample(performance.now(), 1 / 60)!;
  frame();
  client.input([100, 0, 1]);
  advance(85);
  let x = frame().players[0].x;
  assert.equal(x, -31);
  for (let tick = 101; tick <= 110; tick++) {
    ws.receive({ ...state(tick), ball: [6 * (tick - 100), 0, 6, 0] });
    advance(17);
    const next = frame();
    const moved: number = next.players[0].x - x;
    assert.ok(moved >= 0 && moved < 4.7);
    x = next.players[0].x;
  }
  assert.ok(x > -10);
});

test("passare a lato con nove unità di spazio non sposta il disco dalla sua traiettoria", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "pong", c: performance.now() - 240 });
  ws.receive({ t: "joined", room });
  const me = player("me", "red", -40);
  me.vx = 3;
  me.y = 40;
  me.i = [100, 0, 0];
  ws.receive({ ...snap(100), players: [me, player("cpu", "blue", 200)] });
  const frame = client.sample(performance.now(), 1 / 60)!;
  assert.ok(frame.players[0].x > 0);
  assert.equal(frame.players[0].y, 40);
});

test("solo le transizioni del tasto calcio chiedono l'applicazione immediata e conservano il tick", () => {
  const client = create();
  const ws = inMatch(client);
  client.input([100, 0, 0]);
  client.input([100, 0, 1]);
  client.input([0, 0, 1]);
  client.input([0, 0, 0]);
  assert.deepEqual(ws.of("input").map(m => m.asap), [undefined, true, undefined, true]);
  assert.ok(ws.of("input").every(m => m.k !== undefined && m.k > 100));
});

test("la palla mantiene la cadenza quando il giocatore è vicino ma arriva solo uno stato su due", () => {
  const client = create();
  const ws = online(client);
  ws.receive({ t: "joined", room });
  const start = performance.now();
  let last = 0;
  for (let frame = 0; frame < 160; frame++) {
    const tick = frame / 2;
    const time = Math.round(tick * 1000 / 60);
    advance(start + time - performance.now());
    if (frame % 4 === 0) {
      ws.receive({
        ...snap(100 + tick),
        ball: [tick, 0, 1, 0],
        players: [player("me", "red", tick - 34), player("cpu", "blue", 200)],
      });
    }
    const x = client.sample(performance.now(), 1 / 120)!.ball.x;
    if (frame > 10) assert.ok(x - last > 0.4 && x - last < 0.6);
    last = x;
  }
});

test("senza connessione automatica il socket si apre solo con connect, una volta", () => {
  const client = new NetClient(false);
  assert.equal(sockets().length, 0);

  client.connect();
  assert.equal(sockets().length, 1);
  const ws = last();
  assert.equal(ws.url, "ws://balon.test/ws");

  client.connect();
  assert.equal(sockets().length, 1);
  ws.open();
  assert.equal(ws.of("hello").length, 1);
});

test("disconnect ferma heartbeat e riconnessioni e azzera stanza e id", () => {
  const client = create();
  const ws = inMatch(client);
  const statuses: string[] = [];
  client.onStatus = (s) => statuses.push(s);
  client.onRoom = () => assert.fail("disconnect non deve chiamare onRoom");

  client.disconnect();
  assert.equal(client.room, null);
  assert.equal(client.id, null);
  assert.equal(ws.readyState, FakeSocket.CLOSED);

  advance(6000);
  assert.equal(sockets().length, 1);
  assert.deepEqual(statuses, []);
});

test("disconnect annulla anche una riconnessione in attesa", () => {
  const client = create();
  last().drop();
  assert.equal(client.status, "offline");

  client.disconnect();
  advance(6000);
  assert.equal(sockets().length, 1);
  assert.equal(client.room, null);
  assert.equal(client.id, null);
});

test("disconnect(true) cambia il token inviato nel prossimo hello", () => {
  const client = create();
  const ws = last();
  ws.open();
  const old = ws.of("hello")[0]!.token;

  client.disconnect(true);
  const fresh = sessionStore.getItem("balon:token");
  assert.ok(fresh);
  assert.notEqual(fresh, old);

  client.connect();
  const next = last();
  assert.notEqual(next, ws);
  next.open();
  assert.equal(next.of("hello")[0]!.token, fresh);
});
