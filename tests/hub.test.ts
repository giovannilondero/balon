// Test dell'Hub con Peer finti e messaggi veri (JSON, come dal browser).
// Niente attese reali: timer e orologio sono finti (mock di node:test).
import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { parseServerMessage } from "../shared/messages.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { Hub, type Peer } from "../server/hub.ts";
import { MAX_PLAYERS, TICK_RATE } from "../shared/game.ts";

const GRACE_MS = 20_000;
const DT = 1000 / TICK_RATE;
/** Tick a cui prenotare un comando: entro l'orizzonte consentito dal server. */
const AHEAD = 12;
const HOME = { key: "203.0.113.7", lan: false };
const ELSEWHERE = { key: "198.51.100.9", lan: false };

type Kind = ServerMessage["t"];

class MockPeer implements Peer {
  readonly network: Peer["network"];
  session: Peer["session"] = null;
  sent: ServerMessage[] = [];
  bufferedAmount = 0;
  closed: { code: number; reason: string }[] = [];

  constructor(network: Peer["network"] = HOME) {
    this.network = network;
  }

  send(data: string) {
    const msg = parseServerMessage(data);
    assert.ok(msg, "Il server deve rispettare lo schema del protocollo");
    this.sent.push(msg);
  }

  close(code: number, reason: string) {
    this.closed.push({ code, reason });
  }

  of<T extends Kind>(t: T) {
    return this.sent.filter((m): m is Extract<ServerMessage, { t: T }> => m.t === t);
  }

  last<T extends Kind>(t: T) {
    const msg = this.of(t).at(-1);
    assert.ok(msg, "Messaggio atteso: " + t);
    return msg;
  }

  clear() {
    this.sent = [];
  }
}

