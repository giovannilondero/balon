// Benchmark riproducibile della simulazione e del payload degli snapshot.
// Uso: `node scripts/benchmark.ts [--head path/to/game.ts]`
//   --head: un'altra versione di game.ts (es. `git show HEAD:shared/game.ts > /tmp/game.ts`)
//   da misurare sullo stesso carico, a round alternati con quella corrente.
//
// CPU: `step` con N giocatori che inseguono la palla (contatti e calci veri), PRNG a seme
// fisso; per round si misura la media µs/tick, e si riporta la mediana dei round dopo il warm-up.
// Il tempo include la generazione degli input: la riga "solo input" la misura da sola e
// le differenze fra versioni sono calcolate sul tempo di step al netto di quella.
// Banda: media dei byte per snapshot sullo stesso carico, uno snapshot ogni 2 tick (30/s):
// JSON arrotondato come a git HEAD (server/rooms.ts) contro il binario di encodeSnapshot.
// Gli snapshot extra inviati fuori cadenza per gli eventi non sono contati.

import { Random } from "@typeonce/ritmo";
import { Predictor } from "../client/predict.ts";
import { Room } from "../server/rooms.ts";
import { SNAPSHOT_EVERY } from "../shared/cadence.ts";
import { createSimulation } from "../shared/sim/index.ts";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import * as current from "../shared/game.ts";
import type { GameEvent, GameState } from "../shared/game.ts";
import type { Snapshot } from "../shared/protocol.ts";
import { encodeSnapshot } from "../shared/snapshot.ts";

type Game = Pick<typeof current, "createState" | "addPlayer" | "step">;

const SIZES = [2, 6, 10] as const;
const ROUNDS = 31;
const WARMUP_ROUNDS = 5;
const TICKS_PER_ROUND = 20_000;

const SNAPSHOTS_PER_SECOND = current.TICK_RATE / SNAPSHOT_EVERY;
const NAMES = ["Giulia", "Marco", "Francesca", "Alessandro", "Chiara", "Lorenzo", "Sofia", "Matteo", "Beatrice", "Riccardo"];

const hexId = (rand: () => number) => Math.floor(rand() * 0x100000000).toString(16).padStart(8, "0");

function setup(game: Game, n: number, seed: number) {
  const rng = Random.make(seed);
  const rand = () => rng.next();
  const state = game.createState();
  for (let k = 0; k < n; k++) game.addPlayer(state, hexId(rand), NAMES[k]);
  return { state, rand };
}

/** Inseguono la palla con rumore e calciano da vicino: input analogici interi in [-100, 100]. */
function drive(state: GameState, rand: () => number) {
  const { ball } = state;
  for (const p of state.players) {
    const dx = ball.x - p.x + (rand() - 0.5) * 120;
    const dy = ball.y - p.y + (rand() - 0.5) * 120;
    const len = Math.hypot(dx, dy) || 1;
    const scale = 60 + rand() * 40;
    p.input = {
      mx: Math.round((dx / len) * scale),
      my: Math.round((dy / len) * scale),
      kick: len < 45 && rand() < 0.5,
    };
  }
}

