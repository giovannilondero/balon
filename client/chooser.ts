import { BOT_LEVELS, MATCH_MINUTES } from "../shared/game.ts";
import type { ClientMessage, RoomInfo, RoomSummary } from "../shared/protocol.ts";
import { $, toast } from "./dom.ts";
import { formation, icon } from "./formation.ts";
import { lang, setLang, t } from "./i18n.ts";
import type { LocalMode, LocalSetup } from "./local-match.ts";
import type { ConnectionStatus, NetClient } from "./net.ts";
import { expand, prepare, soundOn, toggleSound } from "./prefs.ts";
import { roomCode } from "./room-code.ts";

const it = lang === "it";
const say = (a: string, b: string) => it ? a : b;
const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
const heading = say("Con chi giochi?", "Who are you playing with?");
const options = [
  ["solo", "solo", say("Da solo", "Solo"), say("CPU o allenamento", "Play the CPU or practise")],
  ["duo", "duo", say("In due", "Two players"), say("Sullo stesso PC", "On the same computer")],
  ["friends", "world", say("Con amici", "With friends"), say("Codice, link o LAN", "Code, link or LAN")],
] as const;
const titles = {
  solo: say("Contro la CPU", "Play the CPU"),
  duo: say("In due sullo stesso PC", "Two players on one PC"),
  friends: say("Con amici", "With friends"),
  watch: say("CPU contro CPU", "CPU vs CPU")
};
const skills = it ? ["Facile", "Media", "Difficile"] : ["Easy", "Medium", "Hard"];
type Mode = keyof typeof titles;
type Page = Mode | "home" | "join" | "help";
type Request = Extract<ClientMessage, { t: "create" | "join" | "list" }>;
const back = (title: string) => `<div class="topline"><button type="button" class="back" data-do="back">
  ${icon("left")}${title}</button><span class="stamp"><i></i>Balón</span></div>`;
const play = (title: string) => `<button type="submit" class="primary" data-do="play">${title}${icon("arrow")}</button>`;
const nameField = `<label class="player">${say("Nome", "Name")}<input id="player-name" autocapitalize="words"
  autocomplete="nickname" maxlength="16" spellcheck="false" placeholder="${say("Il tuo nome", "Your name")}"></label>`;
function row(key: string, label: string, value: string) {
  const edge = (dir: string, name: string, glyph: "left" | "right") =>
    `<button type="button" data-do="${key}${dir}" aria-label="${name} · ${label}">${icon(glyph)}</button>`;
  return `<div class="rule"><span>${label}</span><div class="value">
    ${edge("-", say("Riduci","Decrease"), "left")}<b>${value}</b>${edge("+", say("Aumenta","Increase"), "right")}
  </div></div>`;
}

function startScreen() {
  const tool = (id: string, label: string, body: string, state = "") =>
    `<button data-do="${id}" aria-label="${label}" title="${label}" ${state}>${body}</button>`;
  return `<div class="welcome">
    <div class="topline">
      <div class="logo" role="img" aria-label="Balón"><span><i></i></span>Bal<em>o</em>n</div>
      <div class="tools">
        ${tool("lang", it ? "IT · Passa all’inglese" : "EN · Switch to Italian", it ? "IT" : "EN")}
        ${tool("audio", say("Audio","Sound"), icon(soundOn() ? "sound" : "mute"), `aria-pressed="${soundOn()}"`)}
        ${tool("help", say("Comandi", "Controls"), icon("keyboard"))}
        ${tool("full", say("Schermo intero", "Full screen"), icon("full"))}
      </div>
    </div>
    <div><h1>${heading}</h1>
      <div class="paths">${options.map(([id, glyph, title, caption]) =>
        `<button class="path" data-do="${id}">${icon(glyph)}<span>${title}</span>${caption}</button>`).join("")}</div>
      <div class="footline"><button class="link" data-do="watch">${icon("more")}${say("Guarda CPU contro CPU","Watch CPU vs CPU")}</button>
        <span>${say("Frecce","Arrows")} · ${say("Scegli","Select")}</span><span> ${say("Invio","Enter")} · ${say("Conferma","Confirm")}</span></div>
    </div>
  </div>`;
}