/** Hub nuovo, log zittiti, timer e performance.now finti. */
function setup(t: TestContext) {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const hub = new Hub();

  const msg = (peer: MockPeer, body: unknown) => hub.message(peer, JSON.stringify(body));

  const connect = (who: string, network = HOME) => {
    const peer = new MockPeer(network);
    msg(peer, { t: "hello", token: tokenOf(who) });
    const welcome = peer.last("welcome");
    assert.ok(welcome, `welcome per ${who}`);
    return { peer, id: welcome.id as string };
  };

  /** Stessa persona, nuova connessione (stesso token). */
  const reconnect = (who: string, network = HOME) => connect(who, network);

  const create = (peer: MockPeer, opts: Record<string, unknown> = {}) => {
    msg(peer, { t: "create", name: "Host", kind: "local", minutes: 3, ...opts });
    const joined = peer.last("joined");
    assert.ok(joined, "joined dopo create");
    return joined.room.code as string;
  };

  const join = (peer: MockPeer, code: string, name = "Guest") => msg(peer, { t: "join", name, code });

  /** Fa girare il loop per circa `ticks` tick di simulazione. */
  const runTicks = (ticks: number) => {
    // Orologio e timer avanzano insieme, un millisecondo alla volta: un solo tick() lungo
    // farebbe scattare una volta sola il timer che il loop riarma a ogni giro.
    // Il millisecondo in più copre gli arrotondamenti sull'ultimo tick.
    for (let ms = Math.ceil(ticks * DT) + 1; ms > 0; ms--) {
      now += 1;
      t.mock.timers.tick(1);
    }
  };

  /** Fa scorrere il tempo dei timer senza far avanzare la simulazione. */
  const wait = (ms: number) => t.mock.timers.tick(ms);

  const stall = (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  return { hub, msg, connect, reconnect, create, join, runTicks, wait, stall };
}

function tokenOf(who: string) {
  return `token-${who}-0123456789abcdef`;
}

function snapPlayer(peer: MockPeer, id: string) {
  const snap = peer.last("snap");
  assert.ok(snap, "nessuno snapshot ricevuto");
  const player = snap.players.find((p) => p.id === id);
  assert.ok(player);
  return player;
}

describe("handshake e messaggi non validi", () => {
  test("prima di hello si ignora tutto tranne ping; JSON rotto o non oggetto non fa danni", (t) => {
    const { hub, msg } = setup(t);
    const peer = new MockPeer();
    for (const raw of ["{", "null", "42", '"x"', "[]", "x".repeat(2000)]) hub.message(peer, raw);
    msg(peer, { t: "list" });
    msg(peer, { t: "create", name: "A", kind: "local", minutes: 3 });
    assert.deepEqual(peer.sent, []);
    msg(peer, { t: "ping", c: 7 });
    assert.deepEqual(peer.sent, [{ t: "pong", c: 7 }]);
  });

  test("token troppo corto o lungo: bad-token e nessuna sessione", (t) => {
    const { msg } = setup(t);
    const peer = new MockPeer();
    msg(peer, { t: "hello", token: "short" });
    assert.deepEqual(peer.sent, [{ t: "error", code: "bad-token" }]);
    msg(peer, { t: "hello", token: "x".repeat(65) });
    assert.equal(peer.of("error").length, 2);
    peer.clear();
    msg(peer, { t: "list" });
    assert.deepEqual(peer.sent, []);
  });

  test("un solo hello per connessione", (t) => {
    const { msg, connect } = setup(t);
    const { peer } = connect("a");
    msg(peer, { t: "hello", token: tokenOf("b") });
    assert.equal(peer.of("welcome").length, 1);
  });

  test("ping in stanza riporta il tick", (t) => {
    const { msg, connect, create } = setup(t);
    const { peer } = connect("a");
    create(peer);
    msg(peer, { t: "ping", c: 3 });
    assert.deepEqual(peer.last("pong"), { t: "pong", c: 3, a: 0 });
  });
});

describe("accesso alle stanze", () => {
  test("create: nome obbligatorio, ripulito e accorciato; minuti non validi → 3; l'host è chi crea", (t) => {
    const { msg, connect, create } = setup(t);
    const { peer, id } = connect("a");
    msg(peer, { t: "create", name: "   ", kind: "local", minutes: 3 });
    assert.deepEqual(peer.last("error"), { t: "error", code: "name-required" });
    create(peer, { name: "  Un nome davvero troppo lungo  ", minutes: 7 });
    const room = peer.last("joined").room;
    assert.equal(room.host, "Un nome davvero ");
    assert.equal(room.minutes, 3);
    assert.equal(room.kind, "local");
    assert.equal(room.hostId, id);
    assert.equal(room.players, 1);
  });

  test("list mostra solo le stanze locali della stessa rete", (t) => {
    const { msg, connect, create } = setup(t);
    const a = connect("a");
    const local = create(a.peer);
    const b = connect("b");
    create(b.peer, { kind: "online" });
    const far = connect("far", ELSEWHERE);
    create(far.peer);

    const viewer = connect("viewer");
    msg(viewer.peer, { t: "list" });
    const list = viewer.peer.last("rooms");
    assert.equal(list.network, "internet");
    assert.deepEqual(
      list.rooms.map((r) => r.code),
      [local],
    );
  });

  test("join: codice case-insensitive con spazi; errori not-found, local-only, name-required", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const local = create(host.peer);
    const online = create(connect("host2").peer, { kind: "online" });

    const far = connect("far", ELSEWHERE);
    join(far.peer, "0000");
    assert.equal(far.peer.last("error").code, "room-not-found");
    join(far.peer, local);
    assert.equal(far.peer.last("error").code, "room-local-only");
    join(far.peer, ` ${online.toLowerCase()} `);
    assert.equal(far.peer.last("joined").room.code, online);

    const near = connect("near");
    msg(near.peer, { t: "join", name: "", code: local });
    assert.equal(near.peer.last("error").code, "name-required");
    join(near.peer, local.toLowerCase());
    assert.equal(near.peer.last("joined").room.players, 2);
    // L'host viene avvisato.
    assert.equal(host.peer.last("room").room.players, 2);
  });

  test("rientrare nella propria stanza non duplica il giocatore", (t) => {
    const { connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    g.peer.clear();
    join(g.peer, code);
    assert.equal(g.peer.last("joined").room.players, 2);
    assert.equal(g.peer.of("room").length, 0);
  });

  test("room-full oltre MAX_PLAYERS persone", (t) => {
    const { connect, create, join } = setup(t);
    const code = create(connect("p0").peer);
    for (let i = 1; i < MAX_PLAYERS; i++) {
      const p = connect(`p${i}`);
      join(p.peer, code);
      assert.ok(p.peer.last("joined"));
    }
    const late = connect("late");
    join(late.peer, code);
    assert.equal(late.peer.last("error").code, "room-full");
  });

  test("creare o entrare altrove lascia la stanza precedente", (t) => {
    const { connect, create, join } = setup(t);
    const host = connect("host");
    const first = create(host.peer);
    const g = connect("g");
    join(g.peer, first);
    create(g.peer);
    assert.equal(host.peer.last("room").room.players, 1);
  });
});

describe("autorità dell'host", () => {
  test("chi non è host non può start, warmup, bot, botLevel", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    host.peer.clear();
    msg(g.peer, { t: "start", minutes: 2 });
    msg(g.peer, { t: "warmup" });
    msg(g.peer, { t: "bot", team: "red", delta: 1 });
    msg(g.peer, { t: "botLevel", level: "hard" });
    assert.deepEqual(host.peer.sent, []);
    msg(host.peer, { t: "botLevel", level: "easy" });
    const room = host.peer.last("room").room;
    assert.equal(room.match, "warmup");
    assert.deepEqual(room.bots, { red: 0, blue: 0 });
    assert.equal(room.minutes, 3);
    assert.equal(room.botLevel, "easy");
  });

  test("host: bot aggiunti e tolti, livello e squadra validati", (t) => {
    const { msg, connect, create } = setup(t);
    const host = connect("host");
    create(host.peer);
    host.peer.clear();
    msg(host.peer, { t: "bot", team: "green", delta: 1 });
    msg(host.peer, { t: "botLevel", level: "impossible" });
    assert.deepEqual(host.peer.sent, []);
    msg(host.peer, { t: "bot", team: "blue", delta: 1 });
    msg(host.peer, { t: "bot", team: "blue", delta: 1 });
    assert.deepEqual(host.peer.last("room").room.bots, { red: 0, blue: 2 });
    msg(host.peer, { t: "bot", team: "blue", delta: -1 });
    assert.deepEqual(host.peer.last("room").room.bots, { red: 0, blue: 1 });
    msg(host.peer, { t: "bot", team: "red", delta: -1 }); // nessun bot rosso: niente da togliere
    assert.deepEqual(host.peer.last("room").room.bots, { red: 0, blue: 1 });
  });

  test("warmup solo a partita finita", (t) => {
    const { msg, connect, create } = setup(t);
    const host = connect("host");
    create(host.peer);
    host.peer.clear();
    msg(host.peer, { t: "warmup" });
    assert.deepEqual(host.peer.sent, []);
    msg(host.peer, { t: "start" });
    host.peer.clear();
    msg(host.peer, { t: "warmup" });
    assert.deepEqual(host.peer.sent, []);
  });

  test("start: minuti validi applicati, non validi ignorati, fuori stanza nulla", (t) => {
    const { msg, connect, create } = setup(t);
    const lonely = connect("lonely");
    msg(lonely.peer, { t: "start", minutes: 2 });
    assert.equal(lonely.peer.of("room").length, 0);

    const host = connect("host");
    create(host.peer);
    msg(host.peer, { t: "start", minutes: 7 });
    const room = host.peer.last("room").room;
    assert.equal(room.match, "running");
    assert.equal(room.minutes, 3);
  });

  test("start con minuti validi", (t) => {
    const { msg, connect, create } = setup(t);
    const host = connect("host");
    create(host.peer);
    msg(host.peer, { t: "start", minutes: 5 });
    assert.equal(host.peer.last("room").room.minutes, 5);
  });

  test("cambio squadra: libero in riscaldamento, bloccato a squadre pari in partita", (t) => {
    const { msg, connect, create, join, runTicks } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    msg(g.peer, { t: "team" });
    msg(g.peer, { t: "team" });
    assert.equal(g.peer.of("error").length, 0);
    msg(host.peer, { t: "start" });
    msg(g.peer, { t: "team" });
    assert.equal(g.peer.last("error").code, "team-switch-locked");
    runTicks(2);
    assert.notEqual(snapPlayer(g.peer, g.id).team, snapPlayer(g.peer, host.id).team);
  });

  test("input: assi limitati a ±100, ignorato da chi non è in stanza", (t) => {
    const { msg, connect, create, runTicks } = setup(t);
    const outsider = connect("out");
    msg(outsider.peer, { t: "input", i: [1, 1, 1] });
    msg(outsider.peer, { t: "input", i: "nope" });
    const host = connect("host");
    create(host.peer);
    msg(host.peer, { t: "input", i: [999, -999.4, 1] });
    runTicks(4);
    assert.deepEqual(snapPlayer(host.peer, host.id).i, [100, -100, 1]);
    msg(host.peer, { t: "input", i: ["x", null, 0] });
    runTicks(4);
    assert.deepEqual(snapPlayer(host.peer, host.id).i, [100, -100, 1]);
  });
});

