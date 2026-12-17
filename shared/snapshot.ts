/**
 * Snapshot binario v1 per il WebSocket. Nomi, id e bot non viaggiano: arrivano con la
 * rosa (RoomInfo.roster) nei messaggi JSON della stanza, nello stesso ordine dei giocatori.
 *
 * Little endian. Intestazione (37 byte):
 *   u8 versione, u32 tick, f32×4 palla [x, y, vx, vy], u16×2 punteggio [rossi, blu],
 *   u8 flag (match 2 bit, phase 2 bit, kickoffTeam blu, golden, eventi), u16 phaseTimer,
 *   u32 timeLeft, u8 numero di giocatori, u32 versione della rosa.
 * Per giocatore (24 byte + 3 per comando futuro):
 *   f32×4 [x, y, vx, vy], i8×2 [mx, my], u8 flag (blu, kick, pk, ka, away), u32 ack (0 = assente),
 *   u8 numero di comandi futuri, poi per ciascuno u8 (delta tick | kick << 7), i8 mx, i8 my.
 * Coda facoltativa: gli eventi come JSON UTF-8, fino alla fine del messaggio.
 */
import { isGameEvent } from "./messages.ts";
import type { GameEvent, Team } from "./game.ts";
import type { RoomInfo, Snapshot, SnapshotPlayer } from "./protocol.ts";

export const SNAPSHOT_VERSION = 1;
const HEADER = 37;
const PLAYER = 24;
const FUTURE = 3;
const MAX_DELTA = 121;

const MATCHES: Snapshot["match"][] = ["warmup", "running", "ended"];
const PHASES: Snapshot["phase"][] = ["kickoff", "play", "goal"];
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export function encodeSnapshot(s: Snapshot, rosterVersion = 0): ArrayBuffer {
  const events = s.events.length > 0 ? encoder.encode(JSON.stringify(s.events)) : null;
  let size = HEADER + (events?.length ?? 0);
  for (const p of s.players) size += PLAYER + FUTURE * (p.future?.length ?? 0);
  if (s.players.length > 255) throw new RangeError("too many players");

  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  let o = 0;
  const u8 = (n: number) => v.setUint8(o++, n);
  const i8 = (n: number) => v.setInt8(o++, n);
  const u16 = (n: number) => (v.setUint16(o, n, true), (o += 2));
  const u32 = (n: number) => (v.setUint32(o, n, true), (o += 4));
  const f32 = (n: number) => (v.setFloat32(o, n, true), (o += 4));

  u8(SNAPSHOT_VERSION);
  u32(s.tick);
  s.ball.forEach(f32);
  u16(s.score[0]);
  u16(s.score[1]);
  u8(
    MATCHES.indexOf(s.match) |
      (PHASES.indexOf(s.phase) << 2) |
      (s.kickoffTeam === "blue" ? 16 : 0) |
      (s.golden ? 32 : 0) |
      (events ? 64 : 0),
  );
  u16(s.phaseTimer);
  u32(s.timeLeft);
  u8(s.players.length);
  u32(rosterVersion);
  for (const p of s.players) {
    f32(p.x);
    f32(p.y);
    f32(p.vx);
    f32(p.vy);
    i8(p.i[0]);
    i8(p.i[1]);
    u8((p.team === "blue" ? 1 : 0) | (p.i[2] ? 2 : 0) | (p.pk ? 4 : 0) | (p.ka ? 8 : 0) | (p.away ? 16 : 0));
    u32(p.ack ?? 0);
    const future = p.future ?? [];
    if (future.length > 255) throw new RangeError("too many future commands");
    u8(future.length);
    for (const [delta, mx, my, kick] of future) {
      if (!(delta >= 1 && delta <= MAX_DELTA)) throw new RangeError(`bad future delta ${delta}`);
      u8(delta | (kick ? 128 : 0));
      i8(mx);
      i8(my);
    }
  }
  if (events) new Uint8Array(buf, o).set(events);
  return buf;
}

/** null se il messaggio è malformato o non corrisponde alla rosa. */
export function decodeSnapshot(data: ArrayBuffer, roster: RoomInfo["roster"], rosterVersion = 0): Snapshot | null {
  if (!roster || data.byteLength < HEADER) return null;
  const v = new DataView(data);
  let o = 0;
  const u8 = () => v.getUint8(o++);
  const u16 = () => ((o += 2), v.getUint16(o - 2, true));
  const u32 = () => ((o += 4), v.getUint32(o - 4, true));
  const f32 = () => ((o += 4), v.getFloat32(o - 4, true));
  const cmd = () => {
    const n = v.getInt8(o++);
    if (n < -100 || n > 100) throw new RangeError("bad command");
    return n;
  };

  try {
    if (u8() !== SNAPSHOT_VERSION) return null;
    const tick = u32();
    const ball: Snapshot["ball"] = [f32(), f32(), f32(), f32()];
    const score: Snapshot["score"] = [u16(), u16()];
    const flags = u8();
    const match = MATCHES[flags & 3];
    const phase = PHASES[(flags >> 2) & 3];
    if (!match || !phase || flags & 128) return null;
    const phaseTimer = u16();
    const timeLeft = u32();
    const count = u8();
    if (u32() !== rosterVersion || count !== roster.length || !ball.every(Number.isFinite)) return null;

    const players: SnapshotPlayer[] = roster.map(({ id, name, bot }) => {
      const x = f32(), y = f32(), vx = f32(), vy = f32();
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vx) || !Number.isFinite(vy)) throw new RangeError("bad disc");
      const i: SnapshotPlayer["i"] = [cmd(), cmd(), 0];
      const pf = u8();
      if (pf & ~31) throw new RangeError("bad player flags");
      i[2] = pf & 2 ? 1 : 0;
      const p: SnapshotPlayer = {
        id, name, bot, x, y, vx, vy, i,
        team: pf & 1 ? "blue" : "red",
        pk: !!(pf & 4),
        ka: !!(pf & 8),
        away: !!(pf & 16),
      };
      const ack = u32();
      if (ack) p.ack = ack;
      const n = u8();
      if (n) {
        p.future = [];
        for (let k = 0; k < n; k++) {
          const b = u8();
          const delta = b & 127;
          if (delta < 1 || delta > MAX_DELTA) throw new RangeError("bad future delta");
          p.future.push([delta, cmd(), cmd(), b & 128 ? 1 : 0]);
        }
      }
      return p;
    });

    let events: GameEvent[] = [];
    if (flags & 64) {
      events = JSON.parse(decoder.decode(new Uint8Array(data, o)));
      if (!Array.isArray(events) || events.length === 0 || !events.every(isGameEvent)) return null;
    } else if (o !== data.byteLength) return null;

    const kickoffTeam: Team = flags & 16 ? "blue" : "red";
    return { t: "snap", tick, ball, players, score, match, phase, phaseTimer, kickoffTeam, timeLeft, golden: !!(flags & 32), events };
  } catch {
    // Messaggio troncato, comando fuori scala, UTF-8 o JSON non validi.
    return null;
  }
}
