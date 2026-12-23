// Lo stato di scena del painter (palla, rotazione, increspature, festa,
// camera) e il disegno di un frame completo, come remote_scene.blood.

import type { Team } from "../../shared/game.ts";
import {
  S,
  YELLOW,
  WHITE,
  INK,
  BOLD,
  DISPLAY,
  CENTER,
  PLAYER_R,
  BALL_R,
  GOAL_PAUSE,
  point,
  blend,
  lerp,
  clamp,
  project,
  turf,
  line,
  box,
  slant,
  text,
  say,
  teamLabel,
  teamColor,
  random,
  type Point,
} from "./draw.ts";
import { identitySpin, roll, drawBall, type Spin } from "./football.ts";
import {
  shadow,
  ring,
  drawPlayer,
  marker,
  nameTag,
  type PaintedPlayer,
} from "./players.ts";

export interface ScenePlayer {
  x: number;
  y: number;
  team: Team;
  /** Controllato su questo dispositivo: riceve l'anello e la targhetta YOU / P1 / P2. */
  own: boolean;
  /** Tiro premuto: anello giallo. */
  armed: boolean;
  away: boolean;
  /** Targhetta del nome; "" per nessuna. Mai disegnata per un giocatore `own`. */
  name: string;
}

export interface SceneOptions {
  italian: boolean;
  /** Due persone su una tastiera: P1 / P2 invece di YOU / TU. */
  local: boolean;
}

interface Ripple {
  center: Point;
  color: number;
  life: number;
}

interface StoredPlayer extends PaintedPlayer {
  body: Point;
}

const VIGNETTE = 0x031a1b;

export class Arena {
  /** Tick di festa rimasti (0 quando non c'è). */
  celebration = 0;

  private ball: Point = point(0, 0);
  private previousBall: Point = point(0, 0);
  private rotation: Spin = identitySpin();
  private from: Spin = identitySpin();
  private ripples: Ripple[] = Array.from({ length: 16 }, () => ({
    center: point(0, 0),
    color: WHITE,
    life: 0,
  }));
  private next = 0;
  private lastTeam: Team = "red";
  private lastOwn = false;
  private camera: Point = point(800, 434);
  private entries: StoredPlayer[] = [];
  private count = 0;

  /** Scena fresca: come bb_connect. */
  reset(): void {
    this.ball = point(0, 0);
    this.previousBall = point(0, 0);
    this.rotation = identitySpin();
    this.from = identitySpin();
    this.ripples = Array.from({ length: 16 }, () => ({
      center: point(0, 0),
      color: WHITE,
      life: 0,
    }));
    this.next = 0;
    this.lastTeam = "red";
    this.lastOwn = false;
    this.celebration = 0;
    this.camera = point(800, 434);
    this.entries = [];
    this.count = 0;
  }

  /** Esegue fade_effects `steps` volte. */
  fade(steps: number): void {
    for (let n = 0; n < steps; n++) {
      for (let i = 0; i < 16; i++) {
        if (this.ripples[i].life > 0) this.ripples[i].life -= 1;
      }
      if (this.celebration > 0) this.celebration -= 1;
    }
  }

  /** Un tiro (bianco) o un palo (giallo) lascia un'increspatura sul prato. */
  flash(x: number, y: number, post: boolean): void {
    const tint = post ? YELLOW : WHITE;
    this.ripples[this.next] = { center: turf(x, y), color: tint, life: 19 };
    this.next = (this.next + 1) % 16;
  }

  /** Inizia la festa: come bb_goal. */
  goal(team: Team, own: boolean): void {
    this.lastTeam = team;
    this.lastOwn = own;
    this.celebration = GOAL_PAUSE;
  }

  /** Un passo della camera lenta verso la palla. */
  track(ball: { x: number; y: number }): void {
    this.camera = blend(this.camera, turf(ball.x, ball.y), 0.045);
  }

  /** Un frame: come remote_ball, remote_player, draw_scene, remote_name. */
  paint(
    ball: { x: number; y: number },
    players: ScenePlayer[],
    options: SceneOptions,
  ): void {
    this.remoteBall(ball.x, ball.y);
    for (const player of players) this.remotePlayer(player);
    this.drawScene(1.0, options);
    for (let i = 0; i < players.length; i++) {
      const name = players[i].name;
      if (name.length === 0 || i >= this.count) continue;
      const player = this.entries[i];
      if (!player.cpu) continue;
      nameTag(
        { x: player.body.x, y: player.body.y, away: player.away },
        this.ball,
        name,
      );
    }
  }

