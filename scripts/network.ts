// Prova ripetibile del client e della stanza, senza browser né attese reali.
// Facoltativo: directory di una versione precedente compilata per Node (vedi docs/multiplayer.md).
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { SNAPSHOT_EVERY } from "../shared/cadence.ts";
import { createSimulation } from "../shared/sim/index.ts";
import { encodeSnapshot } from "../shared/snapshot.ts";
import type { ClientMessage, ServerMessage } from "../shared/protocol.ts";
import type { RenderState } from "../client/predict.ts";

let now = 0;
const timers: { fn: () => void; period: number }[] = [];
const sockets: Socket[] = [];
class Socket {
  static OPEN = 1;
  readyState = 1;
  onmessage!: (e: { data: ArrayBuffer | string }) => void;
  send!: (raw: string) => void;
  constructor() { sockets.push(this); }
  deliver(msg: ServerMessage | ArrayBuffer) {
    this.onmessage({ data: msg instanceof ArrayBuffer ? msg : JSON.stringify(msg) });
  }
}

for (const [name, value] of Object.entries({
  sessionStorage: { getItem: () => "0123456789abcdef" },
  localStorage: { getItem: () => "it" },
  location: { protocol: "http:", host: "localhost" },
  document: { documentElement: {} },
  performance: { now: () => now },
  WebSocket: Socket,
  setInterval: (fn: () => void, period: number) => timers.push({ fn, period }),
})) Object.defineProperty(globalThis, name, { value, configurable: true });

const previous = process.argv[2];
const moduleUrl = (file: string) => pathToFileURL(resolve(previous, file)).href;
const { NetClient }: typeof import("../client/net.ts") = previous
  ? await import(moduleUrl("net.js")) : await import("../client/net.ts");
const { Room }: typeof import("../server/rooms.ts") = previous
  ? await import(moduleUrl("rooms.js")) : await import("../server/rooms.ts");

const SHOTS = 60;
const FIRST = 1507;
const PERIOD = 683;
const RESET_BEFORE = 280;
const START_X = -241;
const RATE = 60 / 1000;
const TURN_MS = 1000;
const percentile = (values: number[], p: number) => values.length ? values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : 0;

