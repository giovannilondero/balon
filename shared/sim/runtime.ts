import { Clock, Events, Inspector, Random, Snapshot, type Query, type Result } from "@typeonce/ritmo";
import { STEP, createState, type GameState, type Input } from "./rules.ts";
import { Control, Correction, Game, Match, Out, type ConfirmedState } from "./schema.ts";
import { board, correct, View } from "./field.ts";

export function initial(seed: number, match: GameState["match"] = "warmup") {
  return {
    services: Game.Runtime.services(),
    saves: Snapshot.migrations("5d993ac7e726b479"),
    resources: { Time: Clock.start(STEP), Field: board(createState()), Rng: Random.seed(seed), Level: "medium" },
    machines: Game.Runtime.machines(Game.Runtime.machine(Match, { _tag: match })),
  } as const;
}

export function checked<A, E>(result: Result.Result<A, E>): A {
  if (!result.ok) throw new Error(`Balon: ${JSON.stringify(result.error)}`);
  return result.value;
}

export type StateView = Query.ReadonlyValue<GameState>;

export function createWorld(seed: number, match?: GameState["match"]) {
  const runtime = checked(Game.Runtime.make(initial(seed, match)));
  const out = Events.reader(runtime, Out);
  const inspect = () => Inspector.run(runtime, View);
  let current: ReturnType<typeof inspect> | undefined;
  const view = (): Query.ReadonlyValue<ReturnType<typeof inspect>> => current ??= inspect();
  const invalidate = () => { current = undefined; };
  const api = {
    view,
    input(id: string, input: Input) {
      Events.send(runtime, Control, { id, input });
    },
    correct(state: Query.ReadonlyValue<ConfirmedState>) {
      if (state.match !== view().state.match) throw new Error("Per cambiare partita serve un nuovo runtime di predizione");
      Events.send(runtime, Correction, state);
      checked(runtime.tick(correct));
      invalidate();
    },
    events: () => out.take().map(e => e.value),
  };
  return { runtime, invalidate, api };
}