describe("passaggio dell'host", () => {
  test("se l'host esce, il ruolo passa a chi resta e lui riceve left", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    msg(host.peer, { t: "leave" });
    assert.ok(host.peer.last("left"));
    const room = g.peer.last("room").room;
    assert.equal(room.hostId, g.id);
    assert.equal(room.players, 1);
  });

  test("si preferisce una persona connessa a una in attesa di riconnessione", (t) => {
    const { hub, msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const away = connect("away");
    join(away.peer, code);
    const here = connect("here");
    join(here.peer, code);
    hub.close(away.peer);
    msg(host.peer, { t: "leave" });
    assert.equal(here.peer.last("room").room.hostId, here.id);
  });

  test("scaduta la grazia dell'host, il ruolo passa e lui esce dalla stanza", (t) => {
    const { hub, connect, create, join, wait } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    hub.close(host.peer);
    wait(GRACE_MS - 1);
    assert.equal(g.peer.last("room").room.hostId, host.id);
    wait(1);
    const room = g.peer.last("room").room;
    assert.equal(room.hostId, g.id);
    assert.equal(room.players, 1);
  });

  test("senza persone la stanza chiude anche se restano bot", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer, { cpu: "easy" });
    msg(host.peer, { t: "leave" });
    const g = connect("g");
    join(g.peer, code);
    assert.equal(g.peer.last("error").code, "room-not-found");
  });
});