function drill(rtt: number, jitter: number, fps: number, mode: "shot" | "duel" | "move" | "straight" = "shot") {
  const duel = mode === "duel";
  const movement = mode === "move" || mode === "straight";
  now = 0;
  sockets.length = timers.length = 0;
  const sim = createSimulation(1);
  const room = new Room("TEST", "A", "online", "test", 2, "A", sim);
  room.add("A", "A");
  room.add("B", "B");
  const frames: (RenderState | null)[] = [];
  const divergence: number[] = [];
  const ballError: number[] = [];
  const visible = new Set<number>();
  const response: number[] = [];
  const contacts = new Uint16Array(SHOTS);
  const peak = new Float64Array(SHOTS);
  const framesPerTrial = Array.from({ length: SHOTS }, () => [] as number[]);
  let lastFrameAt = 0, doubles = 0, remotePeak = 0;
  let moveMs = -1, freezes = 0, reversals = 0;
  let afterTurn: { y: number; ms: number } | undefined;
  let shots = 0, late = 0, commands = 0, bytes = 0;
  const queue = new Map<number, (() => void)[]>();
  // Link ordinati come un WebSocket. Il ritardo dipende dal tempo, così le
  // due versioni incontrano gli stessi disturbi anche cambiando frequenza.
  function link(id: number) {
    let tail = 0;
    return (fn: () => void) => {
      const noise = Math.sin(now * 12.9898 + id * 78.233) * 43758.5453;
      const spike = !process.env.NO_SPIKE && id === 0 && now % 10000 >= 4900 && now % 10000 < 5100 ? 120 : 0;
      const delay = Math.round(rtt / 2 + jitter * (2 * (noise - Math.floor(noise)) - 1));
      tail = Math.max(tail, now + Math.max(1, delay) + spike);
      if (!queue.has(tail)) queue.set(tail, []);
      queue.get(tail)!.push(fn);
    };
  }
  const down = [link(2), link(3)];
  const clients = ["A", "B"].map((id, i) => {
    const up = link(i);
    const client = new NetClient();
    const socket = sockets[i];
    socket.send = (raw) => {
      const msg: ClientMessage = JSON.parse(raw);
      up(() => {
        if (msg.t === "ping") {
          const a = previous ? room.state.tick : now * RATE;
          down[i](() => socket.deliver({ t: "pong", a, c: msg.c }));
        }
        if (msg.t === "input") {
          commands++;
          if (msg.k !== undefined && msg.k <= room.state.tick) late++;
          room.queueInput(id, { mx: msg.i[0], my: msg.i[1], kick: !!msg.i[2] }, msg.k, msg.seq, msg.asap);
        }
      });
    };
    socket.deliver({ t: "welcome", id });
    socket.deliver({ t: "joined", room: room.info() });
    return client;
  });

  // A tira da fermo a distanza 34. B cambia direzione lontano dalla palla oppure contrasta.
  // Riposizionamento fra i tentativi: ogni pressione ha una palla a portata.
  for (; now < FIRST + SHOTS * PERIOD; now++) {
    for (const fn of queue.get(now) ?? []) fn();
    queue.delete(now);
    for (const timer of timers) if (now && now % timer.period === 0) timer.fn();
    const elapsed = now - FIRST;
    const trial = Math.floor(elapsed / PERIOD);
    if ((elapsed + RESET_BEFORE) % PERIOD === 0) {
      const ball = { x: START_X, y: 0, vx: 0, vy: 0 };
      if (previous) Object.assign(room.state.ball, ball);
      else if (duel) {
        // Due tiri opposti, perpendicolari o sfalsati di un tick.
        const side = (trial + 1) % 3 === 1;
        const players = room.state.players.map((p, index) => ({
          ...p, x: index === 0 ? ball.x - 34 : ball.x + (side ? 0 : 34), y: index && side ? -34 : 0,
          vx: 0, vy: 0,
        }));
        sim.correct({ ...room.state, players, ball });
      } else sim.correct({ ...room.state, ball });
    }
    if (room.state.tick < Math.floor(now * RATE)) {
      const before = room.state.ball;
      room.tick();
      if (duel && trial >= 0 && elapsed % PERIOD < 400) {
        peak[trial] = Math.max(peak[trial], Math.hypot(room.state.ball.x - before.x, room.state.ball.y - before.y));
      }
      if (room.state.tick % SNAPSHOT_EVERY === 0 || room.needsSnapshot) {
        const snap = room.snapshot();
        if (snap.events.filter(e => e.type === "kick" && e.tick === snap.tick).length === 2) doubles++;
        for (const e of snap.events) {
          if (e.type !== "kick" || e.id !== "A") continue;
          shots++;
          contacts[trial]++;
        }
        const packet = previous ? snap : encodeSnapshot(snap, room.rosterVersion);
        bytes += packet instanceof ArrayBuffer ? packet.byteLength : Buffer.byteLength(JSON.stringify(packet));
        down.forEach((send, i) => send(() => sockets[i].deliver(packet)));
      }
    }
    if (now && Math.floor(now * fps / 1000) > Math.floor((now - 1) * fps / 1000)) {
      clients.forEach((c, i) => {
        const old = frames[i];
        const frame = frames[i] = c.sample(now, 1 / fps);
        // B inverte spesso la corsa senza incontrare ostacoli. Sul client A
        // una correzione tardiva non deve spostarlo di un disco in un frame.
        if (mode === "shot" && i === 0 && old && frame && elapsed >= 0) {
          const dy = Math.abs(frame.players[1].y - old.players[1].y);
          remotePeak = Math.max(remotePeak, dy / ((now - lastFrameAt) * RATE));
        }
        // Durante un tiro libero non ci sono ostacoli che possano fermare la palla.
        if (mode === "shot" && old && frame && elapsed >= 0 && elapsed % PERIOD < 380 && old.ball.x > START_X + 0.01) {
          if (frame.ball.x === old.ball.x) freezes++;
          if (frame.ball.x < old.ball.x) reversals++;
        }
        if (duel && old && frame && elapsed >= 0 && elapsed % PERIOD < 380) {
          const moved = Math.hypot(old.ball.x - frame.ball.x, old.ball.y - frame.ball.y);
          framesPerTrial[trial].push(moved / ((now - lastFrameAt) * RATE));
        }
      });
      if (movement && elapsed >= 0 && frames[0]) {
        const y = frames[0].players[0].y;
        if (moveMs < 0 && y > 0.01) moveMs = elapsed;
        // Confronta il primo frame dopo il cambio di direzione con la
        // stessa corsa senza sterzata. L'inerzia del disco resta identica.
        if (elapsed > TURN_MS) {
          afterTurn = { y, ms: elapsed - TURN_MS };
          break;
        }
      }
      lastFrameAt = now;
      if (elapsed >= 0 && frames[0] && frames[1]) {
        // Conta solo il tiro in movimento, fino al prossimo riposizionamento.
        if (!duel && elapsed % PERIOD < PERIOD - RESET_BEFORE && (frames[0].ball.x > START_X + 0.01 || frames[1].ball.x > START_X + 0.01)) {
          ballError.push(Math.abs(frames[0].ball.x - frames[1].ball.x));
          if (frames[0].ball.x > START_X + 0.01 && !visible.has(trial)) {
            visible.add(trial);
            response.push(elapsed % PERIOD);
          }
        }
        divergence.push(Math.abs(frames[0].players[1].y - frames[1].players[1].y));
      }
    }
    if (!duel && now > 500 && now % 397 === 0) clients[1].input([0, (now / 397) % 2 ? 100 : -100, 0]);
    if (elapsed < 0) continue;
    if (movement) {
      if (!elapsed) clients[0].input([0, 100, 0]);
      if (mode === "move" && elapsed === TURN_MS) clients[0].input([0, -100, 0]);
      if (elapsed > TURN_MS + 500) break;
      continue;
    }
    if (duel) {
      const offset = trial % 3 === 2 ? 17 : 0;
      if (elapsed % PERIOD === offset) clients[1].input([0, 0, 1]);
      if (elapsed % PERIOD === offset + 25) clients[1].input([0, 0, 0]);
    }
    if (elapsed % PERIOD === 0) clients[0].input([0, 0, 1]);
    if (elapsed % PERIOD === [10, 15, 25, 50][trial % 4]) clients[0].input([0, 0, 0]);
  }
  if (!previous && !duel && !movement) {
    const bad = contacts.findIndex((count) => count !== 1);
    if (bad >= 0) throw new Error(`RTT ${rtt}, ${fps} FPS, tap ${bad + 1} a portata, ${contacts[bad]} tiri anziché uno`);
  }
  // Per ogni tentativo la velocità mostrata deve restare entro il massimo
  // del server, con un margine del 15% per il recupero del ritardo.
  let jumps = 0, excess = 0;
  framesPerTrial.forEach((speeds, i) => {
    for (const speed of speeds) {
      const extra = speed - peak[i] * 1.15;
      if (extra > 0.01) jumps++;
      excess = Math.max(excess, extra);
    }
  });
  return { moveMs, afterTurn, remotePeak, freezes, reversals, median: percentile(response, 0.5), response: percentile(response, 0.95), visible: visible.size, jumps, excess, doubles, shots, late, commands, y: percentile(divergence, 0.95), ball: percentile(ballError, 0.95), bandwidth: bytes / now };
}

