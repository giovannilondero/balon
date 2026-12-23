import { KICK_DIST } from "./game.ts";

export const SNAPSHOT_EVERY = 2;
// Il client recupera un tick di margine rallentando al massimo del 10%.
// Copri l'intero passaggio da 60 a 30 Hz con aggiornamenti a ogni tick.
export const PLAYBACK_ADJUSTMENT = 0.1;
export const CONTACT_TAIL = Math.ceil((SNAPSHOT_EVERY - 1) / PLAYBACK_ADJUSTMENT);
const NEAR = KICK_DIST + 16;

export function nearContact(players: readonly { x: number; y: number; away: boolean }[], x: number, y: number, inset = 0) {
  return players.some(p => !p.away && (p.x - x) ** 2 + (p.y - y) ** 2 <= (NEAR - inset) ** 2);
}
