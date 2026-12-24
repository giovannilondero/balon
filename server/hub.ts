// Stanze, sessioni e loop di gioco, indipendenti dal trasporto:
// `index.ts` li serve con Bun, `worker.ts` da un Durable Object su Cloudflare.
import { FixedLoop, Result } from "@typeonce/ritmo";
import { SNAPSHOT_EVERY } from "../shared/cadence.ts";
import { MATCH_MINUTES, STEP, TICK_RATE } from "../shared/game.ts";
import { parseClientMessage } from "../shared/messages.ts";
import { encodeSnapshot, SNAPSHOT_VERSION } from "../shared/snapshot.ts";
import { BOT_LEVELS, type ClientMessage, type ServerMessage } from "../shared/protocol.ts";
import type { NetworkId } from "./network.ts";
import { newCode, Room } from "./rooms.ts";

/** Quanto teniamo il posto a chi si disconnette (app in background, rete ballerina). */
const GRACE_MS = 20_000;
const DT = 1000 / TICK_RATE;
/** Il messaggio più lungo del client sta ben sotto: oltre è spazzatura o un attacco. */
const MESSAGE_MAX = 1024;
type Creation = Extract<ClientMessage, { t: "create" }>;

/** Un browser connesso, qualunque sia il server che lo regge. */
export interface Peer {
  readonly network: NetworkId;
  /** Byte ancora da inviare sul socket, se il trasporto espone il dato. */
  readonly bufferedAmount?: number;
  session: Session | null;
  send(data: string | ArrayBuffer): void;
  close(code: number, reason: string): void;
}

interface Session {
  id: string;
  token: string;
  binary: boolean;
  ws: Peer | null;
  room: Room | null;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

export class Hub {
  private readonly invalid = new WeakSet<Peer>();
  private readonly rooms = new Map<string, Room>();
  private readonly sessions = new Map<string, Session>();
  /** Chi riceve gli aggiornamenti di ogni stanza (anche chi è in attesa di riconnessione). */
  private readonly members = new Map<Room, Set<Session>>();
  private tickAt = 0;
  private loop: FixedLoop.Driver | null = null;

  message(ws: Peer, raw: string) {
    if (raw.length > MESSAGE_MAX) return;
    const msg = parseClientMessage(raw);
    if (!msg) {
      // Non loggare il contenuto (può includere il token) né inondare i log.
      if (!this.invalid.has(ws)) console.warn("Messaggio WebSocket non valido");
      this.invalid.add(ws);
      return;
    }
    if (msg.t === "hello") return this.hello(ws, msg.token, msg.binary === SNAPSHOT_VERSION);
    const session = ws.session;
    if (session && session.ws !== ws) return;
    if (msg.t === "ping") {
      const room = session?.room;
      const fraction = Math.max(0, Math.min(1, (performance.now() - this.tickAt) / DT));
      return send(ws, { t: "pong", c: msg.c, a: room ? room.state.tick + fraction : undefined });
    }
    if (!session) return;

    switch (msg.t) {
      case "list":
        return this.sendRooms(ws);
      case "create":
        return this.create(ws, session, msg);
      case "join":
        return this.joinByCode(ws, session, msg.name, String(msg.code ?? ""));
      case "leave":
        this.leave(session);
        return send(ws, { t: "left" });
      case "input": {
        const room = session.room;
        if (room?.player(session.id)) {
          room.queueInput(session.id, { mx: clampAxis(msg.i[0]), my: clampAxis(msg.i[1]), kick: msg.i[2] === 1 }, msg.k, msg.seq, msg.asap);
        }
        return;
      }
      case "team": {
        const room = session.room;
        if (!room) return;
        const before = room.player(session.id)?.team;
        room.request({ type: "team", id: session.id });
        if (room.player(session.id)?.team === before) send(ws, { t: "error", code: "team-switch-locked" });
        return;
      }
      case "start": {
        const room = session.room;
        if (!room || room.hostId !== session.id || room.state.match === "running") return;
        if (msg.minutes && (MATCH_MINUTES as readonly number[]).includes(msg.minutes)) room.minutes = msg.minutes;
        room.request({ type: "start", minutes: room.minutes });
        return this.broadcastRoom(room);
      }
      case "warmup": {
        const room = session.room;
        if (!room || room.hostId !== session.id || room.state.match !== "ended") return;
        room.request({ type: "warmup" });
        return this.broadcastRoom(room);
      }
      case "bot": {
        const room = session.room;
        if (!room || room.hostId !== session.id || (msg.team !== "red" && msg.team !== "blue")) return;
        if (msg.delta === 1) room.addBot(msg.team);
        else room.removeBot(msg.team);
        return this.broadcastRoom(room);
      }
      case "botLevel": {
        const room = session.room;
        if (!room || room.hostId !== session.id || !BOT_LEVELS.includes(msg.level)) return;
        room.setBotLevel(msg.level);
        return this.broadcastRoom(room);
      }
    }
  }

