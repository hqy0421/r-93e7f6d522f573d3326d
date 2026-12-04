import { make } from "./report-view.js";
import { addTableExports } from "./export-table.js";

const $ = (id) => document.getElementById(id);
const tableForm = $("table-form");
const contextStage = $("context-stage");
const groupInputs = $("group-inputs");
const tableMessage = $("table-message");
const tablesList = $("tables-list");
const benchStatus = $("bench-status");
const benchCards = $("bench-cards");
const runButton = $("run-bench");
const actorInput = $("bench-actor");

let meet = null;
let bench = new Map();
const selection = new Map();

function ms(value) {
  if (value === null || value === undefined) return "—";
  return `${(value / 1000).toFixed(3)} s`;
}

async function readJSON(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
}

function grid(title, headers, rows, negativeColumn = -1) {
  const section = make("div");
  section.className = "data-report handicap-grid";
  section.append(make("h3", title));
  const holder = make("div");
  holder.className = "table-scroll";
  const tableNode = document.createElement("table");
  const head = tableNode.createTHead().insertRow();
  for (const name of headers) {
    const cell = make("th", name);
    cell.scope = "col";
    head.append(cell);
  }
  const body = tableNode.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    values.forEach((value, index) => {
      const text = typeof value === "object" && value !== null ? value.text : String(value ?? "—");
      const cell = make("td", text);
      if (index === negativeColumn && text.trim().startsWith("-")) cell.className = "net-negative";
      if (typeof value === "object" && value !== null && value.className) cell.className = value.className;
      row.append(cell);
    });
  }
  holder.append(tableNode);
  section.append(holder);
  return section;
}

function stageById(id) {
  return meet.stages.find((stage) => stage.rule.id === id);
}

function renderGroupInputs() {
  groupInputs.replaceChildren();
  const legend = document.createElement("legend");
  legend.textContent = "Group allowances (ms deducted from raw + penalties)";
  groupInputs.append(legend);
  for (const group of meet.groups ?? []) {
    const label = make("label", `${group.name} · ${group.id}`);
    const input = document.createElement("input");
    input.type = "number";
    input.name = `allowance-${group.id}`;
    input.min = "0";
    input.max = "900000";
    input.step = "1";
    input.value = "0";
    input.required = true;
    label.append(input);
    groupInputs.append(label);
  }
  if (!(meet.groups ?? []).length) groupInputs.append(make("p", "No competition groups are defined in this meet."));
}

function renderTables() {
  const rows = (meet.handicapTables ?? []).map((table) => {
    const adoptedBy = meet.stages
      .filter((stage) => stage.handicapAdoption?.tableId === table.id)
      .map((stage) => `${stage.rule.name} (v${stage.handicapAdoption.version})`)
      .join(", ") || "—";
    return [
      table.id,
      `${table.family} · rev ${table.revision}`,
      table.name,
      table.groups.map((group) => `${group.id}: ${group.allowanceMs} ms`).join(" · "),
      table.actor,
      adoptedBy,
    ];
  });
  tablesList.replaceChildren(grid("Saved handicap tables (immutable revisions)",
    ["ID", "Family / revision", "Name", "Group allowances", "Saved by", "Adopted by stages"], rows));
  addTableExports(tablesList);
}

function tableOptions(stage) {
  const options = [];
  const current = stage.handicapTable;
  const currentLabel = current
    ? `Current adopted · ${current.id} rev${current.revision} · ${current.name}`
    : "Current adopted · none (zero allowance)";
  options.push(["", currentLabel]);
  for (const table of meet.handicapTables ?? []) {
    options.push([table.id, `${table.id} · rev ${table.revision} · ${table.name}`]);
  }
  return options;
}

