// Riferimento per i test: gli schemi Effect che shared/sim/data.ts sostituisce.
import * as Schema from "effect/Schema";
import { BOT_LEVELS } from "../../shared/sim/rules.ts";

export const Finite = Schema.Finite;
export const Team = Schema.Literals(["red", "blue"]);
export const BotLevel = Schema.Literals(BOT_LEVELS);
export const Match = Schema.Literals(["warmup", "running", "ended"]);
export const Phase = Schema.Literals(["kickoff", "play", "goal"]);
export const Pair = Schema.mutable(Schema.Tuple([Finite, Finite]));
export const list = <S extends Schema.Top>(item: S) => Schema.mutable(Schema.Array(item));

export const GoalRecord = Schema.Struct({
  time: Finite,
  team: Team,
  scorerId: Schema.NullOr(Schema.String),
  scorerName: Schema.NullOr(Schema.String),
  own: Schema.Boolean,
});

export const PlayerStats = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  team: Team,
  goals: Finite,
  ownGoals: Finite,
  kicks: Finite,
  touches: Finite,
});

export const MatchSummary = Schema.Struct({
  winner: Schema.NullOr(Team),
  score: Pair,
  golden: Schema.Boolean,
  duration: Finite,
  goals: list(GoalRecord),
  players: list(PlayerStats),
  possessionRed: Finite,
  mvpId: Schema.NullOr(Schema.String),
});

