import { effectiveStarters, requireRule } from "../tournament/model.ts";
import { label } from "../evidence/timing.ts";
import { adoptedTable, allowanceFor, groupOf, tableSummary } from "./handicap.ts";
import type { Observation, Penalty, State, Stage, Row, HandicapTable } from "../tournament/model.ts";

export const penaltyRules = { "track-limit": 4_000, "unsafe-release": 9_000 } as const;

/**
 * Single ordering basis shared by the live projection, the read-only penalty
 * trial, scenario comparisons and every official publication.
 *
 * 1. incomplete grids (missing laps) are never ranked;
 * 2. adjusted net time (raw + penalties - group handicap), negatives included;
 * 3. fastest lap (the pre-existing tie basis when net values tie);
 * 4. entrant id as the final deterministic tie-break.
 */
export function rankRows(rows: Row[]): void {
  rows.sort((a, b) => Number(Boolean(a.missing.length)) - Number(Boolean(b.missing.length))
    || a.netMs - b.netMs
    || (a.bestMs ?? Infinity) - (b.bestMs ?? Infinity)
    || a.entrant.localeCompare(b.entrant, "en"));
  let overall = 0;
  const groupCounters = new Map<string, number>();
  for (const row of rows) {
    if (row.missing.length) {
      row.rank = null;
      row.groupRank = null;
      continue;
    }
    overall += 1;
    row.rank = overall;
    if (row.group) {
      const next = (groupCounters.get(row.group) ?? 0) + 1;
      groupCounters.set(row.group, next);
      row.groupRank = next;
    } else {
      row.groupRank = null;
    }
  }
}

export const rankingBasis = {
  primary: "netMs",
  tieBreaks: ["bestMs", "entrantId"],
  note: "Net = raw lap sum + effective penalties - group handicap. Equal net is split by fastest lap then entrant id; the same comparator powers trials and official editions.",
} as const;

export function recordPenalty(state: State, stage: Stage, input: Record<string, unknown>, actor: string) {
  requireRule(stage.state === "running", "Penalties can only be recorded for a running stage");
  const entrant = label(input.entrant, "Entrant");
  requireRule(stage.starters.includes(entrant), "Entrant did not start this stage");
  const code = input.code;
  requireRule(code === "track-limit" || code === "unsafe-release", "Unknown penalty code");
  const item: Penalty = {
    id: `P${state.version + 1}`, stage: stage.rule.id, entrant, code, ms: penaltyRules[code], official: actor,
  };
  state.penalties.push(item);
  return item;
}

export function effectiveBasis(state: State, stage: Stage) {
  const laps = new Map<string, Observation>();
  const replacements = new Map(state.observations.filter((item) => item.stage === stage.rule.id).map((item) => [item.id, item]));
  const penalties = new Map<string, Penalty>(state.penalties.filter((item) => item.stage === stage.rule.id)
    .map((item) => [item.id, { ...item }]));

  for (const item of replacements.values()) {
    if (item.verifier && item.role === "primary") laps.set(`${item.entrant}/${item.lap}`, item);
  }

  const accepted = state.appeals.filter((item) => item.stage === stage.rule.id && item.decision?.outcome === "accepted");
  accepted.sort((left, right) => left.decision!.version - right.decision!.version);
  for (const item of accepted) {
    const claim = item.claim;
    if (claim.kind === "lap") {
      const replacement = replacements.get(claim.replacement)!;
      laps.set(`${replacement.entrant}/${replacement.lap}`, replacement);
    } else {
      penalties.get(claim.penalty)!.ms = claim.requestedMs;
    }
  }
  return { laps, penalties };
}

export type PenaltyTrial = { entrant: string; code: keyof typeof penaltyRules };

export function project(
  state: State,
  stage: Stage,
  trial?: PenaltyTrial,
  tableOverride?: HandicapTable | null,
) {
  const { laps, penalties } = effectiveBasis(state, stage);
  const table = tableOverride === undefined ? adoptedTable(state, stage) : tableOverride;
  const rows = effectiveStarters(state, stage).map((entrant): Row => {
    const observations = [];
    const missing = [];
    for (let lap = 1; lap <= stage.rule.laps; lap++) {
      const item = laps.get(`${entrant}/${lap}`);
      if (item) observations.push(item);
      else missing.push(lap);
    }
    const entries = [...penalties.values()].filter((item) => item.entrant === entrant)
      .map(({ id, ms }) => ({ id, ms }));
    if (trial?.entrant === entrant) entries.push({ id: "trial", ms: penaltyRules[trial.code] });
    const rawMs = observations.reduce((sum, item) => sum + item.ms, 0);
    const penaltyMs = entries.reduce((sum, item) => sum + item.ms, 0);
    const group = groupOf(state, entrant);
    const handicapMs = allowanceFor(table, group?.id ?? null);
    const totalMs = rawMs + penaltyMs;
    return {
      entrant, rank: null, rawMs, penaltyMs, totalMs,
      handicapMs, netMs: totalMs - handicapMs,
      bestMs: observations.length ? Math.min(...observations.map((item) => item.ms)) : null,
      group: group?.id ?? null, groupName: group?.name ?? null, groupRank: null,
      evidence: observations.map((item) => item.id), penalties: entries, missing,
    };
  });
  rankRows(rows);
  return {
    rows,
    advance: rows.filter((row) => row.rank !== null).slice(0, stage.rule.advance).map((row) => row.entrant),
    handicap: tableSummary(table),
    rankingBasis,
  };
}