function renderCard(item) {
  const stage = stageById(item.stage);
  const card = make("section");
  card.className = "bench-card";
  card.dataset.stage = item.stage;

  const heading = make("h3", `${item.stageName} · ${item.state}`);
  card.append(heading);
  const adopted = item.adopted;
  card.append(make("p", `Adopted table: ${adopted ? `${adopted.id} rev${adopted.revision} · ${adopted.name}` : "none (all allowances zero)"}`));

  const controls = make("div");
  controls.className = "bench-controls";
  const selectLabel = make("label", "Trial table");
  const select = document.createElement("select");
  select.name = "table";
  for (const [value, text] of tableOptions(stage)) {
    const option = make("option", text);
    option.value = value;
    select.append(option);
  }
  select.value = selection.get(item.stage) ?? "";
  select.addEventListener("change", () => {
    selection.set(item.stage, select.value);
    benchStatus.textContent = "Selection changed — run the trial to recalculate.";
  });
  selectLabel.append(select);
  controls.append(selectLabel);

  const reasonLabel = make("label", "Publication reason");
  const reason = document.createElement("input");
  reason.name = "reason";
  reason.maxLength = 500;
  reason.placeholder = "e.g. Apply revised handicap table";
  reasonLabel.append(reason);
  controls.append(reasonLabel);

  const isAdoptedSelection = (value) => value === "" || value === stage.handicapAdoption?.tableId;
  const adoptButton = make("button", "Adopt selected table");
  adoptButton.type = "button";
  adoptButton.disabled = isAdoptedSelection(select.value);
  adoptButton.title = "Apply this table to the stage; the next publication will embed its exact values.";
  adoptButton.addEventListener("click", () => void adoptTable(item.stage, select.value, adoptButton));
  select.addEventListener("change", () => { adoptButton.disabled = isAdoptedSelection(select.value); });
  controls.append(adoptButton);

  const publishButton = make("button", "Publish corrected edition");
  publishButton.type = "button";
  publishButton.classList.add("primary-action");
  publishButton.title = "Publishes the table currently adopted for this stage — adopt your trial selection first.";
  publishButton.addEventListener("click", () => void publishEdition(item.stage, reason.value, publishButton));
  controls.append(publishButton);
  card.append(controls);
  const hint = make("p", "Hint: run the trial, adopt the chosen table, then publish the corrected edition. Each edition keeps its own table snapshot.");
  hint.className = "bench-hint";
  card.append(hint);

  const qualifier = make("p",
    `Current qualifiers: ${item.current.advance.join(", ") || "—"} · Trial qualifiers: ${item.candidate.advance.join(", ") || "—"}`);
  card.append(qualifier);
  if (item.gained.length || item.lost.length) {
    const delta = make("p", `Would gain: ${item.gained.join(", ") || "—"} · Would lose: ${item.lost.join(", ") || "—"}`);
    delta.className = "warning";
    card.append(delta);
  }

  const names = meet.entrants;
  const boardRows = item.candidate.rows.map((row) => [
    row.rank ?? "—",
    row.groupRank ?? "—",
    row.entrant,
    names[row.entrant] ?? "",
    row.groupName ?? row.group ?? "—",
    ms(row.rawMs),
    ms(row.handicapMs),
    ms(row.penaltyMs),
    { text: ms(row.netMs), className: row.netMs < 0 ? "net-negative" : "" },
    ms(row.bestMs),
  ]);
  card.append(grid(`Trial classification · ${item.candidateTable ? `${item.candidateTable.id} rev${item.candidateTable.revision}` : "zero"}`,
    ["Rank", "Group rank", "Driver", "Name", "Group", "Raw", "Handicap", "Penalty", "Net", "Fastest lap"],
    boardRows, 8));

  if (item.changes.length) {
    card.append(grid("Rank / net changes vs adopted board",
      ["Driver", "Group", "Current rank", "Trial rank", "Current net", "Trial net", "Net change"],
      item.changes.map((change) => [
        change.entrant, change.group ?? "—", change.beforeRank ?? "—", change.afterRank ?? "—",
        ms(change.beforeNet), ms(change.afterNet),
        { text: `${change.deltaNet > 0 ? "+" : ""}${(change.deltaNet / 1000).toFixed(3)} s`,
          className: change.deltaNet < 0 ? "net-negative" : "" },
      ])));
  } else {
    card.append(make("p", "No rank or net change under this selection."));
  }

  card.append(make("p", `Read at meet version ${meet.version}. Trial results are read-only; adoption and publication are commands.`));
  return card;
}

function renderBench() {
  benchCards.replaceChildren();
  if (!meet) return;
  for (const stage of meet.stages) {
    const item = bench.get(stage.rule.id);
    if (item) benchCards.append(renderCard(item));
    else {
      const card = make("section");
      card.className = "bench-card";
      card.append(make("h3", stage.rule.name));
      card.append(make("p", "Run the all-stage trial to compare handicap tables for this stage."));
      benchCards.append(card);
    }
  }
  addTableExports(benchCards);
}

