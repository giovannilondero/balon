// Converte il riepilogo della simulazione nella vista del referto disegnato.
// Nessun DOM: così le etichette si possono verificare nei test.

import type { MatchReport } from "../shared/protocol.ts";
import type { LocalSetup } from "./local-match.ts";
import type { Choice, ReportRow, ReportView } from "./paint/panels.ts";

export function reportView(
  report: MatchReport,
  setup: LocalSetup,
  italian: boolean,
  selected: Choice,
): ReportView {
  const labels = new Map<string, string>();
  const positions = { red: 0, blue: 0 };
  const rows: ReportRow[] = report.players.map((p) => {
    positions[p.team] += 1;
    const label = p.bot
      ? `CPU ${positions[p.team]}`
      : setup.mode === "duo"
        ? p.team === "red" ? "P1" : "P2"
        : italian ? "Tu" : "You";
    labels.set(p.id, label);
    return {
      team: p.team,
      label,
      mvp: p.id === report.mvpId,
      goals: p.goals,
      own: p.ownGoals,
      kicks: p.kicks,
      touches: p.touches,
    };
  });

  const goal = report.goals.at(-1);
  let last: ReportView["last"] = { own: false, second: 0, team: report.winner ?? "red", who: null };
  if (goal) {
    const scorer = goal.scorerId === null
      ? undefined
      : report.players.find((p) => p.id === goal.scorerId);
    last = {
      own: goal.own,
      second: goal.time,
      team: scorer?.team ?? goal.team,
      who: scorer ? (labels.get(scorer.id) ?? null) : null,
    };
  }

  return {
    italian,
    red: report.score[0],
    blue: report.score[1],
    seconds: report.duration,
    goldenGoal: report.golden,
    share: report.possessionRed,
    rows,
    last,
    selected,
  };
}
