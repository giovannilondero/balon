// Primitive di disegno condivise dal painter 2D. Lo spazio è sempre
// 1600 × 900: il campo, i dischi e i pannelli usano le stesse coordinate
// qualunque sia la dimensione reale del canvas.
//
// Nessun modulo di client/paint tocca il DOM, tranne surface.ts: così il
// painter gira anche in Node con una Surface che registra le operazioni.

import type { Team } from "../../shared/game.ts";

export const WIDTH = 1600;
export const HEIGHT = 900;

export const PI = Math.PI;
export const TAU = PI * 2;
export const WHITE = 0xf6f9ee;
export const INK = 0x091b21;
export const YELLOW = 0xffdf55;
export const SOFT = 0xa2bdba;
export const RED = 0xff514b;
export const BLUE = 0x448cff;

/** Facce tipografiche: BalonMedium, BalonBold, BalonDisplay. */
export const REG = 0;
export const BOLD = 1;
export const DISPLAY = 2;

export const LEFT = 0;
export const CENTER = 1;
export const RIGHT = 2;

// Geometria del campo in unità di simulazione (le stesse di shared/sim/rules.ts).
export const HALF_W = 550;
export const HALF_H = 320;
export const MOUTH = 95;
export const GOAL_DEPTH = 55;
export const POST_R = 7;
export const OUTER = 70;
export const CENTER_R = 90;
export const PLAYER_R = 20;
export const BALL_R = 11;
/** Tick di festa dopo un gol, a 60 Hz. */
export const GOAL_PAUSE = 150;

/**
 * Le operazioni che il painter può chiedere. Tre livelli: 0 è lo schermo,
 * 1 lo stadio disegnato una volta sola, 2 la striscia con le porte che
 * viene ristampata sopra i giocatori.
 */
export interface Surface {
  layer(index: number): void;
  stamp(index: number): void;
  save(): void;
  restore(): void;
  /** Trasla di (x, y) e poi scala di (sx, sy). */
  transform(x: number, y: number, sx: number, sy: number): void;
  begin(): void;
  at(x: number, y: number): void;
  line(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number): void;
  /** Sostituisce il tracciato corrente con un'ellisse intera. */
  oval(x: number, y: number, rx: number, ry: number): void;
  seal(): void;
  clip(): void;
  /** Riempie e svuota il tracciato corrente. */
  fill(rgb: number, alpha: number): void;
  /** Traccia e svuota il tracciato corrente. */
  stroke(rgb: number, alpha: number, width: number): void;
  /**
   * Riempie il tracciato con una sfumatura e lo svuota. Con r > 0 è
   * radiale, dal centro (x, y) al cerchio di raggio r intorno a (x1, y1);
   * altrimenti è lineare da (x, y) a (x1, y1).
   */
  gradient(x: number, y: number, x1: number, y1: number, r: number, from: number, a: number, to: number, b: number): void;
  width(text: string, size: number, face: number): number;
  label(text: string, x: number, y: number, size: number, face: number, rgb: number, alpha: number, align: number): void;
}

/** La superficie su cui si sta disegnando. Valida solo dentro provide(). */
export let S: Surface;

/** Esegue body disegnando su surface, come `provide { Surface }` in Blood. */
export function provide<T>(surface: Surface, body: () => T): T {
  const previous = S;
  S = surface;
  try {
    return body();
  } finally {
    S = previous;
  }
}

export interface Point {
  x: number;
  y: number;
}

export const point = (x: number, y: number): Point => ({ x, y });
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const blend = (a: Point, b: Point, t: number) => point(lerp(a.x, b.x, t), lerp(a.y, b.y, t));
export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export const teamColor = (team: Team) => (team === "red" ? RED : BLUE);

/**
 * Mulberry32 con lo stato a 32 bit: la stessa sequenza usata per il rumore
 * dell'erba e per i coriandoli, così ogni filo cade nello stesso punto.
 */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1) >>> 0;
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function begin(p: Point) {
  S.begin();
  S.at(p.x, p.y);
}

export function to(p: Point) {
  S.line(p.x, p.y);
}

