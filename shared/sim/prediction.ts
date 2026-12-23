import { Checkpoint } from "@typeonce/ritmo";
import { Advance, ApplyInput, Play } from "./field.ts";
import type { GameState } from "./rules.ts";
import { checked, createWorld } from "./runtime.ts";
import { Game } from "./schema.ts";

export type { StateView } from "./runtime.ts";

export const predict = Game.Schedule(ApplyInput, Advance, Play, Game.Schedule.applyStateTransitions());

export function createPrediction(match: GameState["match"]) {
  const { runtime, invalidate, api } = createWorld(0, match);
  const controller = Checkpoint.make(runtime, { window: 1 });
  return {
    ...api,
    checkpoint() {
      const base = controller.take(predict);
      return () => {
        checked(controller.rewind(base));
        invalidate();
      };
    },
    predict() {
      checked(runtime.tick(predict));
      invalidate();
    },
  };
}
