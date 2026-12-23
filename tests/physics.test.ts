import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPlayer,
  BALL,
  createState,
  FIELD,
  PLAYER,
  step,
  type GameEvent,
  type GameState,
  type PlayerState,
} from "../shared/game.ts";

const REACH = PLAYER.r + BALL.r + PLAYER.kickReach;
const HW = FIELD.w / 2;
const GW = FIELD.goalW / 2;

/** Stato di riscaldamento (niente kickoff) con giocatori fermi in posizioni date. */
function scene(positions: { x: number; y: number }[] = []) {
  const state = createState();
  const players = positions.map((pos, i) => {
    const p = addPlayer(state, `p${i}`, `P${i}`);
    p.x = pos.x;
    p.y = pos.y;
    p.vx = p.vy = 0;
    return p;
  });
  state.ball = { x: 0, y: 0, vx: 0, vy: 0 };
  return { state, players };
}

function run(state: GameState, ticks = 1) {
  const events: GameEvent[] = [];
  for (let i = 0; i < ticks; i++) step(state, events);
  return events;
}

const kicks = (events: GameEvent[]) => events.filter((e) => e.type === "kick");

/** Un giocatore fermo con il calcio premuto alla distanza d dalla palla (sull'asse x). */
function kickAt(d: number) {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  state.ball.x = d;
  players[0].input = { mx: 0, my: 0, kick: true };
  return { state, p: players[0], events: run(state) };
}

test("kick reach: exactly at the boundary kicks, just beyond does not", () => {
  const at = kickAt(REACH);
  assert.equal(kicks(at.events).length, 1);
  assert.ok(Math.abs(at.state.ball.vx - PLAYER.kickStrength * BALL.damping) < 1e-12);
  assert.equal(at.state.lastTouch, "p0");

  const beyond = kickAt(REACH + 1e-9);
  assert.equal(kicks(beyond.events).length, 0);
  assert.equal(beyond.state.ball.vx, 0);
  assert.equal(beyond.p.kickArmed, true, "stays armed while held");

  assert.equal(kicks(kickAt(REACH + 0.5).events).length, 0);
  assert.equal(kicks(kickAt(REACH + 2).events).length, 0);
  assert.equal(kicks(kickAt(500).events).length, 0);
});

test("kick direction follows the player-to-ball vector", () => {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  state.ball.x = 18;
  state.ball.y = 24; // d = 30
  players[0].input = { mx: 0, my: 0, kick: true };
  run(state);
  const s = PLAYER.kickStrength * BALL.damping;
  assert.ok(Math.abs(state.ball.vx - 0.6 * s) < 1e-12);
  assert.ok(Math.abs(state.ball.vy - 0.8 * s) < 1e-12);
});

test("ball exactly on the player centre is not kicked (d = 0)", () => {
  const { events } = kickAt(0);
  assert.equal(kicks(events).length, 0);
});

test("kick hold: pressing early arms it, one kick per press, rearm needs release", () => {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  const p = players[0];
  state.ball.x = 200;
  p.input = { mx: 0, my: 0, kick: true };
  run(state, 5);
  assert.equal(p.kickArmed, true);

  // La palla arriva a portata mentre il tasto è ancora premuto.
  state.ball = { x: REACH - 1, y: 0, vx: 0, vy: 0 };
  assert.equal(kicks(run(state)).length, 1);
  assert.equal(p.kickArmed, false);

  // Tenendo premuto non si calcia ancora.
  state.ball = { x: REACH - 1, y: 0, vx: 0, vy: 0 };
  assert.equal(kicks(run(state, 3)).length, 0);

  // Rilascio e nuova pressione: si ricarica.
  p.input = { mx: 0, my: 0, kick: false };
  run(state);
  assert.equal(p.kickArmed, false);
  state.ball = { x: p.x + REACH - 1, y: p.y, vx: 0, vy: 0 };
  p.input = { mx: 0, my: 0, kick: true };
  assert.equal(kicks(run(state)).length, 1);
});

test("movimento originale: accelerazione, inerzia e rilascio del calcio", () => {
  const { state, players: [p] } = scene([{ x: 0, y: 120 }]);
  let x = 0, vx = 0;
  for (const [mx, kick, ticks] of [[100, false, 60], [-100, false, 30], [-100, true, 15], [0, false, 60]] as const) {
    p.input = { mx, my: 0, kick };
    for (let i = 0; i < ticks; i++) {
      vx += mx / 100 * (kick ? 0.085 : 0.13);
      x += vx;
      vx *= 0.96;
      run(state);
      assert.equal(p.x, x);
      assert.equal(p.vx, vx);
    }
  }
});

