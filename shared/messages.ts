/**
 * Schemi Effect dei messaggi JSON tra client e server, validati da entrambi i lati.
 * Il discriminante resta `t` per compatibilità con i client già distribuiti.
 * I tipi sono quelli di protocol.ts: i controlli in fondo garantiscono che coincidano.
 */
import * as Schema from "effect/Schema";
import type { ClientMessage, RoomInfo, RoomSummary, ServerMessage, Snapshot } from "./protocol.ts";

const Finite = Schema.Finite;
const Team = Schema.Literals(["red", "blue"]);
const BotLevel = Schema.Literals(["easy", "medium", "hard"]);
const RoomKind = Schema.Literals(["local", "online"]);
const Bit = Schema.Literals([0, 1]);
const Match = Schema.Literals(["warmup", "running", "ended"]);
const Phase = Schema.Literals(["kickoff", "play", "goal"]);
const Input = Schema.mutable(Schema.Tuple([Finite, Finite, Bit]));
const Pair = Schema.mutable(Schema.Tuple([Finite, Finite]));
const list = <S extends Schema.Top>(item: S) => Schema.mutable(Schema.Array(item));

// ---- client -> server ----

export const ClientMessageSchema = Schema.Union([
  Schema.Struct({ t: Schema.Literal("hello"), token: Schema.String, binary: Schema.optionalKey(Schema.Literal(1)) }),
  Schema.Struct({ t: Schema.Literal("list") }),
  Schema.Struct({
    t: Schema.Literal("create"),
    name: Schema.String,
    kind: RoomKind,
    minutes: Finite,
    cpu: Schema.optionalKey(BotLevel),
  }),
  Schema.Struct({ t: Schema.Literal("join"), name: Schema.String, code: Schema.String }),
  Schema.Struct({ t: Schema.Literal("leave") }),
  Schema.Struct({
    t: Schema.Literal("input"),
    i: Input,
    k: Schema.optionalKey(Finite),
    seq: Schema.optionalKey(Finite.check(Schema.isUint32(), Schema.isGreaterThan(0))),
  }),
  Schema.Struct({ t: Schema.Literal("team") }),
  Schema.Struct({ t: Schema.Literal("start"), minutes: Schema.optionalKey(Finite) }),
  Schema.Struct({ t: Schema.Literal("warmup") }),
  Schema.Struct({ t: Schema.Literal("bot"), team: Team, delta: Schema.Literals([1, -1]) }),
  Schema.Struct({ t: Schema.Literal("botLevel"), level: BotLevel }),
  Schema.Struct({ t: Schema.Literal("ping"), c: Finite }),
]);

// ---- server -> client ----

const RoomSummarySchema = Schema.Struct({
  code: Schema.String,
  host: Schema.String,
  kind: RoomKind,
  players: Finite,
  cpu: Finite,
  max: Finite,
  match: Match,
});

const GoalRecord = Schema.Struct({
  time: Finite,
  team: Team,
  scorerId: Schema.NullOr(Schema.String),
  scorerName: Schema.NullOr(Schema.String),
  own: Schema.Boolean,
});

const ReportPlayer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  team: Team,
  goals: Finite,
  ownGoals: Finite,
  kicks: Finite,
  touches: Finite,
  bot: Schema.Boolean,
});

const MatchReport = Schema.Struct({
  winner: Schema.NullOr(Team),
  score: Pair,
  golden: Schema.Boolean,
  duration: Finite,
  goals: list(GoalRecord),
  players: list(ReportPlayer),
  possessionRed: Finite,
  mvpId: Schema.NullOr(Schema.String),
});

const RoomInfoSchema = Schema.Struct({
  ...RoomSummarySchema.fields,
  rosterVersion: Schema.optionalKey(Finite),
  roster: Schema.optionalKey(list(Schema.Struct({ id: Schema.String, name: Schema.String, bot: Schema.Boolean }))),
  hostId: Schema.String,
  minutes: Finite,
  bots: Schema.Struct({ red: Finite, blue: Finite }),
  botLevel: BotLevel,
  lastMatch: Schema.NullOr(MatchReport),
});

const GameEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("kick"), tick: Finite, id: Schema.String, x: Finite, y: Finite }),
  Schema.Struct({ type: Schema.Literal("goal"), tick: Finite, team: Team, scorer: Schema.NullOr(Schema.String) }),
  Schema.Struct({ type: Schema.Literal("post"), tick: Finite, x: Finite, y: Finite }),
  Schema.Struct({ type: Schema.Literal("start"), tick: Finite }),
  Schema.Struct({ type: Schema.Literal("golden"), tick: Finite }),
  Schema.Struct({ type: Schema.Literal("end"), tick: Finite, winner: Schema.NullOr(Team) }),
]);

export const isGameEvent = Schema.is(GameEvent);

const SnapshotPlayer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  team: Team,
  x: Finite,
  y: Finite,
  vx: Finite,
  vy: Finite,
  i: Input,
  pk: Schema.Boolean,
  ack: Schema.optionalKey(Finite),
  future: Schema.optionalKey(list(Schema.mutable(Schema.Tuple([Finite, Finite, Finite, Bit])))),
  ka: Schema.Boolean,
  away: Schema.Boolean,
  bot: Schema.Boolean,
});

const SnapshotSchema = Schema.Struct({
  t: Schema.Literal("snap"),
  tick: Finite,
  ball: Schema.mutable(Schema.Tuple([Finite, Finite, Finite, Finite])),
  players: list(SnapshotPlayer),
  score: Pair,
  match: Match,
  phase: Phase,
  phaseTimer: Finite,
  kickoffTeam: Team,
  timeLeft: Finite,
  golden: Schema.Boolean,
  events: list(GameEvent),
});

export const ServerMessageSchema = Schema.Union([
  Schema.Struct({ t: Schema.Literal("welcome"), id: Schema.String }),
  Schema.Struct({
    t: Schema.Literal("rooms"),
    rooms: list(RoomSummarySchema),
    network: Schema.Literals(["lan", "internet"]),
  }),
  Schema.Struct({ t: Schema.Literal("joined"), room: RoomInfoSchema }),
  Schema.Struct({ t: Schema.Literal("room"), room: RoomInfoSchema }),
  Schema.Struct({ t: Schema.Literal("left") }),
  Schema.Struct({
    t: Schema.Literal("error"),
    code: Schema.Literals([
      "bad-token",
      "name-required",
      "room-not-found",
      "room-local-only",
      "room-full",
      "team-switch-locked",
    ]),
  }),
  Schema.Struct({ t: Schema.Literal("pong"), c: Finite, a: Schema.optionalKey(Finite) }),
  SnapshotSchema,
]);

// ---- parsing ----

/** Type guard sincrono, senza eccezioni: è il percorso caldo (input e snapshot a ogni tick). */
export const isClientMessage: (u: unknown) => u is ClientMessage = Schema.is(ClientMessageSchema);
export const isServerMessage: (u: unknown) => u is ServerMessage = Schema.is(ServerMessageSchema);

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** null se il testo non è JSON o non rispetta lo schema: chi chiama decide se loggare. */
export function parseClientMessage(raw: string): ClientMessage | null {
  const u = parseJson(raw);
  return isClientMessage(u) ? u : null;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  const u = parseJson(raw);
  return isServerMessage(u) ? u : null;
}

// ---- gli schemi coincidono con i tipi di protocol.ts (in entrambe le direzioni) ----

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Check<T extends true> = T;
export type _TypeChecks = [
  Check<Same<typeof ClientMessageSchema.Type, ClientMessage>>,
  Check<Same<typeof ServerMessageSchema.Type, ServerMessage>>,
  Check<Same<typeof RoomSummarySchema.Type, RoomSummary>>,
  Check<Same<typeof RoomInfoSchema.Type, RoomInfo>>,
  Check<Same<typeof SnapshotSchema.Type, Snapshot>>,
  Check<Same<typeof ClientMessageSchema.Encoded, ClientMessage>>,
  Check<Same<typeof ServerMessageSchema.Encoded, ServerMessage>>,
];
