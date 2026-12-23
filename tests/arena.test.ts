import { test } from "node:test";
import assert from "node:assert/strict";
import { BALL_R, WHITE, project } from "../client/paint/draw.ts";
import { identitySpin, roll, rotate, vertex, type Axis } from "../client/paint/football.ts";
import { markerBelow } from "../client/paint/players.ts";
import { Arena, type ScenePlayer } from "../client/paint/arena.ts";
import { labels, record } from "./recorder.ts";

const dot = (a: Axis, b: Axis) => a.x * b.x + a.y * b.y + a.z * b.z;

const player = (over: Partial<ScenePlayer>): ScenePlayer => ({
  x: 0,
  y: 0,
  team: "red",
  own: false,
  armed: false,
  away: false,
  name: "",
  ...over,
});

test("rolling around perpendicular axes retains an orthonormal ball", () => {
  let spin = identitySpin();
  for (let i = 0; i < 3600; i++) {
    spin = roll(spin, 5.5, Math.sin(i * 0.032));
  }
  const axis = rotate(spin, vertex(0));
  assert.ok(Math.abs(dot(axis, axis) - 1.0) < 0.0000000001);
  assert.ok(Math.abs(dot(axis, rotate(spin, vertex(11))) + 1.0) < 0.0000000001);
});

test("the human label changes sides before it can hide an approaching ball", () => {
  const human = project(0, 0, 12.0);
  assert.ok(markerBelow(human, project(0, -38, BALL_R), 46.0));
  assert.ok(!markerBelow(human, project(0, 38, BALL_R), 46.0));
  assert.ok(!markerBelow(human, project(125, -38, BALL_R), 46.0));
});

test("i numeri di maglia ripartono da 1 per squadra", () => {
  const arena = new Arena();
  const players = [
    player({ team: "red" }),
    player({ team: "blue" }),
    player({ team: "red" }),
    player({ team: "blue" }),
  ];
  const ops = record(() => arena.paint({ x: 400, y: 0 }, players, { italian: false, local: false }));
  assert.deepEqual(
    labels(ops).filter((s) => /^\d+$/.test(s)),
    ["1", "1", "2", "2"],
  );
});

test("le targhette di controllo distinguono YOU, TU e P1/P2", () => {
  const bench = () => [
    player({ team: "red", own: true, x: 0, y: 0 }),
    player({ team: "blue", own: true, x: 100, y: 0 }),
  ];
  const solo = new Arena();
  assert.deepEqual(
    labels(record(() => solo.paint({ x: 0, y: 100 }, bench(), { italian: false, local: false }))).filter(
      (s) => s === "YOU" || s === "TU",
    ),
    ["YOU", "YOU"],
  );
  const it = new Arena();
  assert.deepEqual(
    labels(record(() => it.paint({ x: 0, y: 100 }, bench(), { italian: true, local: false }))).filter(
      (s) => s === "YOU" || s === "TU",
    ),
    ["TU", "TU"],
  );
  const local = new Arena();
  assert.deepEqual(
    labels(record(() => local.paint({ x: 0, y: 100 }, bench(), { italian: false, local: true }))).filter(
      (s) => s === "P1" || s === "P2",
    ),
    ["P1", "P2"],
  );
});

test("il nome compare solo per i giocatori non propri che ce l'hanno", () => {
  const arena = new Arena();
  const players = [
    player({ own: true, name: "Io" }),
    player({ name: "Ada" }),
    player({ name: "" }),
  ];
  const names = labels(record(() => arena.paint({ x: 0, y: 300 }, players, { italian: false, local: false })));
  assert.ok(names.includes("Ada"));
  assert.ok(!names.includes("Io"));
});

test("un'increspatura sparisce dopo 19 passi di fade", () => {
  const arena = new Arena();
  arena.flash(100, 50, false);
  arena.fade(18);
  const alive = record(() => arena.paint({ x: 0, y: 300 }, [], { italian: false, local: false }));
  assert.equal(alive.filter((op) => op[0] === "stroke" && op[1] === WHITE).length, 1);
  arena.fade(1);
  const gone = record(() => arena.paint({ x: 0, y: 300 }, [], { italian: false, local: false }));
  assert.equal(gone.filter((op) => op[0] === "stroke" && op[1] === WHITE).length, 0);
});

test("la festa del gol scende fino a zero", () => {
  const arena = new Arena();
  arena.goal("blue", false);
  assert.equal(arena.celebration, 150);
  arena.fade(10);
  assert.equal(arena.celebration, 140);
  arena.fade(200);
  assert.equal(arena.celebration, 0);
  arena.reset();
  assert.equal(arena.celebration, 0);
});

test("il cartellone del gol usa squadra, nome o solo squadra", () => {
  const shown = (italian: boolean, team: "red" | "blue", own: boolean, scorer: string) => {
    const arena = new Arena();
    arena.goal(team, own);
    return labels(record(() => arena.banner(italian, scorer)));
  };
  assert.deepEqual(shown(false, "blue", false, "Ada"), ["GOAL!", "BLUE  ·  Ada"]);
  assert.deepEqual(shown(false, "blue", false, "#3"), ["GOAL!", "BLUE  ·  #3"]);
  assert.deepEqual(shown(false, "red", true, "Bo"), ["GOAL!", "RED  ·  OWN GOAL"]);
  assert.deepEqual(shown(true, "red", true, "Bo"), ["GOL!", "ROSSI  ·  AUTOGOL"]);
  assert.deepEqual(shown(false, "blue", false, ""), ["GOAL!", "BLUE"]);
  assert.deepEqual(shown(true, "red", false, ""), ["GOL!", "ROSSI"]);
});