export function quad(a: Point, b: Point, c: Point, d: Point) {
  begin(a);
  to(b);
  to(c);
  to(d);
  S.seal();
}

export function line(a: Point, b: Point, width: number, rgb: number, alpha: number) {
  begin(a);
  to(b);
  S.stroke(rgb, alpha, width);
}

/** Tracciato di un rettangolo, con angoli di raggio r quando r > 0. */
export function box(x: number, y: number, w: number, h: number, r: number) {
  if (r <= 0) {
    quad(point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h));
    return;
  }
  S.begin();
  S.arc(x + w - r, y + r, r, -PI * 0.5, 0);
  S.arc(x + w - r, y + h - r, r, 0, PI * 0.5);
  S.arc(x + r, y + h - r, r, PI * 0.5, PI);
  S.arc(x + r, y + r, r, PI, PI * 1.5);
  S.seal();
}

export function rect(x: number, y: number, w: number, h: number, r: number, rgb: number, alpha: number) {
  box(x, y, w, h, r);
  S.fill(rgb, alpha);
}

export function ovalPath(x: number, y: number, rx: number, ry: number) {
  S.oval(x, y, rx, ry);
}

export function oval(x: number, y: number, rx: number, ry: number, rgb: number, a: number) {
  ovalPath(x, y, rx, ry);
  S.fill(rgb, a);
}

export function text(s: string, x: number, y: number, size: number, face: number, rgb: number, align: number) {
  S.label(s, x, y, size, face, rgb, 1, align);
}

// Una sola camera sopra l'area giocabile di 1100 × 640. La scala cresce
// verso il basso; cartelloni e porte si proiettano sopra il loro punto a terra.
export const depth = (y: number) => 1 / (1 - 0.00029 * y);

export function project(x: number, y: number, z: number): Point {
  const d = depth(y);
  return point(800 + x * 1.102 * d, 434 + (y * 0.805 - z * 0.763) * d);
}

export const turf = (x: number, y: number) => project(x, y, 0);

export function floorQuad(x: number, y: number, w: number, h: number) {
  quad(turf(x, y), turf(x + w, y), turf(x + w, y + h), turf(x, y + h));
}

// ---------- Elementi ricorrenti dell'interfaccia disegnata ----------

export const say = (italian: boolean, english: string, it: string) => (italian ? it : english);

export const teamLabel = (team: Team, italian: boolean) =>
  team === "red" ? say(italian, "RED", "ROSSI") : say(italian, "BLUE", "BLU");

/** Parallelogramma inclinato di k pixel: tabellone, pulsanti, striscia del gol. */
export function slant(x: number, y: number, w: number, h: number, k: number) {
  quad(point(x + k, y), point(x + w, y), point(x + w - k, y + h), point(x, y + h));
}

/** Le tre bande rossa, gialla e blu del marchio. */
export function trim(x: number, y: number, size: number) {
  const colors = [RED, YELLOW, BLUE];
  for (let i = 0; i < 3; i++) {
    slant(x + size * i * 0.68, y, size * 0.8, size, size * 0.32);
    S.fill(colors[i], 1);
  }
}

export function chevron(x: number, y: number, dir: number, c: number) {
  begin(point(x - dir * 3.5, y - 6.5));
  to(point(x + dir * 3.5, y));
  to(point(x - dir * 3.5, y + 6.5));
  S.stroke(c, 1, 2.8);
}

export function keycap(x: number, y: number, width: number, label: string, rgb: number) {
  box(x, y - 24, width, 33, 7);
  S.stroke(rgb, 0.43, 1.8);
  text(label, x + width * 0.5, y - 1.2, 17, BOLD, rgb, CENTER);
}

export function expandIcon(x: number, y: number, rgb: number) {
  for (let i = 0; i < 4; i++) {
    const sx = i < 2 ? -1 : 1;
    const sy = i % 2 === 0 ? -1 : 1;
    begin(point(x + 4 * sx, y + 10 * sy));
    to(point(x + 10 * sx, y + 10 * sy));
    to(point(x + 10 * sx, y + 4 * sy));
    S.stroke(rgb, 1, 2.8);
  }
}
