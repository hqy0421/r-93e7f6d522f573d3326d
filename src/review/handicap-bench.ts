import { requireRule, stageFor } from "../tournament/model.ts";
import type { State } from "../tournament/model.ts";
import { project } from "../scoring/race.ts";
import type { PenaltyTrial } from "../scoring/race.ts";
import { resolveBenchTable, tableSummary, adoptedTable } from "../scoring/handicap.ts";
import { label } from "../evidence/timing.ts";

export type BenchItemInput = {
  stage: unknown;
  table?: unknown;
  penalty?: unknown;
};

function parsePenalty(value: unknown, eligible: readonly string[]): PenaltyTrial | undefined {
  if (value === undefined || value === null) return undefined;
  requireRule(value && typeof value === "object" && !Array.isArray(value), "Bench penalty must be an object");
  const trial = value as Record<string, unknown>;
  const entrant = label(trial.entrant, "Bench penalty entrant");
  requireRule(eligible.includes(entrant), `Driver ${entrant} is not on this stage grid`);
  const code = trial.code;
  requireRule(code === "track-limit" || code === "unsafe-release", "Unknown penalty code");
  return { entrant, code };
}

export function evaluateHandicapBench(state: State, input: Record<string, unknown>) {
  requireRule(Object.keys(input).every((key) => key === "items"), "Handicap bench accepts only items");
  requireRule(Array.isArray(input.items), "Provide a list of stage trials");
  requireRule(input.items.length >= 1 && input.items.length <= 20, "Bench needs 1–20 stage items");
  const items = input.items.map((raw, index) => {
    requireRule(raw && typeof raw === "object" && !Array.isArray(raw), `Bench item ${index + 1} must be an object`);
    const item = raw as BenchItemInput;
    requireRule(Object.keys(item).every((key) => ["stage", "table", "penalty"].includes(key)),
      `Bench item ${index + 1} has an unknown field`);
    const stageId = label(item.stage, `Bench item ${index + 1} stage`);
    const stage = stageFor(state, stageId);
    const { table, selection } = resolveBenchTable(state, stage, item.table);
    const penalty = parsePenalty(item.penalty, stage.starters.length ? stage.starters : []);
    // When the stage has not started yet, project derives the expected grid;
    // penalty trials still validate against the recorded grid only.
    const current = project(state, stage);
    const candidate = project(state, stage, penalty, table);
    const before = new Map(current.rows.map((row) => [row.entrant, row]));
    const changes = candidate.rows.flatMap((row) => {
      const original = before.get(row.entrant);
      if (!original) return [];
      const beforeNet = original.netMs ?? original.totalMs;
      const afterNet = row.netMs;
      if (original.rank === row.rank && beforeNet === afterNet) return [];
      return [{
        entrant: row.entrant,
        group: row.group,
        beforeRank: original.rank,
        afterRank: row.rank,
        beforeNet,
        afterNet,
        deltaNet: afterNet - beforeNet,
        handicapMs: row.handicapMs,
      }];
    });
    const gained = candidate.advance.filter((entrant) => !current.advance.includes(entrant));
    const lost = current.advance.filter((entrant) => !candidate.advance.includes(entrant));
    return {
      stage: stage.rule.id,
      stageName: stage.rule.name,
      state: stage.state,
      adopted: tableSummary(adoptedTable(state, stage)),
      candidateTable: tableSummary(table),
      selection,
      penalty: penalty ?? null,
      current: { rows: current.rows, advance: current.advance, handicap: current.handicap },
      candidate: { rows: candidate.rows, advance: candidate.advance, handicap: candidate.handicap },
      changes,
      gained,
      lost,
    };
  });
  return { version: state.version, items };
}

/** Read-only single-stage handicap board, used by GET /api/handicap/board. */
export function handicapBoard(state: State, url: URL) {
  const stageId = url.searchParams.get("stage") ?? "";
  const stage = stageFor(state, stageId);
  const tableParam = url.searchParams.get("table");
  const code = url.searchParams.get("code");
  const entrant = url.searchParams.get("entrant") ?? "";
  let penalty: PenaltyTrial | undefined;
  if (code) {
    requireRule(code === "track-limit" || code === "unsafe-release", "Unknown penalty code");
    requireRule(stage.starters.includes(entrant), "Entrant is not on the recorded grid");
    penalty = { entrant, code: code as PenaltyTrial["code"] };
  }
  const { table } = resolveBenchTable(state, stage, tableParam ?? undefined);
  const result = project(state, stage, penalty, table);
  return {
    stage: stage.rule.id, stageName: stage.rule.name, version: state.version,
    adopted: tableSummary(adoptedTable(state, stage)),
    ...result,
  };
}
