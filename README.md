# ScoreAppeal

ScoreAppeal is a local race-control workbench for a synthetic circuit meet. It uses TypeScript on Node.js 22.18+ (native type stripping), browser JavaScript and no external dependencies.

```sh
npm run check:syntax
npm test
npm start
```

Open http://127.0.0.1:4100 in a current browser. The server binds to loopback. The workbench uses operator labels for simulated separation of duties. Set `PORT` to choose another port and `SCOREAPPEAL_DB` to choose a snapshot file. The default is `var/meet.json`. Point the server at a new path to open an independent copy of the synthetic meet. Run one server per snapshot path.

## Race control walkthrough

1. In East Pier Heat, record lap 1 for K02 with source Loop 1 and recorder Timing C. Verify the new record as Timing D. The live table shows only lap 2 missing. A reading entered by the same verifier as recorder is not accepted.
2. In Breakwater Semi-final, try a 9-second unsafe release penalty for B07. The trial qualifiers become A12 and C21. The official qualifiers remain B07 and A12.
3. In Breakwater Semi-final, note C21's track-limit penalty ID. Record a supplemental lap 2 reading for C21 (50200 ms, source Review camera) and verify it with a different operator label. File a penalty appeal referencing that penalty and the new evidence, requesting 0 ms. Accept as a separate adjudicator. The live qualifiers become C21 and B07. Publish to update Beacon Final's eligibility. The first result stays in publication history.
4. In Harbor Heat, note D05's official lap 1 evidence ID. Add and independently verify a 49000 ms supplemental lap 1 reading for D05. File a lap appeal referencing those two IDs, accept it, and publish. The Semi-final shows D05 as newly eligible and C21 as a recorded starter no longer eligible. Its actual starters and published results remain reviewable. The Final continues to source its field from the Semi-final's current official publication.
5. Open **Handicap bench · 让时试算** (`/handicap`). The seeded **Group Handicap Gala** (`gala`) runs the Racing group (竞速组: A12, B07, C21, K02, L14, G01–G03) and the Exhibition group (表演组: D05, E18, M09, G04, G05) on one stage. Gala edition 1 uses the zero-allowance baseline table: G05 and G04 both total 108 000 ms and are split by fastest lap (53.500 s vs 54.000 s). The sample then appends a revised table giving the show group a 120 000 ms allowance, adopts it on gala and publishes edition 2: G05 and G04 carry net −12 000 ms — negative nets rank normally — and remain ordered by fastest lap ahead of G01. Open edition 1 in **Official results** or the **Steward desk → Results printout**: it still cites the baseline table and its original group allowances through the handicap snapshot embedded in the edition, even though gala now points at the revised table. On the bench page, choose a further "December" table (race 1 000 ms, show 130 000 ms) for gala and run the all-stage trial: G05/G04 move to net −22 000 ms, while choosing that table for Heat would promote D05 and E18 (D05 net −14 000 ms). Adopt the selected table on a card and publish a new corrected edition when the trial matches the rules decision.

## Operations views

- **Reports and evidence** shows live and official lap splits, source pathways, appeal and penalty provenance, changes between editions and an operator-filtered chronology. Export a displayed table as CSV.
- **Steward desk** records and retires stage briefings, lists work still outstanding, compares published and live readiness, and inspects references in the local ledger. Look up a driver or print an exact official edition.
- **Penalty scenarios** compares independent penalty changes against the same live state. Running a scenario changes no timing, penalties or published results.
- **Timing sheet** checks pasted CSV with header entrant,lap,ms,source,role. Rows that pass can be recorded together against the checked meet version, then verified independently in Race control.
- **Official results** follows protected published editions, with a linkable stage and edition selector and a gap view. Select an earlier edition to inspect its original results; each edition shows the exact handicap table and per-driver allowances it used.
- **Handicap bench** (`/handicap`) saves frequent rule changes as immutable, append-only group allowance table revisions, trials any table choice across several stages in one read-only run with separate Raw / Handicap / Penalty / Net columns, rank-and-net change lists and qualification gains/losses, and adopts a table or publishes a corrected edition from the same cards. Every official edition durably embeds the table id, family, revision, group rules and per-driver group assignment, so a printed old board can be re-checked against the original 组别 and 让时 after the rules move on. All grids export CSV.

