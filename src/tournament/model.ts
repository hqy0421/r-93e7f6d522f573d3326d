import type { Briefing } from "./briefings.ts";

export type StageId = string;
export type EntrantId = string;

export interface StageRule {
  id: StageId;
  name: string;
  laps: number;
  advance: number;
  sources: StageId[];
  entrants: EntrantId[];
}

export interface Observation {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  lap: number;
  ms: number;
  source: string;
  recorder: string;
  verifier?: string;
  role: "primary" | "supplement";
}

export interface Penalty {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  code: "track-limit" | "unsafe-release";
  ms: number;
  official: string;
}

export type Claim =
  | { kind: "lap"; original: string; replacement: string }
  | { kind: "penalty"; penalty: string; evidence: string; requestedMs: number };

export interface Appeal {
  id: string;
  stage: StageId;
  entrant: EntrantId;
  filedBy: string;
  reason: string;
  claim: Claim;
  decision?: { outcome: "accepted" | "denied"; by: string; reason: string; version: number };
}

export interface GroupDef {
  id: string;
  name: string;
}

export interface HandicapGroupRule {
  id: string;
  name: string;
  /** Time concession (让时) in milliseconds deducted from raw + penalties. */
  allowanceMs: number;
}

/**
 * An immutable, versioned handicap table (让时表). Every save appends a new
 * document; a stage points at one document and publications embed a full
 * snapshot so an old printed board stays verifiable after rules change.
 */
export interface HandicapTable {
  id: string;
  family: string;
  revision: number;
  name: string;
  groups: HandicapGroupRule[];
  actor: string;
}

export interface StageHandicapRef {
  tableId: string;
  adoptedBy: string;
  version: number;
}

export interface HandicapAssignment {
  entrant: EntrantId;
  group: string | null;
  groupName: string | null;
  handicapMs: number;
}

export interface HandicapSnapshot {
  tableId: string;
  family: string;
  revision: number;
  name: string;
  groups: HandicapGroupRule[];
  assignments: HandicapAssignment[];
}

export interface Row {
  entrant: EntrantId;
  rank: number | null;
  /** Sum of effective verified lap readings (分段原值之和). */
  rawMs: number;
  penaltyMs: number;
  /** rawMs + penaltyMs, before any group handicap. */
  totalMs: number;
  /** Group handicap (让时) deducted to reach the adjusted net. */
  handicapMs: number;
  /** rawMs + penaltyMs - handicapMs; may be negative and is never clamped. */
  netMs: number;
  bestMs: number | null;
  group: string | null;
  groupName: string | null;
  /** Rank inside the entrant's own group, using the same tie-break basis. */
  groupRank: number | null;
  evidence: string[];
  penalties: { id: string; ms: number }[];
  missing: number[];
}

export interface Publication {
  number: number;
  version: number;
  rows: Row[];
  advance: EntrantId[];
  starters: EntrantId[];
  by: string;
  reason: string;
  /** Exact group assignment and handicap table used for this edition. */
  handicap: HandicapSnapshot | null;
}

export interface Stage {
  rule: StageRule;
  state: "scheduled" | "running" | "completed";
  starters: EntrantId[];
  startBasis: { stage: StageId; publication: number }[];
  history: Publication[];
  /** The handicap table revision currently adopted by this stage. */
  handicap?: StageHandicapRef;
}

export interface State {
  schema: 1;
  briefings?: Briefing[];
  version: number;
  entrants: Record<EntrantId, string>;
  /** Competition groups, e.g. racing (竞速组) and exhibition (表演组). */
  groups?: GroupDef[];
  /** Roster classification of every entrant into a group id. */
  entrantGroups?: Record<EntrantId, string>;
  /** Append-only handicap table revisions. */
  handicapTables?: HandicapTable[];
  stages: Stage[];
  observations: Observation[];
  penalties: Penalty[];
  appeals: Appeal[];
  journal: { version: number; stage: StageId; kind: string; actor: string }[];
}

export class RuleError extends Error {
  status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export function requireRule(condition: unknown, message: string, status = 422): asserts condition {
  if (!condition) throw new RuleError(message, status);
}

export function stageFor(state: State, id: string): Stage {
  const stage = state.stages.find((item) => item.rule.id === id);
  requireRule(stage, "Unknown stage", 404);
  return stage;
}

export function effectiveStarters(state: State, stage: Stage): string[] {
  if (stage.state !== "scheduled") return stage.starters;
  if (!stage.rule.sources.length) return stage.rule.entrants;
  return [...new Set(stage.rule.sources.flatMap((id) => stageFor(state, id).history.at(-1)?.advance ?? []))];
}

