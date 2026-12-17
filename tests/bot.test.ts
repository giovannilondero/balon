import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BotBrain, type BotLevel } from "../server/bot.ts";
import { addPlayer, BALL, createState, FIELD, PLAYER, step, type GameEvent, type GameState, type PlayerState } from "../shared/game.ts";

const CONTACT = PLAYER.r + BALL.r;
const HW = FIELD.w / 2;

/** PRNG deterministico (mulberry32) per test riproducibili. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sempre 0.5: rumore di mira nullo e mira al centro della porta. */
const centered = () => 0.5;

function setup(level: BotLevel = "medium", random: () => number = centered) {
  const state = createState();
  state.phase = "play";
  const me = addPlayer(state, "cpu-a", "CPU", "red");
  const brain = new BotBrain(me.id, level, random);
  return { state, me, brain };
}

function place(d: { x: number; y: number; vx: number; vy: number }, x: number, y: number) {
  d.x = x;
  d.y = y;
  d.vx = 0;
  d.vy = 0;
}

function assertSaneInput(p: PlayerState) {
  for (const v of [p.input.mx, p.input.my]) {
    assert.ok(Number.isInteger(v), `input non intero: ${v}`);
    assert.ok(v >= -100 && v <= 100, `input fuori range: ${v}`);
  }
}

describe("BotBrain", () => {
  test("costruttore: id, livello modificabile e random di default", () => {
    const brain = new BotBrain("cpu-x", "easy");
    assert.equal(brain.id, "cpu-x");
    assert.equal(brain.level, "easy");
    brain.level = "hard";
    assert.equal(brain.level, "hard");
    const state = createState();
    const me = addPlayer(state, "cpu-x", "CPU", "red");
    brain.update(state, me);
    assertSaneInput(me);
  });

  test("con lo stesso seed la partita bot contro bot è identica", () => {
    function run(seed: number) {
      const state = createState();
      const random = seeded(seed);
      const bots: [PlayerState, BotBrain][] = [];
      for (const [i, team] of (["red", "blue", "red", "blue"] as const).entries()) {
        const p = addPlayer(state, `cpu-${i}`, `CPU ${i}`, team);
        bots.push([p, new BotBrain(p.id, i % 2 ? "hard" : "medium", random)]);
      }
      const trace: number[] = [];
      const events: GameEvent[] = [];
      for (let t = 0; t < 600; t++) {
        for (const [p, b] of bots) {
          b.update(state, p);
          assertSaneInput(p);
          trace.push(p.input.mx, p.input.my, p.input.kick ? 1 : 0);
        }
        step(state, events);
      }
      return { trace, ball: { ...state.ball }, score: { ...state.score } };
    }
    const a = run(42);
    assert.deepEqual(run(42), a);
    assert.ok(Number.isFinite(a.ball.x) && Number.isFinite(a.ball.y));
    assert.notDeepEqual(run(7).trace, a.trace);
  });

  describe("difficoltà", () => {
    test("la velocità massima dipende dal livello", () => {
      const speeds = (["easy", "medium", "hard"] as const).map((level) => {
        const { state, me, brain } = setup(level);
        place(me, -400, 0);
        place(state.ball, 400, 0);
        brain.update(state, me);
        return Math.hypot(me.input.mx, me.input.my);
      });
      assert.ok(Math.abs(speeds[0] - 68) <= 1, `easy ${speeds[0]}`);
      assert.ok(Math.abs(speeds[1] - 86) <= 1, `medium ${speeds[1]}`);
      assert.ok(Math.abs(speeds[2] - 100) <= 1, `hard ${speeds[2]}`);
    });

    test("il tempo di reazione dipende dal livello", () => {
      function reaction(level: BotLevel) {
        const { state, me, brain } = setup(level, () => 0);
        place(me, 0, 0);
        place(state.ball, 300, 0);
        brain.update(state, me);
        const first = me.input.my;
        // La palla salta di lato: quanti tick prima che il bot cambi direzione?
        place(state.ball, 0, 280);
        for (let t = 1; t < 60; t++) {
          state.tick = t;
          brain.update(state, me);
          if (me.input.my !== first) return t;
        }
        return Infinity;
      }
      assert.equal(reaction("hard"), 2);
      assert.equal(reaction("medium"), 7);
      assert.equal(reaction("easy"), 14);
    });
  });

  test("dopo un gol torna nella propria metà e non calcia", () => {
    const { state, me, brain } = setup("hard");
    state.phase = "goal";
    place(me, 300, 100);
    place(state.ball, 310, 100);
    for (let t = 0; t < 30; t++) {
      state.tick = t;
      brain.update(state, me);
      assert.equal(me.input.kick, false);
    }
    assert.ok(me.input.mx < 0, "deve tornare verso la propria metà (x negative per i rossi)");
  });

  describe("sotto pressione vicino alla propria porta", () => {
    test("se è dietro la palla rinvia subito", () => {
      const { state, me, brain } = setup("medium");
      place(state.ball, -HW + 70, 0);
      place(me, state.ball.x - CONTACT - 2, 0);
      brain.update(state, me);
      assert.equal(me.input.kick, true);
      assert.ok(me.input.mx > 0, "spinge verso la porta avversaria");
    });

    test("se è davanti alla palla gira attorno invece di calciarla verso la propria porta", () => {
      const { state, me, brain } = setup("hard");
      place(state.ball, -HW + 70, 0);
      place(me, state.ball.x + CONTACT + 2, 0);
      for (let t = 0; t < 10; t++) {
        state.tick = t;
        brain.update(state, me);
        assert.equal(me.input.kick, false);
      }
      assert.notEqual(me.input.my, 0, "deve aggirare la palla di lato");
    });
  });

  test("riarmo: con il calcio ancora premuto aspetta un tick di rilascio", () => {
    const { state, me, brain } = setup("medium");
    place(state.ball, -HW + 70, 0);
    place(me, state.ball.x - CONTACT - 2, 0);
    me.input = { mx: 0, my: 0, kick: true };
    const kicks: boolean[] = [];
    for (let t = 0; t < 4; t++) {
      state.tick = t;
      brain.update(state, me);
      kicks.push(me.input.kick);
    }
    assert.deepEqual(kicks, [false, true, false, false]);
  });

  test("chi aspetta il calcio d'inizio avversario non va sulla palla", () => {
    const { state, me, brain } = setup("hard");
    state.phase = "kickoff";
    state.kickoffTeam = "blue";
    place(me, -100, 0);
    place(state.ball, 0, 0);
    brain.update(state, me);
    assert.equal(me.input.kick, false);
    assert.ok(me.input.mx <= 0, "resta in difesa");
  });

  describe("casi degeneri", () => {
    test("palla esattamente sul punto di mira: input finiti", () => {
      const { state, me, brain } = setup("hard");
      place(state.ball, HW, 0);
      place(me, HW - 50, 0);
      brain.update(state, me);
      assertSaneInput(me);
    });

    test("palla al centro della propria porta: input finiti", () => {
      const { state, me, brain } = setup("hard");
      place(state.ball, -HW, 0);
      place(me, -HW + 60, 30);
      brain.update(state, me);
      assertSaneInput(me);
    });

    test("stato con NaN: il bot si ferma invece di propagare NaN", () => {
      const { state, me, brain } = setup("hard");
      place(me, 0, 0);
      state.ball.x = Number.NaN;
      brain.update(state, me);
      assert.deepEqual(me.input, { mx: 0, my: 0, kick: false });
    });
  });
});