describe("riconnessione e grazia", () => {
  test("riconnessione entro la grazia: stesso id, posto ripreso, away si spegne", (t) => {
    const { hub, connect, reconnect, create, join, runTicks, wait } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    hub.close(g.peer);
    runTicks(2);
    assert.equal(snapPlayer(host.peer, g.id).away, true);
    wait(GRACE_MS - 1000); // runTicks ha già fatto scorrere i timer di qualche ms

    const again = reconnect("g");
    assert.equal(again.id, g.id);
    assert.equal(again.peer.last("joined").room.code, code);
    wait(GRACE_MS * 2); // il vecchio timer non deve più scattare
    runTicks(2);
    assert.equal(snapPlayer(again.peer, g.id).away, false);
    assert.equal(snapPlayer(host.peer, g.id).away, false);
  });

  test("scaduta la grazia: fuori dalla stanza, sessione dimenticata", (t) => {
    const { hub, connect, reconnect, create, join, wait } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    hub.close(g.peer);
    wait(GRACE_MS);
    assert.equal(host.peer.last("room").room.players, 1);
    const again = reconnect("g");
    assert.notEqual(again.id, g.id);
    assert.equal(again.peer.of("joined").length, 0);
  });

  test("chi si disconnette fuori da una stanza viene dimenticato dopo la grazia", (t) => {
    const { hub, connect, reconnect, wait } = setup(t);
    const a = connect("a");
    hub.close(a.peer);
    wait(GRACE_MS - 1);
    assert.equal(reconnect("a").id, a.id);
    const b = connect("b");
    hub.close(b.peer);
    wait(GRACE_MS);
    assert.notEqual(reconnect("b").id, b.id);
  });

  test("i comandi in coda si azzerano alla disconnessione", (t) => {
    const { hub, msg, connect, reconnect, create, runTicks } = setup(t);
    const host = connect("host");
    create(host.peer);
    msg(host.peer, { t: "input", i: [100, 0, 0], k: AHEAD });
    hub.close(host.peer);
    const again = reconnect("host");
    runTicks(AHEAD + 6);
    assert.deepEqual(snapPlayer(again.peer, host.id).i, [0, 0, 0]);
  });

  test("controllo: senza disconnessione il comando in coda viene applicato al suo tick", (t) => {
    const { msg, connect, create, runTicks } = setup(t);
    const host = connect("host");
    create(host.peer);
    msg(host.peer, { t: "input", i: [100, 0, 0], k: AHEAD });
    runTicks(AHEAD - 6);
    assert.deepEqual(snapPlayer(host.peer, host.id).i, [0, 0, 0]);
    runTicks(10);
    assert.deepEqual(snapPlayer(host.peer, host.id).i, [100, 0, 0]);
  });

  test("close di un peer senza sessione o già chiuso non fa nulla", (t) => {
    const { hub, connect, create, wait } = setup(t);
    hub.close(new MockPeer());
    const host = connect("host");
    create(host.peer);
    hub.close(host.peer);
    hub.close(host.peer);
    wait(GRACE_MS);
  });
});

