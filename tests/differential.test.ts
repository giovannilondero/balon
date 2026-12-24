/**
 * I validatori scritti a mano contro gli schemi Effect che sostituiscono (tests/reference).
 * Valori casuali verrebbero rifiutati quasi tutti: qui si parte da valori validi e si cambia un punto alla volta.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Events, Snapshot } from "@typeonce/ritmo";
import type { ClientMessage, RoomInfo, ServerMessage } from "../shared/protocol.ts";
import type { GameEvent } from "../shared/game.ts";
import { ClientMessageSchema, isClientMessage, isGameEvent, isServerMessage, parseClientMessage, parseServerMessage, ServerMessageSchema } from "../shared/messages.ts";
import { lintTarget } from "../shared/sim/lint.ts";
import { checked } from "../shared/sim/runtime.ts";
import { lobby, simulate } from "../shared/sim/schedule.ts";
import { codecs, Control, Request, type Intent } from "../shared/sim/schema.ts";
import * as reference from "./reference/messages.effect.ts";
import { codecs as referenceCodecs } from "./reference/sim.effect.ts";

const REPLACEMENTS: unknown[] = [
  undefined, null, true, false, "", "x", "1", "red", "blue", "easy", "goal", "kick", "ended", "local", "lan", "list", "constructor", "__proto__",
  -0, 0, 1, -1, 2, 5, 6, 0.5, 1.5, 2.5, -1.5, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, 2 ** 53, -(2 ** 53) + 1, -(2 ** 53), 1e300, NaN, Infinity, -Infinity,
  1n, Symbol("s"), () => 1, new Date(0),
  {}, [], [0], [0, 0], [0, 0, 0], [0, 0, 1], [0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 0, 0], ["red"], [[]], [[0, 0, 0]], [[0, 0, 0, 1]], [{}], [null], [, ,], { a: 1 }, { length: 0 },
];

type Container = Record<PropertyKey, unknown>;
const isContainer = (u: unknown): u is Container => typeof u === "object" && u !== null;
const clone = (u: unknown): any => {
  if (Array.isArray(u)) return u.map(clone);
  return isContainer(u) ? Object.fromEntries(Object.entries(u).map(([k, v]) => [k, clone(v)])) : u;
};

/** Ogni variante di `valid` che ne differisce in un solo punto, a qualunque profondità. */
function* mutations(valid: unknown): Generator<unknown> {
  yield* REPLACEMENTS;
  const paths: string[][] = [];
  const visit = (u: unknown, path: string[]) => {
    if (!isContainer(u)) return;
    paths.push(path);
    for (const key of Object.keys(u)) visit(u[key], [...path, key]);
  };
  visit(valid, []);
  const edit = (path: string[], change: (parent: any) => void) => {
    const root = clone(valid);
    change(path.reduce((parent, key) => parent[key], root));
    return root;
  };
  for (const path of paths) {
    const original = path.reduce((parent: any, key) => parent[key], valid as any);
    for (const key of Object.keys(original)) {
      for (const value of REPLACEMENTS) yield edit(path, parent => { parent[key] = value; });
      yield edit(path, parent => { delete parent[key]; });
      if (Array.isArray(original)) yield edit(path, parent => { parent.splice(Number(key), 1); });
    }
    if (Array.isArray(original)) {
      for (const value of [undefined, 0, original[0]]) yield edit(path, parent => { parent.push(value); });
      yield edit(path, parent => { parent.length++; });
      yield edit(path, parent => { parent.extra = 1; });
    } else {
      // I nomi delle chiavi facoltative servono anche dove il messaggio di partenza non le ha.
      for (const key of ["extra", "v", "r", "binary", "cpu", "teamSize", "k", "seq", "asap", "minutes", "ack", "future", "roster", "rosterVersion", "a"]) {
        if (key in original) continue;
        for (const value of REPLACEMENTS) yield edit(path, parent => { parent[key] = value; });
      }
      yield edit(path, parent => Object.defineProperty(parent, "__proto__", { value: 1, enumerable: true, configurable: true, writable: true }));
    }
  }
}

const describe = (u: unknown) => {
  try {
    return JSON.stringify(u, (_, v) => typeof v === "number" && !Number.isFinite(v) || v === undefined || typeof v === "bigint" || typeof v === "symbol" || typeof v === "function" ? `<${String(v)}>` : v);
  } catch {
    return String(u);
  }
};

