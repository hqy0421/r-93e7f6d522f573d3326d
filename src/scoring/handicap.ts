import { integer, label } from "../evidence/timing.ts";
import { requireRule } from "../tournament/model.ts";
import type {
  HandicapGroupRule,
  HandicapSnapshot,
  HandicapTable,
  Row,
  Stage,
  State,
} from "../tournament/model.ts";

export const DEFAULT_FAMILY = "group-allowance";
export const MAX_ALLOWANCE_MS = 900_000;
export const MAX_GROUPS = 12;

export function groupRoster(state: State) {
  return state.groups ?? [];
}

export function groupOf(state: State, entrant: string): { id: string; name: string } | null {
  const id = state.entrantGroups?.[entrant];
  if (!id) return null;
  const definition = (state.groups ?? []).find((group) => group.id === id);
  return { id, name: definition?.name ?? id };
}

export function tableById(state: State, id: string | undefined | null): HandicapTable | null {
  if (!id) return null;
  return (state.handicapTables ?? []).find((table) => table.id === id) ?? null;
}

/** The table a stage currently adopts, or null when no handicap is in use. */
export function adoptedTable(state: State, stage: Stage): HandicapTable | null {
  const ref = stage.handicap;
  if (!ref) return null;
  const table = tableById(state, ref.tableId);
  requireRule(table, "The adopted handicap table is missing from the ledger", 409);
  return table;
}

export function allowanceFor(table: HandicapTable | null, groupId: string | null): number {
  if (!table || !groupId) return 0;
  return table.groups.find((group) => group.id === groupId)?.allowanceMs ?? 0;
}

export type TableDefinition = {
  name: string;
  family: string;
  groups: HandicapGroupRule[];
};

/** Pure validation of an inline table definition (used by commands and trials). */
export function parseTableDefinition(input: unknown, context = "Handicap table"): TableDefinition {
  requireRule(input && typeof input === "object" && !Array.isArray(input), `${context} must be an object`);
  const value = input as Record<string, unknown>;
  const name = label(value.name, `${context} name`, 90);
  const family = value.family === undefined || value.family === ""
    ? DEFAULT_FAMILY
    : label(value.family, `${context} family`, 40);
  requireRule(Array.isArray(value.groups) && value.groups.length >= 1 && value.groups.length <= MAX_GROUPS,
    `Provide 1–${MAX_GROUPS} group allowances`);
  const seen = new Set<string>();
  const groups: HandicapGroupRule[] = value.groups.map((raw, index) => {
    requireRule(raw && typeof raw === "object" && !Array.isArray(raw), `Group ${index + 1} must be an object`);
    const group = raw as Record<string, unknown>;
    const id = typeof group.id === "string" ? group.id.trim() : "";
    requireRule(/^[a-z0-9][a-z0-9-]{0,23}$/.test(id),
      `Group ${index + 1} needs a lowercase id (letters, digits, hyphen)`);
    requireRule(!seen.has(id), `Duplicate group id ${id}`);
    seen.add(id);
    const groupName = label(typeof group.name === "string" && group.name.trim() ? group.name : id,
      `Group ${id} name`, 40);
    const rawMs = group.allowanceMs ?? group.ms ?? group.handicapMs;
    const allowanceMs = integer(rawMs, `Allowance for group ${id}`, 0, MAX_ALLOWANCE_MS);
    return { id, name: groupName, allowanceMs };
  });
  return { name, family, groups };
}

function ensureRoster(state: State, groups: HandicapGroupRule[]) {
  const roster = state.groups ?? (state.groups = []);
  for (const group of groups) {
    if (!roster.some((item) => item.id === group.id)) roster.push({ id: group.id, name: group.name });
  }
}

/** Append a new immutable table revision to the ledger. */
export function upsertHandicapTable(
  state: State,
  stage: Stage,
  input: Record<string, unknown>,
  actor: string,
): HandicapTable {
  const definition = parseTableDefinition(input);
  const tables = state.handicapTables ?? (state.handicapTables = []);
  const revision = tables
    .filter((table) => table.family === definition.family)
    .reduce((max, table) => Math.max(max, table.revision), 0) + 1;
  const table: HandicapTable = {
    id: `H${state.version + 1}`,
    family: definition.family,
    revision,
    name: definition.name,
    groups: definition.groups.map((group) => ({ ...group })),
    actor,
  };
  tables.push(table);
  ensureRoster(state, table.groups);
  if (input.assignments !== undefined) applyAssignments(state, input.assignments);
  if (input.adopt === true || input.adopt === "true") {
    stage.handicap = { tableId: table.id, adoptedBy: actor, version: state.version + 1 };
  }
  return table;
}