test("kicking slows acceleration", () => {
  const { state, players } = scene([
    { x: -300, y: 0 },
    { x: 300, y: 0 },
  ]);
  state.ball.x = 0;
  state.ball.y = 300;
  players[0].input = { mx: 100, my: 0, kick: false };
  players[1].input = { mx: 100, my: 0, kick: true };
  run(state);
  assert.ok(Math.abs(players[0].vx - PLAYER.accel * PLAYER.damping) < 1e-12);
  assert.ok(Math.abs(players[1].vx - PLAYER.kickingAccel * PLAYER.damping) < 1e-12);
});

test("input normalization: diagonals are capped to unit length, small inputs are not scaled", () => {
  const accelAfter = (mx: number, my: number) => {
    const { state, players } = scene([{ x: 0, y: -200 }]);
    players[0].input = { mx, my, kick: false };
    run(state);
    return Math.hypot(players[0].vx, players[0].vy) / (PLAYER.accel * PLAYER.damping);
  };
  assert.ok(Math.abs(accelAfter(100, 100) - 1) < 1e-12);
  assert.ok(Math.abs(accelAfter(-100, 100) - 1) < 1e-12);
  assert.ok(Math.abs(accelAfter(60, 80) - 1) < 1e-12);
  assert.ok(Math.abs(accelAfter(0, 100) - 1) < 1e-12);
  assert.ok(Math.abs(accelAfter(30, 40) - 0.5) < 1e-12);
  assert.ok(Math.abs(accelAfter(71, 71) - 1) < 1e-12);
  assert.ok(Math.abs(accelAfter(70, 70) - Math.hypot(0.7, 0.7)) < 1e-12);
  assert.equal(accelAfter(0, 0), 0);
});

test("player-ball contact: overlap is resolved and counts as a touch", () => {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  state.ball.x = PLAYER.r + BALL.r - 4;
  run(state);
  const d = Math.hypot(state.ball.x - players[0].x, state.ball.y - players[0].y);
  assert.ok(Math.abs(d - (PLAYER.r + BALL.r)) < 1e-9);
  assert.equal(state.lastTouch, "p0");
  // Spinta divisa per massa inversa: la palla (1) si sposta il doppio del giocatore (0.5).
  assert.ok(Math.abs(state.ball.x - (PLAYER.r + BALL.r - 4) - 2 * -players[0].x) < 1e-9);
});

test("player-ball contact boundary: exactly touching is not a collision", () => {
  const { state } = scene([{ x: 0, y: 0 }]);
  state.ball.x = PLAYER.r + BALL.r;
  run(state);
  assert.equal(state.ball.x, PLAYER.r + BALL.r);
  assert.equal(state.lastTouch, null);
});

test("moving player transfers momentum to the ball (bounce)", () => {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  state.ball.x = PLAYER.r + BALL.r + 1;
  players[0].vx = 3;
  run(state);
  assert.ok(state.ball.vx > 0);
  assert.ok(players[0].vx < 3 * PLAYER.damping);
  assert.equal(state.lastTouch, "p0");
});

test("player-player collisions separate overlapping discs symmetrically", () => {
  const { state, players } = scene([
    { x: -10, y: 300 },
    { x: 10, y: 300 },
  ]);
  players[0].vx = 2;
  players[1].vx = -2;
  run(state);
  const [a, b] = players;
  assert.ok(Math.abs(b.x - a.x - 2 * PLAYER.r) < 1e-9);
  assert.ok(Math.abs(a.x + b.x) < 1e-9);
  assert.ok(a.vx <= 0 && b.vx >= 0, "approach velocity reversed");
  assert.ok(Math.abs(a.vx + b.vx) < 1e-12);
});

test("players at exactly the same spot are left alone (d = 0)", () => {
  const { state, players } = scene([
    { x: 0, y: 300 },
    { x: 0, y: 300 },
  ]);
  run(state);
  assert.equal(players[0].x, players[1].x);
  assert.equal(players[0].y, players[1].y);
});

test("ball bounces off a post and emits a post event when fast", () => {
  const { state } = scene();
  // Palla sulla linea del palo, diretta contro di esso.
  state.ball = { x: HW - 30, y: GW, vx: 4, vy: 0 };
  const events = run(state, 10);
  const posts = events.filter((e) => e.type === "post");
  assert.equal(posts.length, 1);
  assert.deepEqual({ x: posts[0].x, y: posts[0].y }, { x: HW, y: GW });
  assert.ok(state.ball.vx < 0, "ball bounced back");
});