function setup(mode: Mode, size: number, skill: number, minutes: number, lan: boolean) {
  const friends = mode === "friends";
  const people = mode === "duo" ? 2 : mode === "watch" ? 0 : 1;
  const hints = {
    friends: say("Chi entra prende il posto di un bot.", "Each friend takes over from a bot."),
    duo: say("P1 usa WASD e Spazio. P2 usa frecce e Invio.", "P1 uses WASD and Space. P2 uses arrows and Enter."),
    solo: say("Giochi con i rossi. La CPU controlla gli altri.", "You play for red. The CPU controls everyone else."),
    watch: say("Entrambe le squadre sono controllate dalla CPU.", "The CPU controls both teams.")
  };
  return `<div class="draft">${back(heading)}
    <div class="topline"><h1>${titles[mode]}</h1>
      ${friends ? `<button data-do="join">${icon("enter")}${say("Ho un codice", "I have a code")}</button>` : ""}
    </div>
    <div class="columns"><form novalidate>
      ${friends ? nameField : ""}
      ${row("size", say("Squadre","Team size"), `${size} ${say("contro","vs")} ${size}`)}
      ${size*2 > people ? row("skill", say("Difficoltà bot","Bot difficulty"), skills[skill]) : ""}
      ${row("minutes", say("Durata","Length"), minutes + " min")}
      ${friends ? `<div class="rule"><button type="button" class="link" data-do="lan" aria-pressed="${lan}">
        ${icon(lan ? "lan" : "world")}${lan ? say("Visibile in LAN","Visible on LAN") : say("Con invito","Invite only")}${icon("edit")}</button></div>` : ""}
      <p class="hint">${hints[mode]}${friends ? '<small id="server-reach"></small>' : ""}</p><p class="error" role="alert"></p>
      ${play(mode === "watch" ? say("Guarda", "Watch") : say("Gioca", "Play"))}
      ${mode === "solo" ? `<button class="link" type="button" data-do="practice">${icon("solo")}${say("Allenamento libero","Free practice")}</button>` : ""}
    </form>${formation(size, people, it)}</div></div>`;
}

function invitations() {
  return `<div class="draft compact">${back(titles.friends)}
    <h1>${say("Entra in partita","Join a game")}</h1>
    <form novalidate>${nameField}
      <label class="invite">${say("Codice o link di invito", "Room code or invite link")}
        <input id="entry-code" autocomplete="off" autocapitalize="characters" spellcheck="false"
          placeholder="ABCD" maxlength="512"></label>
      <p class="hint">${say("Prendi il posto di un bot e continui la partita in corso.", "Take a bot’s place in the current game.")}</p>
      <p role="alert" class="error"></p>
      ${play(say("Entra", "Join"))}
    </form><button class="link" data-do="search">${icon("lan")}${say("Cerca in LAN", "Search LAN")}</button>
    <div id="nearby" aria-live="polite"></div></div>`;
}

function help() {
  const row = (keys: string, text: string) => `<p><kbd>${keys}</kbd> ${text}</p>`;
  return `<div class="draft compact">${back(heading)}<h1>${say("Comandi", "Controls")}</h1>
    <h2>${say("Movimento e tiro", "Move and kick")}</h2>
    ${row(say("WASD + Spazio", "WASD + Space"), say("Giocatore 1", "Player 1"))}
    ${row(say("Frecce + Invio", "Arrows + Enter"), say("Giocatore 2 sullo stesso PC", "Player 2 on the same PC"))}
    ${row("Esc", say("Pausa in locale o indietro nel menu", "Pause offline or go back in the menu"))}
    ${row("I", say("Invita un amico durante una partita in rete", "Invite a friend while playing online"))}
    ${row("M", say("Audio", "Sound"))}${row("F", say("Schermo intero","Full screen"))}</div>`;
}

// Le modalità offline non aprono mai un socket. Gli inviti restano sul server corrente.
export class Chooser {
  private root = $("chooser");
  private local: { start(setup: LocalSetup): void };
  private net: NetClient;
  private touch: boolean;
  private page: Page = "home";
  private size = 3;
  private skill = 1;
  private duration = MATCH_MINUTES.indexOf(2);
  private lan = false;
  private name = localStorage.getItem("balon:name") ?? "";
  private code = "";
  private pending: Request | null = null;
  private busy = false;
  private timeout?: number;