let total = 0, count = 0, late = 0, commands = 0;
console.log("RTT(ms) jitter(±ms) FPS  tiri   ritardi   p95 giocatore   p95 palla in moto   kB/s   p50 p95 input→moto(ms)   visibili   movimento(ms)   risposta sterzata(ms)   picco avversario(u/tick)   pause   inversioni");
for (const [rtt, jitter] of [[2, 0], [20, 0], [60, 10], [120, 30], [200, 30]]) {
  for (const fps of [30, 60, 120]) {
    const r = drill(rtt, jitter, fps);
    const move = previous ? null : drill(rtt, jitter, fps, "move");
    const straight = previous ? null : drill(rtt, jitter, fps, "straight");
    const turn = move?.afterTurn;
    console.log(rtt, jitter, fps, r.shots + "/" + SHOTS, r.late + "/" + r.commands, r.y.toFixed(2), r.ball.toFixed(2), r.bandwidth.toFixed(2), r.median, r.response, r.visible, move?.moveMs, turn?.ms, r.remotePeak.toFixed(2), r.freezes, r.reversals);
    const frameMs = Math.ceil(1000 / fps);
    if (move !== null && (move.moveMs < 0 || move.moveMs > frameMs)) {
      throw new Error(`Movimento locale in ritardo con RTT ${rtt} a ${fps} FPS`);
    }
    if (!previous && (!turn || !straight?.afterTurn || turn.ms > frameMs || turn.y >= straight.afterTurn.y)) {
      throw new Error(`Sterzata senza risposta al primo frame con RTT ${rtt} a ${fps} FPS`);
    }
    if (!previous && r.remotePeak > 5) {
      throw new Error(`Avversario a scatti con RTT ${rtt} a ${fps} FPS`);
    }
    if (!previous && (r.visible !== SHOTS || r.response > rtt + jitter * 2 + 20 + frameMs || r.freezes || r.reversals)) {
      throw new Error(`Tiro lento o invisibile con RTT ${rtt} a ${fps} FPS`);
    }
    if (!previous && ((rtt === 60 && r.y > 5) || r.ball > 3)) {
      throw new Error(`Scarto eccessivo fra i due client a ${fps} FPS`);
    }
    total += r.shots;
    count += SHOTS;
    late += r.late;
    commands += r.commands;
  }
}
console.log("Tiri confermati", total, "/", count, "  comandi in ritardo", late, "/", commands);

if (!previous) {
  console.log("Contrasti: RTT(ms) jitter(±ms) FPS  doppi calci  frame oltre il limite  eccesso massimo (unità/tick)");
  for (const [rtt, jitter] of [[20, 0], [60, 10], [120, 30], [200, 30]]) {
    for (const fps of [30, 60, 120]) {
      const r = drill(rtt, jitter, fps, "duel");
      console.log(rtt, jitter, fps, r.doubles, r.jumps, r.excess.toFixed(2));
      if (r.doubles < 10 || r.jumps > 0) throw new Error(`Contrasti falliti con RTT ${rtt} a ${fps} FPS`);
    }
  }
}
