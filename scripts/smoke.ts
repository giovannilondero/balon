/**
 * Smoke test end to end contro un server già avviato (Bun o Wrangler), solo in loopback:
 *   node scripts/smoke.ts ws://127.0.0.1:PORT/ws
 * Due client veri: A in JSON, B con snapshot binari (hello.binary = 1).
 *
 * Con `--lateness` misura invece per 10 s il ritardo d'arrivo degli snapshot
 * rispetto alla griglia a 60 Hz:
 *   node scripts/smoke.ts ws://127.0.0.1:PORT/ws --lateness
 */
import { MAX_PLAYERS, TICK_RATE } from "../shared/game.ts";
import { parseServerMessage } from "../shared/messages.ts";
import type { ClientMessage, RoomInfo, ServerMessage, Snapshot } from "../shared/protocol.ts";
import { decodeSnapshot } from "../shared/snapshot.ts";

const WAIT_MS = 5_000;
const LATENESS_MS = 10_000;
const raw = process.argv[2] ?? "";
const lateness = process.argv[3] === "--lateness";
const url = (() => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
})();
const loopback = url && /^ws:$/.test(url.protocol) && (/^127(\.\d{1,3}){3}$/.test(url.hostname) || url.hostname === "[::1]");
if (!loopback || (process.argv[3] !== undefined && !lateness)) {
  console.error("uso: node scripts/smoke.ts ws://127.0.0.1:PORT/ws [--lateness] (solo indirizzi di loopback)");
  process.exit(2);
}

type Msg = ServerMessage;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const token = () => crypto.randomUUID().replaceAll("-", "");
function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`FALLITO: ${what}`);
}

class Client {
  ws!: WebSocket;
  log: Msg[] = [];
  room: RoomInfo | null = null;
  id = "";
  badFrames = 0;
  private wake = new Set<() => void>();
  readonly name: string;
  readonly binary: boolean;
  readonly token: string;

  constructor(name: string, binary: boolean, token: string) {
    this.name = name;
    this.binary = binary;
    this.token = token;
  }

  async open() {
    this.ws = new WebSocket(url!.href);
    this.ws.binaryType = "arraybuffer";
    this.ws.onmessage = (e) => this.receive(e.data);
    this.ws.onclose = () => this.notify();
    await new Promise<void>((ok, ko) => {
      const t = setTimeout(() => ko(new Error(`${this.name}: open oltre ${WAIT_MS} ms`)), WAIT_MS);
      this.ws.onopen = () => (clearTimeout(t), ok());
      this.ws.onerror = () => (clearTimeout(t), ko(new Error(`${this.name}: connessione fallita`)));
    });
  }

  private receive(data: unknown) {
    let m: Msg | null;
    if (typeof data === "string") {
      m = parseServerMessage(data);
      check(m, "messaggio JSON non valido");
    } else {
      check(this.binary, `${this.name}: frame binario su client JSON`);
      m = decodeSnapshot(data as ArrayBuffer, this.room?.roster, this.room?.rosterVersion);
      if (!m) return void this.badFrames++;
    }
    if (m.t === "snap" && typeof data === "string") check(!this.binary, `${this.name}: snapshot JSON su client binario`);
    if (m.t === "joined" || m.t === "room") this.room = m.room;
    if (m.t === "welcome") this.id = m.id;
    if (m.t === "left") this.room = null;
    this.log.push(m);
    this.notify();
  }

  private notify() {
    for (const w of this.wake) w();
  }

  send(m: ClientMessage) {
    this.ws.send(JSON.stringify(m));
  }

  mark() {
    return this.log.length;
  }

