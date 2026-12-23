// Regole e tipi condivisi anche da HUD, protocollo e test della fisica.
export * from "./sim/rules.ts";

import { resolveField, type GameEvent, type GameState } from "./sim/rules.ts";

/** Singolo passo isolato per i test e il benchmark del risolutore. */
export function step(state: GameState, events: GameEvent[]) {
  state.tick++;
  resolveField(state, events);
}
