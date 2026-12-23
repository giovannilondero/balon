import { nearContact, CONTACT_TAIL } from "../shared/cadence.ts";
import { MAX_PLAYERS, type GameEvent, type Input, type Team } from "../shared/game.ts";
import { createSimulation, type StateView } from "../shared/sim/index.ts";
import type { Intent } from "../shared/sim/schema.ts";
import { enqueue, type Command } from "../shared/inputs.ts";
import type { BotLevel, RoomInfo, RoomKind, RoomSummary, Snapshot } from "../shared/protocol.ts";
import { botName, isBotId, newBotId } from "./bot.ts";

// Oltre 200 ms di ritardo conta solo il livello corrente, non i tap arretrati.
const STALE_TICKS = 12;
// Niente lettere/cifre ambigue (0/O, 1/I/L).
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export class Room {
  private readonly sim: ReturnType<typeof createSimulation>;
  get state(): StateView { return this.sim.view().state; }
  get botLevel() { return this.sim.view().level; }
  hostId: string;
  rosterVersion = 0;
  private events: GameEvent[] = [];
  private urgent = false;
  private fastUntil = 0;
  /** Comandi arrivati in anticipo, ognuno col tick da cui vale. */
  private queued = new Map<string, Command[]>();
  private applied = new Map<string, number>();
  /** Una CPU per posto fisso, con la propria identità anche dopo più cambi. */
  private slots?: { id: string; name: string; cpuTeam: Team }[];

  readonly code: string;
  readonly hostName: string;
  readonly kind: RoomKind;
  /** Rete di chi l'ha creata: per le partite locali è l'unica ammessa. */
  readonly networkKey: string;
  minutes: number;

  constructor(
    code: string, hostName: string, kind: RoomKind, networkKey: string, minutes: number, hostId: string,
    sim = createSimulation(crypto.getRandomValues(new Uint32Array(1))[0]),
  ) {
    this.sim = sim;
    this.code = code;
    this.hostName = hostName;
    this.kind = kind;
    this.networkKey = networkKey;
    this.minutes = minutes;
    this.hostId = hostId;
  }

  request(intent: Intent) {
    if (this.slots && intent.type === "team") return;
    if (this.slots && intent.type === "presence") this.urgent = true;
    const before = this.state.players;
    this.sim.request(intent);
    const after = this.state.players;
    if (after.length !== before.length || after.some((p, i) => p.id !== before[i].id)) {
      this.rosterVersion++;
      if (this.slots) this.urgent = true;
    }
    this.collectEvents();
  }

  private collectEvents() {
    this.events.push(...this.sim.events());
  }

  get max() { return this.slots?.length ?? MAX_PLAYERS; }

  get full() {
    return this.state.players.length >= this.max;
  }

  /** Giocatori umani (connessi o in attesa di riconnessione). */
  get humans() {
    return this.state.players.length - this.sim.view().bots.length;
  }

  /** L'host occupa già il primo posto rosso. Completa la rosa prima di annunciarla. */
  startTeams(size: number, level: BotLevel = "medium") {
    this.setBotLevel(level);
    const prefix = newBotId();
    this.slots = Array.from({ length: 2 * size }, (_, i) => {
      const cpuTeam: Team = i % 2 ? "blue" : "red";
      const name = botName(cpuTeam, i ? Math.ceil(i / 2) : size);
      return { id: `${prefix}-${i}`, name, cpuTeam };
    });
    for (const bot of this.slots.slice(1)) this.request({ type: "join", ...bot });
    this.request({ type: "start", minutes: this.minutes });
  }

  add(id: string, name: string) {
    // Se è piena di CPU, un bot lascia il posto a una persona.
    if (this.full) {
      const counts = this.botCounts();
      const team = counts.red >= counts.blue ? "red" : "blue";
      if (this.slots) {
        const bot = this.slots.find(b => b.cpuTeam === team && this.isBot(b.id));
        if (bot) this.request({ type: "join", id, name, replace: bot.id });
        return;
      }
      if (counts.red + counts.blue > 0) this.removeBot(team);
    }
    this.request({ type: "join", id, name });
  }

  /** Rimuove il giocatore; se era l'host passa il ruolo a un'altra persona. */
  remove(id: string) {
    const bot = this.slots?.[this.state.players.findIndex(p => p.id === id)];
    if (bot && this.humans > 1) this.request({ type: "join", ...bot, replace: id });
    else this.request({ type: "leave", id });
    this.clearInputs(id);
    if (this.hostId === id) {
      const people = this.state.players.filter((p) => !this.isBot(p.id));
      const next = people.find((p) => !p.away) ?? people[0];
      if (next) this.hostId = next.id;
    }
  }

  addBot(team: Team) {
    if (this.slots || this.full) return;
    const id = newBotId();
    this.request({ type: "join", id, name: botName(team, this.botCounts()[team] + 1), cpuTeam: team });
  }

  removeBot(team: Team) {
    if (this.slots) return;
    const bot = this.state.players.findLast((p) => p.team === team && this.isBot(p.id));
    if (!bot) return;
    this.request({ type: "leave", id: bot.id });
  }

  setBotLevel(level: BotLevel) {
    this.request({ type: "level", level });
  }

  botCounts(): Record<Team, number> {
    const counts = { red: 0, blue: 0 };
    for (const p of this.state.players) if (this.isBot(p.id)) counts[p.team]++;
    return counts;
  }

  /** Il comando vale dal tick `tick` (il client lo sta già mostrando); senza tick, o in ritardo, dal prossimo. */
  queueInput(id: string, input: Input, tick: unknown, seq = 0, asap = false) {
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
    // enqueue conserva l'ordine degli input e separa pressione e rilascio
    // anche quando il client richiede il primo tick libero.
    const immediate = asap && previous && previous.kick !== input.kick;
    enqueue(queue, { tick: immediate ? next : at, input, seq }, this.state.tick);
    this.queued.set(id, queue);
  }

  clearInputs(id: string) {
    this.queued.delete(id);
    this.applied.delete(id);
  }

  isBot(id: string) {
    return this.sim.view().bots.includes(id);
  }

  player(id: string) {
    return this.state.players.find((p) => p.id === id);
  }

  /** Avanza di un tick. Restituisce true se la partita è appena finita. */
  tick() {
    const next = this.state.tick + 1;
    for (const [id, queue] of this.queued) {
      while (queue.length && queue[0].tick <= next) {
        const { input, seq } = queue.shift()!;
        if (seq) this.applied.set(id, seq);
        this.sim.input(id, input);
      }
      if (!queue.length) this.queued.delete(id);
    }
    const match = this.state.match;
    const ball = this.state.ball;
    this.sim.tick();
    // Conferma anche gli urti senza evento (sponde, deviazioni di corpo).
    // Il client deve poter distinguere il rimbalzo dal tratto in volo libero.
    const after = this.state.ball;
    if (after.x !== ball.x + ball.vx || after.y !== ball.y + ball.vy) this.urgent = true;
    this.collectEvents();
    if (nearContact(this.state.players, after.x, after.y)) this.fastUntil = next + CONTACT_TAIL;
    return match === "running" && this.state.match === "ended";
  }

  get needsSnapshot() {
    return this.urgent || this.events.length > 0 || this.state.tick < this.fastUntil;
  }

  summary(): RoomSummary {
    return {
      code: this.code,
      host: this.hostName,
      kind: this.kind,
      players: this.state.players.length,
      cpu: this.sim.view().bots.length,
      max: this.max,
      ...(this.slots && { teamSize: this.max / 2 }),
      match: this.state.match,
    };
  }

  info(): RoomInfo {
    const last = this.state.summary;
    return {
      ...this.summary(),
      rosterVersion: this.rosterVersion,
      roster: this.state.players.map(({ id, name }) => ({ id, name, bot: this.isBot(id) })),
      hostId: this.hostId,
      minutes: this.minutes,
      bots: this.botCounts(),
      botLevel: this.botLevel,
      lastMatch: last && {
        ...last, score: [...last.score], goals: [...last.goals],
        players: last.players.map((p) => ({ ...p, bot: isBotId(p.id) })),
      },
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
        bot: this.isBot(p.id),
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
