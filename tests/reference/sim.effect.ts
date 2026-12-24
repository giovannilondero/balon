// Riferimento per i test: i codec Effect che shared/sim/schema.ts sostituisce.
import * as S from "effect/Schema";
import { BotLevel, Finite, GoalRecord, list, MatchSummary, Phase, PlayerStats, Team } from "./data.effect.ts";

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

export const codecs = {
  Player: codec(Footballer),
  Slot: codec(S.Int),
  Cpu: codec(Memory),
  Level: codec(BotLevel),
  Field: codec(S.Struct({
    ball: Disc, score: Totals, phase: Phase, phaseTimer: S.Int, kickoffTeam: Team,
    timeLeft: S.Int, golden: S.Boolean, lastTouch: S.NullOr(S.String),
    stats: S.Struct({
      playTicks: S.Int, goals: list(GoalRecord), players: S.Record(S.String, PlayerStats), possession: Totals,
    }),
    summary: S.NullOr(MatchSummary),
  })),
};
