import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createApp } from "../src/http/server.ts";
import { Journal } from "../src/journal/store.ts";
import { sample } from "../src/tournament/sample.ts";
import { overview } from "../src/tournament/stages.ts";
import { integrityReport } from "../src/journal/integrity.ts";
import type { State } from "../src/tournament/model.ts";

async function httpSession() {
  const journal = new Journal(sample());
  const app = createApp(journal);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;
  const get = async (path: string) => (await fetch(root + path)).json();
  const post = async (path: string, body: unknown) => {
    const response = await fetch(root + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, json };
  };
  return {
    journal, root, get, post,
    close: () => new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve())),
  };
}

function tieState(): State {
  return {
    schema: 1, version: 0,
    entrants: { X: "Xeno", Y: "Yara" },
    groups: [{ id: "race", name: "Racing group" }],
    entrantGroups: { X: "race", Y: "race" },
    handicapTables: [{
      id: "H1", family: "group-allowance", revision: 1, name: "Zero allowance",
      groups: [{ id: "race", name: "Racing group", allowanceMs: 0 }], actor: "setup",
    }],
    stages: [{
      rule: { id: "tie", name: "Tie Test", laps: 1, advance: 2, sources: [], entrants: ["X", "Y"] },
      state: "running", starters: ["X", "Y"], startBasis: [], history: [],
      handicap: { tableId: "H1", adoptedBy: "setup", version: 0 },
    }],
    observations: [
      { id: "E1", stage: "tie", entrant: "X", lap: 1, ms: 47000, source: "Loop", recorder: "Timing A", verifier: "Timing B", role: "primary" },
      { id: "E2", stage: "tie", entrant: "Y", lap: 1, ms: 51000, source: "Loop", recorder: "Timing A", verifier: "Timing B", role: "primary" },
    ],
    penalties: [], appeals: [], journal: [],
  };
}

test("sample gala ranks negative net times normally and keeps each edition's handicap snapshot", async () => {
  const session = await httpSession();
  try {
    const meet = await session.get("/api/meet");
    const gala = meet.stages.find((stage: any) => stage.rule.id === "gala");
    assert.equal(gala.history.length, 2);
    const baseline = meet.handicapTables.find((table: any) => table.revision === 1);
    const revised = meet.handicapTables.find((table: any) => table.revision === 2);
    assert.equal(baseline.groups.map((g: any) => g.allowanceMs).join(","), "0,0");
    assert.equal(revised.groups.find((g: any) => g.id === "show").allowanceMs, 120000);

    const first = gala.history[0];
    assert.equal(first.handicap.tableId, baseline.id);
    assert.deepEqual(first.advance, ["G01", "G02", "G03"]);
    for (const row of first.rows) {
      assert.equal(row.handicapMs, 0);
      assert.equal(row.netMs, row.totalMs);
      assert.ok(row.group);
    }

    const corrected = gala.history[1];
    assert.equal(corrected.handicap.tableId, revised.id);
    assert.equal(corrected.handicap.groups.find((g: any) => g.id === "show").allowanceMs, 120000);
    assert.deepEqual(corrected.rows.map((row: any) => [row.entrant, row.rank, row.groupRank, row.rawMs,
      row.handicapMs, row.penaltyMs, row.netMs, row.bestMs]), [
      ["G05", 1, 1, 108000, 120000, 0, -12000, 53500],
      ["G04", 2, 2, 108000, 120000, 0, -12000, 54000],
      ["G01", 3, 1, 100000, 0, 0, 100000, 50000],
      ["G02", 4, 2, 101000, 0, 0, 101000, 50200],
      ["G03", 5, 3, 102000, 0, 4000, 106000, 51000],
    ]);
    assert.deepEqual(corrected.advance, ["G05", "G04", "G01"]);
    // The tied net pair is split by the pre-existing fastest-lap basis.
    assert.ok(corrected.rows[0].bestMs < corrected.rows[1].bestMs);

    // The printed old edition is still served with its original group/handicap basis.
    const oldEdition = await session.get("/api/operations/publication?stage=gala&edition=1");
    assert.equal(oldEdition.edition.number, 1);
    assert.equal(oldEdition.edition.handicap.tableId, baseline.id);
    assert.deepEqual(oldEdition.edition.rows.map((row: any) => row.entrant), ["G01", "G02", "G03", "G05", "G04"]);
    const newEdition = await session.get("/api/operations/publication?stage=gala&edition=2");
    assert.equal(newEdition.edition.handicap.tableId, revised.id);
  } finally {
    await session.close();
  }
});