  constructor(local: { start(setup: LocalSetup): void }, net: NetClient, touch: boolean) {
    this.local = local;
    this.net = net;
    this.touch = touch;
    this.root.addEventListener("click", e => {
      const button = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-do]");
      if (button && !(button.form && button.type === "submit")) this.action(button.dataset.do!);
    });
    this.root.addEventListener("input", e => {
      const input = e.target as HTMLInputElement;
      if (input.id === "player-name") this.name = input.value;
      if (input.id === "entry-code") this.code = input.value;
      this.feedback("");
    });
    this.root.addEventListener("submit", e => { e.preventDefault(); this.submit(); });
    window.addEventListener("keydown", e => this.key(e));
  }

  begin() {
    const url = new URL(location.href);
    if (!url.searchParams.has("p")) return this.home();
    const code = roomCode(url.href, location.origin);
    if (!code) {
      this.home();
      return toast(say("Usa un invito di questo server.", "Use an invitation from this server."));
    }
    this.code = code;
    this.show("join");
    // Ricaricare la partita riusa il posto tenuto per questa scheda, senza
    // ridigitare il nome. Un invito nuovo mostra sempre il modulo d'ingresso.
    if (sessionStorage.getItem("balon:seat") === code) this.net.connect();
  }

  get visible() { return !this.root.hidden; }
  get coversPitch() { return this.visible && this.page !== "home"; }

  home() {
    this.stop();
    this.code = "";
    history.replaceState(null, "", location.pathname);
    this.show("home");
  }

  private stop() {
    clearTimeout(this.timeout);
    this.busy = false;
    this.pending = null;
    this.net.disconnect(true);
    sessionStorage.removeItem("balon:seat");
  }

  private show(page: Page, focus?: string) {
    const changed = this.root.hidden || this.page !== page;
    this.root.hidden = false;
    this.page = page;
    this.root.dataset.view = page;
    this.root.innerHTML = page === "home" ? startScreen() : page === "help" ? help()
      : page === "join" ? invitations() : setup(page, this.size, this.skill, MATCH_MINUTES[this.duration], this.lan);
    // Nessuna stringa utente o di rete entra mai nei template HTML.
    const name = $<HTMLInputElement>("player-name");
    const code = $<HTMLInputElement>("entry-code");
    if (name) name.value = this.name;
    if (page === "friends") {
      const scope = loopback ? say("Solo questo PC", "This PC only") : say("Server della partita", "Game server");
      $("server-reach").textContent = scope + " · " + location.host;
    }
    if (code) code.value = this.code;
    if (changed) this.root.scrollTop = 0;
    if (focus) this.element(focus)?.focus({ preventScroll: true });
    else if (!this.touch && page === "join") (this.name.trim() ? code : name).focus();
  }

  private element(action: string) {
    return this.root.querySelector<HTMLButtonElement>(`[data-do="${action}"]`);
  }

  private action(action: string) {
    if (action === "back") {
      if (this.page !== "join") return this.home();
      this.stop();
      history.replaceState(null, "", location.pathname);
      return this.show("friends");
    }
    if (this.busy) return;
    if (action === "lang") return setLang(it ? "en" : "it");
    if (action === "full") return void expand();
    if (action === "audio") toggleSound();
    else if (action === "practice") return this.start("practice");
    else if (action === "search") return this.send({ t:"list" });
    else if (action === "lan") this.lan = !this.lan;
    else if (action === "solo" || action === "duo" || action === "friends" || action === "watch" || action === "help" || action === "join") {
      return this.show(action);
    } else {
      const change = action.endsWith("+") ? 1 : -1;
      const key = action.slice(0, -1);
      const n = MATCH_MINUTES.length;
      if (key === "size") this.size = 1 + (this.size - 1 + change + 5) % 5;
      if (key === "skill") this.skill = (this.skill + change + 3) % 3;
      if (key === "minutes") this.duration = (this.duration + change + n) % n;
    }
    this.show(this.page, action);
  }

  private start(mode: LocalMode) {
    this.root.hidden = true;
    this.local.start({
      mode,
      size: this.size,
      level: BOT_LEVELS[this.skill],
      minutes: MATCH_MINUTES[this.duration],
    });
  }

  private submit() {
    if (this.busy) return;
    if (this.page === "solo") return this.start("solo");
    if (this.page === "duo") return this.start("duo");
    if (this.page === "watch") return this.start("watch");
    if (this.page !== "join" && this.page !== "friends") return;
    const name = this.name.trim();
    if (!name) {
      this.feedback(t("home.name.required"));
      return $("player-name").focus();
    }
    localStorage.setItem("balon:name", name);
    if (this.page === "join") {
      const code = roomCode(this.code, location.origin);
      if (!code) {
        this.feedback(say("Inserisci quattro caratteri o un link di questo server.", "Enter four characters or a link from this server."));
        return $("entry-code").focus();
      }
      return this.send({ t: "join", name, code });
    }
    this.send({ t:"create", name, kind: this.lan ? "local" : "online",
      minutes: MATCH_MINUTES[this.duration], cpu: BOT_LEVELS[this.skill], teamSize: this.size });
  }

  private feedback(message: string) {
    const status = this.root.querySelector<HTMLElement>(".error");
    if (status) status.textContent = message;
  }

  private lock(busy: boolean) {
    this.busy = busy;
    clearTimeout(this.timeout);
    if (busy) this.timeout = window.setTimeout(() => {
      this.stop();
      this.error(say("Il server non risponde. Riprova.", "The server is not responding. Try again."));
    }, 10000);
    for (const control of this.root.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button:not([data-do="back"]), input')) {
      control.disabled = busy || control.dataset.full === "true";
    }
  }

  private send(request: Request) {
    if (request.t !== "list") prepare(this.touch);
    this.feedback("");
    this.lock(true);
    if (this.net.id && this.net.status === "online") return this.net.send(request);
    this.pending = request;
    this.feedback(t("conn.connecting"));
    this.net.connect();
  }

  status(s: ConnectionStatus) {
    if (s === "online" && this.pending) {
      const request = this.pending;
      this.pending = null;
      this.feedback("");
      this.net.send(request);
    } else if (s === "offline") {
      this.stop();
      this.error(say("Server non raggiungibile. Riprova.", "Server unreachable. Try again."));
    }
  }

  error(message: string) {
    if (this.root.hidden || this.page === "home") return toast(message);
    this.lock(false);
    this.feedback(message);
  }

  rooms(list: RoomSummary[]) {
    if (this.page !== "join" || this.root.hidden) return;
    this.lock(false);
    const nearby = $("nearby");
    nearby.replaceChildren();
    this.element("search")!.innerHTML = icon("lan") + say("Aggiorna LAN", "Refresh LAN");
    if (!list.length) nearby.textContent = say("Nessuna partita visibile. Puoi usare un codice.", "No games found. You can enter a code.");
    for (const room of list) {
      const button = document.createElement("button");
      button.type = "button";
      const people = room.players - room.cpu;
      button.disabled = people >= room.max;
      button.dataset.full = String(button.disabled);
      button.textContent = `${room.host} · ${room.code} · ${people}/${room.max}`;
      button.onclick = () => {
        this.code = room.code;
        $<HTMLInputElement>("entry-code").value = room.code;
        this.submit();
      };
      nearby.append(button);
    }
  }

  entered(room: RoomInfo) {
    clearTimeout(this.timeout);
    this.root.hidden = true;
    this.busy = false;
    this.pending = null;
    sessionStorage.setItem("balon:seat", room.code);
  }

  private key(e: KeyboardEvent) {
    if (this.root.hidden || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const focused = document.activeElement;
    if (e.key === "Escape") return this.page === "home" ? undefined : this.action("back");
    if (focused instanceof HTMLInputElement || this.busy) return;
    const key = e.key.toLowerCase();
    if (key === "f") return this.action("full");
    if (key === "m") return this.page === "home" ? this.action("audio") : void toggleSound();
    if (key === "l") return this.action("lang");
    if (key === "o" && this.page === "home") return this.show("friends");
    if (e.key === "Enter" && !(focused instanceof HTMLButtonElement)) {
      e.preventDefault();
      return this.element(this.page === "home" ? "solo" : "play")?.click();
    }
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    const backwards = e.key === "ArrowLeft" || e.key === "ArrowUp";
    if (focused instanceof HTMLButtonElement && focused.closest(".value") && ["ArrowRight", "ArrowLeft"].includes(e.key)) {
      return this.action(focused.dataset.do!.slice(0, -1) + (backwards ? "-" : "+"));
    }
    const group = this.page === "home" ? ".path, .link" : "button:not(:disabled), input";
    const choices = [...this.root.querySelectorAll<HTMLElement>(group)];
    const focusedIndex = choices.indexOf(focused as HTMLElement);
    const i = this.page === "home" ? Math.max(focusedIndex, 0) : focusedIndex;
    const next = i < 0 ? 0 : (i + (backwards ? -1 : 1) + choices.length) % choices.length;
    choices[next]?.focus();
  }
}
