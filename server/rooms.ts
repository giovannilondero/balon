import {
  addPlayer,
  createState,
  MAX_PLAYERS,
  removePlayer,
  step,
  type GameEvent,
  type GameState,
  type Input,
  type Team,
} from "../shared/game.ts";
import { enqueue, type Command } from "../shared/inputs.ts";
import type { RoomInfo, RoomKind, RoomSummary, Snapshot } from "../shared/protocol.ts";
import { BotBrain, botName, isBotId, newBotId, type BotLevel } from "./bot.ts";

// Oltre 200 ms di ritardo conta solo il livello corrente, non i tap arretrati.
const STALE_TICKS = 12;
// Niente lettere/cifre ambigue (0/O, 1/I/L).
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export class Room {
  readonly state: GameState = createState();
  hostId: string;
  rosterVersion = 0;
  botLevel: BotLevel = "medium";
  private events: GameEvent[] = [];
  private urgent = false;
  private bots = new Map<string, BotBrain>();
  /** Comandi arrivati in anticipo, ognuno col tick da cui vale. */
  private queued = new Map<string, Command[]>();
  private applied = new Map<string, number>();

  readonly code: string;
  readonly hostName: string;
  readonly kind: RoomKind;
  /** Rete di chi l'ha creata: per le partite locali è l'unica ammessa. */
  readonly networkKey: string;
  minutes: number;

  constructor(code: string, hostName: string, kind: RoomKind, networkKey: string, minutes: number, hostId: string) {
    this.code = code;
    this.hostName = hostName;
    this.kind = kind;
    this.networkKey = networkKey;
    this.minutes = minutes;
    this.hostId = hostId;
  }

  get full() {
    return this.state.players.length >= MAX_PLAYERS;
  }

  /** Giocatori umani (connessi o in attesa di riconnessione). */
  get humans() {
    return this.state.players.filter((p) => !this.bots.has(p.id)).length;
  }

  add(id: string, name: string) {
    // Se è piena di CPU, un bot lascia il posto a una persona.
    if (this.full) {
      const counts = this.botCounts();
      if (counts.red + counts.blue > 0) this.removeBot(counts.red >= counts.blue ? "red" : "blue");
    }
    this.rosterVersion++;
    addPlayer(this.state, id, name);
  }

  /** Rimuove il giocatore; se era l'host passa il ruolo a un'altra persona. */
  remove(id: string) {
    this.rosterVersion++;
    removePlayer(this.state, id);
    this.clearInputs(id);
    if (this.hostId === id) {
      const people = this.state.players.filter((p) => !this.bots.has(p.id));
      const next = people.find((p) => !p.away) ?? people[0];
      if (next) this.hostId = next.id;
    }
  }

  addBot(team: Team) {
    if (this.full) return;
    const id = newBotId();
    this.rosterVersion++;
    addPlayer(this.state, id, botName(team, this.botCounts()[team] + 1), team);
    this.bots.set(id, new BotBrain(id, this.botLevel));
  }

  removeBot(team: Team) {
    const bot = this.state.players.findLast((p) => p.team === team && this.bots.has(p.id));
    if (!bot) return;
    this.rosterVersion++;
    removePlayer(this.state, bot.id);
    this.bots.delete(bot.id);
  }

  setBotLevel(level: BotLevel) {
    this.botLevel = level;
    for (const brain of this.bots.values()) brain.level = level;
  }

  botCounts(): Record<Team, number> {
    const counts = { red: 0, blue: 0 };
    for (const p of this.state.players) if (this.bots.has(p.id)) counts[p.team]++;
    return counts;
  }

  /** Il comando vale dal tick `tick` (il client lo sta già mostrando); senza tick, o in ritardo, dal prossimo. */
  queueInput(id: string, input: Input, tick: unknown, seq = 0) {
    const next = this.state.tick + 1;
    const at = typeof tick === "number" && Number.isInteger(tick) ? tick : next;
    const queue = this.queued.get(id) ?? [];
    const lastSeq = queue.at(-1)?.seq ?? this.applied.get(id) ?? 0;
    if (seq && seq <= lastSeq) return;
    if (typeof tick === "number" && next - tick > STALE_TICKS) queue.length = 0;
    const previous = queue.at(-1)?.input ?? this.player(id)?.input;
    // Un cambio netto di direzione o un tiro può servire agli altri subito.
    // Il rumore del joystick non deve raddoppiare la frequenza degli snapshot.
    if (previous) {
      const change = Math.abs(input.mx - previous.mx) + Math.abs(input.my - previous.my);
      if (previous.kick !== input.kick || change >= 80) this.urgent = true;
    }
    enqueue(queue, { tick: at, input, seq }, this.state.tick);
    this.queued.set(id, queue);
  }

  clearInputs(id: string) {
    this.queued.delete(id);
    this.applied.delete(id);
  }

  isBot(id: string) {
    return this.bots.has(id);
  }

  player(id: string) {
    return this.state.players.find((p) => p.id === id);
  }

  /** Avanza di un tick. Restituisce true se la partita è appena finita. */
  tick() {
    const next = this.state.tick + 1;
    for (const [id, queue] of this.queued) {
      const p = this.player(id);
      while (queue.length && queue[0].tick <= next) {
        const { input, seq } = queue.shift()!;
        if (seq) this.applied.set(id, seq);
        if (p) p.input = input;
      }
      if (!queue.length) this.queued.delete(id);
    }
    for (const brain of this.bots.values()) {
      const p = this.player(brain.id);
      if (p) brain.update(this.state, p);
    }
    const summary = this.state.summary;
    step(this.state, this.events);
    return this.state.summary !== summary;
  }

  /** Eventi generati fuori dalla simulazione (es. fischio d'inizio). */
  push(event: GameEvent) {
    this.events.push(event);
  }

  get needsSnapshot() {
    return this.urgent || this.events.length > 0;
  }

  summary(): RoomSummary {
    return {
      code: this.code,
      host: this.hostName,
      kind: this.kind,
      players: this.state.players.length,
      cpu: this.bots.size,
      max: MAX_PLAYERS,
      match: this.state.match,
    };
  }

  info(): RoomInfo {
    const last = this.state.summary;
    return {
      ...this.summary(),
      rosterVersion: this.rosterVersion,
      roster: this.state.players.map(({ id, name }) => ({ id, name, bot: this.bots.has(id) })),
      hostId: this.hostId,
      minutes: this.minutes,
      bots: this.botCounts(),
      botLevel: this.botLevel,
      lastMatch: last && { ...last, players: last.players.map((p) => ({ ...p, bot: isBotId(p.id) })) },
    };
  }

  snapshot(): Snapshot {
    const s = this.state;
    const { ball } = s;
    const snap: Snapshot = {
      t: "snap",
      tick: s.tick,
      ball: [ball.x, ball.y, ball.vx, ball.vy],
      players: s.players.map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        i: [p.input.mx, p.input.my, p.input.kick ? 1 : 0],
        pk: p.prevKick,
        ack: this.applied.get(p.id) ?? 0,
        // Ai compagni e agli avversari bastano i prossimi quattro tick.
        future: this.queued.get(p.id)
          ?.filter(({ tick }) => tick - s.tick <= 4)
          .map(({ tick, input }) => [tick - s.tick, input.mx, input.my, input.kick ? 1 : 0]),
        ka: p.kickArmed,
        away: p.away,
        bot: this.bots.has(p.id),
      })),
      score: [s.score.red, s.score.blue],
      match: s.match,
      phase: s.phase,
      phaseTimer: s.phaseTimer,
      kickoffTeam: s.kickoffTeam,
      timeLeft: s.timeLeft,
      golden: s.golden,
      events: this.events,
    };
    this.events = [];
    this.urgent = false;
    return snap;
  }
}

export function newCode(taken: (code: string) => boolean) {
  for (;;) {
    let code = "";
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!taken(code)) return code;
  }
}
