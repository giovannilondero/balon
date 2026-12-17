import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPlayer,
  backToWarmup,
  createState,
  FIELD,
  startMatch,
  step,
  TICK_RATE,
  type GameEvent,
  type GameState,
  type Team,
} from "../shared/game.ts";

const GOAL_PAUSE_TICKS = TICK_RATE * 2.5;
const KICKOFF_TIMEOUT_TICKS = TICK_RATE * 5;

/** Una partita 1 contro 1 appena iniziata, con il calcio d'inizio ai rossi. */
function newMatch(minutes = 2): GameState {
  const state = createState();
  addPlayer(state, "r1", "Rossa", "red");
  addPlayer(state, "b1", "Blu", "blue");
  startMatch(state, minutes);
  state.kickoffTeam = "red";
  return state;
}

function run(state: GameState, ticks: number): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < ticks; i++) step(state, events);
  return events;
}

const types = (events: GameEvent[]) => events.map((e) => e.type);

/** Palla lanciata dentro la porta difesa dagli avversari di `team`, toccata per ultima da `by`. */
function shoot(state: GameState, team: Team, by: string | null) {
  const side = team === "red" ? 1 : -1;
  state.phase = "play";
  state.ball = { x: side * (FIELD.w / 2 + 5), y: 0, vx: side * 10, vy: 0 };
  state.lastTouch = by;
}

/** Segna un gol e attende la fine della pausa. */
function score(state: GameState, team: Team, by: string | null): GameEvent[] {
  shoot(state, team, by);
  return run(state, 1 + GOAL_PAUSE_TICKS);
}

