// Pannelli in pausa e referto finale, disegnati sopra il campo oscurato.
// Porta fedele di panels.blood.

import type { Team } from "../../shared/game.ts";
import {
  BLUE, BOLD, CENTER, DISPLAY, INK, LEFT, RED, REG, RIGHT, SOFT, WHITE, YELLOW,
  S, box, line, oval, point, rect, say, slant, teamColor, teamLabel, text, trim,
} from "./draw.ts";
import { clockText } from "./hud.ts";

export type Choice = "none" | "resume" | "rematch" | "menu";

function panel(x: number, y: number, w: number, h: number) {
  rect(0, 0, 1600, 900, 0, 0x020d11, 0.7);
  rect(x, y + 13, w, h, 26, 0x041114, 0.45);
  box(x, y, w, h, 26);
  S.gradient(x, y, x + w * 0.4, y + h, 0, 0x153439, 1, 0x091b21, 1);
  box(x, y, w, h, 26);
  S.stroke(0x608e85, 0.54, 1.5);
}

function action(x: number, y: number, w: number, label: string, selected: boolean) {
  const c = selected ? INK : WHITE;
  slant(x, y, w, 70, 11);
  S.fill(selected ? YELLOW : 0x244047, 1);
  text(label, x + w * 0.5, y + 45, 28, DISPLAY, c, CENTER);
}

/** The dimmed pause panel with RESUME / RESTART / MAIN MENU; `selected` is the highlighted button. */
export function pausePanel(italian: boolean, selected: Choice): void {
  const it = italian;
  panel(522, 215, 556, 467);
  trim(778, 254, 21);
  text(say(it, "PAUSED", "IN PAUSA"), 800, 345, 68, DISPLAY, WHITE, CENTER);
  action(590, 380, 420, say(it, "RESUME", "RIPRENDI"), selected === "resume");
  action(590, 465, 420, say(it, "RESTART", "RICOMINCIA"), selected === "rematch");
  action(590, 550, 420, say(it, "MAIN MENU", "MENÙ"), selected === "menu");
}

export interface ReportRow {
  team: Team;
  /** Already resolved: "CPU 2", "P1", "You" / "Tu"... */
  label: string;
  mvp: boolean;
  goals: number;
  /** Own goals. */
  own: number;
  kicks: number;
  touches: number;
}

export interface ReportView {
  italian: boolean;
  red: number;
  blue: number;
  /** Played time in whole seconds (Blood: g.play_ticks / balon.HZ). */
  seconds: number;
  /** Decided by a golden goal (Blood: g.won_in_extra). */
  goldenGoal: boolean;
  /** Red possession, whole percent 0..100 (Blood: balon.red_share(g)). */
  share: number;
  /** Every player in match order; each table lists the rows of its team in this order. */
  rows: ReportRow[];
  /** The last goal. `team` is the shirt printed in the line; `who` is the player label, or null to print the team alone. */
  last: { own: boolean; second: number; team: Team; who: string | null };
  selected: Choice;
}

function statsTable(view: ReportView, team: Team, x: number) {
  const it = view.italian;
  const tint = teamColor(team);
  text(teamLabel(team, it), x + 7, 403, 19, BOLD, tint, LEFT);
  text(say(it, "GOALS", "GOL"), x + 246, 403, 16, BOLD, SOFT, CENTER);
  text(say(it, "KICKS", "TIRI"), x + 321, 403, 16, BOLD, SOFT, CENTER);
  text(say(it, "TOUCHES", "TOCCHI"), x + 405, 403, 16, BOLD, SOFT, CENTER);
  let y = 441;
  for (const row of view.rows) {
    if (row.team !== team) continue;
    line(point(x, y - 25), point(x + 448, y - 25), 1, SOFT, 0.19);
    oval(x + 13, y - 7, 5.2, 5.2, tint, 1);
    text(row.label, x + 32, y, 20, BOLD, WHITE, LEFT);
    if (row.mvp) {
      rect(x + 114, y - 20, 54, 24, 5, YELLOW, 1);
      text("MVP", x + 141, y - 2, 15, BOLD, INK, CENTER);
    }
    const goals = row.own > 0 ? `${row.goals} (−${row.own})` : `${row.goals}`;
    text(goals, x + 246, y, 19, BOLD, WHITE, CENTER);
    text(`${row.kicks}`, x + 321, y, 19, REG, WHITE, CENTER);
    text(`${row.touches}`, x + 405, y, 19, REG, WHITE, CENTER);
    y += 37;
  }
}

/** The dimmed end-of-match panel. */
export function report(view: ReportView): void {
  const it = view.italian;
  const winner: Team = view.red > view.blue ? "red" : "blue";
  const clock = clockText(view.seconds);
  const result = view.goldenGoal ? "GOLDEN GOAL" : say(it, "FULL TIME", "FINE PARTITA");
  const side = teamLabel(winner, it);
  const title = it ? `VINCONO I ${side}!` : `${side} WINS!`;
  panel(280, 98, 1040, 704);
  text(`${result}   ·   ${clock}`, 800, 151, 20, BOLD, SOFT, CENTER);
  text(title, 800, 217, 56, DISPLAY, teamColor(winner), CENTER);
  text(teamLabel("red", it), 678, 283, 24, BOLD, RED, RIGHT);
  text(teamLabel("blue", it), 922, 283, 24, BOLD, BLUE, LEFT);
  text(`${view.red}`, 743, 293, 62, DISPLAY, WHITE, CENTER);
  text(`${view.blue}`, 857, 293, 62, DISPLAY, WHITE, CENTER);
  line(point(790, 273), point(810, 273), 5, SOFT, 1);
  const share = view.share;
  const width = 938 * share / 100;
  S.save();
  box(331, 322, 938, 10, 5);
  S.clip();
  rect(331, 322, 938, 10, 0, BLUE, 1);
  rect(331, 322, width, 10, 0, RED, 1);
  S.restore();
  text(`${share}%`, 331, 360, 18, BOLD, WHITE, LEFT);
  text(`${100 - share}%`, 1269, 360, 18, BOLD, WHITE, RIGHT);
  text(say(it, "Possession", "Possesso"), 800, 360, 18, REG, SOFT, CENTER);
  statsTable(view, "red", 330);
  statsTable(view, "blue", 822);
  const last = view.last;
  const goalTime = clockText(last.second);
  const label = last.own ? say(it, "Own goal", "Autogol") : say(it, "Last goal", "Ultimo gol");
  const scorer = last.who === null
    ? teamLabel(last.team, it)
    : `${teamLabel(last.team, it)}   ${last.who}`;
  text(`${label}    ·    ${goalTime}    ·    ${scorer}`, 800, 635, 19, REG, SOFT, CENTER);
  action(484, 673, 302, say(it, "REMATCH", "RIVINCITA"), view.selected === "rematch");
  action(814, 673, 302, say(it, "MAIN MENU", "MENÙ"), view.selected === "menu");
}
