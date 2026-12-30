# Lane 2 review record

- Change: `redesign-dependencies-automation`
- Lane: 2 — Dependencies Host, admission, journal, and incidents
- Implementation commits: `096787be6`, repair rounds `ef62eb545`, `9da623a1`, `775eb8961`
- Integration merges: `8f964101d`, `b42381569`, `47642a86c`, `55fdc52f0`
- Reviewers (independent read-only Codex sessions, none authored the plan or lane):
  - round 1 `codex-lane-2-review` at `096787be6` — BLOCKED
  - round 2 `codex-lane-2-rereview` at `ef62eb545` — BLOCKED
  - round 3 `codex-lane-2-rereview-2` at `9da623a1` — BLOCKED
  - round 4 `codex-lane-2-rereview-3` at `775eb8961` — PASS
  - post-PASS confirmation `codex-lane-2-rereview-4` at integration `fc959988c` — PASS (Host code identical; only portable test path helper and main merge after PASS)
- Preferred reviewer routing: Codex. Redaction: requests contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS at `775eb8961` — no blocking findings.

## Blocking findings and closure

1. Observations were acknowledged before the journal write, so a write failure lost evidence. Closed: journal persists first, ack runs only after success; fault-injection tests cover write failure and recovery without duplicate escalations.
2. Local suppression recorded `unknown` and admission then rejected the occurrence, preventing quorum recovery inside the window. Closed: admission allows a local unknown without a start to transition to `started` when revalidation passes; started/completed/failed/blocked/skipped/interrupted/owner-confirmed remain protected.
3. GET status called mutating reconciliation. Closed: `status()` is read-only; tests assert no Schedule create/edit/delete, state writes, or acknowledgements.
4. `nextRunAt` ignored binding anchors. Closed: status computes the earliest next occurrence over active bindings (tested for biweekly anchor, weekly, monthly, multiple bindings, and fallback).
5. New `hostStartedAt` was treated as proven host-offline after a restart. Closed: durable availability intervals with clean stop vs crash; only full-window confirmed running produces a proven standalone miss, clean whole-window off produces `host-offline`, crash/partial/insufficient evidence produces `unknown` without escalation.
6. Stale `started` recovery used plugin-instance id and missed live sessions. Closed: process-scoped id (survives HMR/replacement), production live-session lookup via `agents`/`sessions`, and interrupted transition for dead sessions/new processes without rerun.
7. Task could be created without a persisted binding and then duplicated. Closed: durable creation intent before create, adoption of existing owned task by bootstrap marker/title, no duplicate on binding write failure.
8. No background reconciliation. Closed: guarded periodic timer, event listeners (`loader/volatile-update`, `schedule/changed`, `loader/config-update`, `plugin-manager/changed`, `hmr/reload`, session turn/end), coalescing, heartbeat, cleanup on dispose, and tests for placement-loss pause/missed incident without UI/config change.
9. Runtime `std:timer` getter failure in real DSH Host after saving config. Closed: guarded Cordis property access and global timer fallback with `unref`/`clearInterval`, tested with throwing getter.
10. Intent-only owned task stayed active under persistent binding-write failure on placement loss/deselect/teardown. Closed: recovered owned tasks remain in in-memory lifecycle and are paused/deleted even when binding writes continue to fail; intents persist and converge later; tests keep failure active through assertions.

## Verified evidence

- Final reviewer run on `775eb8961`: `packages/plugin-dependencies/test/host`, `test/client`, `test/assets` — 152/152 tests across 14 files passed on Node 24.22.3; `tsc -p tsconfig.check.json --noEmit --incremental false` passed; biome clean for changed files; `git diff --check` clean.
- Reviewer confirmed owned-path boundaries, no `lib/**` in lane commits, no secrets/machine paths/forbidden external GitHub setup.
- Author evidence: `evidence/lane-2/checks.md` and `evidence/lane-2/notes.md` (RED/GREEN, runtime evidence seam, availability intervals, intent recovery, timer/event lifecycle).
- Real DSH Web Host integration was subsequently verified by the lead in a throwaway `DSH_HOME`: save/reload, selection persistence, status error/retry, placement states, confirmation, escalations, and timer-driven host startup (UI evidence under `evidence/lane-3/ui/`).
- Final portability edits (`winPath` test helper replacing drive-path literals in seven Lane 2 test files) were verified as mechanical with unchanged assertions/coverage; 154 tests across 14 files passed on `fc959988c`; `tsc` and biome checks passed; `git diff --check` clean.

## Post-PASS integration addendum

After lane PASS, the serial integration tail changed Host behavior and tests in `9d30c311e`, `fb1c14f4c`, `2aaae51df`, and `a244c1033`: repository probe unavailability and registry/Workspace errors preserve owned tasks; status reports registry errors instead of an empty list; explicit deselection/removed Workspace/confirmed identity change prune owned tasks even while placement is blocked; recognized intent-only tasks pause under blocked placement even when Git is unavailable; legacy dashboard build artifacts were removed from package and setup vendor; `stateDir` resolution follows the active placement service, explicit override, Remote agents Loader row, then default. Fresh independent read-only reviews (`codex-fix-rereview-2`/`-3`/`-4`, final integration `codex-integration-review-5`) verified all findings closed with regression tests and recorded final PASS in `reviews/integration-review.md`.