test("startMatch resets score, clock, stats and summary and waits for kickoff", () => {
  const state = newMatch(3);
  assert.equal(state.match, "running");
  assert.equal(state.phase, "kickoff");
  assert.deepEqual(state.score, { red: 0, blue: 0 });
  assert.equal(state.timeLeft, 3 * 60 * TICK_RATE);
  assert.equal(state.golden, false);
  assert.equal(state.summary, null);
  assert.equal(state.stats.playTicks, 0);
  assert.deepEqual(Object.keys(state.stats.players).sort(), ["b1", "r1"]);
  assert.deepEqual(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
});

test("kickoff is skipped when a team is empty", () => {
  const state = createState();
  addPlayer(state, "r1", "Rossa", "red");
  startMatch(state, 2);
  assert.equal(state.phase, "play");
});

test("kickoff keeps players in their half and the defending team outside the centre circle", () => {
  const state = newMatch();
  const red = state.players.find((p) => p.id === "r1")!;
  const blue = state.players.find((p) => p.id === "b1")!;
  red.x = 60; // kicking team, in the opponents' half
  red.y = 200;
  blue.x = 5; // defending team, inside the centre circle
  blue.y = 0;
  run(state, 1);
  assert.equal(state.phase, "kickoff");
  assert.ok(red.x <= 0, `kicking player crossed halfway: ${red.x}`);
  assert.ok(Math.hypot(blue.x, blue.y) >= FIELD.centerR + 20 - 1e-9, "defender inside the circle");
  assert.ok(blue.x > 0, "defender left their half");
});

test("kickoff does not run the clock and ends when the ball is touched", () => {
  const state = newMatch();
  const red = state.players.find((p) => p.id === "r1")!;
  const before = state.timeLeft;
  run(state, 30);
  assert.equal(state.phase, "kickoff");
  assert.equal(state.timeLeft, before);
  assert.equal(state.stats.playTicks, 0);

  red.x = -32;
  red.y = 0;
  red.input = { mx: 0, my: 0, kick: true };
  const events = run(state, 1);
  assert.deepEqual(types(events), ["kick"]);
  assert.equal(state.phase, "play");
  assert.equal(state.stats.players.r1.kicks, 1);
  assert.equal(state.lastTouch, "r1");
});

test("kickoff times out into play if nobody kicks", () => {
  const state = newMatch();
  const before = state.timeLeft;
  run(state, KICKOFF_TIMEOUT_TICKS - 1);
  assert.equal(state.phase, "kickoff");
  run(state, 1);
  assert.equal(state.phase, "play");
  assert.equal(state.timeLeft, before);
  run(state, 10);
  assert.equal(state.timeLeft, before - 10);
  assert.equal(state.stats.playTicks, 10);
});

test("warmup goals are celebrated but not counted, and play resumes without kickoff", () => {
  const state = createState();
  addPlayer(state, "r1", "Rossa", "red");
  addPlayer(state, "b1", "Blu", "blue");
  assert.equal(state.match, "warmup");
  shoot(state, "red", "r1");
  const events = run(state, 1);
  assert.deepEqual(types(events), ["goal"]);
  assert.equal(state.phase, "goal");
  assert.deepEqual(state.score, { red: 0, blue: 0 });
  assert.equal(state.stats.goals.length, 0);
  run(state, GOAL_PAUSE_TICKS);
  assert.equal(state.phase, "play");
  assert.deepEqual(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
});

test("a goal is counted once, pauses the clock and gives the kickoff to the conceding team", () => {
  const state = newMatch();
  shoot(state, "red", "r1");
  const before = state.timeLeft;
  const first = run(state, 1);
  assert.deepEqual(types(first), ["goal"]);
  assert.deepEqual(state.score, { red: 1, blue: 0 });
  assert.equal(state.kickoffTeam, "blue");
  assert.equal(state.timeLeft, before - 1, "the goal tick is a live tick");

  const pause = run(state, GOAL_PAUSE_TICKS);
  assert.deepEqual(types(pause), [], "no duplicate goal while the ball sits in the net");
  assert.equal(state.timeLeft, before - 1, "clock stopped during the pause");
  assert.equal(state.phase, "kickoff");
  assert.deepEqual(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });
  assert.deepEqual(state.score, { red: 1, blue: 0 });
  assert.equal(state.stats.players.r1.goals, 1);
  assert.deepEqual(
    state.stats.goals.map(({ team, scorerId, own }) => ({ team, scorerId, own })),
    [{ team: "red", scorerId: "r1", own: false }],
  );
});

test("own goals and goals with no last touch are recorded correctly", () => {
  const state = newMatch();
  score(state, "blue", "r1"); // red puts it in their own net
  score(state, "red", null);
  assert.deepEqual(state.score, { red: 1, blue: 1 });
  assert.equal(state.stats.players.r1.ownGoals, 1);
  assert.equal(state.stats.players.r1.goals, 0);
  assert.deepEqual(
    state.stats.goals.map(({ team, scorerId, own }) => ({ team, scorerId, own })),
    [
      { team: "blue", scorerId: "r1", own: true },
      { team: "red", scorerId: null, own: false },
    ],
  );
});

test("regulation time ending with a lead ends the match once with a summary", () => {
  const state = newMatch();
  score(state, "blue", "b1");
  state.phase = "play";
  state.timeLeft = 5;
  const events = run(state, 5);
  assert.deepEqual(types(events), ["end"]);
  assert.equal(state.match, "ended");
  assert.equal(state.timeLeft, 0);
  assert.deepEqual(state.summary?.score, [0, 1]);
  assert.equal(state.summary?.winner, "blue");
  assert.equal(state.summary?.golden, false);
  assert.equal(state.summary?.mvpId, "b1");

  // After the whistle the ball can still roll in, but it is no goal.
  shoot(state, "red", "r1");
  const after = run(state, 200);
  assert.deepEqual(types(after), []);
  assert.deepEqual(state.score, { red: 0, blue: 1 });
});

test("a goal on the final live tick counts and decides the match", () => {
  const state = newMatch();
  shoot(state, "red", "r1");
  state.timeLeft = 1;
  const events = run(state, 1);
  assert.deepEqual(types(events), ["goal", "end"], "no golden goal for a level score that is broken on the last tick");
  assert.equal(state.match, "ended");
  assert.deepEqual(state.summary?.score, [1, 0]);
  assert.equal(state.summary?.winner, "red");
  assert.equal(state.summary?.golden, false);
  assert.equal(state.summary?.goals.length, 1);
});

test("a last-tick goal by the trailing side is not lost to the whistle", () => {
  const state = newMatch();
  score(state, "blue", "b1");
  score(state, "blue", "b1");
  shoot(state, "red", "r1");
  state.timeLeft = 1;
  const events = run(state, 1);
  assert.deepEqual(types(events), ["goal", "end"]);
  assert.deepEqual(state.summary?.score, [1, 2]);
});

test("a last-tick equaliser sends the match to golden goal", () => {
  const state = newMatch();
  score(state, "blue", "b1");
  shoot(state, "red", "r1");
  state.timeLeft = 1;
  const events = run(state, 1);
  assert.deepEqual(types(events), ["goal", "golden"]);
  assert.equal(state.match, "running");
  assert.equal(state.golden, true);
  run(state, GOAL_PAUSE_TICKS);
  assert.equal(state.phase, "kickoff");
  assert.equal(state.kickoffTeam, "blue");
});

test("golden goal: announced once, untimed, and the next goal ends the match", () => {
  const state = newMatch();
  state.phase = "play";
  state.timeLeft = 3;
  const whistle = run(state, 3);
  assert.deepEqual(types(whistle), ["golden"]);
  assert.equal(state.golden, true);
  assert.equal(state.match, "running");

  const extra = run(state, 600);
  assert.deepEqual(types(extra), [], "golden event must not repeat");
  assert.equal(state.timeLeft, 0);
  assert.equal(state.match, "running");

  shoot(state, "blue", "b1");
  const decider = run(state, 1);
  assert.deepEqual(types(decider), ["goal", "end"]);
  assert.equal(state.match, "ended");
  assert.equal(state.golden, false);
  assert.equal(state.summary?.golden, true);
  assert.equal(state.summary?.winner, "blue");
  assert.deepEqual(state.summary?.score, [0, 1]);
});

test("after a golden goal the scene is not reset and nothing more happens", () => {
  const state = newMatch();
  state.phase = "play";
  state.timeLeft = 1;
  run(state, 1);
  shoot(state, "red", "r1");
  run(state, 1);
  assert.equal(state.match, "ended");
  const blue = state.players.find((p) => p.id === "b1")!;
  blue.x = 400;
  blue.y = 250;
  const after = run(state, GOAL_PAUSE_TICKS * 2);
  assert.deepEqual(types(after), []);
  assert.equal(state.match, "ended");
  assert.equal(state.phase, "play");
  // The ball rebounds off the net and rolls on, but nobody is put back in place.
  assert.ok(state.ball.x > FIELD.w / 4, `ball was reset to the centre: ${state.ball.x}`);
  assert.deepEqual([blue.x, blue.y], [400, 250]);
  assert.deepEqual(state.score, { red: 1, blue: 0 });
});

test("statistics: play time, possession and touches only count while running and in play", () => {
  const state = newMatch();
  const red = state.players.find((p) => p.id === "r1")!;
  const blue = state.players.find((p) => p.id === "b1")!;
  blue.y = 250; // out of the ball's path
  run(state, 20); // kickoff: not counted
  assert.equal(state.stats.playTicks, 0);
  red.x = -32;
  red.y = 0;
  red.input = { mx: 0, my: 0, kick: true };
  run(state, 1);
  red.input = { mx: 0, my: 0, kick: false };
  run(state, 59);
  assert.equal(state.stats.playTicks, 59, "the tick that ends the kickoff is not play time");
  assert.equal(state.stats.possession.red, 59);
  assert.equal(state.stats.possession.blue, 0);
  assert.equal(state.stats.players.r1.kicks, 1);

  state.phase = "play";
  state.timeLeft = 1;
  run(state, 1);
  score(state, "red", "r1");
  assert.equal(state.summary?.possessionRed, 100);
  assert.equal(state.summary?.duration, 1);
  assert.equal(state.summary?.mvpId, "r1");
  const r1 = state.summary!.players.find((p) => p.id === "r1")!;
  assert.equal(r1.goals, 1);
  assert.equal(r1.kicks, 1);
});

test("rematch starts fresh and leaves the previous summary untouched", () => {
  const state = newMatch();
  score(state, "red", "r1");
  state.phase = "play";
  state.timeLeft = 1;
  run(state, 1);
  const previous = state.summary!;
  assert.deepEqual(previous.score, [1, 0]);

  startMatch(state, 2);
  state.kickoffTeam = "red";
  assert.equal(state.match, "running");
  assert.equal(state.summary, null);
  assert.deepEqual(state.score, { red: 0, blue: 0 });
  assert.equal(state.golden, false);
  assert.equal(state.stats.goals.length, 0);
  assert.equal(state.stats.players.r1.goals, 0);

  score(state, "blue", "b1");
  assert.equal(previous.goals.length, 1, "old summary must not see the new match's goals");
  assert.equal(previous.players.find((p) => p.id === "r1")!.goals, 1);
  assert.equal(previous.players.find((p) => p.id === "b1")!.goals, 0);
});

test("back to warmup clears match state but keeps the last result", () => {
  const state = newMatch();
  score(state, "red", "r1");
  state.phase = "play";
  state.timeLeft = 1;
  run(state, 1);
  const summary = state.summary;
  assert.ok(summary);

  backToWarmup(state);
  assert.equal(state.match, "warmup");
  assert.equal(state.phase, "play");
  assert.equal(state.timeLeft, 0);
  assert.equal(state.golden, false);
  assert.deepEqual(state.score, { red: 0, blue: 0 });
  assert.equal(state.stats.goals.length, 0);
  assert.equal(state.stats.playTicks, 0);
  assert.equal(state.summary, summary);
  assert.deepEqual(state.ball, { x: 0, y: 0, vx: 0, vy: 0 });

  // Warmup never runs the clock nor collects stats.
  const red = state.players.find((p) => p.id === "r1")!;
  red.x = -32;
  red.y = 0;
  red.input = { mx: 0, my: 0, kick: true };
  run(state, 30);
  assert.equal(state.timeLeft, 0);
  assert.equal(state.stats.playTicks, 0);
  assert.deepEqual(state.stats.players, {});
});
