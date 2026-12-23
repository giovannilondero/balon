import { TICK_RATE } from "../shared/game.ts";
import { MAX_AHEAD } from "../shared/inputs.ts";

const RATE = TICK_RATE / 1000;
const MAX_LEAD = MAX_AHEAD - 3;
const WINDOW = 20;

/**
 * Stima il tick al quale arriverebbe un comando inviato ADESSO. Il pong
 * contiene il tick di ricezione sul server: non serve presumere che andata e
 * ritorno impieghino lo stesso tempo. Tutte le durate in ingresso sono in ms.
 */
export class MatchClock {
  private latest = -1;
  private receivedAt = 0;
  private offset = 0;
  private windowStart = 0;
  private fastest = -Infinity;
  private arrivals: number[] = [];
  private arrival: number | null = null;
  private shown: number | null = null;
  private shownAt = 0;
  private initialLead = 3;

  snapshot(tick: number, now: number, rtt: number | null) {
    if (tick <= this.latest) return false;
    const estimate = tick - now * RATE;
    if (this.latest < 0 || this.stalled(now)) {
      this.offset = estimate;
      this.windowStart = now;
      this.fastest = estimate;
      this.initialLead = rtt === null ? 3 : Math.min(MAX_LEAD, rtt * RATE);
      this.shown = null;
      this.arrivals = [];
      this.arrival = null;
    } else {
      // Tieni il campione meno ritardato in finestre di un secondo. Se il
      // server perde tick a causa di uno stallo, il vecchio massimo scade.
      this.fastest = Math.max(this.fastest, estimate);
      this.offset = Math.max(this.offset, estimate);
      if (now - this.windowStart >= 1000) {
        this.offset = this.fastest;
        this.fastest = -Infinity;
        this.windowStart = now;
      }
    }
    this.latest = tick;
    this.receivedAt = now;
    return true;
  }

  pong(sent: number, now: number, serverTick: number) {
    if (this.latest < 0 || this.stalled(now) || now - sent > 500 || now < sent) return;
    this.arrivals.push(serverTick - sent * RATE);
    if (this.arrivals.length > WINDOW) this.arrivals.shift();
    const sorted = [...this.arrivals].sort((a, b) => a - b);
    // A regime p95. Durante l'avvio basta un solo picco per falsare il max.
    // inputTick prenota già il tick successivo. Un altro tick di margine
    // ritarderebbe ogni tiro confermato anche con una connessione stabile.
    if (sorted.length >= 3) this.arrival = sorted[sorted.length - 2];
  }

  stalled(now: number) {
    return this.latest >= 0 && now - this.receivedAt > 300;
  }

  // Durante un blocco degli snapshot il tick mostrato resta fermo. Stima
  // comunque l'istante del comando, così il server riconosce i tap obsoleti.
  stalledInputTick(now: number) {
    return this.latest + Math.floor((now - this.receivedAt) * RATE) + 1;
  }

  private lead() {
    return this.arrival === null ? this.initialLead : Math.min(MAX_LEAD, Math.max(0, this.arrival - this.offset));
  }

  /** Campiona anche tra due frame: un click su uno schermo a 30 Hz non
   * deve ricevere per forza il tick del frame precedente. */
  inputTick(now: number) {
    if (this.latest < 0 || this.stalled(now)) return undefined;
    const target = this.shown === null
      ? now * RATE + this.offset + this.lead()
      : this.shown + Math.max(0, now - this.shownAt) * RATE;
    return Math.min(this.latest + MAX_AHEAD, Math.floor(target) + 1);
  }

  sample(now: number): number | null {
    if (this.latest < 0) return null;
    const lead = this.lead();
    const ideal = now * RATE + this.offset + lead;
    const limit = this.latest + Math.min(MAX_AHEAD, Math.ceil(lead) + 6);
    const elapsed = Math.max(0, now - this.shownAt) * RATE;
    if (this.shown === null || elapsed > MAX_AHEAD || ideal - this.shown > MAX_AHEAD) {
      this.shown = Math.min(ideal, limit);
    } else {
      const natural = this.shown + elapsed;
      // Raggiunge il nuovo anticipo senza riavvolgere la scena.
      const speedup = Math.max(-elapsed * 0.1, Math.min(elapsed * 0.15, ideal - natural));
      this.shown = Math.max(this.shown, Math.min(limit, natural + speedup));
    }
    this.shownAt = now;
    return this.shown;
  }
}