  /** Primo messaggio da `since` in poi che soddisfa pred, già arrivato o in arrivo entro la scadenza. */
  waitFor<T extends Msg>(what: string, pred: (m: Msg) => m is T, since?: number): Promise<T>;
  waitFor(what: string, pred: (m: Msg) => boolean, since?: number): Promise<Msg>;
  waitFor(what: string, pred: (m: Msg) => boolean, since = 0): Promise<Msg> {
    let i = since;
    return new Promise((ok, ko) => {
      const scan = () => {
        for (; i < this.log.length; i++) {
          const m = this.log[i]!;
          if (m.t === "error") return done(new Error(`${this.name}: errore ${m.code} aspettando ${what}`));
          if (pred(m)) return done(null, m);
        }
        if (this.ws.readyState === WebSocket.CLOSED) done(new Error(`${this.name}: socket chiuso aspettando ${what}`));
      };
      const timer = setTimeout(() => done(new Error(`${this.name}: scaduto aspettando ${what}`)), WAIT_MS);
      const done = (err: Error | null, m?: Msg) => {
        clearTimeout(timer);
        this.wake.delete(scan);
        if (err) ko(err);
        else ok(m!);
      };
      this.wake.add(scan);
      scan();
    });
  }

  snap(what: string, pred: (s: Snapshot) => boolean, since?: number) {
    return this.waitFor(what, (m): m is Snapshot => m.t === "snap" && pred(m), since);
  }

  async hello() {
    const m = this.mark();
    this.send(this.binary ? { t: "hello", token: this.token, binary: 1 } : { t: "hello", token: this.token });
    await this.waitFor("welcome", (x) => x.t === "welcome", m);
  }

  async close() {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    const closed = new Promise((r) => this.ws.addEventListener("close", r, { once: true }));
    this.ws.close();
    await Promise.race([closed, sleep(WAIT_MS)]);
  }
}

const same = (a: number, b: number) => Math.fround(a) === Math.fround(b);
const step = (s: string) => console.log(`✓ ${s}`);

/** Tutti inviano input a circa 50 Hz per cinque secondi. Aspettiamo l'ack
 * finale di ciascuno, poi confrontiamo i tick comuni senza vincoli sugli FPS. */
async function fullRoom() {
  const clients = Array.from({ length: MAX_PLAYERS }, (_, i) => new Client("Player" + i, true, token()));
  const host = clients[0];
  for (const c of clients) {
    await c.open();
    await c.hello();
    if (c === host) c.send({ t: "create", name: c.name, kind: "online", minutes: 2 });
    else c.send({ t: "join", name: c.name, code: host.room!.code });
    await c.waitFor("joined", (m) => m.t === "joined");
  }
  host.send({ t: "start" });
  await Promise.all(clients.map((c) => c.snap("avvio", (s) => s.match === "running")));
  const rounds = 250;
  for (let seq = 1; seq <= rounds; seq++) {
    clients.forEach((c, i) => {
      const angle = i + seq / 20;
      const snap = c.log.findLast((s) => s.t === "snap")!;
      const k = snap.tick + 3;
      c.send({ t: "input", seq, k, i: [Math.round(Math.sin(angle) * 100), Math.round(Math.cos(angle) * 100), seq % 12 === 0 ? 1 : 0] });
    });
    await sleep(20);
  }
  for (const c of clients) c.send({ t: "input", i: [0, 0, 0], seq: rounds + 1 });
  await Promise.all(clients.map((c) => c.snap("rilascio di tutti", (s) =>
    s.players.length === clients.length && s.players.every((p) => p.ack === rounds + 1 && p.i.every((n) => n === 0)),
  )));
  const histories = clients.map((c) => {
    check(!c.badFrames, "frame binario non valido");
    const states = new Map<number, string>();
    for (const s of c.log) if (s.t === "snap" && s.match === "running") states.set(s.tick, JSON.stringify(s));
    return states;
  });
  let common = 0;
  for (const [tick, state] of histories[0]) {
    if (!histories.every((h) => h.has(tick))) continue;
    check(histories.every((h) => h.get(tick) === state), "discordanza al tick " + tick);
    common++;
  }
  check(common > 0, "nessun tick in comune");
  step(clients.length + " client, " + (rounds + 1) * clients.length + " comandi, " + common + " snapshot identici");
  await Promise.all(clients.map((c) => c.close()));
}