  /** Cartellone del gol con coriandoli e striscia. */
  banner(italian: boolean, scorer: string): void {
    const t = (GOAL_PAUSE - this.celebration) / 60.0;
    const c = teamColor(this.lastTeam);
    const next = random(391);
    const colors = [c, YELLOW, WHITE];
    for (let i = 0; i < 92; i++) {
      const dir = i % 2 === 0 ? -1.0 : 1.0;
      const vx = dir * (70.0 + next() * 820.0);
      const vy = next() * -490.0 - 165.0;
      const x = 800.0 + dir * 146.0 + vx * t;
      const y = 425.0 + vy * t + 482.0 * t * t;
      const a = next() * 9.0 + t * 9.0;
      if (y < 800.0 && y > 115.0) {
        line(point(x, y), point(x + 11.0 * Math.cos(a), y + 11.0 * Math.sin(a)), 5.0, colors[i % 3], 0.93);
      }
    }
    const zoom = Math.min(1.0, Math.min(0.72 + t * 3.2, this.celebration * 0.12));
    S.save();
    S.transform(800.0, 432.0, zoom, zoom);
    slant(-206.0, -89.0, 412.0, 119.0, 20.0);
    S.fill(c, 1.0);
    slant(-175.0, 30.0, 342.0, 48.0, 8.0);
    S.fill(INK, 1.0);
    text(say(italian, "GOAL!", "GOL!"), 0.0, 6.0, 99.0, DISPLAY, WHITE, CENTER);
    const team = teamLabel(this.lastTeam, italian);
    const own = say(italian, "OWN GOAL", "AUTOGOL");
    const caption = this.lastOwn
      ? `${team}  ·  ${own}`
      : scorer.length > 0
        ? `${team}  ·  ${scorer}`
        : team;
    const size = Math.min(21.0, 6500.0 / Math.max(1.0, S.width(caption, 21.0, BOLD)));
    text(caption, -4.0, 62.0, size, BOLD, WHITE, CENTER);
    S.restore();
  }

  /** La partita dietro al menu, con la camera dello schermo titolo. */
  title(
    ball: { x: number; y: number },
    players: ScenePlayer[],
    options: SceneOptions,
  ): void {
    const z = 3.2;
    const target = point(1140.0, 360.0);
    const x = clamp(target.x - this.camera.x * z, 1600.0 * (1.0 - z), 0.0);
    const y = clamp(target.y - this.camera.y * z, 900.0 * (1.0 - z), 0.0);
    S.save();
    S.transform(x, y, z, z);
    this.paint(ball, players, options);
    S.restore();
    this.titleTint();
  }

  private titleTint(): void {
    box(0.0, 0.0, 1600.0, 900.0, 0.0);
    S.gradient(0.0, 0.0, 1070.0, 0.0, 0.0, VIGNETTE, 0.83, VIGNETTE, 0.0);
    box(0.0, 0.0, 1600.0, 900.0, 0.0);
    S.gradient(0.0, 332.0, 0.0, 855.0, 0.0, VIGNETTE, 0.0, VIGNETTE, 0.96);
  }

  private remoteBall(x: number, y: number): void {
    const dx = x - this.ball.x;
    const dy = y - this.ball.y;
    // Un salto più lungo di 50 unità è un teletrasporto: la rotazione riparte.
    if (dx * dx + dy * dy > 2500.0) this.rotation = identitySpin();
    else this.rotation = roll(this.rotation, dx, dy);
    this.from = this.rotation;
    this.ball = point(x, y);
    this.previousBall = point(x, y);
    this.count = 0;
  }

  private remotePlayer(player: ScenePlayer): void {
    const i = this.count;
    if (i === 10) return;
    let shirt = 0;
    for (let k = 0; k < this.count; k++) {
      if (this.entries[k].team === player.team) shirt += 1;
    }
    const id = shirt * 2 + (player.team === "red" ? 1 : 2);
    this.entries[i] = {
      id,
      team: player.team,
      cpu: !player.own,
      armed: player.armed,
      away: player.away,
      body: point(player.x, player.y),
    };
    this.count += 1;
  }

  private interpolated(prev: Point, now: Point, t: number): Point {
    return point(lerp(prev.x, now.x, t), lerp(prev.y, now.y, t));
  }

  private drawScene(t: number, options: SceneOptions): void {
    S.stamp(1);
    const at = this.interpolated(this.previousBall, this.ball, t);
    const positions: Point[] = Array.from({ length: 10 }, () => point(0, 0));
    const order: number[] = Array.from({ length: 10 }, () => 0);
    for (let i = 0; i < this.count; i++) {
      const body = this.entries[i].body;
      const pos = this.interpolated(body, body, t);
      positions[i] = pos;
      let j = i;
      while (j > 0 && positions[order[j - 1]].y > pos.y) {
        order[j] = order[j - 1];
        j -= 1;
      }
      order[j] = i;
      shadow(pos.x, pos.y, PLAYER_R);
    }
    shadow(at.x, at.y, BALL_R);
    for (const effect of this.ripples) {
      if (effect.life > 0) {
        const k = (effect.life - t) / 19.0;
        ring(effect.center, 13.0 + (1.0 - k) * 46.0, 1.0 + 2.0 * k, effect.color, k * 0.93);
      }
    }
    const spin = roll(this.from, at.x - this.previousBall.x, at.y - this.previousBall.y);
    let drawn = false;
    for (let j = 0; j < this.count; j++) {
      const i = order[j];
      const pos = positions[i];
      if (!drawn && pos.y > at.y) {
        drawBall(at.x, at.y, spin);
        drawn = true;
      }
      drawPlayer(this.entries[i], pos);
    }
    if (!drawn) drawBall(at.x, at.y, spin);
    S.stamp(2);
    const ballPoint = project(at.x, at.y, BALL_R);
    for (let i = 0; i < this.count; i++) {
      const player = this.entries[i];
      if (!player.cpu) {
        marker(positions[i], ballPoint, options.local, player.team === "blue", options.italian);
      }
    }
  }
}
