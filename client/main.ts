import { BrowserTickSource } from "@typeonce/ritmo-browser";
import type { GameEvent } from "../shared/game.ts";
import { NetClient, type RenderState } from "./net.ts";
import { GameScene } from "./scene.ts";
import { Controls } from "./input.ts";
import { isTouchDevice, setupTouch } from "./touch.ts";
import { LocalGame } from "./local.ts";
import type { LocalSetup } from "./local-match.ts";
import { Chooser } from "./chooser.ts";
import { Hud } from "./hud.ts";
import { SummaryView } from "./summary.ts";
import { setupInstall } from "./install.ts";
import { $, toast } from "./dom.ts";
import { t, translatePage } from "./i18n.ts";
import { expand, soundOn, toggleSound } from "./prefs.ts";
import { playGoal, playKick, playPost, playWhistle } from "./audio.ts";

const IDLE: RenderState = {
  ball: { x: 0, y: 0 },
  players: [],
  score: [0, 0],
  match: "warmup",
  phase: "play",
  kickoffTeam: "red",
  time: 0,
  golden: false,
};

translatePage();

const touch = isTouchDevice();
document.body.classList.toggle("touch", touch);

const scene = await GameScene.create($<HTMLCanvasElement>("game"));
const net = new NetClient(false);
const controls = new Controls(
  (i) => net.input(i),
  () => {
    if (!net.room?.teamSize) net.send({ t: "team" });
  },
);
const local = new LocalGame(touch, scene);
const chooser = new Chooser({ start: startLocal }, net, touch);
const touchPanel = $("touch");
if (touch) {
  setupTouch(touchPanel, {
    setStick(x, y) {
      (local.active ? local : controls).setStick(x, y);
    },
    setKick(down) {
      (local.active ? local : controls).setKick(down);
    },
  });
}

const names = new Map<string, { name: string; team: "red" | "blue" }>();
/** Quando è finita la partita in rete: il riepilogo arriva dopo un attimo, per vedere il fischio finale. */
let endedAt: number | null = null;
const SUMMARY_DELAY_MS = 1300;

function startLocal(setup: LocalSetup) {
  scene.reset();
  local.start(setup);
  document.body.classList.add("playing");
}

function leaveLocal() {
  if (local.active) local.stop();
  scene.reset();
  document.body.classList.remove("playing");
  chooser.home();
}

function leave() {
  if (local.active) return leaveLocal();
  if (net.status === "online") net.send({ t: "leave" });
  else {
    net.disconnect(true);
    net.onRoom(null);
  }
}

const hud = new Hud(net, leave);
const summary = new SummaryView({
  rematch() {
    if (local.active) local.restart();
    else net.send({ t: "start", minutes: net.room?.minutes });
  },
  warmup() {
    net.send({ t: "warmup" });
  },
  leave() {
    leave();
  },
});
local.onMenu = leaveLocal;

local.onEvent = (e: GameEvent) => {
  if (!soundOn()) return;
  switch (e.type) {
    case "kick":
      playKick();
      return;
    case "post":
      playPost();
      return;
    case "goal":
      playGoal();
      return;
    case "start":
      playWhistle(1);
      return;
    case "golden":
      playWhistle(2);
      return;
    case "end":
      playWhistle(3);
      return;
  }
};

net.onEvent = (e: GameEvent) => {
  const sound = soundOn();
  switch (e.type) {
    case "kick":
      scene.flash(e.x, e.y, false);
      if (sound) playKick();
      return;
    case "post":
      scene.flash(e.x, e.y, true);
      if (sound) playPost();
      return;
    case "goal": {
      const scorer = e.scorer ? names.get(e.scorer) : undefined;
      const own = scorer !== undefined && scorer.team !== e.team;
      scene.goal(e.team, own, scorer?.name ?? "");
      hud.goal(e.team, scorer?.name ?? null, own);
      if (sound) playGoal();
      return;
    }
    case "start":
      hud.start();
      if (sound) playWhistle(1);
      return;
    case "golden":
      hud.golden();
      if (sound) playWhistle(2);
      return;
    case "end":
      endedAt = performance.now();
      if (sound) playWhistle(3);
      return;
  }
};

net.onStatus = (s) => {
  if (s === "offline" && net.room) toast(t("conn.lost"));
  else if (!net.room) chooser.status(s);
};
net.onRooms = (rooms) => chooser.rooms(rooms);
net.onError = (message) => chooser.error(message);
net.onRoom = (room) => {
  wake();
  document.body.classList.toggle("playing", !!room);
  document.body.classList.toggle("fixed-teams", !!room?.teamSize);
  controls.enabled = !!room;
  if (room) {
    local.clearDemo();
    chooser.entered(room);
    if ($("hud").hidden) {
      scene.reset();
      hud.show(room);
    } else hud.setRoom(room);
    history.replaceState(null, "", `?p=${room.code}`);
  } else {
    scene.reset();
    local.clearDemo();
    controls.reset();
    names.clear();
    endedAt = null;
    $("hud").inert = false;
    summary.update(false, null, null);
    hud.hide();
    touchPanel.hidden = true;
    chooser.home();
  }
};

window.addEventListener("keydown", (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (chooser.visible || $<HTMLDialogElement>("share").open) return;
  const target = e.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) {
    return;
  }
  const key = e.key.toLowerCase();
  if (key === "f") return void expand();
  if (key === "m") return void toggleSound();
  if (key === "i" && net.room && !$("hud").inert) $("copy-link").click();
});

// Pausa e referto di una partita locale sono fermi: lì l'animazione si spegne.
// Un'iscrizione nuova riparte da zero, quindi una lunga pausa non fa avanzare
// la partita alla ripresa.
const clock = BrowserTickSource.make(window);
let animation: ReturnType<typeof clock.subscribe> | undefined;
function wake() {
  animation ??= clock.subscribe(frame);
}
scene.requestFrame = wake;
wake();

function frame({ deltaMS }: { deltaMS: number }) {
  const now = performance.now();
  const dt = Math.min(0.1, deltaMS / 1000);
  const room = net.room;
  if (room) {
    const state = net.sample(now, dt) || IDLE;
    names.clear();
    for (const p of state.players) names.set(p.id, p);
    if (state.match !== "ended") endedAt = null;
    const showSummary = state.match === "ended" && (endedAt === null || now - endedAt > SUMMARY_DELAY_MS);
    hud.update(state, room, net.id);
    summary.update(showSummary, room, net.id);
    $("hud").inert = showSummary;
    touchPanel.toggleAttribute("hidden", !(touch && state.match === "running"));
    scene.online(state, net.id, dt);
    return;
  }
  if (local.active || !chooser.coversPitch) local.frame(dt);
  // Solo dopo il frame: il pannello dev'essere già disegnato.
  if (local.active && scene.resting) {
    animation?.stop();
    animation = undefined;
  }
}

setupInstall();
$("loading").remove();
chooser.begin();
