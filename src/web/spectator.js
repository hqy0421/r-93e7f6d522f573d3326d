import { make, table } from "./report-view.js";
import { addTableExports } from "./export-table.js";
import { gapView } from "./result-gaps.js";

const form = document.querySelector("#official-picker");
const stageSelect = form.elements.stage;
const editionSelect = form.elements.edition;
const follow = form.elements.follow;
const status = document.querySelector("#board-status");
const board = document.querySelector("#result-board");
let running;
let generation = 0;
let timer;
let shown;

function choice(value, text) {
  const node = make("option", text);
  node.value = value;
  return node;
}

function seconds(value) {
  if (value === null || value === undefined) return "—";
  return (value / 1000).toFixed(3) + " s";
}

async function read(path, signal) {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(info.error ?? "The results server is unavailable.");
  }
  return response.json();
}

function listStages(meet, selected) {
  stageSelect.replaceChildren(...meet.stages.map((stage) => choice(stage.rule.id, stage.rule.name)));
  if (meet.stages.some((item) => item.rule.id === selected)) {
    stageSelect.value = selected;
  }
  return meet.stages.find((item) => item.rule.id === stageSelect.value);
}

function listEditions(stage, selected) {
  const options = [choice("latest", "Latest official")];
  for (const entry of [...stage.history].reverse()) {
    options.push(choice(entry.number, `Edition ${entry.number}`));
  }
  editionSelect.replaceChildren(...options);
  if (options.some((item) => item.value === selected)) editionSelect.value = selected;
  editionSelect.disabled = stage.history.length === 0;
}

function installSources(result) {
  return table("Source publications",
    ["Source stage", "Used at green flag"],
    result.sources.map((source) => [source.name, source.whenStarted]));
}

function gridStatus(stage) {
  switch (stage.state) {
    case "scheduled": return "Scheduled";
    case "running": return "In progress";
    case "completed": return "Completed";
    default: return stage.state;
  }
}

function markNegativeCells(section, column) {
  for (const row of section.querySelectorAll("tbody tr")) {
    const cell = row.cells[column];
    if (cell && cell.textContent.trim().startsWith("-")) cell.classList.add("net-negative");
  }
}

function resultsTable(release, names) {
  const qualifiers = new Set(release.advance);
  const columns = ["Rank", "Group rank", "Driver ID", "Name", "Group", "Raw", "Handicap",
    "Penalty", "Total", "Net", "Fastest lap", "Next round"];
  const rows = release.rows.map((row) => [
    row.rank ?? "—",
    row.groupRank ?? "—",
    row.entrant,
    names[row.entrant] ?? "",
    row.groupName ?? row.group ?? "—",
    seconds(row.rawMs),
    seconds(row.handicapMs ?? 0),
    seconds(row.penaltyMs),
    seconds(row.totalMs),
    seconds(row.netMs),
    seconds(row.bestMs),
    qualifiers.has(row.entrant) ? "Qualified" : "—",
  ]);
  const view = table("Official classification", columns, rows);
  markNegativeCells(view, 9);
  return view;
}

function handicapBasis(release) {
  const snapshot = release.handicap;
  if (!snapshot) return null;
  const block = make("section");
  block.className = "handicap-basis";
  block.append(make("h3", "Handicap rules used by this edition"));
  block.append(make("p", `${snapshot.tableId} · ${snapshot.name} · family ${snapshot.family} · revision ${snapshot.revision}. `
    + "These group assignments and allowances are embedded in the edition; later table revisions do not change this printed result."));
  block.append(table("Group allowances in this snapshot",
    ["Group ID", "Group name", "Allowance deducted"],
    snapshot.groups.map((group) => [group.id, group.name, seconds(group.allowanceMs)])));
  block.append(table("Per-driver allowance applied",
    ["Driver", "Group", "Group name", "Handicap"],
    snapshot.assignments.map((assignment) => [assignment.entrant, assignment.group ?? "—",
      assignment.groupName ?? "—", seconds(assignment.handicapMs)])));
  return block;
}