## Rules and local HTTP

Verified primary lap readings determine raw time. A verified supplemental reading affects scoring only through an accepted decision. Finished entrants rank by the shared `rankRows()` comparator: missing laps last (and unranked), then `netMs`, then fastest lap (`bestMs`; no lap is `Infinity`), then entrant ID with `localeCompare("en")`. The same comparator powers the live projection, `/api/trial`, scenario and handicap-bench trials and every published edition, so a penalty trial and the official board can never use different tie-breaks. Missing laps bar publication. Track limits add 4000 ms and unsafe release adds 9000 ms. Pending or denied decisions have no score effect. Accepted decisions change the live projection; downstream eligibility only follows publications. Once started, a stage's actual grid and source edition references are frozen.

### Groups and handicap (让时)

Entrants may be assigned to competition groups (`state.groups` + `state.entrantGroups`; the seed defines `race` 竞速组 and `show` 表演组). A `HandicapTable` holds one non-negative allowance per group (milliseconds, 0–900 000). A stage references one adopted table (`Stage.handicap`); scoring computes `rawMs` (sum of effective lap times), `penaltyMs` (effective penalties), `totalMs = rawMs + penaltyMs`, `handicapMs` (the adopted table's allowance for the entrant's group, 0 with no table/group) and `netMs = totalMs − handicapMs`. Net may be negative for a large concession; negative rows keep normal ranks and group ranks with no clamping. Tables are append-only: saving a table creates `H<version+1>` with a per-family incrementing `revision` and never mutates an earlier row. Publishing computes a `HandicapSnapshot` (`tableId`, `family`, `revision`, `name`, cloned group rules, and one assignment per row with entrant/group/groupName/handicapMs) embedded in the `Publication`; old editions and their printouts therefore stay checkable after new tables are adopted.

## Rules and local HTTP

- `GET /api/meet` returns the latest version, groups and assignments, handicap table summaries, timing evidence, live projection, docket, official results and historical editions (each edition carries its handicap snapshot).
- `GET /api/trial?stage=semi&entrant=B07&code=unsafe-release` returns a read-only penalty trial with its originating stage and version. Add `&table=H3` to project the trial under a saved handicap table (unknown ids return 404).
- `GET /api/handicap/board?stage=gala[&table=H2][&entrant=G03&code=track-limit]` returns one read-only classification board for a stage, optionally under a table and/or an ephemeral penalty trial.
- `POST /api/handicap/bench` takes `{ "items": [{ "stage": "gala", "table": "H2" }, { "stage": "heat" }] }` (1–20 items; `table` omitted/`""` means the stage's adopted table; an item may also carry `penalty: { entrant, code }`). Each item returns the current and candidate projections, per-row rank/net changes and gained/lost qualifiers; the meet state is not mutated.
- `POST /api/commands` accepts a JSON object with `kind`, `stage`, `actor`, `baseVersion` and action fields. Core commands are `start`, `observe`, `verify`, `penalize`, `appeal`, `decide` and `publish`. Handicap commands: `upsert-handicap-table` (aliases `save-handicap-table`, `create-handicap-table`, `save-handicap`, `handicap-table`) with `{ name, groups: [{ id, name, allowanceMs }], adopt?: true }`; `adopt-handicap` (aliases `adopt-handicap-table`, `set-handicap-table`, `use-handicap-table`, `apply-handicap`) with `{ table: "H2" }`; `assign-groups` (aliases `assign-group`, `set-entrant-group`, `set-group`) with `{ assignments: [{ entrant, group }] }` or a single `{ entrant, group }`. HTTP 409 asks the caller to reload before retrying; validation failures use 400/404/422. The workbench and `/handicap` forms use the same endpoint.

