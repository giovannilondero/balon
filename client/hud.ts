import { canSwitchTeam, MATCH_MINUTES, type Team } from "../shared/game.ts";
import { BOT_LEVELS, type BotLevel, type RoomInfo } from "../shared/protocol.ts";
import type { NetClient, RenderState } from "./net.ts";
import { $, chips, toast } from "./dom.ts";
import { t } from "./i18n.ts";
import { expand, onSoundChange, soundOn, toggleSound } from "./prefs.ts";

export const levelLabel = (level: BotLevel) => t(`level.${level}`);
export const minutesLabel = (n: number) => t("minutes", { n });

export class Hud {
  private hostMinutes = 3;
  private minuteChips;
  private levelChips;
  private text = new Map<string, string>();
  private active = new Map<string, string>();
  private activeCode: string | null = null;

  private readonly net: NetClient;

  constructor(net: NetClient, onLeave: () => void) {
    this.net = net;
    this.minuteChips = chips($("host-minutes"), MATCH_MINUTES, this.hostMinutes, minutesLabel, (m) => (this.hostMinutes = m));
    this.levelChips = chips($("bot-level"), BOT_LEVELS, "medium", levelLabel, (level) => net.send({ t: "botLevel", level }));
    $("bot-controls").addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-team]");
      if (!btn) return;
      net.send({ t: "bot", team: btn.dataset.team as Team, delta: btn.dataset.delta === "1" ? 1 : -1 });
    });
    $("start-btn").addEventListener("click", () => net.send({ t: "start", minutes: this.hostMinutes }));
    $("team-btn").addEventListener("click", () => net.send({ t: "team" }));
    $("leave-btn").addEventListener("click", onLeave);
    $("copy-link").addEventListener("click", () => this.share());

    const audio = $("room-audio");
    const syncAudio = (on: boolean) => {
      audio.setAttribute("aria-pressed", String(on));
      audio.setAttribute("aria-label", t(on ? "hud.audio.on" : "hud.audio.off"));
    };
    syncAudio(soundOn());
    onSoundChange(syncAudio);
    audio.addEventListener("click", () => toggleSound());
    $("room-full").setAttribute("aria-label", t("hud.fullscreen"));
    $("room-full").addEventListener("click", () => void expand());

    const link = $<HTMLInputElement>("share-link");
    link.addEventListener("click", () => link.select());
  }

  show(room: RoomInfo) {
    $("hud").hidden = false;
    this.active = new Map();
    this.activeCode = null;
    this.setRoom(room);
    this.hostMinutes = room.minutes;
    this.minuteChips.set(room.minutes);
  }

  hide() {
    const share = $<HTMLDialogElement>("share");
    if (share.open) share.close();
    $("hud").hidden = true;
  }

  setRoom(room: RoomInfo) {
    this.set("bots-red", String(room.bots.red));
    this.set("bots-blue", String(room.bots.blue));
    this.levelChips.set(room.botLevel);
    this.set("room-code", room.code);
    this.set("room-kind", t(room.kind === "local" ? "hud.kind.local" : "hud.kind.online"));

    const seats = $("seats");
    seats.toggleAttribute("hidden", !room.teamSize);
    if (room.teamSize) {
      const people = room.players - room.cpu;
      const humans = people === 1 ? t("hud.seats.people.one") : t("hud.seats.people.many", { n: people });
      const bots = room.cpu === 1 ? t("hud.seats.bot.one") : t("hud.seats.bots.many", { n: room.cpu });
      seats.textContent = t("hud.seats", { people: humans, bots });
    }

    const full = !!room.teamSize && room.cpu === 0;
    const invite = $<HTMLButtonElement>("copy-link");
    invite.disabled = full;
    invite.textContent = full ? t("hud.full") : t("hud.invite");
    invite.title = full ? t("error.room-full") : t("hud.invite.title");

    if (room.teamSize) {
      const current = new Map((room.roster ?? []).filter((p) => !p.bot).map((p) => [p.id, p.name]));
      if (this.activeCode === room.code) {
        for (const [id, name] of current) {
          if (id !== this.net.id && !this.active.has(id)) toast(t("hud.takeover", { name }), "info");
        }
        for (const [id, name] of this.active) {
          if (!current.has(id)) toast(t("hud.botBack", { name }), "info");
        }
      }
      this.active = current;
      this.activeCode = room.code;
    } else {
      this.active = new Map();
      this.activeCode = null;
    }
  }

  update(state: RenderState, room: RoomInfo | null, meId: string | null) {
    this.set("score-red", String(state.score[0]));
    this.set("score-blue", String(state.score[1]));

    const clock = $("clock");
    let clockText = t("clock.warmup");
    if (state.match === "running") clockText = state.golden ? t("clock.golden") : formatTime(state.time);
    else if (state.match === "ended") clockText = t("clock.final");
    this.set("clock", clockText);
    $("scoreboard").classList.toggle("wide", state.match !== "running" || state.golden);
    clock.classList.toggle("golden", state.match === "running" && state.golden);

    $("team-btn").toggleAttribute("disabled", meId === null || !canSwitchTeam(state.players, state.match, meId));

    this.set("notice", state.phase === "kickoff" ? t("hud.kickoff", { team: t(`team.${state.kickoffTeam}`) }) : "");
    const stalled = this.net.stalled;
    this.set("ping", stalled ? t("conn.sync") : this.net.ping === null ? "" : `${this.net.ping} ms`);
    $("ping").classList.toggle("stalled", stalled);

    const isHost = room !== null && room.hostId === meId;
    // A fine partita le scelte dell'host stanno nel riepilogo.
    const waiting = state.match === "warmup";
    $("host-panel").toggleAttribute("hidden", !(waiting && isHost));
    $("wait-host").toggleAttribute("hidden", !(waiting && !isHost));
    // Fuori dal riscaldamento i due riquadri sono nascosti: niente testi da comporre.
    if (!waiting) return;
    this.set("start-btn", t("hud.start"));
    const host = state.players.find((p) => p.id === room?.hostId);
    this.set("wait-host", t("hud.waitHost", { name: host?.name ?? t("hud.host") }));
  }

  goal(team: Team, scorerName: string | null, ownGoal: boolean) {
    const sub = scorerName ? (ownGoal ? t("banner.ownGoal", { name: scorerName }) : scorerName) : "";
    $("banner").classList.remove("show");
    $("live-goal").textContent = [t("banner.goal"), t(`team.${team}`), sub].join(" ");
  }

  start() {
    this.banner(t("banner.start"), "", "#fff");
  }

  golden() {
    this.banner(t("banner.golden"), t("banner.golden.sub"), "#ffe066");
  }

  private banner(title: string, sub: string, color: string) {
    const el = $("banner");
    $("banner-title").textContent = title;
    $("banner-title").style.color = color;
    $("banner-sub").textContent = sub;
    el.classList.remove("show");
    void el.offsetWidth; // riavvia l'animazione
    el.classList.add("show");
  }

  private async share() {
    const room = this.net.room;
    if (!room) return;
    const url = `${location.origin}${location.pathname}?p=${room.code}`;
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: "Balón", text: t("share.text"), url });
        return;
      }
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        toast(t("share.copied"), "info");
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
    // In http su LAN la clipboard API può mancare: mostriamo il link selezionato.
    if (this.net.room?.code !== room.code) return;
    const link = $<HTMLInputElement>("share-link");
    link.value = url;
    $("copy-link").blur();
    $<HTMLDialogElement>("share").showModal();
    link.select();
  }

  /** Scrive nel DOM solo se il testo cambia: update() gira a ogni frame. */
  private set(id: string, text: string) {
    if (this.text.get(id) === text) return;
    this.text.set(id, text);
    $(id).textContent = text;
  }
}

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