test("penalty trial and the official edition use the same net tie-break basis", async () => {
  const journal = new Journal(tieState());
  const app = createApp(journal);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  assert(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}`;
  const get = async (path: string) => (await fetch(root + path)).json();
  const post = async (body: unknown) => {
    const response = await fetch(root + "/api/commands", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  };
  try {
    // X at 47.0 s + a 4 s track-limit trial reaches Y's 51.0 s net; X has the
    // faster fastest lap and must win the tie in the trial projection.
    const trial = await get("/api/trial?stage=tie&entrant=X&code=track-limit");
    assert.equal(trial.rankingBasis.primary, "netMs");
    assert.deepEqual(trial.rankingBasis.tieBreaks, ["bestMs", "entrantId"]);
    assert.deepEqual(trial.rows.map((row: any) => [row.entrant, row.rank, row.netMs, row.bestMs]), [
      ["X", 1, 51000, 47000],
      ["Y", 2, 51000, 51000],
    ]);
    assert.deepEqual(trial.advance, ["X", "Y"]);

    // The scenario bench resolves the same tie with the same comparator.
    const bench = await fetch(root + "/api/operations/scenarios", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage: "tie", trials: [{ name: "X limit", entrant: "X", code: "track-limit" }] }),
    }).then((response) => response.json());
    const scenarioRow = bench.scenarios[0].changes.find((row: any) => row.entrant === "X");
    assert.equal(scenarioRow.before, 1);
    assert.equal(scenarioRow.after, 1);
    assert.equal(scenarioRow.deltaMs, 4000);

    const baseVersion = journal.read().version;
    const penalize = await post({ kind: "penalize", stage: "tie", actor: "Track steward",
      baseVersion, entrant: "X", code: "track-limit" });
    assert.equal(penalize.status, 200, JSON.stringify(penalize.json));
    const publish = await post({ kind: "publish", stage: "tie", actor: "Results desk",
      baseVersion: penalize.json.version, reason: "Official tie check" });
    assert.equal(publish.status, 200, JSON.stringify(publish.json));

    const edition = await get("/api/operations/publication?stage=tie&edition=1");
    assert.deepEqual(edition.edition.rows.map((row: any) => [row.entrant, row.rank, row.netMs, row.bestMs]), [
      ["X", 1, 51000, 47000],
      ["Y", 2, 51000, 51000],
    ]);
    // Trial ordering and official ordering are the same comparator outcome.
    assert.deepEqual(trial.rows.map((row: any) => row.entrant), edition.edition.rows.map((row: any) => row.entrant));
  } finally {
    await new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve()));
  }
});

test("adopting a new handicap table publishes a corrected edition and leaves earlier editions intact", async () => {
  const session = await httpSession();
  try {
    let meet = await session.get("/api/meet");
    const galaBefore = meet.stages.find((stage: any) => stage.rule.id === "gala");
    const edition1 = galaBefore.history[0];
    const edition2 = galaBefore.history[1];
    const baseVersion = meet.version;

    const saved = await session.post("/api/commands", {
      kind: "upsert-handicap-table", stage: "gala", actor: "Rules desk", baseVersion,
      name: "December adjustment (十二月让时表)",
      groups: [
        { id: "race", name: "Racing group (竞速组)", allowanceMs: 1000 },
        { id: "show", name: "Exhibition group (表演组)", allowanceMs: 130000 },
      ],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const tableId = saved.json.result.id;
    assert.match(tableId, /^H\d+$/);

    const adopted = await session.post("/api/commands", {
      kind: "adopt-handicap", stage: "gala", actor: "Rules desk",
      baseVersion: saved.json.version, table: tableId,
    });
    assert.equal(adopted.status, 200, JSON.stringify(adopted.json));
    assert.equal(adopted.json.result.tableId, tableId);

    const published = await session.post("/api/commands", {
      kind: "publish", stage: "gala", actor: "Results desk",
      baseVersion: adopted.json.version, reason: "Corrected under December table",
    });
    assert.equal(published.status, 200, JSON.stringify(published.json));
    assert.equal(published.json.result.number, 3);
    assert.equal(published.json.result.handicap.tableId, tableId);
    assert.deepEqual(published.json.result.rows.map((row: any) => [row.entrant, row.netMs]), [
      ["G05", -22000], ["G04", -22000], ["G01", 99000], ["G02", 100000], ["G03", 105000],
    ]);

    // Earlier printed editions are unchanged and still cite their own tables.
    const old1 = await session.get("/api/operations/publication?stage=gala&edition=1");
    const old2 = await session.get("/api/operations/publication?stage=gala&edition=2");
    assert.equal(old1.edition.handicap.tableId, edition1.handicap.tableId);
    assert.equal(old2.edition.handicap.tableId, edition2.handicap.tableId);
    assert.deepEqual(old2.edition.rows.map((row: any) => row.netMs), [-12000, -12000, 100000, 101000, 106000]);

    // Stale writes and invalid rule input are rejected.
    const stale = await session.post("/api/commands", {
      kind: "adopt-handicap", stage: "gala", actor: "Rules desk", baseVersion: baseVersion, table: tableId,
    });
    assert.equal(stale.status, 409);
    const badTable = await session.post("/api/commands", {
      kind: "upsert-handicap-table", stage: "gala", actor: "Rules desk",
      baseVersion: (await session.get("/api/meet")).version,
      name: "Bad", groups: [{ id: "Bad Id!", name: "Bad", allowanceMs: 0 }],
    });
    assert.equal(badTable.status, 422);
    const unknown = await session.post("/api/commands", {
      kind: "adopt-handicap", stage: "gala", actor: "Rules desk",
      baseVersion: (await session.get("/api/meet")).version, table: "H-NOPE",
    });
    assert.equal(unknown.status, 404);
  } finally {
    await session.close();
  }
});

test("handicap bench trials several stages side by side without changing the meet", async () => {
  const session = await httpSession();
  try {
    const meet = await session.get("/api/meet");
    const revised = meet.handicapTables.find((table: any) => table.revision === 2).id;
    const before = session.journal.read();

    const bench = await session.post("/api/handicap/bench", {
      items: [
        { stage: "gala", table: revised },
        { stage: "heat", table: revised },
        { stage: "plate" },
      ],
    });
    assert.equal(bench.status, 200, JSON.stringify(bench.json));
    assert.equal(bench.json.items.length, 3);
    const heat = bench.json.items.find((item: any) => item.stage === "heat");
    assert.deepEqual(heat.current.advance, ["B07", "A12", "C21"]);
    assert.deepEqual(heat.candidate.advance, ["D05", "E18", "B07"]);
    assert.deepEqual(heat.gained, ["D05", "E18"]);
    assert.deepEqual(heat.lost, ["A12", "C21"]);
    const d05 = heat.candidate.rows.find((row: any) => row.entrant === "D05");
    assert.equal(d05.netMs, -14000);
    assert.equal(d05.handicapMs, 120000);
    const gala = bench.json.items.find((item: any) => item.stage === "gala");
    assert.deepEqual(gala.candidate.advance, ["G05", "G04", "G01"]);
    const plate = bench.json.items.find((item: any) => item.stage === "plate");
    assert.equal(plate.candidate.rows.length, 3);

    // Read-only board endpoint supports an explicit table too.
    const board = await session.get(`/api/handicap/board?stage=heat&table=${revised}`);
    assert.deepEqual(board.rows.map((row: any) => row.entrant),
      heat.candidate.rows.map((row: any) => row.entrant));
    assert.equal(board.adopted.id, meet.handicapTables.find((t: any) => t.revision === 1).id);
    assert.deepEqual(session.journal.read(), before);

    const badStage = await session.post("/api/handicap/bench", { items: [{ stage: "nope" }] });
    assert.equal(badStage.status, 404);
    const empty = await session.post("/api/handicap/bench", { items: [] });
    assert.equal(empty.status, 422);

    const page = await fetch(session.root + "/handicap").then((response) => response.text());
    assert.match(page, /Handicap bench/);
    const jsResponse = await fetch(session.root + "/handicap.js");
    assert.equal(jsResponse.status, 200);
    assert.match(await jsResponse.text(), /evaluateHandicapBench|\/api\/handicap\/bench/);
  } finally {
    await session.close();
  }
});

test("handicap tables and edition snapshots survive a durable snapshot reload", () => {
  const folder = mkdtempSync(join(tmpdir(), "scoreappeal-handicap-"));
  try {
    const file = join(folder, "meet.json");
    const journal = new Journal(sample(), file);
    journal.submit({
      kind: "post-briefing", stage: "gala", actor: "Rules desk",
      baseVersion: journal.read().version, facility: "results",
      title: "Handicap desk", message: "Tables are published with every edition.",
    });
    const reloaded = new Journal(sample(), file).read();
    assert.equal(reloaded.handicapTables?.length, 2);
    assert.deepEqual(reloaded.groups?.map((group) => group.id), ["race", "show"]);
    assert.equal(reloaded.entrantGroups?.G04, "show");
    const gala = reloaded.stages.find((stage) => stage.rule.id === "gala")!;
    assert.equal(gala.history.length, 2);
    assert.equal(gala.history[1].handicap?.tableId, reloaded.handicapTables![1].id);
    assert.equal(gala.history[1].handicap?.groups[1].allowanceMs, 120000);
    assert.equal(gala.handicap?.tableId, reloaded.handicapTables![1].id);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the seeded handicap meet passes the ledger integrity check", () => {
  const report = integrityReport(sample());
  assert.equal(report.totals.errors, 0, JSON.stringify(report.issues, null, 2));
});
