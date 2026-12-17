import type { Input } from "./game.ts";

export interface Command {
  tick: number;
  input: Input;
  seq: number;
}

/** Limita l'orizzonte anche durante uno stallo della rete (300 ms a 60 Hz). */
export const MAX_AHEAD = 18;

/**
 * Stessa regola per predizione e server. Nello stesso tick basta l'ultima
 * direzione, ma tra pressione e rilascio deve passare almeno un passo di fisica.
 * Vale anche se WebSocket consegna più comandi in ritardo tutti insieme.
 */
export function enqueue(queue: Command[], cmd: Command, current: number) {
  cmd.tick = Math.min(Math.max(current + 1, cmd.tick), current + MAX_AHEAD);
  const last = queue.at(-1);
  if (last && last.tick >= cmd.tick) {
    cmd.tick = last.tick;
    // Due posti di riserva all'orizzonte per rilascio e riarmo. A coda
    // saturata si conserva almeno il livello finale, evitando tasti bloccati.
    if (last.input.kick === cmd.input.kick || last.tick >= current + MAX_AHEAD + 2) queue.pop();
    else cmd.tick++;
  }
  queue.push(cmd);
  return cmd.tick;
}
