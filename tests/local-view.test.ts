import assert from "node:assert/strict";
import { test } from "node:test";
import type { MatchReport } from "../shared/protocol.ts";
import type { LocalSetup } from "../client/local-match.ts";
import { reportView } from "../client/local-view.ts";

function setup(mode: LocalSetup["mode"], size = 2): LocalSetup {
  return { mode, size, level: "medium", minutes: 2 };
}

function player(
  id: string,
  team: "red" | "blue",
  bot: boolean,
  extra: Partial<MatchReport["players"][number]> = {},
): MatchReport["players"][number] {
  return {
    id,
    name: id,
    team,
    goals: 0,
    ownGoals: 0,
    kicks: 0,
    touches: 0,
    bot,
    ...extra,
  };
}

function report(extra: Partial<MatchReport> = {}): MatchReport {
  return {
    winner: "red",
    score: [3, 1],
    golden: false,
    duration: 125,
    goals: [],
    players: [],
    possessionRed: 58,
    mvpId: null,
    ...extra,
  };
}

test("reportView copia punteggio, durata, possesso e selezione", () => {
  const view = reportView(report(), setup("solo"), false, "menu");
  assert.equal(view.italian, false);
  assert.equal(view.red, 3);
  assert.equal(view.blue, 1);
  assert.equal(view.seconds, 125);
  assert.equal(view.goldenGoal, false);
  assert.equal(view.share, 58);
  assert.equal(view.selected, "menu");
});

test("reportView numera le CPU per squadra e usa P1/P2 in due", () => {
  const players = [
    player("p1", "red", false),
    player("p2", "blue", false),
    player("cpu-local-2", "red", true),
    player("cpu-local-3", "blue", true),
    player("cpu-local-4", "red", true),
  ];
  const duo = reportView(report({ players }), setup("duo"), false, "rematch");
  assert.deepEqual(
    duo.rows.map((row) => row.label),
    ["P1", "P2", "CPU 2", "CPU 2", "CPU 3"],
  );
  assert.deepEqual(duo.rows.map((row) => row.team), ["red", "blue", "red", "blue", "red"]);

  const soloPlayers = [
    player("p1", "red", false),
    player("cpu-blue-1", "blue", true),
    player("cpu-red-1", "red", true),
    player("cpu-blue-2", "blue", true),
    player("cpu-red-2", "red", true),
  ];
  const it = reportView(report({ players: soloPlayers }), setup("solo"), true, "resume");
  assert.deepEqual(it.rows.map((row) => row.label), ["Tu", "CPU 1", "CPU 2", "CPU 2", "CPU 3"]);

  const en = reportView(report({ players: soloPlayers }), setup("practice"), false, "resume");
  assert.equal(en.rows[0].label, "You");
});

test("reportView riporta MVP, autogol e statistiche", () => {
  const players = [
    player("p1", "red", false, { goals: 2, kicks: 7, touches: 11 }),
    player("cpu-local-1", "blue", true, { ownGoals: 1, kicks: 3, touches: 4 }),
  ];
  const view = reportView(report({ players, mvpId: "p1" }), setup("solo"), false, "rematch");
  assert.deepEqual(view.rows[0], {
    team: "red",
    label: "You",
    mvp: true,
    goals: 2,
    own: 0,
    kicks: 7,
    touches: 11,
  });
  assert.equal(view.rows[1].mvp, false);
  assert.equal(view.rows[1].own, 1);
});

test("reportView risolve l'ultimo gol dal marcatore, anche se autogol", () => {
  const players = [player("p1", "red", false), player("cpu-local-1", "blue", true)];
  const goals = [
    { time: 12, team: "red" as const, scorerId: "p1", scorerName: "P1", own: false },
    { time: 90, team: "red" as const, scorerId: "cpu-local-1", scorerName: "CPU B1", own: true },
  ];
  const view = reportView(report({ players, goals }), setup("solo"), false, "rematch");
  assert.deepEqual(view.last, { own: true, second: 90, team: "blue", who: "CPU 1" });
});

test("reportView senza marcatore o senza gol ripiega sulla squadra", () => {
  const players = [player("p1", "red", false)];
  const noScorer = reportView(
    report({
      players,
      goals: [{ time: 30, team: "blue", scorerId: null, scorerName: null, own: false }],
    }),
    setup("solo"),
    false,
    "rematch",
  );
  assert.deepEqual(noScorer.last, { own: false, second: 30, team: "blue", who: null });

  const empty = reportView(report({ winner: "blue" }), setup("watch"), false, "rematch");
  assert.deepEqual(empty.last, { own: false, second: 0, team: "blue", who: null });

  const draw = reportView(report({ winner: null }), setup("watch"), false, "rematch");
  assert.deepEqual(draw.last, { own: false, second: 0, team: "red", who: null });
});