test("slow contact with a post is resolved without a post event", () => {
  const { state } = scene();
  state.ball = { x: HW - (FIELD.postR + BALL.r) + 2, y: -GW, vx: 0.5, vy: 0 };
  const events = run(state);
  assert.equal(events.filter((e) => e.type === "post").length, 0);
  const d = Math.hypot(state.ball.x - HW, state.ball.y + GW);
  assert.ok(d >= FIELD.postR + BALL.r - 1e-9);
});

test("posts are immovable and push players out", () => {
  const { state, players } = scene([{ x: -HW + 10, y: GW }]);
  run(state);
  const p = players[0];
  const d = Math.hypot(p.x + HW, p.y - GW);
  assert.ok(Math.abs(d - (FIELD.postR + PLAYER.r)) < 1e-9);
  // Una seconda passata non deve spostare il palo: il giocatore resta a contatto.
  run(state, 3);
  assert.ok(Math.hypot(p.x + HW, p.y - GW) >= FIELD.postR + PLAYER.r - 1e-9);
});

test("ball bounces off side walls and the goal line outside the mouth", () => {
  const { state } = scene();
  state.ball = { x: 0, y: FIELD.h / 2 - BALL.r - 1, vx: 0, vy: 4 };
  run(state);
  assert.equal(state.ball.y, FIELD.h / 2 - BALL.r);
  assert.ok(state.ball.vy < 0);

  state.ball = { x: HW - BALL.r - 1, y: GW + 60, vx: 4, vy: 0 };
  run(state);
  assert.equal(state.ball.x, HW - BALL.r);
  assert.ok(state.ball.vx < 0);
});

test("ball in the goal is held by the net", () => {
  const { state } = scene();
  state.ball = { x: HW + 30, y: 0, vx: 10, vy: 6 };
  run(state, 30);
  assert.ok(state.ball.x <= HW + FIELD.goalDepth - BALL.r);
  assert.ok(Math.abs(state.ball.y) <= GW - BALL.r);
});

test("players are kept inside the outer margin", () => {
  const { state, players } = scene([{ x: 0, y: 0 }]);
  state.ball.y = 300;
  const p = players[0];
  p.x = 10_000;
  p.y = -10_000;
  p.vx = 5;
  p.vy = -5;
  run(state);
  assert.equal(p.x, HW + FIELD.margin - PLAYER.r);
  assert.equal(p.y, -(FIELD.h / 2 + FIELD.margin - PLAYER.r));
  assert.equal(p.vx, 0);
  assert.equal(p.vy, 0);
});

test("addPlayer balances teams", () => {
  const state = createState();
  const teams = Array.from({ length: 10 }, (_, i) => addPlayer(state, `p${i}`, `P${i}`).team);
  assert.equal(teams.filter((t) => t === "red").length, 5);
  assert.equal(teams.filter((t) => t === "blue").length, 5);
  assert.deepEqual(teams.slice(0, 4), ["red", "blue", "red", "blue"]);
  assert.equal(addPlayer(state, "x", "X", "blue").team, "blue");
  assert.equal(addPlayer(state, "y", "Y").team, "red");
});

test("10-player simulation is deterministic and stays finite and in bounds", () => {
  const simulate = () => {
    const state = createState();
    const players: PlayerState[] = [];
    for (let i = 0; i < 10; i++) players.push(addPlayer(state, `p${i}`, `P${i}`));
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const events: GameEvent[] = [];
    for (let t = 0; t < 3000; t++) {
      for (const p of players) {
        if (rnd() < 0.1) {
          const dx = state.ball.x - p.x;
          const dy = state.ball.y - p.y;
          const d = Math.hypot(dx, dy) || 1;
          p.input = { mx: Math.round((dx / d) * 100), my: Math.round((dy / d) * 100), kick: rnd() < 0.5 };
        }
      }
      step(state, events);
      for (const d of [state.ball, ...players]) {
        assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.vx) && Number.isFinite(d.vy));
      }
      for (const p of players) {
        assert.ok(Math.abs(p.x) <= HW + FIELD.margin - PLAYER.r);
        assert.ok(Math.abs(p.y) <= FIELD.h / 2 + FIELD.margin - PLAYER.r);
      }
      assert.ok(Math.abs(state.ball.x) <= HW + FIELD.goalDepth);
    }
    return JSON.stringify([state.ball, players.map((p) => [p.x, p.y, p.vx, p.vy]), events]);
  };
  assert.equal(simulate(), simulate());
});
