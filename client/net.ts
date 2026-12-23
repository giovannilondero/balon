import type { GameEvent } from "../shared/game.ts";
import type { ClientMessage, RoomInfo, RoomSummary, ServerMessage, Snapshot } from "../shared/protocol.ts";
import { parseServerMessage } from "../shared/messages.ts";
import { decodeSnapshot, SNAPSHOT_VERSION } from "../shared/snapshot.ts";
import { Playback } from "./playback.ts";
import { MatchClock } from "./clock.ts";
import { t } from "./i18n.ts";
import type { InputTuple } from "./input.ts";
import { Predictor, type RenderState } from "./predict.ts";

export type { RenderPlayer, RenderState } from "./predict.ts";

export type ConnectionStatus = "connecting" | "online" | "offline";

export class NetClient {
  id: string | null = null;
  room: RoomInfo | null = null;
  ping: number | null = null;
  status: ConnectionStatus = "connecting";

  onStatus: (s: ConnectionStatus) => void = () => {};
  onRooms: (rooms: RoomSummary[], network: "lan" | "internet") => void = () => {};
  onRoom: (room: RoomInfo | null) => void = () => {};
  onError: (message: string) => void = () => {};
  onEvent: (e: GameEvent) => void = () => {};

  private ws: WebSocket | null = null;
  private token = sessionToken();
  private playback = new Playback();
  private predictor = new Predictor();
  private events: GameEvent[] = [];
  private clock = new MatchClock();
  private seq = 0;
  private binary = true;
  private invalidFrames = 0;
  private lastPong = 0;
  private lastPing = 0;
  private joinedAt = 0;
  private retry = 0;
  private kickUntil = 0;
  private lastInput: InputTuple | null = null;

  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(autoConnect = true) {
    if (autoConnect) this.connect();
  }

  connect() {
    if (this.ws || this.heartbeat !== null) return;
    this.open();
    this.heartbeat = setInterval(() => {
      const now = performance.now();
      if (this.status !== "online") return;
      // In background i timer possono restare sospesi per un minuto.
      if (document.hidden || now - this.lastPing > 8000) this.lastPong = now;
      if (now - this.lastPong > 8000) this.ws?.close(4001, "Heartbeat timeout");
      else {
        const period = !this.room ? 1000 : now - this.joinedAt < 500 ? 100 : 250;
        if (now - this.lastPing >= period - 5) this.probe();
      }
    }, 50);
  }

  disconnect(forget = false) {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    if (this.reconnect !== null) clearTimeout(this.reconnect);
    if (this.rejoinTimer !== null) clearTimeout(this.rejoinTimer);
    this.heartbeat = this.reconnect = this.rejoinTimer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.room = null;
    this.id = null;
    this.lastInput = null;
    this.retry = 0;
    this.resetTiming();
    if (forget) {
      sessionStorage.removeItem("balon:token");
      this.token = sessionToken();
    }
  }

  get stalled() {
    return this.status !== "online" || this.clock.stalled(performance.now());
  }

  private probe() {
    this.lastPing = performance.now();
    this.send({ t: "ping", c: this.lastPing });
  }