describe("stesso token da un'altra connessione", () => {
  test("la nuova connessione prende la sessione, la vecchia viene chiusa con 4000", (t) => {
    const { connect, reconnect, create } = setup(t);
    const first = connect("a");
    const code = create(first.peer);
    const second = reconnect("a");
    assert.equal(second.id, first.id);
    assert.deepEqual(first.peer.closed, [{ code: 4000, reason: "Session opened elsewhere" }]);
    assert.equal(second.peer.last("joined").room.code, code);
  });

  test("la chiusura della vecchia connessione non mette away né avvia la grazia", (t) => {
    const { hub, connect, reconnect, create, join, runTicks, wait } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const first = connect("g");
    join(first.peer, code);
    const second = reconnect("g");
    hub.close(first.peer);
    wait(GRACE_MS * 2);
    runTicks(2);
    const me = snapPlayer(host.peer, first.id);
    assert.ok(me, "ancora in stanza");
    assert.equal(me.away, false);
    assert.ok(second.peer.last("snap"), "gli snapshot arrivano alla nuova connessione");
  });

  test("gli aggiornamenti vanno solo alla connessione nuova", (t) => {
    const { msg, connect, reconnect, create } = setup(t);
    const first = connect("a");
    create(first.peer);
    const second = reconnect("a");
    first.peer.clear();
    msg(second.peer, { t: "bot", team: "blue", delta: 1 });
    assert.equal(first.peer.sent.length, 0);
    assert.ok(second.peer.last("room"));
  });

  // Regressione: la vecchia connessione (non ancora chiusa dal trasporto) non deve più agire sulla sessione.
  test("regressione: la connessione superata non può più mandare leave", (t) => {
    const { msg, connect, reconnect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const first = connect("g");
    join(first.peer, code);
    const second = reconnect("g");
    first.peer.clear();
    msg(first.peer, { t: "leave" });
    assert.equal(first.peer.of("left").length, 0, "la vecchia connessione non riceve left");
    assert.equal(host.peer.last("room").room.players, 2, "la sessione resta in stanza");
    assert.equal(second.peer.of("left").length, 0);
  });

  test("regressione: la connessione superata non può più mandare input", (t) => {
    const { msg, connect, reconnect, create, runTicks } = setup(t);
    const first = connect("host");
    create(first.peer);
    const second = reconnect("host");
    msg(first.peer, { t: "input", i: [100, 100, 1] });
    runTicks(4);
    assert.deepEqual(snapPlayer(second.peer, first.id).i, [0, 0, 0]);
  });

  test("regressione: la connessione superata non può più dare comandi da host", (t) => {
    const { msg, connect, reconnect, create } = setup(t);
    const first = connect("host");
    create(first.peer);
    const second = reconnect("host");
    second.peer.clear();
    msg(first.peer, { t: "start", minutes: 2 });
    msg(first.peer, { t: "bot", team: "blue", delta: 1 });
    msg(first.peer, { t: "create", name: "Altra", kind: "local", minutes: 3 });
    assert.equal(second.peer.of("room").length, 0);
    assert.equal(second.peer.of("joined").length, 0);
    assert.equal(first.peer.of("joined").length, 1, "nessuna nuova stanza per la vecchia connessione");
  });
});

describe("bot", () => {
  test("create con cpu: un bot nella squadra avversaria al livello scelto", (t) => {
    const { connect, create } = setup(t);
    const host = connect("host");
    create(host.peer, { cpu: "hard" });
    const room = host.peer.last("room").room;
    assert.deepEqual(room.bots, { red: 0, blue: 1 });
    assert.equal(room.botLevel, "hard");
    assert.equal(room.cpu, 1);
  });

  test("cpu non valido: richiesta ignorata", (t) => {
    const { connect, msg } = setup(t);
    const host = connect("host");
    msg(host.peer, { t: "create", name: "Host", kind: "local", minutes: 3, cpu: "godlike" });
    assert.equal(host.peer.of("joined").length, 0);
  });

  test("stanza piena di bot: una persona che entra prende il posto di un bot", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer, { cpu: "easy" }); // host rosso, bot blu
    for (let i = 0; i < 4; i++) msg(host.peer, { t: "bot", team: "blue", delta: 1 });
    for (let i = 0; i < 6; i++) msg(host.peer, { t: "bot", team: "red", delta: 1 }); // oltre il limite: ignorati
    let room = host.peer.last("room").room;
    assert.equal(room.players, MAX_PLAYERS);
    assert.deepEqual(room.bots, { red: 4, blue: 5 });

    const g = connect("g");
    join(g.peer, code);
    room = g.peer.last("joined").room;
    assert.equal(room.players, MAX_PLAYERS);
    assert.deepEqual(room.bots, { red: 4, blue: 4 });
    assert.equal(room.cpu, 8);
  });

  test("i bot non contano per room-full", (t) => {
    const { msg, connect, create, join } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    for (let i = 0; i < MAX_PLAYERS; i++) msg(host.peer, { t: "bot", team: i % 2 ? "red" : "blue", delta: 1 });
    for (let i = 1; i < MAX_PLAYERS; i++) {
      const p = connect(`p${i}`);
      join(p.peer, code);
      assert.ok(p.peer.last("joined"), `p${i} entra`);
    }
    const room = host.peer.last("room").room;
    assert.equal(room.players, MAX_PLAYERS);
    assert.equal(room.cpu, 0);
  });
});

