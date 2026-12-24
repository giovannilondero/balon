import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Hub, type Peer } from "../server/hub.ts";
import { Room } from "../server/rooms.ts";
import { NO_INPUT, TICK_RATE } from "../shared/game.ts";
import { parseClientMessage, parseServerMessage } from "../shared/messages.ts";
import type { BotLevel, ClientMessage, ServerMessage } from "../shared/protocol.ts";

const GRACE_MS = 20_000;
const DT = 1000 / TICK_RATE;
const HOME = { key: "203.0.113.7", lan: false };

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

function setup(t: TestContext) {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const hub = new Hub();

  const msg = (peer: MockPeer, body: ClientMessage | Record<string, unknown>) => hub.message(peer, JSON.stringify(body));

  const connect = (who: string) => {
    const peer = new MockPeer();
    msg(peer, { t: "hello", token: `token-${who}-0123456789abcdef` });
    const welcome = peer.last("welcome");
    assert.ok(welcome, `welcome per ${who}`);
    return { peer, id: welcome.id as string };
  };

  const create = (peer: MockPeer, teamSize: number, cpu?: BotLevel, minutes = 1) => {
    msg(peer, { t: "create", name: "Host", kind: "local", minutes, cpu, teamSize });
    const room = peer.session?.room;
    assert.ok(room, "stanza creata");
    return room;
  };

  const join = (peer: MockPeer, room: Room, name = "Guest") => msg(peer, { t: "join", name, code: room.code });

  const runTicks = (ticks: number) => {
    // Orologio e timer avanzano insieme, un millisecondo alla volta: un solo tick() lungo
    // farebbe scattare una volta sola il timer che il loop riarma a ogni giro.
    // Il millisecondo in più copre gli arrotondamenti sull'ultimo tick.
    for (let ms = Math.ceil(ticks * DT) + 1; ms > 0; ms--) {
      now += 1;
      t.mock.timers.tick(1);
    }
  };

  const wait = (ms: number) => t.mock.timers.tick(ms);

  return { hub, msg, connect, create, join, runTicks, wait };
}

