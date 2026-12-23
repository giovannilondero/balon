import { Clock, Descriptor, Machine, Random, Schema } from "@typeonce/ritmo";
import * as S from "effect/Schema";
import { BotLevel, Finite, GoalRecord, list, MatchSummary, Phase, PlayerStats, Team } from "./data.ts";
import { STEP, type BotLevel as Difficulty, type GameEvent, type GameState, type Input, type Team as TeamId } from "./rules.ts";

// Un unico codec Effect anche per il formato persistente di Ritmo.
const codec = <A extends S.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: A) => {
  const json = S.toCodecJson(schema);
  return {
    "~standard": S.toStandardJSONSchemaV1(S.toStandardSchemaV1(json))["~standard"],
    "~encode": S.toStandardSchemaV1(S.flip(json)),
  };
};

const Disc = S.Struct({ x: Finite, y: Finite, vx: Finite, vy: Finite });
const Stick = S.Struct({ mx: Finite, my: Finite, kick: S.Boolean });
const Totals = S.Struct({ red: S.Int, blue: S.Int });
const Footballer = S.Struct({
  ...Disc.fields, id: S.String, name: S.String, team: Team, input: Stick,
  prevKick: S.Boolean, kickArmed: S.Boolean, away: S.Boolean,
});
const Memory = S.Struct({
  nextThink: S.Int, input: Stick, wantsKick: S.Boolean, aimY: Finite, contactTicks: S.Int,
});

// Lo slot è l'ordine della rosa sul filo, anche dopo uscite e sostituzioni.
export const Player = Descriptor.ConstructedComponent(codec(Footballer))("Balon/Player");
export const Slot = Descriptor.ConstructedComponent(codec(S.Int))("Balon/Slot");
export const Cpu = Descriptor.ConstructedComponent(codec(Memory))("Balon/Cpu");
export const Level = Descriptor.ConstructedResource(codec(BotLevel))("Balon/Level");
export const Time = Clock.resource("Balon/Time", STEP);
export const Rng = Descriptor.ConstructedResource(Random.codec)("Balon/Rng");
export const Field = Descriptor.ConstructedResource(codec(S.Struct({
  ball: Disc, score: Totals, phase: Phase, phaseTimer: S.Int, kickoffTeam: Team,
  timeLeft: S.Int, golden: S.Boolean, lastTouch: S.NullOr(S.String),
  stats: S.Struct({
    playTicks: S.Int, goals: list(GoalRecord), players: S.Record(S.String, PlayerStats), possession: Totals,
  }),
  summary: S.NullOr(MatchSummary),
})))("Balon/Field");

export type Intent =
  /** replace: prende il posto (slot, squadra, posizione e velocità) di chi ha quell'id. */
  | { type: "join"; id: string; name: string; cpuTeam?: TeamId; replace?: string }
  | { type: "leave" | "team"; id: string }
  | { type: "presence"; id: string; away: boolean }
  | { type: "level"; level: Difficulty }
  | { type: "start"; minutes: number }
  | { type: "warmup" };

export const Request = Descriptor.Event<Intent>()("Balon/Request");
export const Control = Descriptor.Event<{ id: string; input: Input }>()("Balon/Control");
// Il protocollo non replica statistiche né attribuzione dei gol.
export type ConfirmedState = Omit<GameState, "stats" | "lastTouch" | "summary">;
export const Correction = Descriptor.Event<ConfirmedState>()("Balon/Correction");
export const Out = Descriptor.Event<GameEvent>()("Balon/Out");

export const Root = Schema.defineRoot("Balon");
const schema = Schema.fragment({
  components: { Player, Slot, Cpu },
  resources: { Time, Rng, Field, Level },
  events: { Request, Control, Correction, Out },
});
type SchemaOf = typeof schema;
export interface GameSchema extends SchemaOf {}
const named: GameSchema = schema;
export const Game = Schema.bind(named, Root);

export const Match = Machine.make(Game, "Balon/Match", {
  warmup: {}, running: {}, ended: {},
}, { transitions: { warmup: ["running"], running: ["ended"], ended: ["warmup", "running"] } });
