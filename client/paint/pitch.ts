// Il campo disegnato una volta sola su due livelli: erba, righe, muri e
// porte. È il porto fedele di pitch.blood, stessa sequenza di operazioni.

import {
  begin,
  blend,
  BLUE,
  box,
  CENTER,
  CENTER_R,
  depth,
  DISPLAY,
  floorQuad,
  GOAL_DEPTH,
  HALF_H,
  HALF_W,
  lerp,
  line,
  MOUTH,
  OUTER,
  oval,
  PI,
  point,
  project,
  quad,
  random,
  RED,
  S,
  TAU,
  to,
  turf,
  type Point,
  WHITE,
} from "./draw.ts";

const W = HALF_W;
const H = HALF_H;
const GW = MOUTH;
const OW = W + OUTER;
const OH = H + OUTER;
const CHALK = 0xe7ffe9;
const BAR = 46.0;

function grass() {
  S.save();
  floorQuad(-OW, -OH, OW * 2.0, OH * 2.0);
  S.clip();
  box(0.0, 0.0, 1600.0, 900.0, 0.0);
  S.gradient(0.0, 141.0, 0.0, 809.0, 0.0, 0x178959, 1.0, 0x13734b, 1.0);
  const step = (2.0 * OW) / 16.0;
  for (let i = 0; i < 8; i++) {
    floorQuad(-OW + i * 2.0 * step, -OH, step, OH * 2.0);
    S.fill(0x9fec78, 0.115);
  }
  box(0.0, 0.0, 1600.0, 900.0, 0.0);
  S.gradient(780.0, 440.0, 800.0, 475.0, 790.0, 0x92d344, 0.17, 0x002f28, 0.25);
  // Dettaglio dell'erba tagliata, cotto una volta sola nel livello statico.
  const next = random(171);
  for (let i = 0; i < 28000; i++) {
    const x = next() * 1600.0;
    const y = next() * 660.0 + 140.0;
    const c = next() < 0.5 ? 0x032e24 : 0xd7ff9f;
    line(point(x, y), point(x + 0.5, y - 0.8), 0.85, c, 0.12);
  }
  S.restore();
}

function markingArc(cx: number, cy: number, r: number, a: number, b: number, n: number) {
  begin(turf(cx + r * Math.cos(a), cy + r * Math.sin(a)));
  for (let i = 1; i <= n; i++) {
    const v = lerp(a, b, i / n);
    to(turf(cx + r * Math.cos(v), cy + r * Math.sin(v)));
  }
  S.stroke(CHALK, 0.88, 2.5 * depth(cy));
}

function markings() {
  floorQuad(-W, -H, 2.0 * W, 2.0 * H);
  S.stroke(CHALK, 0.93, 2.9);
  line(turf(0.0, -H), turf(0.0, H), 2.5, CHALK, 0.88);
  markingArc(0.0, 0.0, CENTER_R, 0.0, TAU, 96);
  const center = turf(0.0, 0.0);
  oval(center.x, center.y, 4.0, 3.0, CHALK, 1.0);
  const dirs = [-1.0, 1.0];
  for (const side of dirs) {
    const x = side * W;
    const shift = side < 0.0 ? 0.0 : PI;
    for (let i = 0; i < 2; i++) {
      const d = i === 0 ? 155.0 : 50.0;
      const y = i === 0 ? 184.0 : 112.0;
      begin(turf(x, -y));
      to(turf(x - side * d, -y));
      to(turf(x - side * d, y));
      to(turf(x, y));
      S.stroke(CHALK, 0.88, 2.6);
    }
    const spot = turf(x - side * 108.0, 0.0);
    oval(spot.x, spot.y, 3.5, 2.6, CHALK, 1.0);
    const angle = Math.acos(47.0 / CENTER_R);
    markingArc(x - side * 108.0, 0.0, CENTER_R, shift - angle, shift + angle, 44);
    for (const v of dirs) {
      const a = v * side > 0.0 ? shift : shift - PI * 0.5;
      markingArc(x, H * v, 14.0, a, a + PI * 0.5, 12);
    }
  }
}