function display(result, stage, meet) {
  const release = result.edition;
  const title = make("h2", stage.rule.name);
  const summary = make("p", `${gridStatus(stage)} · Official edition ${release.number}`);
  const reason = make("p", `Published by ${release.by}: ${release.reason}`);
  const counts = make("p", `${release.starters.length} recorded starters · ${release.advance.length} qualifiers`);
  const children = [title, summary, reason, counts, resultsTable(release, meet.entrants),
    gapView(release, meet.entrants)];
  const basis = handicapBasis(release);
  if (basis) children.push(basis);
  board.replaceChildren(...children);
  if (result.sources.length) {
    board.append(installSources(result));
  }
  const note = make("p", `Edition published at meet version ${release.version}.`);
  if (release.number !== stage.history.at(-1)?.number) {
    note.textContent += " You are viewing an earlier edition, verified against the handicap table it embedded.";
  }
  board.append(note);
  addTableExports(board);
}

function noPublication(stage) {
  board.replaceChildren(make("h2", stage.rule.name), make("p",
    `${gridStatus(stage)} · No official classification has been announced.`));
}

function nextPoll() {
  if (timer) window.clearTimeout(timer);
  timer = undefined;
  if (!follow.checked || editionSelect.value !== "latest" || document.visibilityState !== "visible") return;
  timer = window.setTimeout(() => void refresh(), 7000);
}

function jobIsCurrent(id) {
  return generation === id;
}

function currentLink() {
  const url = new URL(location.href);
  const desiredStage = stageSelect.value || url.searchParams.get("stage") || "";
  const edition = editionSelect.value || url.searchParams.get("edition") || "latest";
  return { stage: desiredStage, edition, url };
}

function updateLocation(url, key, edition) {
  url.searchParams.set("stage", key);
  if (edition === "latest") url.searchParams.delete("edition");
  else url.searchParams.set("edition", edition);
  history.replaceState({}, "", url);
}

async function refresh(changeStage = false) {
  const desired = currentLink();
  const id = ++generation;
  running?.abort();
  running = new AbortController();
  const signal = running.signal;
  if (timer) window.clearTimeout(timer);
  timer = undefined;
  status.textContent = "Reading official publications...";
  board.setAttribute("aria-busy", "true");
  try {
    const meet = await read("/api/meet", signal);
    if (!jobIsCurrent(id)) return;
    const stage = listStages(meet, desired.stage);
    if (!stage) {
      board.replaceChildren(make("p", "There are no stages yet."));
      status.textContent = "";
      return;
    }
    listEditions(stage, changeStage ? "latest" : desired.edition);
    const edition = editionSelect.value || "latest";
    updateLocation(desired.url, stage.rule.id, edition);
    if (stage.history.length === 0) {
      noPublication(stage);
      shown = undefined;
      status.textContent = "Waiting for an official result.";
      return;
    }
    const request = new URLSearchParams({ stage: stage.rule.id });
    if (edition !== "latest") request.set("edition", edition);
    const details = await read(`/api/operations/publication?${request}`, signal);
    if (!jobIsCurrent(id)) return;
    const key = `${details.stage}/${details.edition.number}/${stage.history.at(-1)?.number}`;
    if (key !== shown) {
      display(details, stage, meet);
      shown = key;
    }
    status.textContent = edition !== "latest" ? "Following is paused while viewing this edition." : "Official results are current.";
  } catch (error) {
    if (jobIsCurrent(id) && error.name !== "AbortError") {
      status.textContent = board.childElementCount
        ? `${error.message} Showing the last successful view.` : error.message;
    }
  } finally {
    if (jobIsCurrent(id)) {
      running = undefined;
      board.removeAttribute("aria-busy");
      nextPoll();
    }
  }
}

function clearCurrent() {
  shown = undefined;
  board.replaceChildren();
  board.removeAttribute("aria-busy");
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void refresh();
});
stageSelect.addEventListener("change", () => {
  clearCurrent();
  void refresh(true);
});
editionSelect.addEventListener("change", () => {
  clearCurrent();
  void refresh();
});
follow.addEventListener("change", nextPoll);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && follow.checked && editionSelect.value === "latest") {
    void refresh();
  } else {
    nextPoll();
  }
});
void refresh();