  close(ws: Peer) {
    const session = ws.session;
    if (!session || session.ws !== ws) return;
    session.ws = null;
    const p = session.room?.player(session.id);
    if (p) {
      session.room?.request({ type: "presence", id: session.id, away: true });
      session.room?.clearInputs(session.id);
    }
    session.graceTimer = setTimeout(() => {
      this.leave(session);
      this.sessions.delete(session.token);
    }, GRACE_MS);
  }

  /** L'orologio serve solo se ci sono stanze. Si avvia alla prima creazione,
   * anche se il primo hello è arrivato molto dopo l'apertura del socket. */
  private run() {
    if (this.loop) return;
    let last = performance.now();
    this.tickAt = last;
    // Da `last` al prossimo tick. Lo dice l'accumulatore di FixedLoop, non una griglia
    // fissa: dopo un blocco lungo il loop scarta tempo e la griglia non vale più.
    let nextMs = DT;
    const source = FixedLoop.source(onTick => {
      let stopped = false;
      let id: ReturnType<typeof setTimeout>;
      const arm = () => {
        // workerd conta i millisecondi interi e tronca le frazioni: arrotonda in su.
        id = setTimeout(wake, Math.max(1, Math.ceil(nextMs - (performance.now() - last))));
      };
      const wake = () => {
        const now = performance.now();
        const deltaMS = now - last;
        last = now;
        try {
          onTick({ deltaMS });
        } finally {
          // `render` può fermare il loop durante onTick, quando `id` è già scattato.
          if (!stopped) arm();
        }
      };
      arm();
      return {
        stop: () => {
          stopped = true;
          clearTimeout(id);
        },
      };
    });
    const loop = FixedLoop.start({
      source, step: STEP, maxFrameSeconds: 10 * STEP.dt, maxStepsPerFrame: 10,
      update: () => {
        this.forEachRoom(room => {
          if (room.tick()) this.broadcastRoom(room);
        });
        return Result.success(undefined);
      },
      render: ({ fixedSteps, alpha }) => {
        nextMs = (1 - alpha) * DT;
        if (!this.rooms.size) {
          this.loop?.stop();
          this.loop = null;
          return;
        }
        if (!fixedSteps) return;
        this.tickAt = last - alpha * DT;
        // Dopo un recupero pubblichiamo solo lo stato finale con tutti gli eventi.
        this.forEachRoom(room => {
          if (fixedSteps >= SNAPSHOT_EVERY || room.state.tick % SNAPSHOT_EVERY === 0 || room.needsSnapshot) {
            this.publishSnapshot(room);
          }
        });
      },
      onFailure: failure => {
        this.loop = null;
        console.error("Loop Ritmo interrotto", failure);
      },
    });
    if (!loop.ok) throw new Error(JSON.stringify(loop.error));
    this.loop = loop.value;
  }

  // Le stanze condividono il loop. Se un runtime si rompe, rimuovilo senza
  // invocare leave() sul mondo guasto né ritentare il tick a ogni intervallo.
  private forEachRoom(run: (room: Room) => void) {
    for (const room of this.rooms.values()) {
      try {
        run(room);
      } catch (error) {
        console.error(`Errore nella stanza ${room.code}`, error);
        this.rooms.delete(room.code);
        const members = this.members.get(room);
        this.members.delete(room);
        for (const session of members ?? []) {
          session.room = null;
          if (session.ws) send(session.ws, { t: "left" });
        }
      }
    }
  }

  private publishSnapshot(room: Room) {
    const snap = room.snapshot();
    let binary: ArrayBuffer | null | undefined;
    let json: string | undefined;
    for (const session of this.members.get(room) ?? []) {
      if (!session.ws) continue;
      // Una coda di circa sei stati è già ~200 ms di ritardo a 30 Hz.
      // Si possono saltare gli stati intermedi, mai gol, calci o fischi.
      const budget = 6 * (session.binary ? 40 + snap.players.length * 24 : 200 + snap.players.length * 230);
      if (!snap.events.length && (session.ws.bufferedAmount ?? 0) > budget) continue;
      if (session.binary && binary === undefined) {
        try {
          binary = encodeSnapshot(snap, room.rosterVersion);
        } catch (error) {
          console.error("Snapshot non codificabile", error);
          binary = null;
        }
      }
      deliver(session.ws, session.binary && binary ? binary : (json ??= JSON.stringify(snap)));
    }
  }

