import type { Controls } from "./input.ts";

const STICK_RADIUS = 56;
const DEADZONE = 0.12;

type TouchControls = Pick<Controls, "setStick" | "setKick">;

/**
 * Stick "flottante" nella metà sinistra (appare dove appoggi il pollice)
 * e pulsante di calcio a destra. Visibile solo su dispositivi touch.
 *
 * Ogni via d'uscita di un dito (pointerup/cancel, cattura persa, finestra che
 * perde il focus o va in background, resize/rotazione, controlli nascosti)
 * rilascia stick e calcio: altrimenti il giocatore resta a correre o a caricare.
 * Restituisce una funzione che rilascia tutto e stacca i listener.
 */
export function setupTouch(root: HTMLElement, controls: TouchControls): () => void {
  const zone = root.querySelector<HTMLElement>("#stick-zone")!;
  const base = root.querySelector<HTMLElement>("#stick-base")!;
  const knob = root.querySelector<HTMLElement>("#stick-knob")!;
  const kick = root.querySelector<HTMLElement>("#kick-btn")!;

  const off: (() => void)[] = [];
  const on = <E extends Event>(
    target: EventTarget,
    type: string,
    fn: (e: E) => void,
    options?: AddEventListenerOptions,
  ) => {
    target.addEventListener(type, fn as EventListener, options);
    off.push(() => target.removeEventListener(type, fn as EventListener, options));
  };

  let pointer: number | null = null;
  let origin = { x: 0, y: 0 };
  /** Dita appoggiate sul calcio: si rilascia solo quando le si alzano tutte. */
  const kickPointers = new Set<number>();

  const placeBase = (x: number, y: number) => {
    base.style.translate = `${x}px ${y}px`;
  };
  const rest = () => {
    const r = zone.getBoundingClientRect();
    origin = { x: r.left + r.width * 0.32, y: r.top + r.height * 0.68 };
    placeBase(origin.x, origin.y);
    knob.style.translate = "0 0";
    base.classList.remove("active");
  };

  const releaseStick = () => {
    const id = pointer;
    pointer = null;
    if (id !== null) tryRelease(zone, id);
    controls.setStick(0, 0);
    rest();
  };
  const releaseKick = () => {
    for (const id of [...kickPointers]) tryRelease(kick, id);
    kickPointers.clear();
    kick.classList.remove("pressed");
    controls.setKick(false);
  };
  const releaseAll = () => {
    releaseStick();
    releaseKick();
  };

  rest();

  on<PointerEvent>(zone, "pointerdown", (e) => {
    // Un pointer "vecchio" senza più cattura è un dito perso per strada: lo si sostituisce.
    if (pointer !== null && zone.hasPointerCapture?.(pointer) !== false) return;
    pointer = e.pointerId;
    trySetCapture(zone, e.pointerId);
    origin = { x: e.clientX, y: e.clientY };
    placeBase(origin.x, origin.y);
    knob.style.translate = "0 0";
    base.classList.add("active");
    controls.setStick(0, 0);
    navigator.vibrate?.(5);
  });
  on<PointerEvent>(zone, "pointermove", (e) => {
    if (e.pointerId !== pointer) return;
    let dx = e.clientX - origin.x;
    let dy = e.clientY - origin.y;
    const len = Math.hypot(dx, dy);
    if (len > STICK_RADIUS) {
      dx = (dx / len) * STICK_RADIUS;
      dy = (dy / len) * STICK_RADIUS;
    }
    knob.style.translate = `${dx}px ${dy}px`;
    const mag = Math.min(1, len / STICK_RADIUS);
    if (mag < DEADZONE) return controls.setStick(0, 0);
    // Direzione per intensità rimappata oltre la deadzone, così si parte morbidi da 0.
    const strength = (mag - DEADZONE) / (1 - DEADZONE);
    const clampedLen = Math.min(len, STICK_RADIUS);
    controls.setStick((dx / clampedLen) * strength, (dy / clampedLen) * strength);
  });
  const stickUp = (e: PointerEvent) => {
    if (e.pointerId === pointer) releaseStick();
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) on(zone, type, stickUp);

  on<PointerEvent>(kick, "pointerdown", (e) => {
    e.preventDefault();
    trySetCapture(kick, e.pointerId);
    const first = kickPointers.size === 0;
    kickPointers.add(e.pointerId);
    kick.classList.add("pressed");
    controls.setKick(true);
    if (first) navigator.vibrate?.(12);
  });
  const kickUp = (e: PointerEvent) => {
    if (!kickPointers.delete(e.pointerId) || kickPointers.size > 0) return;
    kick.classList.remove("pressed");
    controls.setKick(false);
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) on(kick, type, kickUp);

  // Dita "perse": app in background, focus altrove, rotazione dello schermo.
  on(window, "blur", releaseAll);
  on(window, "pagehide", releaseAll);
  on(window, "resize", releaseAll);
  on(document, "visibilitychange", () => {
    if (document.visibilityState === "hidden") releaseAll();
  });

  // Controlli nascosti a metà gesto (gol, fine partita, uscita): niente pointerup garantito.
  // Alla ricomparsa si riposiziona lo stick: da nascosto il layout era vuoto.
  let wasHidden = root.hidden;
  const observer =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          if (root.hidden === wasHidden) return;
          wasHidden = root.hidden;
          releaseAll();
        });
  observer?.observe(root, { attributes: true, attributeFilter: ["hidden"] });

  // Limita il blocco dello zoom di Safari alle partite con i comandi visibili.
  const block = (e: Event) => e.preventDefault();
  for (const el of [zone, kick]) {
    on(el, "touchstart", block, { passive: false });
    on(el, "touchend", block, { passive: false });
  }
  for (const type of ["gesturestart", "dblclick"]) {
    on(document, type, (e) => {
      if (!root.hidden) block(e);
    });
  }

  return () => {
    observer?.disconnect();
    for (const remove of off.splice(0)) remove();
    releaseAll();
  };
}

function trySetCapture(el: HTMLElement, id: number) {
  try {
    el.setPointerCapture(id);
  } catch {
    // Pointer già sparito (es. dito alzato prima dell'handler): nessuna cattura.
  }
}

function tryRelease(el: HTMLElement, id: number) {
  try {
    if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id);
  } catch {
    // Già rilasciata.
  }
}

export const isTouchDevice = () => matchMedia("(pointer: coarse)").matches;