/** Ogni snapshot porta il suo tick, quindi l'orario ideale è `tick * DT + offset`.
 * Un invio può solo tardare: l'offset migliore è quello dell'arrivo più puntuale. */
async function probeLateness() {
  const c = new Client("Probe", true, token());
  await c.open();
  await c.hello();
  c.send({ t: "create", name: c.name, kind: "online", minutes: 3 });
  await c.waitFor("joined", (m) => m.t === "joined");
  await sleep(1_000);

  const offsets: number[] = [];
  let tick = -1;
  c.ws.addEventListener("message", () => {
    const at = performance.now();
    const m = c.log.at(-1);
    if (m?.t !== "snap" || m.tick === tick) return;
    tick = m.tick;
    offsets.push(at - (tick * 1000) / TICK_RATE);
  });
  await sleep(LATENESS_MS);
  check(offsets.length > 100, "troppo pochi snapshot per misurare: " + offsets.length);

  // Se il server scarta tempo (blocco oltre 10 tick) la griglia si sposta e i percentili non valgono.
  const tenth = Math.floor(offsets.length / 10);
  const shift = Math.min(...offsets.slice(-tenth)) - Math.min(...offsets.slice(0, tenth));
  const best = Math.min(...offsets);
  const late = offsets.map((o) => o - best).sort((a, b) => a - b);
  const at = (q: number) => late[Math.min(late.length - 1, Math.floor(q * late.length))]!.toFixed(1);
  console.log(`ritardo snapshot: p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms (${late.length} snapshot, deriva della griglia ${shift.toFixed(1)} ms)`);
  await c.close();
}