function cpuRound(game: Game, state: GameState, rand: () => number, events: GameEvent[]) {
  const t0 = process.hrtime.bigint();
  for (let t = 0; t < TICKS_PER_ROUND; t++) {
    drive(state, rand);
    game.step(state, events);
    events.length = 0;
  }
  return Number(process.hrtime.bigint() - t0) / 1e3 / TICKS_PER_ROUND;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function cpu(games: [string, Game][], n: number) {
  const runs = games.map(([label, game]) => ({ label, ...setup(game, n, 42 + n), game, samples: [] as number[], events: [] as GameEvent[] }));
  for (let r = 0; r < WARMUP_ROUNDS + ROUNDS; r++) {
    // Ordine alternato fra le versioni, per non favorirne una con la deriva termica.
    for (const run of r % 2 ? [...runs].reverse() : runs) {
      const us = cpuRound(run.game, run.state, run.rand, run.events);
      if (r >= WARMUP_ROUNDS) run.samples.push(us);
    }
  }
  return runs.map(({ label, samples }) => ({
    label,
    median: median(samples),
    min: Math.min(...samples),
    max: Math.max(...samples),
  }));
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Come Room.snapshot a git HEAD: posizioni a 2 decimali, velocità a 3, senza ack né comandi futuri. */
function headJson(s: GameState, events: GameEvent[]) {
  const { ball } = s;
  return JSON.stringify({
    t: "snap",
    tick: s.tick,
    ball: [round2(ball.x), round2(ball.y), round3(ball.vx), round3(ball.vy)],
    players: s.players.map((p) => ({
      id: p.id, name: p.name, team: p.team,
      x: round2(p.x), y: round2(p.y), vx: round3(p.vx), vy: round3(p.vy),
      i: [p.input.mx, p.input.my, p.input.kick ? 1 : 0],
      pk: p.prevKick, ka: p.kickArmed, away: p.away, bot: false,
    })),
    score: [s.score.red, s.score.blue],
    match: s.match, phase: s.phase, phaseTimer: s.phaseTimer, kickoffTeam: s.kickoffTeam,
    timeLeft: s.timeLeft, golden: s.golden, events,
  });
}

/** Come Room.snapshot attuale: valori pieni, ack e (ipotesi) un comando futuro per giocatore. */
function binarySnapshot(s: GameState, events: GameEvent[]): Snapshot {
  const { ball } = s;
  return {
    t: "snap", tick: s.tick, ball: [ball.x, ball.y, ball.vx, ball.vy],
    players: s.players.map((p) => ({
      id: p.id, name: p.name, team: p.team, x: p.x, y: p.y, vx: p.vx, vy: p.vy,
      i: [p.input.mx, p.input.my, p.input.kick ? 1 : 0],
      pk: p.prevKick, ka: p.kickArmed, away: p.away, bot: false,
      ack: s.tick, future: [[1, p.input.mx, p.input.my, p.input.kick ? 1 : 0]],
    })),
    score: [s.score.red, s.score.blue], match: s.match, phase: s.phase, phaseTimer: s.phaseTimer,
    kickoffTeam: s.kickoffTeam, timeLeft: s.timeLeft, golden: s.golden, events,
  };
}

function payload(n: number) {
  const { state, rand } = setup(current, n, 7 + n);
  const encoder = new TextEncoder();
  let json = 0, binary = 0, count = 0, kicks = 0, pending: GameEvent[] = [];
  for (let t = 0; t < TICKS_PER_ROUND; t++) {
    drive(state, rand);
    current.step(state, pending);
    if (state.tick % SNAPSHOT_EVERY) continue;
    kicks += pending.filter((e) => e.type === "kick").length;
    json += encoder.encode(headJson(state, pending)).byteLength;
    binary += encodeSnapshot(binarySnapshot(state, pending)).byteLength;
    count++;
    pending = [];
  }
  return { json: json / count, binary: binary / count, count, kicks };
}

const { values } = parseArgs({ options: { head: { type: "string" } } });
const inputOnly: Game = { ...current, step: (state) => void state.tick++ };
const games: [string, Game][] = [["solo input", inputOnly], ["working tree", current]];
if (values.head) games.push(["--head", (await import(pathToFileURL(values.head).href)) as Game]);

console.log(`node ${process.version}, ${ROUNDS} round × ${TICKS_PER_ROUND} tick dopo ${WARMUP_ROUNDS} di warm-up\n`);
console.log("CPU: mediana µs/tick per round [min–max]; netto = meno la riga solo input");
for (const n of SIZES) {
  const [input, ...rows] = cpu(games, n);
  console.log(`  ${String(n).padStart(2)} giocatori  ${input.label.padEnd(12)} ${input.median.toFixed(3)}`);
  const net = rows.map((r) => r.median - input.median);
  rows.forEach((r, k) => {
    const vs = k === 0 && rows.length > 1 ? `  (${((net[0] / net[1] - 1) * 100).toFixed(1)}% vs --head)` : "";
    console.log(`  ${"".padStart(12)}${r.label.padEnd(12)} ${r.median.toFixed(3)} [${r.min.toFixed(3)}–${r.max.toFixed(3)}] netto ${net[k].toFixed(3)}${vs}`);
  });
}

console.log(`\nBanda: byte medi per snapshot e per client a ${SNAPSHOTS_PER_SECOND}/s (solo payload, senza framing WebSocket)`);
for (const n of SIZES) {
  const p = payload(n);
  const kbs = (b: number) => ((b * SNAPSHOTS_PER_SECOND) / 1000).toFixed(1).padStart(6);
  console.log(
    `  ${String(n).padStart(2)} giocatori  JSON HEAD ${p.json.toFixed(0).padStart(5)} B (${kbs(p.json)} kB/s)` +
      `  binario ${p.binary.toFixed(0).padStart(4)} B (${kbs(p.binary)} kB/s)  ${(p.binary / p.json * 100).toFixed(0)}%` +
      `  [${p.count} snapshot, ${p.kicks} calci]`,
  );
}

// Misura anche i percorsi effettivi. Ogni campione è la media di un blocco
// per non confondere la risoluzione del timer con il tempo di un singolo tick.
function measure(run: () => void) {
  const samples = [];
  for (let round = 0; round < ROUNDS + WARMUP_ROUNDS; round++) {
    const start = process.hrtime.bigint();
    for (let i = 0; i < 500; i++) run();
    if (round >= WARMUP_ROUNDS) samples.push(Number(process.hrtime.bigint() - start) / 500_000);
  }
  return median(samples).toFixed(2);
}

console.log("\nRitmo: mediana µs per tick server con vista e per correzione client con replay di 12 tick");
for (const n of SIZES) {
  const room = new Room("TEST", "Ada", "online", "test", 2, "p0", createSimulation(42));
  for (let i = 0; i < n; i++) room.add("p" + i, NAMES[i]);
  room.request({ type: "start", minutes: 10 });
  const server = measure(() => {
    room.tick();
    if (room.needsSnapshot || room.state.tick % SNAPSHOT_EVERY === 0) room.snapshot();
  });
  const predictor = new Predictor();
  const base = room.snapshot();
  let tick = base.tick;
  const replay = measure(() => {
    tick += SNAPSHOT_EVERY;
    predictor.receive({ ...base, tick });
    predictor.sample(tick + 12, "p0", 1 / 30);
  });
  console.log(`  ${String(n).padStart(2)} giocatori  server ${server} µs  client ${replay} µs`);
}
