// Dischi, ombre, anelli e targhette: il disegno di un giocatore e del suo
// nome, senza la simulazione attorno.

import type { Team } from "../../shared/game.ts";
import {
  S,
  BALL_R,
  PLAYER_R,
  WHITE,
  INK,
  YELLOW,
  SOFT,
  DISPLAY,
  BOLD,
  CENTER,
  point,
  begin,
  to,
  rect,
  oval,
  ovalPath,
  text,
  project,
  turf,
  depth,
  clamp,
  type Point,
} from "./draw.ts";

export interface PaintedPlayer {
  id: number;
  team: Team;
  cpu: boolean;
  armed: boolean;
  away: boolean;
}

export function shadow(x: number, y: number, radius: number) {
  const c = turf(x, y);
  const r = radius * 1.102 * depth(y);
  const sx = c.x + 0.28 * r;
  const sy = c.y + 0.33 * r;
  ovalPath(sx, sy, r * 1.38, r * 0.98);
  S.gradient(sx, sy, sx, sy, r * 1.37, 0x001914, 0.59, 0x001914, 0.0);
  oval(sx, sy, r, r * 0.77, 0x021912, 0.32);
}

export function ring(p: Point, r: number, width: number, rgb: number, a: number) {
  ovalPath(p.x, p.y, r, r * 0.755);
  S.stroke(rgb, a, width);
}

export function drawPlayer(player: PaintedPlayer, at: Point) {
  const p = project(at.x, at.y, 12.0);
  const d = depth(at.y);
  const r = PLAYER_R * 1.102 * d;
  const h = r * 0.75;
  const red = player.team === "red";
  const rim = red ? 0x902027 : 0x113f98;
  const base = red ? 0xe52e33 : 0x185ce5;
  const light = red ? 0xff7466 : 0x62aaff;
  const tag = red ? YELLOW : WHITE;
  if (!player.cpu) {
    const c = turf(at.x, at.y);
    ring(c, r + 7.8 * d, 4.9 * d, 0x192f23, 0.62);
    ring(c, r + 7.8 * d, 3.2 * d, tag, 1.0);
  }
  const bottom = p.y + d * 9.0;
  oval(p.x, bottom, r, h, rim, 1.0);
  rect(p.x - r, p.y, 2.0 * r, 9.0 * d, 0.0, rim, 1.0);
  ovalPath(p.x, bottom - 2.0 * d, r, h);
  S.gradient(p.x - r, p.y, p.x + r * 0.6, p.y + h, 0.0, base, 1.0, rim, 1.0);
  oval(p.x, p.y, r, h, 0xffffff, 1.0);
  ovalPath(p.x, p.y, r - 2.2 * d, h - 2.0 * d);
  S.gradient(p.x - r * 0.4, p.y - h, p.x + r * 0.2, p.y + h, 0.0, light, 1.0, base, 1.0);
  ring(p, r - 4.3 * d, 0.9 * d, WHITE, 0.34);
  const number = Math.floor((player.id + 1) / 2);
  text(String(number), p.x - 0.35, p.y + 6.55 * d, 19.5 * d, DISPLAY, WHITE, CENTER);
  if (player.armed) ring(p, r + 2.9 * d, 2.6 * d, YELLOW, 1.0);
}

// Tiene l'etichetta di controllo fuori dalla palla mentre si dribbla in su.
export function markerBelow(top: Point, ball: Point, width: number): boolean {
  return (
    Math.abs(ball.x - top.x) < width * 0.5 + 15.0 &&
    ball.y > top.y - 72.0 &&
    ball.y < top.y - 12.0
  );
}

export function marker(p: Point, ball: Point, local: boolean, blue: boolean, italian: boolean) {
  const label = local ? (blue ? "P2" : "P1") : italian ? "TU" : "YOU";
  const tint = blue ? WHITE : YELLOW;
  const top = project(p.x, p.y, 12.0);
  const w = local ? 34.0 : 46.0;
  const lower = markerBelow(top, ball, w);
  const x = top.x;
  const y = lower ? top.y + 35.0 * depth(p.y) : top.y - 20.0 * depth(p.y);
  const dir = lower ? 1.0 : -1.0;
  const middle = y + dir * 21.0;
  rect(x - w / 2.0, middle - 11.0, w, 22.0, 6.0, INK, 0.97);
  text(label, x, middle + 5.0, 14.0, BOLD, tint, CENTER);
  begin(point(x - 5.0, y + dir * 7.0));
  to(point(x + 5.0, y + dir * 7.0));
  to(point(x, y));
  S.seal();
  S.fill(tint, 1.0);
}

/** Targhetta col nome di un giocatore remoto, con l'anello se è assente. */
export function nameTag(
  player: { x: number; y: number; away: boolean },
  ball: { x: number; y: number },
  name: string,
) {
  const top = project(player.x, player.y, 12.0);
  const target = project(ball.x, ball.y, BALL_R);
  const width = S.width(name, 15.0, BOLD) + 18.0;
  const x = clamp(top.x, width * 0.5 + 6.0, 1594.0 - width * 0.5);
  const y = markerBelow(top, target, width) ? top.y + 48.0 : top.y - 36.0;
  rect(x - width * 0.5, y - 11.0, width, 22.0, 6.0, INK, 0.88);
  text(name, x, y + 5.2, 15.0, BOLD, player.away ? SOFT : WHITE, CENTER);
  if (player.away) {
    const c = turf(player.x, player.y);
    ring(c, 27.0 * depth(player.y), 2.0, SOFT, 0.68);
  }
}