  private hello(ws: Peer, token: string, binary: boolean) {
    // Un hello per connessione (il client lo manda solo all'apertura): cambiando token
    // una connessione sola terrebbe in vita sessioni, e stanze con i loro bot, senza limite.
    if (ws.session) return;
    if (token.length < 16 || token.length > 64) return send(ws, { t: "error", code: "bad-token" });
    let session = this.sessions.get(token);
    if (session) {
      if (session.graceTimer) clearTimeout(session.graceTimer);
      session.graceTimer = null;
      if (session.ws && session.ws !== ws) session.ws.close(4000, "Session opened elsewhere");
    } else {
      session = { id: crypto.randomUUID().slice(0, 8), token, binary, ws: null, room: null, graceTimer: null };
      this.sessions.set(token, session);
    }
    session.binary = binary;
    session.ws = ws;
    ws.session = session;
    send(ws, { t: "welcome", id: session.id });

    // Riconnessione: si riprende il posto in partita.
    const room = session.room;
    const p = room?.player(session.id);
    if (room && p) {
      room.clearInputs(session.id);
      room.request({ type: "presence", id: session.id, away: false });
      send(ws, { t: "joined", room: room.info() });
    } else {
      session.room = null;
    }
  }

  private create(ws: Peer, session: Session, options: Creation) {
    const { kind, minutes, cpu, teamSize } = options;
    const name = cleanName(options.name);
    if (!name) return send(ws, { t: "error", code: "name-required" });
    const room = new Room(
      newCode((c) => this.rooms.has(c)),
      name,
      kind === "online" ? "online" : "local",
      ws.network.key,
      (MATCH_MINUTES as readonly number[]).includes(minutes) ? minutes : 3,
      session.id,
    );
    this.rooms.set(room.code, room);
    this.run();
    this.members.set(room, new Set());
    console.log(`# ${room.code} creata (${room.kind}, rete ${room.networkKey})`);
    this.enter(ws, session, room, name, options);
    if (!teamSize && cpu && BOT_LEVELS.includes(cpu)) {
      room.setBotLevel(cpu);
      const me = room.player(session.id);
      room.addBot(me?.team === "red" ? "blue" : "red");
      this.broadcastRoom(room);
    }
  }

  private joinByCode(ws: Peer, session: Session, rawName: string, rawCode: string) {
    const room = this.rooms.get(rawCode.trim().toUpperCase());
    if (!room) return send(ws, { t: "error", code: "room-not-found" });
    if (room.kind === "local" && room.networkKey !== ws.network.key) {
      return send(ws, { t: "error", code: "room-local-only" });
    }
    if (session.room === room) {
      room.clearInputs(session.id);
      return send(ws, { t: "joined", room: room.info() });
    }
    if (room.humans >= room.max) return send(ws, { t: "error", code: "room-full" });
    const name = cleanName(rawName);
    if (!name) return send(ws, { t: "error", code: "name-required" });
    this.enter(ws, session, room, name);
  }

  private enter(ws: Peer, session: Session, room: Room, name: string, setup?: Creation) {
    this.leave(session);
    session.room = room;
    room.add(session.id, name);
    if (setup?.teamSize) room.startTeams(setup.teamSize, setup.cpu);
    this.members.get(room)?.add(session);
    send(ws, { t: "joined", room: room.info() });
    this.broadcastRoom(room);
    console.log(`+ ${name} → ${room.code} (${room.state.players.length})`);
  }

  private leave(session: Session) {
    const room = session.room;
    if (!room) return;
    session.room = null;
    this.members.get(room)?.delete(session);
    room.remove(session.id);
    console.log(`- ${session.id} ← ${room.code} (${room.state.players.length})`);
    // Senza persone la stanza si chiude, anche se ci sono bot.
    if (room.humans === 0) {
      this.rooms.delete(room.code);
      this.members.delete(room);
      console.log(`# ${room.code} chiusa`);
    } else {
      this.broadcastRoom(room);
    }
  }

  private sendRooms(ws: Peer) {
    const { key, lan } = ws.network;
    const visible = [...this.rooms.values()]
      .filter((r) => r.kind === "local" && r.networkKey === key)
      .map((r) => r.summary());
    send(ws, { t: "rooms", rooms: visible, network: lan ? "lan" : "internet" });
  }

  private broadcastRoom(room: Room) {
    this.publish(room, JSON.stringify({ t: "room", room: room.info() } satisfies ServerMessage));
  }

  private publish(room: Room, data: string) {
    for (const session of this.members.get(room) ?? []) if (session.ws) deliver(session.ws, data);
  }
}

function send(ws: Peer, msg: ServerMessage) {
  deliver(ws, JSON.stringify(msg));
}

// Un socket chiuso durante un invio riguarda solo quella connessione.
function deliver(ws: Peer, data: string | ArrayBuffer) {
  try {
    ws.send(data);
  } catch (error) {
    console.error("Invio WebSocket fallito", error);
    try {
      ws.close(1011, "Send failed");
    } catch {
      // Il trasporto ha già chiuso il socket.
    }
  }
}

function cleanName(raw: unknown) {
  return String(raw ?? "").trim().slice(0, 16);
}

function clampAxis(n: unknown) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.max(-100, Math.min(100, v)) : 0;
}
