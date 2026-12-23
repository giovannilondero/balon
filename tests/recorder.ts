// Una Surface che non disegna: annota le operazioni chieste dal painter,
// così i test di client/paint girano in Node senza canvas.

import { provide, type Surface } from "../client/paint/draw.ts";

export type Op = [name: string, ...args: (number | string)[]];

/** Larghezza finta ma stabile: i test non dipendono dalle metriche di un font. */
export const textWidth = (text: string, size: number) => new TextEncoder().encode(text).length * size * 0.55;

export function record(body: () => void): Op[] {
  const ops: Op[] = [];
  const note = (name: string) => (...args: (number | string)[]) => {
    ops.push([name, ...args]);
  };
  const surface: Surface = {
    layer: note("layer"),
    stamp: note("stamp"),
    save: note("save"),
    restore: note("restore"),
    transform: note("transform"),
    begin: note("begin"),
    at: note("at"),
    line: note("line"),
    arc: note("arc"),
    oval: note("oval"),
    seal: note("seal"),
    clip: note("clip"),
    fill: note("fill"),
    stroke: note("stroke"),
    gradient: note("gradient"),
    width: textWidth,
    label: note("label"),
  };
  provide(surface, body);
  return ops;
}

/** I testi disegnati, nell'ordine in cui compaiono. */
export const labels = (ops: Op[]) => ops.filter((op) => op[0] === "label").map((op) => String(op[1]));