const clientMessages: ClientMessage[] = [
  { t: "hello", token: "abc", binary: 1 },
  { t: "list" },
  { t: "create", name: "Ada", kind: "local", minutes: 2, cpu: "easy", teamSize: 3 },
  { t: "join", name: "Ada", code: "ABCD" },
  { t: "leave" },
  { t: "input", i: [100, -100, 1], k: 10, seq: 7, asap: true },
  { t: "team" },
  { t: "start", minutes: 5 },
  { t: "warmup" },
  { t: "bot", team: "blue", delta: -1 },
  { t: "botLevel", level: "medium" },
  { t: "ping", c: 123.5 },
];
const events: GameEvent[] = [
  { type: "kick", tick: 1, id: "p1", x: 1, y: 2 },
  { type: "goal", tick: 1, team: "red", scorer: "p1" },
  { type: "goal", tick: 1, team: "blue", scorer: null },
  { type: "post", tick: 1, x: 3, y: 4 },
  { type: "start", tick: 1 },
  { type: "golden", tick: 1 },
  { type: "end", tick: 1, winner: "blue" },
];
const summary = { code: "ABCD", host: "Ada", kind: "online", players: 2, cpu: 1, max: 8, teamSize: 4, match: "ended" } as const;
const room: RoomInfo = {
  ...summary,
  rosterVersion: 3,
  roster: [{ id: "p1", name: "Ada", bot: false }],
  hostId: "p1",
  minutes: 3,
  bots: { red: 0, blue: 1 },
  botLevel: "hard",
  lastMatch: {
    winner: "red", score: [2, 1], golden: false, duration: 180, possessionRed: 55, mvpId: "p1",
    goals: [{ time: 12, team: "red", scorerId: "p1", scorerName: "Ada", own: false }],
    players: [{ id: "p1", name: "Ada", team: "red", goals: 2, ownGoals: 0, kicks: 9, touches: 20, bot: false }],
  },
};
const serverMessages: ServerMessage[] = [
  { t: "welcome", id: "p1" },
  { t: "rooms", rooms: [summary], network: "lan" },
  { t: "joined", room },
  { t: "room", room: { ...room, lastMatch: null } },
  { t: "left" },
  { t: "error", code: "room-full" },
  { t: "pong", c: 1, a: 99 },
  {
    t: "snap", tick: 120, ball: [550, 320, 0.5, -1], score: [0, 1], match: "running", phase: "play", phaseTimer: 0,
    kickoffTeam: "blue", timeLeft: 3000, golden: false, events,
    players: [{ id: "p1", name: "Ada", team: "red", x: 1, y: 2, vx: 0, vy: 1, i: [1, 2, 1], pk: true, ack: 4, future: [[1, 0, 50, 0]], ka: false, away: false, bot: false }],
  },
];

function compare(name: string, valid: readonly unknown[], ours: (u: unknown) => boolean, theirs: (u: unknown) => boolean, parse?: (raw: string) => unknown) {
  test(`${name}: stessa risposta di Effect su ogni mutazione`, t => {
    let total = 0, accepted = 0;
    for (const message of valid) {
      assert.ok(ours(message) && theirs(message), describe(message));
      for (const mutated of mutations(message)) {
        const expected = theirs(mutated);
        assert.equal(ours(mutated), expected, `Effect ${expected ? "accetta" : "rifiuta"} ${describe(mutated)}`);
        total++;
        if (expected) accepted++;
        if (!parse) continue;
        // Il valore restituito è il JSON riletto, con le chiavi in più.
        let raw: string | undefined;
        try { raw = JSON.stringify(mutated); } catch { continue; }
        if (raw === undefined) continue;
        const read = JSON.parse(raw);
        assert.deepEqual(parse(raw), theirs(read) ? read : null, raw);
      }
    }
    t.diagnostic(`${total} mutazioni: ${accepted} accettate, ${total - accepted} rifiutate`);
    assert.ok(accepted > 100 && total - accepted > accepted / 10);
  });
}
compare("messaggi del client", clientMessages, isClientMessage, reference.isClientMessage, parseClientMessage);
compare("messaggi del server", serverMessages, isServerMessage, reference.isServerMessage, parseServerMessage);
compare("eventi", events, isGameEvent, reference.isGameEvent);

test("i messaggi di prova coprono ogni tipo", () => {
  const covered = (list: readonly { t: string }[]) => list.map(m => m.t).sort();
  const known = (json: any) => json.anyOf.map((s: any) => s.properties.t.enum[0]).sort();
  assert.deepEqual(covered(clientMessages), known(ClientMessageSchema.json));
  assert.deepEqual(covered(serverMessages), known(ServerMessageSchema.json));
});

// ---- codec dei salvataggi ----