  private open() {
    this.setStatus("connecting");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retry = 0;
      ws.send(JSON.stringify({ t: "hello", token: this.token, binary: this.binary ? SNAPSHOT_VERSION : undefined } satisfies ClientMessage));
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.setStatus("offline");
      if (event.code === 4000) {
        // Una scheda duplicata può aver ereditato il token: non strapparsi
        // a vicenda la sessione ricollegandosi all'infinito.
        sessionStorage.removeItem("balon:token");
        this.token = sessionToken();
        this.room = null;
        this.resetTiming();
        this.onRoom(null);
      }
      // Riconnessione con backoff: il server ci tiene il posto per qualche secondo.
      const delay = Math.min(5000, 300 * 2 ** this.retry++);
      this.reconnect = setTimeout(() => this.open(), delay);
    };
    ws.onmessage = ({ data }) => {
      if (this.ws !== ws) return;
      const msg = typeof data === "string"
        ? parseServerMessage(data)
        : decodeSnapshot(data, this.room?.roster, this.room?.rosterVersion);
      if (!msg) {
        if (typeof data === "string") return console.warn("Messaggio server non valido");
        if (++this.invalidFrames === 3) {
          this.binary = false;
          ws.close(4002, "Resync with JSON");
        }
        return;
      }
      if (msg.t === "snap") this.invalidFrames = 0;
      this.receive(msg);
    };
  }

  private setStatus(s: ConnectionStatus) {
    this.status = s;
    this.onStatus(s);
  }

  input(i: InputTuple) {
    // Rendi visibile anche un tap che inizia e finisce tra due frame.
    // Questo illumina solo il disco locale. Impatto e audio restano confermati.
    const kickChanged = i[2] !== (this.lastInput?.[2] ?? 0);
    if (kickChanged && i[2]) this.kickUntil = performance.now() + 70;
    this.lastInput = i;
    if (!this.room || this.status !== "online") return;
    const now = performance.now();
    const seq = ++this.seq;
    if (this.clock.stalled(now)) {
      // Il canale in uscita può funzionare anche senza aggiornamenti in
      // ingresso. Invia ogni transizione senza far avanzare la predizione.
      return this.send({ t: "input", i, k: this.clock.stalledInputTick(now), seq });
    }
    const tick = this.clock.inputTick(now);
    const k = tick === undefined ? undefined
      : this.predictor.record(tick, { mx: i[0], my: i[1], kick: i[2] === 1 }, seq);
    this.send({ t: "input", i, k, seq, asap: kickChanged || undefined });
  }

  send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private receive(msg: ServerMessage) {
    switch (msg.t) {
      case "welcome":
        this.id = msg.id;
        this.lastPong = performance.now();
        this.probe();
        this.setStatus("online");
        // Se il server non ci rimette in partita, la stanza è persa.
        if (this.room) this.waitRejoin();
        return;
      case "rooms":
        return this.onRooms(msg.rooms, msg.network);
      case "joined":
        this.room = msg.room;
        this.resetTiming();
        this.joinedAt = performance.now();
        this.probe();
        if (this.lastInput) this.input(this.lastInput);
        return this.onRoom(msg.room);
      case "room":
        this.room = msg.room;
        return this.onRoom(msg.room);
      case "left":
        this.room = null;
        this.resetTiming();
        return this.onRoom(null);
      case "error":
        return this.onError(t(`error.${msg.code}`));
      case "pong":
        this.lastPong = performance.now();
        this.ping = Math.round(this.lastPong - msg.c);
        if (msg.a !== undefined) this.clock.pong(msg.c, this.lastPong, msg.a);
        return;
      case "snap":
        return this.receiveSnapshot(msg);
    }
  }

  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;
  private waitRejoin() {
    const room = this.room;
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.rejoinTimer = setTimeout(() => {
      if (this.room === room && !this.predictor.ready) {
        this.room = null;
        this.onRoom(null);
        this.onError(t("conn.roomGone"));
      }
    }, 1500);
    this.resetTiming();
  }

  private resetTiming() {
    this.predictor.reset();
    this.events = [];
    this.playback = new Playback();
    this.clock = new MatchClock();
    this.seq = 0;
    this.kickUntil = 0;
  }

  private receiveSnapshot(msg: Snapshot) {
    if (!this.room) return;
    const now = performance.now();
    const resuming = this.clock.stalled(now);
    if (!this.clock.snapshot(msg.tick, now, this.ping)) return;
    if (resuming) {
      this.predictor.reset();
      this.events = [];
      this.playback = new Playback();
    }
    this.playback.receive(msg, now);
    this.predictor.receive(msg, this.room.rosterVersion === undefined);
    if (resuming) {
      if (this.lastInput) this.input(this.lastInput);
      this.probe();
    }
    // Se il browser sospende requestAnimationFrame ma continua a ricevere
    // messaggi, non riprodurre minuti di effetti tutti insieme al ritorno.
    if (this.events.length && this.events[0].tick < msg.tick - 30) {
      this.events = this.events.filter((e) => e.tick >= msg.tick - 30);
    }
    this.events.push(...msg.events);
  }

  sample(now: number, dt: number): RenderState | null {
    const target = this.clock.sample(now);
    if (target === null) return null;
    const predicted = this.predictor.sample(target, this.id, dt);
    if (!predicted) return null;
    const { frame, tick } = this.playback.sample(now, predicted, this.id);
    const me = frame.players.find(p => p.id === this.id);
    if (me && frame.match !== "ended" && this.lastInput) me.k = !!this.lastInput[2] || now < this.kickUntil;
    while (this.events.length && this.events[0].tick <= tick) this.onEvent(this.events.shift()!);
    return frame;
  }
}

/** Un token per scheda: più schede = più giocatori, ma un reload riprende il posto. */
function sessionToken() {
  let token = sessionStorage.getItem("balon:token");
  if (!token) {
    // randomUUID esiste solo in contesto sicuro, e in LAN si va in http.
    token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    sessionStorage.setItem("balon:token", token);
  }
  return token;
}
