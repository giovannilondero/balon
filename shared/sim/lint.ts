import { Debug, HostClock } from "@typeonce/ritmo";
import { checked, initial } from "./runtime.ts";
import { Control, Correction, Game, Out, Request } from "./schema.ts";
import { correct } from "./field.ts";
import { predict } from "./prediction.ts";
import { lobby, simulate } from "./schedule.ts";

export function lintTarget() {
  const runtime = checked(Game.Runtime.make({ ...initial(1), debug: Debug.enable({ hostClock: HostClock.test() }) }));
  return { runtime, schedules: { lobby, correct, simulate, predict }, hostEvents: [Request, Control, Correction], hostReads: [Out] };
}
