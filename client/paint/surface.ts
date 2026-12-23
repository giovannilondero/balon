// La Surface del browser: Canvas 2D rasterizza le operazioni del painter.
// Lo stadio e la striscia delle porte vivono su due canvas fuori schermo e
// vengono ristampati a ogni frame invece di essere ridisegnati.

import { HEIGHT, WIDTH, type Surface } from "./draw.ts";

export const FACES = ["BalonMedium, sans-serif", "BalonBold, sans-serif", "BalonDisplay, sans-serif"];

/** Le facce servono prima di disegnare lo stadio: i cartelloni hanno del testo. */
export function loadFaces(): Promise<unknown> {
  // Una faccia che non arriva non deve impedire di aprire una partita.
  return Promise.all(FACES.map((face) => document.fonts.load("20px " + face).catch(() => undefined)));
}

const colors = new Map<number, string>();
function color(rgb: number) {
  let s = colors.get(rgb);
  if (!s) {
    s = "#" + rgb.toString(16).padStart(6, "0");
    colors.set(rgb, s);
  }
  return s;
}
const rgba = (c: number, v: number) => color(c) + Math.round(255 * v).toString(16).padStart(2, "0");

export function createSurface(canvas: HTMLCanvasElement): Surface {
  const scale = Math.min(1.5, Math.max(1, Math.min(innerWidth / WIDTH, innerHeight / HEIGHT) * devicePixelRatio));
  const width = Math.round(WIDTH * scale);
  const height = Math.round(HEIGHT * scale);
  const sx = width / WIDTH;
  const sy = height / HEIGHT;
  // Solo le due porte coprono i giocatori. La striscia con le reti viene
  // tagliata su pixel fisici, per restare una copia 1:1 a scale frazionarie.
  const goalTop = Math.floor(288 * sy);
  const goalHeight = Math.ceil(576 * sy) - goalTop;
  const goalWidth = Math.ceil(256 * sx);
  const layers = [canvas, document.createElement("canvas"), document.createElement("canvas")].map((c, i) => {
    c.width = width;
    c.height = i === 2 ? goalHeight : height;
    const ctx = c.getContext("2d", { alpha: i === 2 });
    if (!ctx) throw new Error("Canvas 2D unavailable");
    ctx.setTransform(sx, 0, 0, sy, 0, i === 2 ? -goalTop : 0);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    return ctx;
  });
  let ctx = layers[0];
  let saved = 0;
  // Una sfumatura per colore di partenza: luci e ombre dei dischi cambiano
  // solo posizione, orientamento e scala da un frame all'altro.
  const gradients = new Map<number, { radial: boolean; a: number; to: number; b: number; paint: CanvasGradient }>();
  // I nomi tornano a ogni frame: poche misure in memoria, da buttare quando
  // arriva un secondo intervallo Unicode della faccia.
  const widths = new Map<string, number>();
  document.fonts.addEventListener("loadingdone", () => widths.clear());

  return {
    layer(index) {
      ctx = layers[index];
    },
    stamp(index) {
      ctx.globalAlpha = 1;
      const source = layers[index].canvas;
      if (index !== 2) {
        ctx.drawImage(source, 0, 0, WIDTH, HEIGHT);
        return;
      }
      const y = goalTop / sy;
      const w = goalWidth / sx;
      const h = goalHeight / sy;
      ctx.drawImage(source, 0, 0, goalWidth, goalHeight, 0, y, w, h);
      ctx.drawImage(source, width - goalWidth, 0, goalWidth, goalHeight, WIDTH - w, y, w, h);
    },
    save() {
      ctx.save();
      saved++;
    },
    restore() {
      ctx.restore();
      saved--;
    },
    transform(x, y, kx, ky) {
      ctx.translate(x, y);
      ctx.scale(kx, ky);
    },
    begin() {
      ctx.beginPath();
    },
    at(x, y) {
      ctx.moveTo(x, y);
    },
    line(x, y) {
      ctx.lineTo(x, y);
    },
    arc(x, y, r, start, end) {
      ctx.arc(x, y, r, start, end);
    },
    oval(x, y, rx, ry) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    },
    seal() {
      ctx.closePath();
    },
    clip() {
      ctx.clip();
      ctx.beginPath();
    },
    fill(rgb, alpha) {
      ctx.fillStyle = color(rgb);
      ctx.globalAlpha = alpha;
      ctx.fill();
      ctx.beginPath();
    },
    stroke(rgb, alpha, w) {
      ctx.strokeStyle = color(rgb);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = w;
      ctx.stroke();
      ctx.beginPath();
    },
    gradient(x, y, x1, y1, r, from, a, to, b) {
      const radial = r > 0;
      // Si riusa una sfumatura unitaria solo con la trasformazione di base:
      // dentro una camera, su un livello fuori schermo o con una radiale
      // decentrata valgono le coordinate originali.
      const unit = ctx === layers[0] && !saved && (radial ? x === x1 && y === y1 : x !== x1 || y !== y1);
      const old = unit ? gradients.get(from) : undefined;
      let paint: CanvasGradient;
      if (old && old.radial === radial && old.a === a && old.to === to && old.b === b) {
        paint = old.paint;
      } else {
        if (unit) {
          paint = radial ? ctx.createRadialGradient(0, 0, 0, 0, 0, 1) : ctx.createLinearGradient(0, 0, 1, 0);
          gradients.set(from, { radial, a, to, b, paint });
        } else {
          paint = radial ? ctx.createRadialGradient(x, y, 0, x1, y1, r) : ctx.createLinearGradient(x, y, x1, y1);
        }
        paint.addColorStop(0, rgba(from, a));
        paint.addColorStop(1, rgba(to, b));
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = paint;
      if (unit) {
        const dx = radial ? r : x1 - x;
        const dy = radial ? 0 : y1 - y;
        ctx.transform(dx, dy, -dy, dx, x, y);
      }
      ctx.fill();
      ctx.beginPath();
      if (unit) ctx.setTransform(sx, 0, 0, sy, 0, 0);
    },
    width(text, size, face) {
      const key = size + ":" + face + ":" + text;
      let w = widths.get(key);
      if (w === undefined) {
        ctx.font = size + "px " + FACES[face];
        w = ctx.measureText(text).width;
        if (widths.size >= 32) widths.clear();
        widths.set(key, w);
      }
      return w;
    },
    label(text, x, y, size, face, rgb, alpha, align) {
      ctx.fillStyle = color(rgb);
      ctx.globalAlpha = alpha;
      // I numeri di maglia seguono la profondità: arrotondare a 1/16 px
      // evita a Canvas di analizzare un font nuovo per ogni disco in moto.
      const pixels = face === 2 ? Math.round(size * 16) / 16 : size;
      ctx.font = pixels + "px " + FACES[face];
      ctx.textAlign = align === 0 ? "left" : align === 1 ? "center" : "right";
      ctx.fillText(text, x, y);
      ctx.beginPath();
    },
  };
}
