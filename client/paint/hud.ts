// HUD locale disegnato sopra il campo: marchio, punteggio, due pulsanti e
// scorciatoie in basso. Porta fedele di hud.blood.

import type { Team } from "../../shared/game.ts";
import {
  BLUE, BOLD, CENTER, DISPLAY, INK, LEFT, RED, REG, SOFT, WHITE, YELLOW,
  S, begin, expandIcon, keycap, line, oval, point, rect, say, slant,
  teamColor, teamLabel, text, to, trim,
} from "./draw.ts";

export type Hover = "none" | "sound" | "full" | "pause";

export interface HudView {
  italian: boolean;
  /** solo = Blood .Solo, duo = .Local, watch = .Watch, practice = .Practice */
  kind: "solo" | "duo" | "watch" | "practice";
  /** Players per team, for the "3 v 3" next to the logo. */
  size: number;
  sound: boolean;
  hover: Hover;
  /** Free practice: the strip reads PRACTICE instead of the score (Blood: g.mode == .Warmup). */
  warmup: boolean;
  red: number;
  blue: number;
  golden: boolean;
  /** Ticks left at 60 Hz (Blood: g.remaining). */
  remaining: number;
  /** The team kicking off while play waits for the kick-off, else null (Blood: g.phase == .Kickoff, g.kickoff). */
  kickoff: Team | null;
}

/** "m:ss" */
export function clockText(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const pad = rest < 10 ? "0" : "";
  return `${mins}:${pad}${rest}`;
}

function soundIcon(x: number, y: number, on: boolean, c: number) {
  begin(point(x - 12, y - 4));
  to(point(x - 7, y - 4));
  to(point(x, y - 10));
  to(point(x, y + 10));
  to(point(x - 7, y + 4));
  to(point(x - 12, y + 4));
  S.seal();
  S.fill(c, 1);
  if (on) {
    for (let i = 0; i < 2; i++) {
      S.begin();
      S.arc(x - 1, y, 7 + 5 * i, -0.75, 0.75);
      S.stroke(c, 1, 2.5);
    }
  } else {
    line(point(x + 5, y - 4), point(x + 13, y + 4), 2.6, c, 1);
    line(point(x + 5, y + 4), point(x + 13, y - 4), 2.6, c, 1);
  }
}

function scoreStrip(view: HudView, it: boolean) {
  if (view.warmup) {
    slant(677, 31, 246, 55, 9);
    S.fill(0x244640, 1);
    text(say(it, "PRACTICE", "ALLENAMENTO"), 800, 68, 28, DISPLAY, WHITE, CENTER);
    return;
  }
  slant(520, 26, 560, 65, 10);
  S.fill(0x061315, 1);
  slant(520, 26, 141, 65, 10);
  S.gradient(520, 25, 590, 89, 0, 0xff6452, 1, 0xec353c, 1);
  slant(939, 26, 141, 65, 10);
  S.gradient(990, 25, 1050, 89, 0, 0x478fff, 1, 0x215ceb, 1);
  text(teamLabel("red", it), 590, 68.5, 29, DISPLAY, WHITE, CENTER);
  text(teamLabel("blue", it), 1008, 68.5, 29, DISPLAY, WHITE, CENTER);
  text(`${view.red}`, 696, 73.5, 44, DISPLAY, WHITE, CENTER);
  text(`${view.blue}`, 904, 73.5, 44, DISPLAY, WHITE, CENTER);
  slant(738, 26, 124, 65, 10);
  S.fill(view.golden ? YELLOW : WHITE, 1);
  const label = view.golden ? "GOLDEN" : clockText(Math.floor((view.remaining + 59) / 60));
  text(label, 800, 69.5, view.golden ? 25 : 32, DISPLAY, INK, CENTER);
  if (view.kickoff !== null) {
    const c = teamColor(view.kickoff);
    const s = teamLabel(view.kickoff, it);
    const side = it ? `PALLA AI ${s}` : `${s} KICK OFF`;
    oval(714, 111, 5, 5, c, 1);
    text(side, 805, 117, 17, BOLD, WHITE, CENTER);
  }
}

function footer(view: HudView) {
  const it = view.italian;
  const movement = say(it, "Move", "Muovi");
  const kick = say(it, "Kick", "Tira");
  if (view.kind === "watch") {
    trim(655, 846, 19);
    text(say(it, "Watching CPU vs CPU", "Spettatore · CPU vs CPU"), 716, 863, 22, BOLD, SOFT, LEFT);
  } else if (view.kind === "duo") {
    text("P1", 381, 863, 25, DISPLAY, RED, LEFT);
    keycap(431, 862, 81, "WASD", WHITE);
    text(movement, 524, 862, 19, REG, SOFT, LEFT);
    keycap(606, 862, 81, say(it, "SPACE", "SPAZIO"), WHITE);
    text(kick, 700, 862, 19, REG, SOFT, LEFT);
    line(point(800, 837), point(800, 870), 2, SOFT, 0.3);
    text("P2", 854, 863, 25, DISPLAY, BLUE, LEFT);
    keycap(904, 862, 96, say(it, "ARROWS", "FRECCE"), WHITE);
    text(movement, 1012, 862, 19, REG, SOFT, LEFT);
    keycap(1094, 862, 86, say(it, "ENTER", "INVIO"), WHITE);
    text(kick, 1192, 862, 19, REG, SOFT, LEFT);
  } else {
    keycap(562, 862, 80, "WASD", WHITE);
    text("/", 650, 862, 18, REG, SOFT, LEFT);
    keycap(668, 862, 97, say(it, "ARROWS", "FRECCE"), WHITE);
    text(movement, 780, 862, 20, REG, SOFT, LEFT);
    keycap(893, 862, 86, say(it, "SPACE", "SPAZIO"), WHITE);
    text(kick, 994, 862, 20, REG, SOFT, LEFT);
  }
}

/** The whole local HUD: logo, score strip, the three buttons, key hints. */
export function hud(view: HudView): void {
  const it = view.italian;
  trim(48, 46, 24);
  text("Balón", 114, 76, 49, DISPLAY, WHITE, LEFT);
  if (view.kind !== "practice") {
    line(point(255, 41), point(255, 78), 1.5, SOFT, 0.4);
    text(`${view.size} v ${view.size}`, 278, 68, 24, BOLD, SOFT, LEFT);
  }
  scoreStrip(view, it);
  rect(1280, 26, 60, 60, 13, WHITE, 0.08);
  rect(1352, 26, 60, 60, 13, WHITE, 0.08);
  rect(1424, 26, 142, 60, 13, WHITE, 0.08);
  soundIcon(1310, 56, view.sound, view.hover === "sound" ? YELLOW : WHITE);
  expandIcon(1382, 56, view.hover === "full" ? YELLOW : WHITE);
  const c = view.hover === "pause" ? YELLOW : WHITE;
  rect(1444, 47, 5, 18, 1.5, c, 1);
  rect(1453, 47, 5, 18, 1.5, c, 1);
  text(say(it, "Pause", "Pausa"), 1476, 63.5, 21, BOLD, c, LEFT);
  footer(view);
}
