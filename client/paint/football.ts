// Il pallone è un icosaedro: dodici vertici ruotati da un quaternione,
// proiettati sul disco. Stesse operazioni del painter Blood, nello stesso
// ordine, così le facce cadono negli stessi pixel.

import {
  S,
  BALL_R,
  PI,
  TAU,
  point,
  begin,
  to,
  line,
  oval,
  ovalPath,
  project,
  depth,
  type Point,
} from "./draw.ts";

export interface Axis {
  x: number;
  y: number;
  z: number;
}

export interface Spin {
  v: Axis;
  w: number;
}

/** Quaternione identità: da qui parte ogni scena nuova. */
export const identitySpin = (): Spin => ({ v: { x: 0, y: 0, z: 0 }, w: 1 });

const cross = (a: Axis, b: Axis): Axis => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

const dot = (a: Axis, b: Axis) => a.x * b.x + a.y * b.y + a.z * b.z;
const add = (a: Axis, b: Axis): Axis => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Axis, f: number): Axis => ({ x: a.x * f, y: a.y * f, z: a.z * f });
const unit = (a: Axis): Axis => scale(a, 1 / Math.sqrt(dot(a, a)));

export function roll(q: Spin, dx: number, dy: number): Spin {
  const length = Math.hypot(dx, dy);
  if (length < 0.00001) return q;
  const half = length / (2 * BALL_R);
  const w = Math.cos(half);
  const axis: Axis = { x: -dy, y: 0.73 * dx, z: 0.6834471449936711 * dx };
  const v = scale(axis, Math.sin(half) / length);
  const nw = w * q.w - dot(v, q.v);
  const nv = add(add(scale(v, q.w), scale(q.v, w)), cross(v, q.v));
  const norm = 1 / Math.sqrt(nw * nw + dot(nv, nv));
  return { w: nw * norm, v: scale(nv, norm) };
}

export function rotate(q: Spin, axis: Axis): Axis {
  const t = scale(cross(q.v, axis), 2.0);
  return add(axis, add(scale(t, q.w), cross(q.v, t)));
}

export function vertex(i: number): Axis {
  if (i === 0) return { x: 0, y: 0, z: 1 };
  if (i === 11) return { x: 0, y: 0, z: -1 };
  const a = ((i - 1) * PI) / 5.0;
  const h = i % 2 === 1 ? 1.0 : -1.0;
  const k = 0.4472135954999579;
  return { x: 2.0 * k * Math.cos(a), y: 2.0 * k * Math.sin(a), z: h * k };
}

function panelPoint(v: Axis): Point {
  const d = v.z >= 0 ? 1.0 : 1 / Math.sqrt(v.x * v.x + v.y * v.y);
  return point(v.x * d, v.y * d);
}

function panels(q: Spin) {
  const verts: Axis[] = [];
  for (let i = 0; i < 12; i++) verts[i] = rotate(q, vertex(i));
  for (let i = 0; i < 12; i++) {
    const v = verts[i];
    if (v.z <= -0.36) continue;
    const edge =
      i === 0 ? verts[1] : i === 11 ? verts[2] : i % 2 === 1 ? verts[0] : verts[11];
    const a = unit(add(edge, scale(v, -dot(edge, v))));
    const b = cross(v, a);
    for (let j = 0; j < 5; j++) {
      const t = (j * TAU) / 5.0;
      const direction = add(scale(a, Math.cos(t)), scale(b, Math.sin(t)));
      const p = panelPoint(
        unit(add(scale(v, 2.447213595499958), scale(direction, 0.8944271909999159))),
      );
      if (j === 0) begin(p);
      else to(p);
    }
    S.seal();
    S.fill(0x102027, 1.0);
    for (let j = i + 1; j < 12; j++) {
      const u = verts[j];
      if (dot(v, u) < 0.4) continue;
      const p = unit(add(scale(v, 2.0), u));
      const r = unit(add(v, scale(u, 2.0)));
      if (p.z > 0 || r.z > 0) line(panelPoint(p), panelPoint(r), 0.041, 0x203339, 0.87);
    }
  }
}

export function drawBall(x: number, y: number, spin: Spin) {
  const p = project(x, y, BALL_R);
  const r = BALL_R * 1.102 * depth(y);
  S.save();
  S.transform(p.x, p.y, r, r);
  oval(0, 0, 1.055, 1.055, 0x0b2820, 0.55);
  oval(0, 0, 1.0, 1.0, 0xffffff, 1.0);
  panels(spin);
  ovalPath(0, 0, 1.0, 1.0);
  S.gradient(-0.34, -0.52, -0.1, -0.27, 1.25, 0xfffcf4, 0.03, 0x091b29, 0.39);
  ovalPath(0, 0, 0.98, 0.98);
  S.gradient(-0.38, -0.55, -0.38, -0.55, 0.6, 0xffffff, 0.33, 0xffffff, 0.0);
  S.restore();
}
