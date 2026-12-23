import { test } from "node:test";
import assert from "node:assert/strict";
import { clockText, hud, type HudView } from "../client/paint/hud.ts";
import { pausePanel, report, type ReportView } from "../client/paint/panels.ts";
import { BLUE, YELLOW } from "../client/paint/draw.ts";
import { labels, record } from "./recorder.ts";

const baseHud: HudView = {
  italian: false,
  kind: "solo",
  size: 3,
  sound: true,
  hover: "none",
  warmup: false,
  red: 2,
  blue: 1,
  golden: false,
  remaining: 0,
  kickoff: null,
};

const baseReport: ReportView = {
  italian: false,
  red: 3,
  blue: 1,
  seconds: 125,
  goldenGoal: false,
  share: 52,
  rows: [
    { team: "red", label: "You", mvp: true, goals: 2, own: 0, kicks: 10, touches: 20 },
    { team: "blue", label: "CPU 1", mvp: false, goals: 1, own: 0, kicks: 8, touches: 15 },
    { team: "red", label: "P2", mvp: false, goals: 1, own: 1, kicks: 4, touches: 6 },
  ],
  last: { own: false, second: 125, team: "red", who: "You" },
  selected: "rematch",
};

test("clockText formatta m:ss con lo zero iniziale", () => {
  assert.equal(clockText(0), "0:00");
  assert.equal(clockText(9), "0:09");
  assert.equal(clockText(60), "1:00");
  assert.equal(clockText(266), "4:26");
});

test("il clock dell'HUD arrotonda i tick per eccesso", () => {
  const at = (remaining: number) => labels(record(() => hud({ ...baseHud, remaining }))).find((s) => /^\d+:\d\d$/.test(s));
  assert.equal(at(0), "0:00");
  assert.equal(at(1), "0:01");
  assert.equal(at(3000), "0:50");
  assert.equal(at(3501), "0:59");
  assert.equal(at(3601), "1:01");
});

test("la striscia di allenamento mostra PRACTICE", () => {
  const en = labels(record(() => hud({ ...baseHud, warmup: true, kind: "practice" })));
  assert.ok(en.includes("PRACTICE"));
  assert.ok(!en.some((s) => /^\d+:\d\d$/.test(s)));
  assert.equal(en.includes("3 v 3"), false);
  const it = labels(record(() => hud({ ...baseHud, italian: true, warmup: true, kind: "practice" })));
  assert.ok(it.includes("ALLENAMENTO"));
});

test("il golden goal mostra GOLDEN al posto del tempo", () => {
  const out = labels(record(() => hud({ ...baseHud, golden: true })));
  assert.ok(out.includes("GOLDEN"));
  assert.ok(!out.some((s) => /^\d+:\d\d$/.test(s)));
});

test("la notizia del calcio d'inizio appare in entrambe le lingue", () => {
  const en = labels(record(() => hud({ ...baseHud, kickoff: "blue" })));
  assert.ok(en.includes("BLUE KICK OFF"));
  const it = labels(record(() => hud({ ...baseHud, italian: true, kickoff: "red" })));
  assert.ok(it.includes("PALLA AI ROSSI"));
});

test("i tre footer dipendono dalla modalità", () => {
  const solo = labels(record(() => hud({ ...baseHud, kind: "solo" })));
  assert.ok(solo.includes("WASD") && solo.includes("ARROWS") && solo.includes("SPACE"));
  assert.ok(!solo.includes("P1"));

  const duo = labels(record(() => hud({ ...baseHud, kind: "duo" })));
  assert.ok(duo.includes("P1") && duo.includes("P2"));
  assert.ok(duo.includes("WASD") && duo.includes("ARROWS") && duo.includes("ENTER"));

  const watch = labels(record(() => hud({ ...baseHud, kind: "watch" })));
  assert.ok(watch.includes("Watching CPU vs CPU"));
  assert.ok(!watch.includes("WASD"));
  const watchIt = labels(record(() => hud({ ...baseHud, kind: "watch", italian: true })));
  assert.ok(watchIt.includes("Spettatore · CPU vs CPU"));

  const practice = labels(record(() => hud({ ...baseHud, kind: "practice", warmup: true })));
  assert.ok(practice.includes("WASD") && practice.includes("ARROWS"));
});

test("il pulsante selezionato del pannello pausa è giallo", () => {
  const ops = record(() => pausePanel(false, "rematch"));
  const fills = ops.filter((op) => op[0] === "fill");
  // Un giallo viene dal marchio, uno solo dal pulsante selezionato.
  assert.equal(fills.filter((op) => op[1] === YELLOW).length, 2);
  const out = labels(ops);
  assert.ok(out.includes("PAUSED") && out.includes("RESUME") && out.includes("RESTART") && out.includes("MAIN MENU"));
  const it = labels(record(() => pausePanel(true, "menu")));
  assert.ok(it.includes("IN PAUSA") && it.includes("RIPRENDI") && it.includes("RICOMINCIA") && it.includes("MENÙ"));
});

test("il referto mostra titolo, possesso, MVP e autogol", () => {
  const ops = record(() => report(baseReport));
  const out = labels(ops);
  assert.ok(out.includes("RED WINS!"));
  assert.ok(out.includes("FULL TIME   ·   2:05"));
  assert.ok(out.includes("52%") && out.includes("48%") && out.includes("Possession"));
  assert.ok(out.includes("MVP"));
  assert.ok(out.includes("1 (−1)"));
  assert.ok(out.includes("Last goal    ·    2:05    ·    RED   You"));
  const it = labels(record(() => report({ ...baseReport, italian: true })));
  assert.ok(it.includes("VINCONO I ROSSI!"));
  assert.ok(it.includes("FINE PARTITA   ·   2:05"));
  assert.ok(it.includes("Possesso"));
  assert.ok(it.includes("Ultimo gol    ·    2:05    ·    ROSSI   You"));
});

test("il referto gestisce golden goal, autogol e ultimo gol senza giocatore", () => {
  const out = labels(
    record(() =>
      report({
        ...baseReport,
        blue: 5,
        goldenGoal: true,
        last: { own: true, second: 90, team: "blue", who: null },
      }),
    ),
  );
  assert.ok(out.includes("GOLDEN GOAL   ·   2:05"));
  assert.ok(out.includes("BLUE WINS!"));
  assert.ok(out.includes("Own goal    ·    1:30    ·    BLUE"));
});

test("la barra del possesso usa il colore della squadra", () => {
  const ops = record(() => report(baseReport));
  const clip = ops.findIndex((op) => op[0] === "clip");
  const firstFill = ops.slice(clip).find((op) => op[0] === "fill");
  assert.deepEqual(firstFill, ["fill", BLUE, 1]);
});