describe("avvio partita", () => {
  test("start manda la stanza in partita e avvisa tutti", (t) => {
    const { msg, connect, create, join, runTicks } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    msg(host.peer, { t: "start", minutes: 2 });
    assert.equal(g.peer.last("room").room.match, "running");
    runTicks(2);
    const snap = g.peer.last("snap");
    assert.equal(snap.match, "running");
    assert.ok(snap.timeLeft <= 2 * 60 * TICK_RATE && snap.timeLeft > 2 * 60 * TICK_RATE - 10);
  });

  test("regressione: un secondo start a partita in corso viene ignorato", (t) => {
    const { msg, connect, create, join, runTicks } = setup(t);
    const host = connect("host");
    const code = create(host.peer);
    const g = connect("g");
    join(g.peer, code);
    msg(host.peer, { t: "start", minutes: 2 });
    runTicks(30);
    const before = g.peer.last("snap").timeLeft;
    g.peer.clear();
    msg(host.peer, { t: "start", minutes: 10 });
    assert.equal(g.peer.of("room").length, 0, "nessun nuovo annuncio di stanza");
    runTicks(2);
    const after = g.peer.last("snap");
    assert.equal(after.match, "running");
    assert.ok(after.timeLeft <= before, `timeLeft ripartito: ${before} → ${after.timeLeft}`);
    assert.ok(!after.events.some((e) => e.type === "start"), "nessun nuovo fischio d'inizio");
  });
});

