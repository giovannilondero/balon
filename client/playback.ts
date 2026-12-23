import { Vec2 } from "@typeonce/ritmo-math";
import { nearContact, PLAYBACK_ADJUSTMENT, SNAPSHOT_EVERY } from "../shared/cadence.ts";
import { BALL, KICK_DIST, PLAYER, TICK_RATE } from "../shared/game.ts";
import type { Snapshot } from "../shared/protocol.ts";
import type { RenderState } from "./predict.ts";

const RATE = TICK_RATE / 1000;
// Velocità di regime più un margine per recuperare una correzione.
const RECOVERY_SPEED = PLAYER.accel / (1 - PLAYER.damping) * 1.4;
const BLEND_DISTANCE = 90;
const WINDOW = 64;
const HISTORY = 30;

/**
 * Il tempo dei comandi stima il futuro. Per mostrare un contrasto serve invece
 * la coppia di stati confermati che contiene l'istante da disegnare.
 */
export class Playback {
  private frames: Snapshot[] = [];
  private offsets: number[] = [];
  private offset = 0;
  private shown: number | null = null;
  private shownAt = 0;
  private buffered = false;
  private consecutive = 0;
  private fast = false;
  private previous?: RenderState;

  receive(snap: Snapshot, now: number) {
    const last = this.frames.at(-1);
    if (last && snap.tick <= last.tick) return;
    if (last) {
      // Riduci il margine solo dopo tre invii consecutivi. Un buco nei tick
      // ripristina il margine. In uscita sfrutta la coda a 60 Hz del server
      // per ricostruire il buffer prima del primo intervallo lungo.
      this.consecutive = snap.tick === last.tick + 1 ? this.consecutive + 1 : 0;
      this.fast = this.consecutive >= 3 && nearContact(snap.players, snap.ball[0], snap.ball[1], this.fast ? 0 : 4);
      const interval = this.fast ? 1 : SNAPSHOT_EVERY;
      this.offsets.push(snap.tick - now * RATE);
      if (this.offsets.length > WINDOW) this.offsets.shift();
      const sorted = [...this.offsets].sort((a, b) => a - b);
      // Un singolo pacchetto in forte ritardo non rallenta i due secondi seguenti.
      this.offset = this.buffered
        ? sorted[Math.floor(sorted.length / 32)] - interval
        : last.tick - now * RATE;
    } else {
      this.offset = snap.tick - now * RATE - SNAPSHOT_EVERY;
    }
    this.frames.push(snap);
    while (this.frames[0].tick < snap.tick - HISTORY) this.frames.shift();
  }

