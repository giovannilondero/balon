import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalMatch, P1, P2, type LocalMode, type LocalSetup } from "../client/local-match.ts";

// Il tick è a 60 Hz per contratto della simulazione condivisa.
const TICK_RATE = 60;
const SIZES = [1, 3] as const;

function setup(mode: LocalMode, size: number, extra: Partial<LocalSetup> = {}): LocalSetup {
  return { mode, size, level: "medium", minutes: 1, ...extra };
}

test("line-ups follow seat parity for every mode and size", () => {
  for (const size of SIZES) {
    const seats = size * 2;
    for (const mode of ["solo", "duo", "watch", "practice"] as const) {
      const match = new LocalMatch(setup(mode, size), 1);
      const players = match.render().players;
      const total = mode === "practice" ? 1 : seats;
      const expected: { id: string; name: string; team: "red" | "blue"; bot: boolean }[] = [];
      const cpuCount = { red: 0, blue: 0 };

      for (let i = 0; i < total; i++) {
        const team = i % 2 === 0 ? "red" : "blue";
        const human =
          mode === "solo" || mode === "practice" ? (i === 0 ? P1 : null)
          : mode === "duo" ? (i === 0 ? P1 : i === 1 ? P2 : null)
          : null;
        if (human) {
          expected.push({ id: human, name: human === P1 ? "P1" : "P2", team, bot: false });
        } else {
          const n = ++cpuCount[team];
          expected.push({
            id: `cpu-local-${i}`,
            name: `CPU ${team === "red" ? "R" : "B"}${n}`,
            team,
            bot: true,
          });
        }
      }

      const label = `${mode} size ${size}`;
      assert.equal(match.meId, mode === "watch" ? null : P1, `${label} meId`);
      assert.deepEqual(players.map((p) => p.id), expected.map((p) => p.id), `${label} ids`);
      assert.deepEqual(players.map((p) => p.name), expected.map((p) => p.name), `${label} names`);
      assert.deepEqual(players.map((p) => p.team), expected.map((p) => p.team), `${label} teams`);
      assert.deepEqual(players.map((p) => p.bot), expected.map((p) => p.bot), `${label} bots`);
      assert.deepEqual(
        players.filter((p) => p.bot).map((p) => p.id),
        expected.filter((p) => p.bot).map((p) => p.id),
        `${label} bot ids`,
      );
      for (const [index, p] of players.entries()) {
        assert.equal(p.team, index % 2 === 0 ? "red" : "blue", `${label} seat ${index}`);
      }
    }
  }
});

test("human names can be customised", () => {
  const solo = new LocalMatch(setup("solo", 1, { names: { p1: "Anna" } }), 1);
  assert.equal(solo.render().players[0].name, "Anna");
  assert.equal(solo.render().players[1].name, "CPU B1");
  const duo = new LocalMatch(setup("duo", 1, { names: { p1: "Anna", p2: "Luca" } }), 1);
  assert.deepEqual(duo.render().players.map((p) => p.name), ["Anna", "Luca"]);
});

test("solo, duo and watch start with the full clock and a single start event", () => {
  for (const mode of ["solo", "duo", "watch"] as const) {
    for (const size of SIZES) {
      const match = new LocalMatch(setup(mode, size, { minutes: 2 }), 3);
      assert.equal(match.state.match, "running", `${mode} size ${size}`);
      assert.equal(match.state.timeLeft, 2 * 60 * TICK_RATE, `${mode} size ${size} clock`);
      const events = match.drain();
      assert.equal(events.length, 1, `${mode} size ${size} drain`);
      assert.equal(events[0].type, "start");
      assert.deepEqual(match.drain(), [], `${mode} size ${size} drained once`);
    }
  }
});

test("practice stays in warmup with only P1", () => {
  for (const size of SIZES) {
    const match = new LocalMatch(setup("practice", size), 3);
    assert.equal(match.state.match, "warmup");
    assert.equal(match.state.timeLeft, 0);
    assert.equal(match.render().players.length, 1);
    assert.equal(match.render().players[0].id, P1);
    assert.equal(match.render().players[0].bot, false);
    assert.deepEqual(match.drain(), []);
    assert.equal(match.report(), null);

    match.step({ p1: { mx: 100, my: 0, kick: false } });
    assert.equal(match.state.match, "warmup");
    assert.equal(match.render().players.length, 1);
  }
});

test("P1 input moves P1 right and never moves an idle P2 in duo 1v1", () => {
  const practice = new LocalMatch(setup("practice", 1), 5);
  let previousX = practice.render().players[0].x;
  for (let i = 0; i < 30; i++) {
    practice.step({ p1: { mx: 100, my: 0, kick: false } });
    const x = practice.render().players[0].x;
    assert.ok(x > previousX, `practice P1 x did not grow at step ${i}`);
    previousX = x;
  }

  const duo = new LocalMatch(setup("duo", 1, { minutes: 1 }), 5);
  const before = duo.render();
  const p1Before = before.players.find((p) => p.id === P1)!;
  const p2Before = before.players.find((p) => p.id === P2)!;
  previousX = p1Before.x;
  for (let i = 0; i < 30; i++) {
    duo.step({ p1: { mx: 100, my: 0, kick: false } });
    const frame = duo.render();
    const p1 = frame.players.find((p) => p.id === P1)!;
    const p2 = frame.players.find((p) => p.id === P2)!;
    assert.ok(p1.x > previousX, `duo P1 x did not grow at step ${i}`);
    assert.equal(p2.x, p2Before.x, `duo P2 moved in x at step ${i}`);
    assert.equal(p2.y, p2Before.y, `duo P2 moved in y at step ${i}`);
    previousX = p1.x;
  }
  const p2State = duo.state.players.find((p) => p.id === P2)!;
  assert.equal(p2State.vx, 0);
  assert.equal(p2State.vy, 0);
});

test("a fixed-seed 1 minute watch match ends and yields a full report", () => {
  const match = new LocalMatch(setup("watch", 1, { minutes: 1 }), 42);
  assert.equal(match.render().match, "running");
  assert.equal(match.report(), null);
  match.drain();

  const maxSteps = 10 * 60 * TICK_RATE;
  let steps = 0;
  while (match.state.match !== "ended" && steps < maxSteps) {
    match.step({});
    steps += 1;
  }

  assert.equal(match.state.match, "ended", `match not ended after ${steps} steps`);
  assert.ok(steps < maxSteps);
  const report = match.report();
  assert.ok(report, "report missing after the match ended");
  assert.equal(report.winner, match.state.summary?.winner);
  assert.deepEqual(report.score, [match.state.score.red, match.state.score.blue]);
  assert.deepEqual(report.score, match.render().score);
  assert.ok(report.players.length > 0);
  for (const row of report.players) assert.equal(typeof row.bot, "boolean");
  assert.ok(report.players.every((row) => row.bot), "watch mode has only CPU players");
});

test("same seed and inputs give identical render output after 600 steps", () => {
  const input = (i: number, offset: number) => ({
    mx: (i + offset) % 80 < 40 ? 100 : -100,
    my: (i + offset) % 60 < 30 ? 50 : -50,
    kick: (i + offset) % 23 === 0,
  });
  const run = () => {
    const match = new LocalMatch(setup("duo", 2, { minutes: 3 }), 12345);
    match.drain();
    for (let i = 0; i < 600; i++) {
      match.step({ p1: input(i, 0), p2: input(i, 7) });
    }
    return match.render();
  };
  assert.deepEqual(run(), run());
});