export function adoptHandicap(
  state: State,
  stage: Stage,
  input: Record<string, unknown>,
  actor: string,
): StageHandicapRefLike {
  const tableId = label(
    (input.table ?? input.tableId ?? input.handicapTable ?? input.handicapTableId) as unknown,
    "Handicap table",
  );
  const table = tableById(state, tableId);
  requireRule(table, "Unknown handicap table", 404);
  stage.handicap = { tableId: table.id, adoptedBy: actor, version: state.version + 1 };
  return { ...stage.handicap };
}

type StageHandicapRefLike = { tableId: string; adoptedBy: string; version: number };

type AssignmentInput = { entrant?: unknown; group?: unknown };

function parseAssignment(raw: unknown, index: number): { entrant: string; group: string } {
  requireRule(raw && typeof raw === "object" && !Array.isArray(raw), `Assignment ${index + 1} must be an object`);
  const item = raw as AssignmentInput;
  const entrant = label(item.entrant, `Assignment ${index + 1} entrant`);
  const group = label(item.group, `Assignment ${index + 1} group`);
  return { entrant, group };
}

/** Record roster group membership (meet-level fact, issued from a stage context). */
export function applyAssignments(state: State, raw: unknown): Record<string, string> {
  let assignments: { entrant: string; group: string }[];
  if (Array.isArray(raw)) {
    requireRule(raw.length >= 1 && raw.length <= 200, "Provide 1–200 group assignments");
    assignments = raw.map((item, index) => parseAssignment(item, index));
  } else if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.assignments)) {
      return applyAssignments(state, record.assignments);
    }
    assignments = [parseAssignment(record, 0)];
  } else {
    throw new Error("Group assignments must be a list of {entrant, group}");
  }
  const roster = new Map(groupRoster(state).map((group) => [group.id, group]));
  const map = state.entrantGroups ?? (state.entrantGroups = {});
  for (const { entrant, group } of assignments) {
    requireRule(Object.hasOwn(state.entrants, entrant), `Unknown entrant ${entrant}`, 404);
    requireRule(roster.has(group), `Unknown group ${group}`);
    map[entrant] = group;
  }
  return { ...map };
}

export function assignGroups(state: State, stage: Stage, input: Record<string, unknown>, actor: string) {
  void stage;
  void actor;
  const raw = input.assignments ?? (input.entrant !== undefined ? input : undefined);
  requireRule(raw !== undefined, "Provide assignments or a single entrant/group");
  return applyAssignments(state, raw);
}

/** Build the immutable rule snapshot stored on an official publication. */
export function handicapSnapshot(state: State, stage: Stage, rows: Row[]): HandicapSnapshot | null {
  const table = adoptedTable(state, stage);
  if (!table) return null;
  return {
    tableId: table.id,
    family: table.family,
    revision: table.revision,
    name: table.name,
    groups: table.groups.map((group) => ({ ...group })),
    assignments: rows.map((row) => ({
      entrant: row.entrant,
      group: row.group,
      groupName: row.groupName,
      handicapMs: row.handicapMs,
    })),
  };
}

export function tableSummary(table: HandicapTable | null) {
  if (!table) return null;
  return {
    id: table.id, family: table.family, revision: table.revision, name: table.name,
    actor: table.actor, groups: table.groups.map((group) => ({ ...group })),
  };
}

/** Resolve a bench request's table override: saved id, inline definition, or adopted. */
export function resolveBenchTable(
  state: State,
  stage: Stage,
  selection: unknown,
): { table: HandicapTable | null; selection: string | null } {
  if (selection === undefined || selection === null || selection === "") {
    return { table: adoptedTable(state, stage), selection: stage.handicap?.tableId ?? null };
  }
  if (typeof selection === "string") {
    const table = tableById(state, selection);
    requireRule(table, `Unknown handicap table ${selection}`, 404);
    return { table, selection: table.id };
  }
  if (selection && typeof selection === "object" && !Array.isArray(selection)) {
    const definition = parseTableDefinition(selection, "Trial handicap table");
    const table: HandicapTable = {
      id: "trial-table",
      family: definition.family,
      revision: 0,
      name: definition.name,
      groups: definition.groups,
      actor: "bench",
    };
    return { table, selection: null };
  }
  requireRule(false, "Handicap table selection must be a table id or definition");
}