async function main() {
  const a = new Client("A/json", false, token());
  const b = new Client("B/bin", true, token());

  // A aspetta oltre 100 ms tra open e hello: il server non deve contare sull'hello immediato.
  await a.open();
  await sleep(150);
  await a.hello();
  await b.open();
  await b.hello();
  check(a.id && b.id && a.id !== b.id, "id distinti");
  step(`hello (A ${a.id} JSON dopo 150 ms, B ${b.id} binario)`);

  let m = a.mark();
  a.send({ t: "create", name: "Smoke A", kind: "online", minutes: 3 });
  const created = await a.waitFor("joined A", (x) => x.t === "joined", m);
  const code = created.room.code;
  check(created.room.kind === "online" && created.room.hostId === a.id, "stanza online con A host");

  m = b.mark();
  const ma = a.mark();
  b.send({ t: "join", name: "Smoke B", code });
  await b.waitFor("joined B", (x) => x.t === "joined", m);
  await a.waitFor("room con B", (x) => x.t === "room" && !!x.room.roster?.some((p) => p.id === b.id), ma);
  check(b.room?.roster?.length === 2, "rosa di B con 2 giocatori");
  step(`entrambi nella stanza ${code}`);

  // Avvio: stessa timeline e stesse posizioni per JSON e binario.
  const sa = a.mark(), sb = b.mark();
  a.send({ t: "start" });
  const sbin = await b.snap("snap running B", (s) => s.match === "running", sb);
  const sjson = await a.snap(`snap tick ${sbin.tick} A`, (s) => s.tick === sbin.tick, sa);
  check(sjson.match === "running", "A vede la partita avviata");
  check(sjson.ball.every((v, i) => same(v, sbin.ball[i]!)), "palla uguale");
  check(sjson.score.join() === sbin.score.join() && sjson.phase === sbin.phase && sjson.timeLeft === sbin.timeLeft, "stato uguale");
  check(sjson.players.length === 2 && sbin.players.length === 2, "2 giocatori negli snapshot");
  for (const pj of sjson.players) {
    const pb = sbin.players.find((p) => p.id === pj.id);
    check(pb && pb.team === pj.team && [pj.x, pj.y, pj.vx, pj.vy].every((v, i) => same(v, [pb.x, pb.y, pb.vx, pb.vy][i]!)), `posizioni uguali per ${pj.id}`);
  }
  step(`avvio: tick ${sbin.tick} identico in JSON e binario`);

  // Comando di B con seq: ack, movimento, rilascio.
  const meB = (s: Snapshot) => s.players.find((p) => p.id === b.id)!;
  const y0 = meB(sbin).y;
  const last = (b.log.findLast((x) => x.t === "snap") as Snapshot).tick;
  m = b.mark();
  b.send({ t: "input", i: [0, 100, 0], k: last + 3, seq: 1 });
  await b.snap("ack 1", (s) => (meB(s).ack ?? 0) >= 1 && meB(s).i[1] === 100, m);
  await b.snap("B si muove", (s) => meB(s).y !== y0 || meB(s).vy !== 0, m);
  const lastA = (a.log.findLast((x) => x.t === "snap") as Snapshot).tick;
  m = b.mark();
  const mA = a.mark();
  b.send({ t: "input", i: [0, 0, 0], k: Math.max(last + 4, lastA + 3), seq: 2 });
  await b.snap("ack 2 e rilascio", (s) => (meB(s).ack ?? 0) >= 2 && meB(s).i.every((v) => v === 0), m);
  await a.snap("A vede ack 2 di B", (s) => (meB(s).ack ?? 0) >= 2, mA);
  step("input con seq: ack 1, movimento, ack 2 e rilascio (visti da entrambi)");

  // Riconnessione di A con lo stesso token: stesso id, posto ripreso.
  m = b.mark();
  await a.close();
  await b.snap("A away", (s) => s.players.find((p) => p.id === a.id)?.away === true, m);
  const a2 = new Client("A2/json", false, a.token);
  await a2.open();
  m = b.mark();
  await a2.hello();
  check(a2.id === a.id, "stesso id dopo la riconnessione");
  const back = await a2.waitFor("joined dopo riconnessione", (x) => x.t === "joined");
  check(back.room.code === code && back.room.hostId === a.id, "stessa stanza, ancora host");
  await b.snap("A di nuovo presente", (s) => s.players.find((p) => p.id === a.id)?.away === false, m);
  await a2.snap("snap dopo riconnessione", (s) => s.match === "running");
  step("riconnessione con lo stesso token");

  // A esce: l'host passa a B, la rosa si aggiorna e i binari si decodificano ancora.
  m = b.mark();
  const m2 = a2.mark();
  a2.send({ t: "leave" });
  await a2.waitFor("left", (x) => x.t === "left", m2);
  const after = await b.waitFor("host a B", (x): x is Extract<Msg, { t: "room" }> => x.t === "room" && x.room.hostId === b.id, m);
  check(after.room.roster?.length === 1 && after.room.roster[0]!.id === b.id, "rosa con solo B");
  await b.snap("snap con 1 giocatore", (s) => s.players.length === 1 && s.players[0]!.id === b.id, b.log.indexOf(after));
  step("uscita di A e passaggio dell'host a B");

  m = b.mark();
  b.send({ t: "leave" });
  await b.waitFor("left B", (x) => x.t === "left", m);
  check(b.badFrames === 0, `${b.badFrames} snapshot binari non decodificati`);
  await Promise.all([a2.close(), b.close()]);
  await fullRoom();
  console.log("SMOKE OK");
}

const deadline = setTimeout(() => {
  console.error("FALLITO: smoke oltre 60 s");
  process.exit(1);
}, 60_000);
(lateness ? probeLateness() : main()).then(
  () => (clearTimeout(deadline), process.exit(0)),
  (e) => (console.error(e instanceof Error ? e.message : e), process.exit(1)),
);