describe("stanze a squadre fisse", () => {
  test("da 1v1 a 5v5 pubblicano subito la rosa completa, con teamSize interi", (t) => {
    const { msg, connect, create, join } = setup(t);
    for (const teamSize of [0, -1, 1.5, 6, "3", null, true]) {
      const body = { t: "create", name: "H", kind: "local", minutes: 1, teamSize };
      assert.equal(parseClientMessage(JSON.stringify(body)), null);
    }

    for (const n of [1, 2, 3, 4, 5]) {
      const host = connect("host" + n);
      const room = create(host.peer, n);
      const info = host.peer.last("joined").room;
      assert.deepEqual(host.peer.sent.slice(1), [
        { t: "joined", room: info },
        { t: "room", room: info },
      ]);
      assert.deepEqual(
        [info.match, info.botLevel, info.max, info.players, info.cpu],
        ["running", "medium", 2 * n, 2 * n, 2 * n - 1],
      );
      assert.deepEqual(info.bots, { red: n - 1, blue: n });
      assert.equal(info.teamSize, n);
      assert.equal(room.summary().teamSize, n);
      assert.equal(new Set(info.roster!.map((p) => p.id)).size, 2 * n);
      assert.equal(room.state.timeLeft, 60 * TICK_RATE);

      host.peer.clear();
      msg(host.peer, { t: "list" });
      assert.deepEqual(
        host.peer.last("rooms").rooms.find((r) => r.code === room.code),
        room.summary(),
      );

      for (let i = 1; i < 2 * n; i++) {
        const guest = connect("guest" + n + i);
        join(guest.peer, room);
        assert.equal(room.player(guest.id)?.team, i % 2 ? "blue" : "red");
        assert.equal(guest.peer.last("joined").room.cpu, 2 * n - i - 1);
        assert.equal(guest.peer.last("joined").room.players, 2 * n);
      }
      const extra = connect("extra" + n);
      join(extra.peer, room);
      assert.equal(extra.peer.last("error").code, "room-full");
      assert.equal(room.humans, 2 * n);
    }
  });

  test("stanze classiche restano in riscaldamento con un solo CPU opzionale", (t) => {
    const { connect, msg } = setup(t);
    const host = connect("host");
    for (const cpu of [undefined, "hard"] as const) {
      msg(host.peer, { t: "create", name: "Host", kind: "online", minutes: 3, cpu });
      const info = host.peer.last("room").room;
      assert.equal("teamSize" in info, false);
      assert.deepEqual([info.match, info.max, info.cpu], ["warmup", 10, cpu ? 1 : 0]);
    }
  });

  test("una sostituzione in gioco tocca solo il posto sostituito e poi restituisce la CPU", (t) => {
    const { msg, connect, create, join, runTicks } = setup(t);
    const host = connect("host");
    const guest = connect("guest");
    const room = create(host.peer, 3, "hard", 5);
    const old = host.peer.last("joined").room;
    assert.equal(old.botLevel, "hard");
    assert.equal(room.state.timeLeft, 5 * 60 * TICK_RATE);

    runTicks(2);
    const before = room.state;
    const bot = before.players[1];
    assert.ok(bot.vx || bot.vy, "la CPU si sta muovendo");

    join(guest.peer, room);
    const info = guest.peer.last("joined").room;
    assert.deepEqual(info, host.peer.last("room").room);
    assert.equal(info.rosterVersion, old.rosterVersion! + 1);
    const expected = before.players.with(1, {
      ...bot,
      id: guest.id,
      name: "Guest",
      input: NO_INPUT,
      prevKick: false,
      kickArmed: false,
      away: false,
    });
    assert.deepEqual(room.state, { ...before, players: expected });

    guest.peer.clear();
    host.peer.clear();
    msg(guest.peer, { t: "input", i: [100, 0, 1], seq: 9 });
    runTicks(1);
    const outgoing = room.state.players[1];
    msg(guest.peer, { t: "leave" });
    assert.deepEqual(room.state.players[1], {
      ...outgoing,
      id: bot.id,
      name: bot.name,
      input: NO_INPUT,
      prevKick: false,
      kickArmed: false,
      away: false,
    });
    assert.equal(room.state.players[1].id, bot.id);
    assert.equal(room.state.players[1].name, bot.name);
  });

  test("la grazia tiene il posto 20 s, poi passa l'host e riempie una sola vacanza", (t) => {
    const { hub, msg, connect, create, join, wait } = setup(t);
    const host = connect("host");
    const guest = connect("guest");
    const other = connect("other");
    const room = create(host.peer, 1, "easy");
    const otherRoom = create(other.peer, 2);

    msg(host.peer, { t: "bot", team: "blue", delta: -1 });
    msg(host.peer, { t: "bot", team: "red", delta: 1 });
    assert.deepEqual(room.info().bots, { red: 0, blue: 1 });

    join(guest.peer, room);
    const version = room.rosterVersion;
    hub.close(host.peer);
    wait(GRACE_MS - 1);
    assert.equal(room.player(host.id)?.away, true);
    join(other.peer, room);
    assert.equal(other.peer.last("error").code, "room-full");
    assert.equal(other.peer.session!.room, otherRoom);

    const back = connect("host");
    assert.equal(back.id, host.id);
    wait(1);
    assert.equal(room.player(back.id)?.away, false);
    assert.equal(room.rosterVersion, version);

    hub.close(back.peer);
    wait(GRACE_MS);
    assert.equal(guest.peer.last("room").room.hostId, guest.id);
    assert.equal(room.rosterVersion, version + 1);
    assert.deepEqual(room.info().bots, { red: 1, blue: 0 });
    assert.equal(room.state.players[0].away, false);

    join(other.peer, room);
    assert.equal(room.player(other.id)?.team, "red");
    msg(guest.peer, { t: "leave" });
    assert.equal(room.hostId, other.id);
    assert.deepEqual(room.info().bots, { red: 0, blue: 1 });

    hub.close(other.peer);
    wait(GRACE_MS);
    join(guest.peer, room);
    assert.equal(guest.peer.last("error").code, "room-not-found");
  });

  test("in una stanza a squadre fisse team e bot non cambiano nulla", (t) => {
    const { msg, connect, create } = setup(t);
    const host = connect("host");
    const room = create(host.peer, 2, "hard");
    assert.equal(room.player(host.id)?.team, "red");
    assert.deepEqual(room.info().bots, { red: 1, blue: 2 });

    msg(host.peer, { t: "team" });
    assert.equal(room.player(host.id)?.team, "red");
    assert.equal(host.peer.last("error").code, "team-switch-locked");

    msg(host.peer, { t: "bot", team: "blue", delta: 1 });
    msg(host.peer, { t: "bot", team: "red", delta: -1 });
    assert.deepEqual(room.info().bots, { red: 1, blue: 2 });
    assert.equal(room.state.players.length, 4);
    assert.equal(room.max, 4);
  });
});