/** Salvataggi veri: rosa vuota, partita in corso, partita finita con gol e riepilogo. */
function saves() {
  const { runtime } = lintTarget();
  const found: any[] = [];
  const save = () => {
    const result = Snapshot.save(runtime);
    found.push(checked(result));
  };
  const request = (intent: Intent) => {
    Events.send(runtime, Request, intent);
    checked(runtime.tick(lobby));
  };
  save();
  request({ type: "join", id: "cpu-a", name: "R", cpuTeam: "red" });
  request({ type: "join", id: "cpu-b", name: "B", cpuTeam: "blue" });
  request({ type: "join", id: "me", name: "Ada" });
  request({ type: "level", level: "hard" });
  request({ type: "start", minutes: 1 });
  for (let i = 0; i < 40_000 && !found.at(-1).resources["Balon/Field"].summary; i++) {
    if (i % 50 === 0) Events.send(runtime, Control, { id: "me", input: { mx: i % 200 - 100, my: 10, kick: i % 100 === 0 } });
    checked(runtime.tick(simulate));
    if (i % 200 === 0) save();
  }
  return found;
}

/** I valori salvati con ciascun codec, cercati per nome del descrittore. */
function saved(all: unknown[], name: string) {
  const values: unknown[] = [];
  const visit = (u: unknown) => {
    if (!isContainer(u)) return;
    for (const [key, value] of Object.entries(u)) {
      if (key === name) values.push(value);
      else visit(value);
    }
  };
  visit(all);
  return values;
}

type Outcome = { value?: unknown; issues?: readonly { path?: readonly unknown[] }[] };
const run = (codec: any, direction: "decode" | "encode", u: unknown): Outcome =>
  (direction === "decode" ? codec : codec["~encode"])["~standard"].validate(u);

test("codec: stesso JSON Schema di Effect, quindi stessa impronta", () => {
  for (const name of Object.keys(codecs) as (keyof typeof codecs)[]) {
    for (const side of ["input", "output"] as const) {
      const schema = (codec: any) => {
        const { $schema: _, ...rest } = codec["~standard"].jsonSchema[side]({ target: "draft-2020-12" });
        return rest;
      };
      assert.deepEqual(schema(codecs[name]), schema(referenceCodecs[name]), name);
    }
  }
});

test("codec: i salvataggi veri tornano identici, nei due versi e con entrambe le versioni", () => {
  const all = saves();
  const fields = saved(all, "Balon/Field") as any[];
  assert.ok(fields.some(f => f.summary && f.stats.goals.length > 0), "serve una partita finita con gol");
  for (const name of Object.keys(codecs) as (keyof typeof codecs)[]) {
    const values = saved(all, `Balon/${name}`);
    assert.ok(values.length > 1, name);
    for (const value of values) {
      const text = JSON.stringify(value);
      const decoded = run(codecs[name], "decode", JSON.parse(text));
      assert.equal(decoded.issues, undefined);
      assert.deepEqual(decoded.value, run(referenceCodecs[name], "decode", JSON.parse(text)).value);
      const encoded = run(codecs[name], "encode", decoded.value);
      assert.deepEqual(encoded.value, value);
      assert.equal(JSON.stringify(encoded.value), text);
      assert.equal(JSON.stringify(run(referenceCodecs[name], "encode", decoded.value).value), text);
    }
  }
});

test("codec: stessa risposta, stesso valore e stessi percorsi d'errore di Effect su ogni mutazione", t => {
  const all = saves();
  let total = 0, accepted = 0;
  for (const name of Object.keys(codecs) as (keyof typeof codecs)[]) {
    const values = saved(all, `Balon/${name}`);
    // Il più ricco: per il campo è quello di fine partita, con gol e riepilogo.
    const richest = clone(values.toSorted((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0]);
    if (name === "Field") for (const list of [richest.stats.goals, richest.summary.goals, richest.summary.players]) list.length = 1;
    for (const mutated of mutations(richest)) {
      for (const direction of ["decode", "encode"] as const) {
        const ours = run(codecs[name], direction, mutated);
        const theirs = run(referenceCodecs[name], direction, mutated);
        const label = `${name} ${direction} ${describe(mutated)}`;
        assert.equal(ours.issues === undefined, theirs.issues === undefined, label);
        assert.deepEqual(ours.value, theirs.value, label);
        // JSON conserva l'ordine delle chiavi: è il testo salvato.
        assert.equal(describe(ours.value), describe(theirs.value), label);
        assert.deepEqual(ours.issues?.map(i => i.path).sort(), theirs.issues?.map(i => i.path).sort(), label);
        total++;
        if (!ours.issues) accepted++;
      }
    }
  }
  t.diagnostic(`${total} confronti: ${accepted} accettati, ${total - accepted} rifiutati`);
  assert.ok(accepted > 100 && total - accepted > 100);
});