  sample(now: number, predicted: RenderState, meId: string | null) {
    const latest = this.frames.at(-1)!;
    const ideal = Math.min(latest.tick, now * RATE + this.offset);
    const elapsed = Math.max(0, now - this.shownAt) * RATE;
    // Un pacchetto in ritardo può fermare la lettura, mai invertire il moto
    // o far saltare in un frame tutti i tick arrivati insieme.
    if (!this.buffered || this.shown === null || elapsed > HISTORY || this.shown < this.frames[0].tick) {
      this.shown = Math.max(this.frames[0].tick, ideal);
      this.buffered = ideal >= this.frames[0].tick;
    } else {
      const tolerance = elapsed * PLAYBACK_ADJUSTMENT;
      const advance = Math.min(elapsed + tolerance, Math.max(elapsed - tolerance, ideal - this.shown));
      this.shown = Math.min(latest.tick, this.shown + advance);
    }
    this.shownAt = now;
    const tick = this.shown;
    while (this.frames.length > 1 && this.frames[1].tick <= tick) this.frames.shift();
    const [a, b = a] = this.frames;
    // Al riposizionamento la palla non attraversa il campo dalla rete al centro.
    const reset = repositioned(a, b);
    const prior = this.previous && !repositioned(this.previous, a) ? this.previous.players : [];
    const fraction = a === b || reset ? 0 : (tick - a.tick) / (b.tick - a.tick);
    const ball = fraction ? ballAt(a, b, tick) : { x: a.ball[0], y: a.ball[1] };

    // Il giocatore locale risponde agli input anche a contatto. Solo gli altri
    // dischi si allineano al tempo della palla in prossimità del contrasto.
    const players = predicted.players.map((p, i) => {
      const from = a.players[i]?.id === p.id ? a.players[i] : a.players.find(q => q.id === p.id);
      if (!from || from.team !== p.team) return p;
      if (reset || a.match !== predicted.match || (a.phase === "goal" && predicted.phase !== "goal")) {
        return { ...p, x: from.x, y: from.y };
      }
      const to = b.players[i]?.id === p.id ? b.players[i] : b.players.find(q => q.id === p.id);
      const real = to && to.team === p.team ? Vec2.lerp(from, to, fraction) : from;
      const previous = prior[i]?.id === p.id ? prior[i] : prior.find(q => q.id === p.id);
      const continuous = previous?.team === p.team && previous.away === p.away;
      if (p.id === meId) {
        // La simulazione locale può già aver spinto il pallone. Limita solo
        // l'avanzamento nella palla visibile, lasciando libero il movimento
        // laterale. La normale confermata resta stabile anche in uno sprint.
        // Al distacco recupera senza scattare fino alla posizione predetta.
        const target = continuous && Vec2.distance(previous, p) < 60 ? Vec2.moveToward(previous, p, elapsed * RECOVERY_SPEED) : p;
        const position = outsideBall(target, real, ball);
        return { ...p, x: position.x, y: position.y };
      }
      const distance = Math.min(Vec2.distance(real, ball), Vec2.distance(p, ball));
      const t = Math.max(0, (distance - KICK_DIST) / BLEND_DISTANCE);
      // Una sterzata tardiva può smentire tutta la previsione. Limita
      // l'anticipo a un raggio e distribuisci il recupero su più frame.
      // Al contatto conta sempre la posizione confermata con la palla.
      const ahead = Vec2.moveToward(real, p, PLAYER.r);
      const target = t >= 1 ? ahead : Vec2.lerp(real, ahead, t * t * (3 - 2 * t));
      const pos = continuous ? Vec2.moveToward(previous, target, elapsed * RECOVERY_SPEED) : target;
      const { x, y } = Vec2.moveToward(real, pos, PLAYER.r * Math.min(1, t));
      return { ...p, x, y };
    });
    const frame: RenderState = {
      players, ball, score: a.score, match: a.match, phase: a.phase, kickoffTeam: a.kickoffTeam,
      time: Math.ceil(a.timeLeft / TICK_RATE), golden: a.golden,
    };
    this.previous = frame;
    return { tick, frame };
  }
}

function repositioned(a: Pick<RenderState, "phase" | "match">, b: Snapshot) {
  return b.match !== "ended" && (a.match !== b.match || (a.phase === "goal" && b.phase !== "goal"));
}

// Mantieni la componente laterale e correggi solo la parte di corsa che
// entra nel cerchio. Passando accanto al pallone non si devia dalla retta.
function outsideBall(target: Vec2.Vec2, real: Vec2.Vec2, ball: Vec2.Vec2) {
  const radius = PLAYER.r + BALL.r;
  const delta = Vec2.subtract(target, ball);
  if (Vec2.dot(delta, delta) >= radius * radius) return target;
  const normal = Vec2.normalizeOr(Vec2.subtract(real, ball), { x: 1, y: 0 });
  const side = Vec2.dot(delta, Vec2.perpendicular(normal));
  const contact = Math.sqrt(Math.max(0, radius * radius - side * side));
  return Vec2.add(target, Vec2.scale(normal, contact - Vec2.dot(delta, normal)));
}

// Ogni calcio registra la palla PRIMA dell'impulso. Se lo snapshot copre più
// tick, il tratto del tiro inizia lì. Più calci allo stesso tick hanno un unico
// punto di contatto e una sola risultante, già calcolata dalla simulazione.
function ballAt(a: Snapshot, b: Snapshot, tick: number) {
  let start = a.tick;
  let from = { x: a.ball[0], y: a.ball[1] };
  for (const e of b.events) {
    if (e.type !== "kick" || e.tick - 1 <= start) continue;
    const contact = e.tick - 1;
    const point = { x: e.x, y: e.y };
    if (tick <= contact) return Vec2.lerp(from, point, (tick - start) / (contact - start));
    start = contact;
    from = point;
  }
  return Vec2.lerp(from, { x: b.ball[0], y: b.ball[1] }, (tick - start) / (b.tick - start));
}
