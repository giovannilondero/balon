import { Clock, Descriptor, Machine, Random, Schema } from "@typeonce/ritmo";
import {
  Bool, BotLevel, Finite, GoalRecord, Int, list, MatchSummary, nullOr, Phase, PlayerStats, record, struct, Team, Text,
  type Issue, type Type,
} from "./data.ts";
import { STEP, type BotLevel as Difficulty, type GameEvent, type GameState, type Input, type Team as TeamId } from "./rules.ts";

// Codec del formato persistente di Ritmo: il salvataggio ha la forma del valore, quindi si scrive come si rilegge.
// Serve comunque un "~encode", altrimenti Ritmo salverebbe senza controlli (NaN diventerebbe null nel JSON).
type Json = null | string | number | boolean | readonly Json[] | { readonly [key: string]: Json };
function codec<T>(type: Type<T>): Descriptor.Codec<T, Json> {
  const standard = {
    "~standard": {
      version: 1 as const,
      vendor: "balon",
      validate(u: unknown) {
        const issues: Issue[] = [];
        const value = type.read(u, [], issues);
        return issues.length ? { issues } : { value };
      },
      // Standard JSON Schema: da qui Ritmo calcola l'impronta del salvataggio.
      jsonSchema: { input: () => type.json, output: () => type.json },
    },
  };
  return { ...standard, "~encode": standard } as Descriptor.Codec<T, Json>;
}

const Disc = struct({ x: Finite, y: Finite, vx: Finite, vy: Finite });
const Stick = struct({ mx: Finite, my: Finite, kick: Bool });
const Totals = struct({ red: Int, blue: Int });
const Footballer = struct({
  ...Disc.fields, id: Text, name: Text, team: Team, input: Stick,
  prevKick: Bool, kickArmed: Bool, away: Bool,
});
const Memory = struct({
  nextThink: Int, input: Stick, wantsKick: Bool, aimY: Finite, contactTicks: Int,
});
const Board = struct({
  ball: Disc, score: Totals, phase: Phase, phaseTimer: Int, kickoffTeam: Team,
  timeLeft: Int, golden: Bool, lastTouch: nullOr(Text),
  stats: struct({
    playTicks: Int, goals: list(GoalRecord), players: record(PlayerStats), possession: Totals,
  }),
  summary: nullOr(MatchSummary),
});

export const codecs = {
  Player: codec(Footballer), Slot: codec(Int), Cpu: codec(Memory), Level: codec(BotLevel), Field: codec(Board),
};

// Lo slot è l'ordine della rosa sul filo, anche dopo uscite e sostituzioni.
export const Player = Descriptor.ConstructedComponent(codecs.Player)("Balon/Player");
export const Slot = Descriptor.ConstructedComponent(codecs.Slot)("Balon/Slot");
export const Cpu = Descriptor.ConstructedComponent(codecs.Cpu)("Balon/Cpu");
export const Level = Descriptor.ConstructedResource(codecs.Level)("Balon/Level");
export const Time = Clock.resource("Balon/Time", STEP);
export const Rng = Descriptor.ConstructedResource(Random.codec)("Balon/Rng");
export const Field = Descriptor.ConstructedResource(codecs.Field)("Balon/Field");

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
