// Preferenze del dispositivo condivise da menu, partita locale e stanze.
import { unlockAudio } from "./audio.ts";
import { toast } from "./dom.ts";
import { lang } from "./i18n.ts";

const SOUND = "balon:sound";
const listeners = new Set<(on: boolean) => void>();

export const soundOn = () => localStorage.getItem(SOUND) !== "off";

/** Chi mostra lo stato dell'audio si aggiorna qui, qualunque pulsante lo cambi. */
export function onSoundChange(listener: (on: boolean) => void) {
  listeners.add(listener);
}

export function toggleSound() {
  const on = !soundOn();
  localStorage.setItem(SOUND, on ? "on" : "off");
  if (on) unlockAudio();
  for (const listener of listeners) listener(on);
  return on;
}

/** Entra o esce dallo schermo intero. */
export async function expand() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    toast(lang === "it" ? "Schermo intero non disponibile in questo browser." : "Full screen is unavailable in this browser.", "info");
  }
}

/** Da chiamare su un gesto dell'utente prima di giocare: sblocca l'audio e, su touch, prova schermo intero + orizzontale. */
export function prepare(touch: boolean) {
  if (soundOn()) unlockAudio();
  if (touch && !document.fullscreenElement) {
    document.documentElement
      .requestFullscreen?.()
      .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
      .catch(() => {});
  }
}