test("partita completa con gol, riepilogo, rientro, riscaldamento e rivincita", (t) => {
  const { hub, msg, connect, create, reconnect, runTicks } = setup(t);
  const { peer, id } = connect("host");
  create(peer);
  msg(peer, { t: "start", minutes: 2 });
  msg(peer, { t: "input", i: [100, 0, 0] });
  runTicks(360);
  msg(peer, { t: "input", i: [0, 0, 0] });
  runTicks(2 * 60 * TICK_RATE + 200);
  const report = peer.last("room").room.lastMatch;
  assert.ok(report);
  assert.deepEqual(report.score, [1, 0]);
  assert.equal(report.duration, 120);
  assert.equal(report.goals[0].scorerId, id);
  const events = peer.of("snap").flatMap((snap) => snap.events.map((e) => e.type));
  assert.deepEqual(events, ["start", "goal", "end"]);

  hub.close(peer);
  const next = reconnect("host").peer;
  assert.deepEqual(next.last("joined").room.lastMatch, report);
  msg(next, { t: "warmup" });
  runTicks(3);
  assert.equal(next.last("snap").match, "warmup");
  assert.deepEqual(next.last("snap").score, [0, 0]);
  msg(next, { t: "start", minutes: 3 });
  runTicks(3);
  assert.equal(next.last("room").room.lastMatch, null);
  assert.equal(next.last("snap").match, "running");
  assert.ok(next.last("snap").timeLeft > 2 * 60 * TICK_RATE);
});

test("una coda lenta salta gli stati intermedi, senza perdere il fischio né rallentare gli altri", (t) => {
  const { connect, create, join, msg, runTicks } = setup(t);
  const a = connect("alice").peer;
  const b = connect("ben").peer;
  join(b, create(a));
  b.bufferedAmount = 32_000;
  runTicks(6);
  assert.equal(b.of("snap").length, 0);
  assert.ok(a.of("snap").length >= 2);
  msg(a, { t: "start" });
  runTicks(6);
  assert.equal(b.of("snap").length, 1);
  assert.equal(b.last("snap").events[0].type, "start");
  b.bufferedAmount = 0;
  runTicks(4);
  assert.equal(b.last("snap").tick, a.last("snap").tick);
});

test("dopo un blocco del server si recuperano i tick con un solo invio", (t) => {
  const { connect, create, msg, stall } = setup(t);
  const host = connect("host").peer;
  create(host);
  msg(host, { t: "start" });
  stall(135);
  assert.equal(host.of("snap").length, 1);
  assert.equal(host.last("snap").tick, 8);
  assert.equal(host.last("snap").events[0].type, "start");
});

test("una simulazione guasta si ferma senza saltare i tick delle altre stanze", (t) => {
  const { connect, create, join, runTicks, msg } = setup(t);
  const a = connect("a").peer;
  const guest = connect("ospite").peer;
  const code = create(a);
  join(guest, code);
  const b = connect("b").peer;
  create(b);
  const error = t.mock.method(console, "error", () => {});
  const failed = t.mock.method(a.session!.room!, "tick", () => { throw new Error("tick fallito"); });

  runTicks(6);
  assert.equal(failed.mock.callCount(), 1);
  assert.equal(error.mock.callCount(), 1);
  assert.equal(b.last("snap").tick, 6);
  for (const peer of [a, guest]) {
    assert.equal(peer.session?.room, null);
    assert.equal(peer.of("left").length, 1);
  }
  msg(b, { t: "list" });
  assert.deepEqual(b.last("rooms").rooms.map(r => r.code), [b.last("joined").room.code]);
  create(a);
  runTicks(4);
  assert.equal(a.last("snap").tick, 4);
  assert.equal(b.last("snap").tick, 10);
});

test("un errore di invio riguarda solo il socket, il posto resta recuperabile", (t) => {
  const { hub, connect, create, join, runTicks, reconnect } = setup(t);
  const a = connect("a").peer;
  const b = connect("b").peer;
  const code = create(a);
  join(b, code);
  t.mock.method(console, "error", () => {});
  t.mock.method(a, "send", () => { throw new Error("socket chiuso"); });

  runTicks(2);
  assert.equal(a.closed[0].code, 1011);
  assert.equal(b.last("snap").tick, 2);
  hub.close(a);
  const next = reconnect("a").peer;
  assert.equal(next.last("joined").room.code, code);
  runTicks(2);
  assert.equal(next.last("snap").tick, 4);
  assert.equal(b.last("snap").tick, 4);
});
