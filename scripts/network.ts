// Prova ripetibile del client e della stanza, senza browser né attese reali.
// Facoltativo: directory di una versione precedente compilata per Node (vedi docs/multiplayer.md).
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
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
const RATE = 60 / 1000;
const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

function drill(rtt: number, jitter: number, fps: number) {
  now = 0;
  sockets.length = timers.length = 0;
  const room = new Room("TEST", "A", "online", "test", 2, "A");
  room.add("A", "A");
  room.add("B", "B");
  const frames: (RenderState | null)[] = [];
  const divergence: number[] = [];
  const ballError: number[] = [];
  const contacts = new Uint16Array(SHOTS);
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
          room.queueInput(id, { mx: msg.i[0], my: msg.i[1], kick: !!msg.i[2] }, msg.k, msg.seq);
        }
      });
    };
    socket.deliver({ t: "welcome", id });
    socket.deliver({ t: "joined", room: room.info() });
    return client;
  });

  // A tira da fermo a distanza 34, B cambia direzione lontano dalla palla.
  // Riposizionamento fra i tentativi: ogni pressione ha una palla a portata.
  for (; now < FIRST + SHOTS * PERIOD; now++) {
    for (const fn of queue.get(now) ?? []) fn();
    queue.delete(now);
    for (const timer of timers) if (now && now % timer.period === 0) timer.fn();
    const elapsed = now - FIRST;
    const trial = Math.floor(elapsed / PERIOD);
    if ((elapsed + 280) % PERIOD === 0) Object.assign(room.state.ball, { x: -241, y: 0, vx: 0, vy: 0 });
    if (room.state.tick < Math.floor(now * RATE)) {
      room.tick();
      if (room.state.tick % 2 === 0 || room.needsSnapshot) {
        const snap = room.snapshot();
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
      clients.forEach((c, i) => { frames[i] = c.sample(now, 1 / fps); });
      if (elapsed >= 0 && frames[0] && frames[1]) {
        if (elapsed % PERIOD < 300) ballError.push(Math.abs(frames[0].ball.x - frames[1].ball.x));
        divergence.push(Math.abs(frames[0].players[1].y - frames[1].players[1].y));
      }
    }
    if (now > 500 && now % 397 === 0) clients[1].input([0, (now / 397) % 2 ? 100 : -100, 0]);
    if (elapsed < 0) continue;
    if (elapsed % PERIOD === 0) clients[0].input([0, 0, 1]);
    if (elapsed % PERIOD === [10, 15, 25, 50][trial % 4]) clients[0].input([0, 0, 0]);
  }
  if (!previous) {
    const bad = contacts.findIndex((count) => count !== 1);
    if (bad >= 0) throw new Error(`RTT ${rtt}, ${fps} FPS, tap ${bad + 1} a portata, ${contacts[bad]} tiri anziché uno`);
  }
  return { shots, late, commands, y: p95(divergence), ball: p95(ballError), bandwidth: bytes / now };
}

let total = 0, count = 0, late = 0, commands = 0;
console.log("RTT(ms) jitter(±ms) FPS  tiri   ritardi   p95 giocatore   p95 palla   kB/s");
for (const [rtt, jitter] of [[20, 0], [60, 10], [120, 30], [200, 30]]) {
  for (const fps of [30, 60, 120]) {
    const r = drill(rtt, jitter, fps);
    console.log(rtt, jitter, fps, r.shots + "/" + SHOTS, r.late + "/" + r.commands, r.y.toFixed(2), r.ball.toFixed(2), r.bandwidth.toFixed(2));
    // A 60 ms di RTT l'errore p95 deve restare entro il margine del tiro per
    // il giocatore, ed entro la distanza massima di tiro per la palla.
    if (!previous && rtt === 60 && (r.y > 5 || r.ball > 36)) {
      throw new Error(`Scarto eccessivo fra i due client a ${fps} FPS`);
    }
    total += r.shots;
    count += SHOTS;
    late += r.late;
    commands += r.commands;
  }
}
console.log("Tiri confermati", total, "/", count, "  comandi in ritardo", late, "/", commands);