async function loadMeet() {
  meet = await readJSON("/api/meet");
  const previousContext = contextStage.value;
  contextStage.replaceChildren(...meet.stages.map((stage) => {
    const option = make("option", stage.rule.name);
    option.value = stage.rule.id;
    return option;
  }));
  contextStage.value = meet.stages.some((stage) => stage.rule.id === previousContext)
    ? previousContext : (meet.stages[0]?.rule.id ?? "");
  renderGroupInputs();
  renderTables();
  renderBench();
}

async function runBench() {
  if (!meet) return;
  runButton.disabled = true;
  benchStatus.textContent = "Calculating across stages...";
  try {
    const items = meet.stages.map((stage) => ({ stage: stage.rule.id, table: selection.get(stage.rule.id) ?? "" }));
    const result = await readJSON("/api/handicap/bench", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }),
    });
    bench = new Map(result.items.map((item) => [item.stage, item]));
    renderBench();
    benchStatus.textContent = `Trials for ${result.items.length} stages calculated at meet version ${result.version}; the meet is unchanged.`;
  } catch (error) {
    benchStatus.textContent = error.message;
  } finally {
    runButton.disabled = false;
  }
}

async function freshVersion() {
  const latest = await readJSON("/api/meet");
  return latest.version;
}

async function command(body) {
  const baseVersion = await freshVersion();
  const response = await fetch("/api/commands", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, baseVersion }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error ?? `Command failed (${response.status})`);
  return json;
}

tableForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  tableMessage.textContent = "Saving table...";
  const actor = tableForm.elements.actor.value.trim();
  if (!actor) { tableMessage.textContent = "Operator is required."; return; }
  const contextStageId = contextStage.value;
  const groups = (meet.groups ?? []).map((group) => ({
    id: group.id,
    name: group.name,
    allowanceMs: Number(tableForm.elements[`allowance-${group.id}`].value) || 0,
  }));
  try {
    const result = await command({
      kind: "upsert-handicap-table",
      stage: contextStageId,
      actor,
      name: tableForm.elements.name.value.trim(),
      groups,
    });
    const tableId = result.result.id;
    tableMessage.textContent = `Saved ${tableId} (revision ${result.result.revision}). Select it in a stage card to trial or adopt.`;
    tableForm.reset();
    await loadMeet();
    contextStage.value = contextStageId;
    selection.set(contextStageId, tableId);
    await runBench();
  } catch (error) {
    tableMessage.textContent = error.message;
  }
});

runButton.addEventListener("click", () => void runBench());
$("bench-controls").addEventListener("submit", (event) => {
  event.preventDefault();
  void runBench();
});

void loadMeet()
  .then(() => runBench())
  .catch((error) => { benchStatus.textContent = error.message; });

async function adoptTable(stageId, tableId, button) {
  const actor = actorInput.value.trim() || tableForm.elements.actor.value.trim();
  if (!actor) { benchStatus.textContent = "Enter a bench operator (or table operator) before adopting."; return; }
  button.disabled = true;
  benchStatus.textContent = `Adopting ${tableId || "current"} for ${stageId}...`;
  try {
    await command({ kind: "adopt-handicap", stage: stageId, actor, table: tableId });
    benchStatus.textContent = `Adopted ${tableId} on ${stageId}.`;
    await loadMeet();
    await runBench();
  } catch (error) {
    benchStatus.textContent = error.message;
    button.disabled = false;
  }
}

async function publishEdition(stageId, reason, button) {
  const actor = actorInput.value.trim() || tableForm.elements.actor.value.trim();
  if (!actor) { benchStatus.textContent = "Enter a bench operator before publishing."; return; }
  if (!reason.trim()) { benchStatus.textContent = "A publication reason is required."; return; }
  button.disabled = true;
  benchStatus.textContent = `Publishing corrected edition for ${stageId}...`;
  try {
    const result = await command({ kind: "publish", stage: stageId, actor, reason: reason.trim() });
    benchStatus.textContent = `Published edition ${result.result.number} for ${stageId} using ${result.result.handicap?.tableId ?? "no handicap"}.`;
    await loadMeet();
    await runBench();
  } catch (error) {
    benchStatus.textContent = error.message;
    button.disabled = false;
  }
}
