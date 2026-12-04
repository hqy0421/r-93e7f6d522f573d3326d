import { applyCommand } from "../journal/store.ts";
import type { StageRule, State } from "./model.ts";

const rules: StageRule[] = [
  { id: "heat", name: "Harbor Heat", laps: 2, advance: 3, sources: [], entrants: ["A12", "B07", "C21", "D05", "E18"] },
  { id: "semi", name: "Breakwater Semi-final", laps: 2, advance: 2, sources: ["heat"], entrants: [] },
  { id: "final", name: "Beacon Final", laps: 2, advance: 0, sources: ["semi"], entrants: [] },
  { id: "plate", name: "East Pier Heat", laps: 2, advance: 2, sources: [], entrants: ["K02", "L14", "M09"] },
  { id: "gala", name: "Group Handicap Gala", laps: 2, advance: 3, sources: [],
    entrants: ["G01", "G02", "G03", "G04", "G05"] },
];

export function sample(): State {
  const state: State = {
    schema: 1, version: 0,
    entrants: {
      A12: "Aster", B07: "Bramble", C21: "Cypress", D05: "Dahlia", E18: "Elm",
      K02: "Kestrel", L14: "Linden", M09: "Mica",
      G01: "Gale", G02: "Garnet", G03: "Grove", G04: "Halo", G05: "Haven",
    },
    groups: [
      { id: "race", name: "Racing group (竞速组)" },
      { id: "show", name: "Exhibition group (表演组)" },
    ],
    entrantGroups: {
      A12: "race", B07: "race", C21: "race",
      D05: "show", E18: "show",
      K02: "race", L14: "race", M09: "show",
      G01: "race", G02: "race", G03: "race", G04: "show", G05: "show",
    },
    handicapTables: [],
    stages: structuredClone(rules).map((rule) => ({ rule, state: "scheduled", starters: [], startBasis: [], history: [] })),
    observations: [], penalties: [], appeals: [], journal: [],
  };
  const send = (stage: string, kind: string, actor: string, fields = {}) =>
    applyCommand(state, { stage, kind, actor, baseVersion: state.version, ...fields });
  function stageTimes(stage: string, laps: Record<string, number[]>) {
    send(stage, "start", "Grid desk");
    for (const [entrant, values] of Object.entries(laps)) {
      values.forEach((ms, index) => {
        const id = `E${state.version + 1}`;
        send(stage, "observe", "Timing A", { entrant, lap: index + 1, ms, source: "Timing loop", role: "primary" });
        send(stage, "verify", "Timing B", { id });
      });
    }
  }

  // Baseline handicap table: both groups receive zero allowance, so every
  // pre-handicap board keeps its original raw+penalty ordering.
  const baseline = send("heat", "upsert-handicap-table", "Results desk", {
    name: "Baseline group allowances (零让时)",
    family: "group-allowance",
    groups: [
      { id: "race", name: "Racing group (竞速组)", allowanceMs: 0 },
      { id: "show", name: "Exhibition group (表演组)", allowanceMs: 0 },
    ],
  }) as { id: string };
  for (const stageId of ["heat", "semi", "plate", "gala"]) {
    send(stageId, "adopt-handicap", "Results desk", { table: baseline.id });
  }

  stageTimes("heat", { A12: [51000, 51000], B07: [50800, 51200], C21: [51500, 52200], D05: [53000, 53000], E18: [54600, 54700] });
  send("heat", "publish", "Results desk", { reason: "Heat timing confirmed" });

  stageTimes("semi", { B07: [50100, 51600], A12: [51300, 51500], C21: [50100, 50200] });
  send("semi", "penalize", "Track steward", { entrant: "C21", code: "track-limit" });
  send("semi", "publish", "Results desk", { reason: "Semi-final timing confirmed" });
  send("plate", "start", "Grid desk");

  // Group Handicap Gala: one stage with both groups. Edition 1 is published
  // under the zero-allowance baseline. The revised table concedes 120 s to
  // the exhibition group, pushing both show drivers to negative net times;
  // G04 and G05 finish on the same net and the existing fastest-lap basis
  // separates them. Adopting the new table and republishing produces edition 2.
  stageTimes("gala", {
    G01: [50000, 50000], G02: [50200, 50800], G03: [51000, 51000],
    G04: [54000, 54000], G05: [53500, 54500],
  });
  send("gala", "penalize", "Track steward", { entrant: "G03", code: "track-limit" });
  send("gala", "publish", "Results desk", { reason: "Gala opening classification under baseline allowances" });
  const revised = send("gala", "upsert-handicap-table", "Results desk", {
    name: "Revised group allowances (新让时表 · 表演组 120 s)",
    family: "group-allowance",
    groups: [
      { id: "race", name: "Racing group (竞速组)", allowanceMs: 0 },
      { id: "show", name: "Exhibition group (表演组)", allowanceMs: 120_000 },
    ],
  }) as { id: string };
  send("gala", "adopt-handicap", "Results desk", { table: revised.id });
  send("gala", "publish", "Results desk", { reason: "Corrected gala classification after adopting the revised handicap table" });

  return state;
}