function walls() {
  const dirs = [-1.0, 1.0];
  for (const s of dirs) {
    const x = OW * s;
    const side = s < 0.0 ? RED : BLUE;
    // Bassi muri di contenimento intorno al campo.
    quad(project(x, -OH, 22.0), project(x, OH, 22.0), turf(x, OH), turf(x, -OH));
    S.fill(0x0b302d, 1.0);
    line(project(x, -OH, 22.0), project(x, OH, 22.0), 3.0, 0x47706b, 1.0);
    line(turf(x, -OH), turf(x, OH), 2.0, 0x041416, 0.9);
    for (const end of dirs) {
      const y = OH * end;
      line(project(x, y, 22.0), project(x, y - end * 56.0, 22.0), 3.0, side, 1.0);
    }
  }
  // Sottile ombra di contatto gettata dal corrimano superiore.
  floorQuad(-OW, -OH, OW * 2.0, 12.0);
  S.fill(0x081d1b, 0.27);
  for (let n = 0; n < 2; n++) {
    const side = n === 0 ? -1.0 : 1.0;
    const y = side * OH;
    const hi = n === 0 ? 22.0 : 0.0;
    const lo = n === 0 ? 0.0 : -16.0;
    quad(project(-OW, y, hi), project(OW, y, hi), project(OW, y, lo), project(-OW, y, lo));
    S.fill(0x0b2528, 1.0);
    line(project(-OW, y, hi), project(OW, y, hi), 2.0, 0x6a8a82, 0.65);
    for (let k = 0; k < 2; k++) {
      const dir = k === 0 ? -1.0 : 1.0;
      const tint = k === 0 ? RED : BLUE;
      const x = OW * dir;
      line(project(x, y, hi), project(x - dir * 92.0, y, hi), 3.5, tint, 1.0);
      for (let j = 0; j < 6; j++) {
        const px = dir * (87.0 + j * 17.0);
        line(project(px, y, lo + 6.0), project(px + 5.0, y, hi - 5.0), 3.5, tint, 0.9);
      }
    }
    const at = project(0.0, y, lo + 3.0);
    S.label("BALÓN", at.x, at.y, 14.0, DISPLAY, WHITE, 0.8, CENTER);
  }
}

function net(a: Point, b: Point, c: Point, d: Point, rows: number, columns: number) {
  quad(a, b, c, d);
  S.fill(0xf0ffff, 0.055);
  S.begin();
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const p = blend(a, d, t);
    S.at(p.x, p.y);
    to(blend(b, c, t));
  }
  for (let i = 0; i <= columns; i++) {
    const t = i / columns;
    const p = blend(a, b, t);
    S.at(p.x, p.y);
    to(blend(d, c, t));
  }
  S.stroke(0xd0f9f4, 0.53, 0.83);
}

function goal(side: number, front: boolean) {
  const x = side * W;
  const bx = side * (W + GOAL_DEPTH);
  const a = turf(x, -GW);
  const b = turf(x, GW);
  const c = project(x, GW, BAR);
  const d = project(x, -GW, BAR);
  const e = turf(bx, -GW);
  const f = turf(bx, GW);
  const g = project(bx, GW, BAR * 0.8);
  const h = project(bx, -GW, BAR * 0.8);
  if (!front) {
    floorQuad(x, -GW, bx - x, GW * 2.0);
    S.fill(0x002434, 0.41);
    const shadowA = turf(x + 18.0, -GW + 29.0);
    const shadowB = turf(x + 18.0, GW + 29.0);
    line(a, shadowA, 9.0, 0x05231e, 0.47);
    line(shadowA, shadowB, 9.0, 0x05231e, 0.47);
    line(b, shadowB, 9.0, 0x05231e, 0.47);
    net(e, f, g, h, 5, 22);
    net(e, a, d, h, 6, 8);
    line(h, g, 2.0, 0xc3dadb, 0.82);
    line(a, e, 2.5, 0xa4bdbc, 1.0);
    line(e, f, 2.5, 0xa4bdbc, 1.0);
    line(h, e, 2.0, 0xb9dada, 1.0);
    return;
  }
  net(h, d, c, g, 22, 8);
  net(b, f, g, c, 5, 8);
  line(f, g, 2.6, 0xc5d5d6, 1.0);
  line(g, c, 2.6, 0xdbe7e9, 1.0);
  line(b, f, 2.6, 0xdbe7e9, 1.0);
  line(a, d, 8.5, 0xbdd4d1, 1.0);
  line(b, c, 9.0, 0xbdd4d1, 1.0);
  line(a, d, 4.0, WHITE, 1.0);
  line(b, c, 4.0, WHITE, 1.0);
  line(d, c, 9.0, 0x8eaaa5, 1.0);
  line(point(d.x - 1.0, d.y - 1.0), point(c.x - 1.0, c.y - 1.0), 7.0, 0xffffff, 1.0);
}

/** Disegna lo stadio sui livelli 1 e 2 e torna al livello 0. */
export function stadium(): void {
  S.layer(1);
  box(0.0, 0.0, 1600.0, 900.0, 0.0);
  S.gradient(800.0, 295.0, 800.0, 415.0, 830.0, 0x214238, 1.0, 0x071719, 1.0);
  floorQuad(-OW - 6.0, -OH - 32.0, 2.0 * OW + 12.0, 2.0 * OH + 51.0);
  S.fill(0x061315, 1.0);
  grass();
  markings();
  walls();
  goal(-1.0, false);
  goal(1.0, false);
  S.layer(2);
  goal(-1.0, true);
  goal(1.0, true);
  S.layer(0);
}
