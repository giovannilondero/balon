import { Events } from "@typeonce/ritmo";
import { checked, createWorld } from "./runtime.ts";
import { lobby, simulate } from "./schedule.ts";
import { Request, type Intent } from "./schema.ts";

export type { StateView } from "./runtime.ts";

export function createSimulation(seed: number) {
  const { runtime, invalidate, api } = createWorld(seed);
  return {
    ...api,
    request(intent: Intent) {
      Events.send(runtime, Request, intent);
      checked(runtime.tick(lobby));
      invalidate();
    },
    tick() {
      checked(runtime.tick(simulate));
      invalidate();
    },
  };
}
