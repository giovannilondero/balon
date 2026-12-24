/**
 * Validatori dei messaggi JSON tra client e server, usati da entrambi i lati.
 * Il discriminante resta `t` per compatibilità con i client già distribuiti.
 * I tipi sono quelli di protocol.ts: i controlli in fondo garantiscono che coincidano.
 * I messaggi accettati sono quelli degli schemi in tests/reference/messages.effect.ts.
 */
import type { ClientMessage, RoomInfo, RoomSummary, ServerMessage, Snapshot } from "./protocol.ts";
import type { GameEvent as Event } from "./sim/rules.ts";
import {
  Bool, BotLevel, Finite, intBetween, list, literals, Match, MatchSummary, nullOr, optional, Pair, Phase,
  PlayerStats, struct, Team, Text, tuple, variants, type Of,
} from "./sim/data.ts";

const RoomKind = literals("local", "online");
const TeamSize = intBetween(1, 5);
const Bit = literals(0, 1);
const Input = tuple(Finite, Finite, Bit);

// ---- client -> server ----

export const ClientMessageSchema = variants("t", {
  hello: { token: Text, binary: optional(literals(1)) },
  list: {},
  create: { name: Text, kind: RoomKind, minutes: Finite, cpu: optional(BotLevel), teamSize: optional(TeamSize) },
  join: { name: Text, code: Text },
  leave: {},
  input: { i: Input, k: optional(Finite), asap: optional(literals(true)), seq: optional(intBetween(1, 0xffffffff)) },
  team: {},
  start: { minutes: optional(Finite) },
  warmup: {},
  bot: { team: Team, delta: literals(1, -1) },
  botLevel: { level: BotLevel },
  ping: { c: Finite },
});

// ---- server -> client ----

const RoomSummarySchema = struct({
  code: Text,
  host: Text,
  kind: RoomKind,
  players: Finite,
  cpu: Finite,
  max: Finite,
  teamSize: optional(TeamSize),
  match: Match,
});

const ReportPlayer = struct({ ...PlayerStats.fields, bot: Bool });
const MatchReport = struct({ ...MatchSummary.fields, players: list(ReportPlayer) });

const RoomInfoSchema = struct({
  ...RoomSummarySchema.fields,
  rosterVersion: optional(Finite),
  roster: optional(list(struct({ id: Text, name: Text, bot: Bool }))),
  hostId: Text,
  minutes: Finite,
  bots: struct({ red: Finite, blue: Finite }),
  botLevel: BotLevel,
  lastMatch: nullOr(MatchReport),
});

const GameEvent = variants("type", {
  kick: { tick: Finite, id: Text, x: Finite, y: Finite },
  goal: { tick: Finite, team: Team, scorer: nullOr(Text) },
  post: { tick: Finite, x: Finite, y: Finite },
  start: { tick: Finite },
  golden: { tick: Finite },
  end: { tick: Finite, winner: nullOr(Team) },
});

export const isGameEvent = GameEvent.is;

const SnapshotPlayer = struct({
  id: Text,
  name: Text,
  team: Team,
  x: Finite,
  y: Finite,
  vx: Finite,
  vy: Finite,
  i: Input,
  pk: Bool,
  ack: optional(Finite),
  future: optional(list(tuple(Finite, Finite, Finite, Bit))),
  ka: Bool,
  away: Bool,
  bot: Bool,
});

const SnapshotFields = {
  tick: Finite,
  ball: tuple(Finite, Finite, Finite, Finite),
  players: list(SnapshotPlayer),
  score: Pair,
  match: Match,
  phase: Phase,
  phaseTimer: Finite,
  kickoffTeam: Team,
  timeLeft: Finite,
  golden: Bool,
  events: list(GameEvent),
};

export const ServerMessageSchema = variants("t", {
  welcome: { id: Text },
  rooms: { rooms: list(RoomSummarySchema), network: literals("lan", "internet") },
  joined: { room: RoomInfoSchema },
  room: { room: RoomInfoSchema },
  left: {},
  error: {
    code: literals("bad-token", "name-required", "room-not-found", "room-local-only", "room-full", "team-switch-locked"),
  },
  pong: { c: Finite, a: optional(Finite) },
  snap: SnapshotFields,
});

// ---- parsing ----

/** Type guard sincrono, senza eccezioni né copie: è il percorso caldo (input e snapshot a ogni tick). */
export const isClientMessage: (u: unknown) => u is ClientMessage = ClientMessageSchema.is;
export const isServerMessage: (u: unknown) => u is ServerMessage = ServerMessageSchema.is;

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

// ---- i validatori coincidono con i tipi di protocol.ts (in entrambe le direzioni) ----

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Check<T extends true> = T;
export type _TypeChecks = [
  Check<Same<Of<typeof ClientMessageSchema>, ClientMessage>>,
  Check<Same<Of<typeof ServerMessageSchema>, ServerMessage>>,
  Check<Same<Of<typeof RoomSummarySchema>, RoomSummary>>,
  Check<Same<Of<typeof RoomInfoSchema>, RoomInfo>>,
  Check<Same<Extract<Of<typeof ServerMessageSchema>, { t: "snap" }>, Snapshot>>,
  Check<Same<Of<typeof GameEvent>, Event>>,
];
