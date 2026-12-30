# Lane 2 checks

All commands ran in the `redesign-deps-lane-2` worktree with Node 24 on `PATH`. No secrets, tokens,
or absolute machine paths are recorded here.

## Round 1 RED (tests added before implementation)

```text
pnpm exec vitest run packages/plugin-dependencies/test/host
```

- 9 test files failed, 3 passed (12 files); 3 tests failed, 21 passed (24 tests).
- The new Host suites failed because the new Host modules and exports did not exist yet (missing
  `config`, `schedule-rule`, `state`, `repositories`, `prompts`, `placement`, `runtime`, `tools`,
  and `status-route`), and the old Host still exposed the removed inventory/list surface.
- After the RED run the obsolete Host modules (`check.ts`, `inventory.ts`, `inventory.generated.ts`,
  `presence.ts`, `routes.ts`, `sources.ts`, `version.ts`) and old Host tests/fixtures
  (`check-inventory.test.ts`, `check.test.ts`, `fixture.ts`, `managed-runtime.test.ts`,
  `presence.test.ts`, `routes.test.ts`) were removed and replaced by the new Host modules/tests.

## Round 2 RED (independent review findings, tests added before fixes)

```text
pnpm exec vitest run packages/plugin-dependencies/test/host/review-fixes.test.ts
```

- 1 test file failed, 12 tests failed | 2 passed (14 tests) before the review fixes.
- Failures reproduced: observations acknowledged before journal persistence, follower/local
  suppression occurrence never promotable to `started`, GET status creating tasks/acking/writing,
  `nextRunAt` ignoring binding anchors, crash/outside-window Host evidence misclassified as
  `host-offline`, stale `started` occurrences never reconciled to `interrupted`, no durable
  creation intent/adoption after binding write failure, and no background timer/event reconciliation
  lifecycle.
- Two extra regressions (injected dead-session check and shutdown clean-stop recording) were added
  with the same fix round.

## Round 3 regression tests (real DSH Host reload, HMR process identity, intent recovery)

- Added `review-round2.test.ts` covering: same-process HMR/replacement preserves `started` with
  production `agents.get(sessionId)`/`sessions.get(sessionId)` live checks and allows `finish`;
  dead same-process session and different `hostProcessId` both reconcile `started` to
  `unknown/interrupted` without rerun/escalation; intent-only task adoption+pause under blocked
  placement, deselection delete+mark clear, ambiguous-candidate log/no-delete/no-create,
  row-disabled/bundle-removed teardown with empty bindings operating on bootstrap-marker owned
  tasks while preserving user tasks; throwing fake `setInterval` getter
  (`cannot get property "std:timer" without inject`) falls back to the global timer, ticks reconcile,
  and clears on dispose. Follow-up regression tests keep the binding write failure active through
  the whole flow: blocked placement pauses the intent-only task (`active:false`), keeps the intent,
  creates no duplicate, then converges binding/intent/active resume after writes recover; deselection
  deletes the task and clears its mark; row-disabled pauses and bundle-removed deletes owned tasks
  with empty bindings and continuing binding write failure while user tasks stay untouched.
- These regression tests were added directly with the fix; final runs are below.

## GREEN (Host suites)

```text
pnpm exec vitest run packages/plugin-dependencies/test/host
```

- 9 test files passed, 111 tests passed (0 failed).

Covered scenarios:

- `schedule-rule.test.ts`: weekly/biweekly/monthly Schedule timing (native weekly rule, anchored
  RRULEs), first future occurrence, anchored parity, month rollover, DST transitions for
  Europe/Berlin and America/New_York, bounded occurrence history, expected-occurrence validation,
  schedule revision stability.
- `config.test.ts`: defaults, `DSH_HOME` and absolute overrides, volatile field unwrapping,
  validation, exported volatile `Config` schema, default `<DSH_HOME>/dependencies` state directory.
- `status.test.ts`: local Workspace Git resolution, `mainDirectory` with path fallback, remote
  Workspace exclusion, non-Git disabled/not selected, canonical id deduplication, first-run default
  selection, explicit selection, unreadable Git runner, status payload/route, journal escalations,
  weekly/biweekly/monthly rule fallback, all placement modes and confirmation binding including a
  later removal cycle.
- `lifecycle.test.ts`: configured cluster leader-only creation through `createLeaderTask` with
  `new` target/local Workspace id, bootstrap-only task prompt and 120-char title bound, fresh
  standalone ordinary Schedule tasks, configured-without-placement blocking, unknown status
  blocking, removed-cluster confirmation required/confirmed/later cycle, ordinary creation after
  confirmation, restart reuse without duplicates, frequency/prompt/workspace updates and missing
  task recreation, deselect task deletion + mark clear while preserving user tasks, placement loss
  pause/resume, explicit selection not auto-enabling new Workspaces, live
  `loader/volatile-update` reconciliation, disable pause, bundle-removal delete/clear preserving
  user tasks/data and unregistering tools, replacement/shutdown untouched.
- `admission.test.ts`: tool schemas, bootstrap-only task prompt, valid in-window admission ignoring
  model-supplied values and recording `started` before instructions, 15-minute boundary and late
  delivery after restart, manual-run admission as a separate occurrence without moving the schedule,
  missing session/no
  history/history error/ambiguity refusals without instructions, replay and existing-escalation
  refusals, cluster leader-only/active-leader authorization, blocked modes vs confirmed standalone,
  finish outcomes with filtered string links, idempotent finish, other-session isolation, interrupted
  outcome through `turn/end` and `sessionEnded`, cross-PC best-effort local starts.
- `incidents.test.ts`: standalone proven miss with durable pending escalation reachable through
  status/incidents after reconciliation without maintenance, host-offline and insufficient-evidence
  paths, production Host-interval evidence for running/clean-offline/unknown, cluster
  no-local-evidence and suppression observation causes, acknowledgment, repeated-observation
  convergence, isolated node/leader change/quorum-restored local evidence without auto-escalation,
  owner confirmation and non-confirmable states, incidents list/instructions/record/dismiss, URL
  preservation, single record updates, no maintenance start, any-session availability.
- `review-fixes.test.ts`: journal-before-ack ordering with injected journal write failure and replay
  convergence; suppression `unknown` → `started` promotion inside the window while follower/refusal
  and owner-confirmed refusal are preserved; read-only GET status with selected repo without binding
  and pending observations (no Schedule create/edit/delete, no state writes, no ack, correct
  snapshot); binding-anchor `nextRunAt` for biweekly/weekly/monthly/multiple/fallback; Host
  availability intervals for running/clean-off/ crashed-restart/partial-overlap/stopped-after-window
  and seam intervals; stale `started` recovery (new Host process, legacy record, injected
  dead-session check) while current-process active start stays untouched; creation intent before
  create, adoption after binding write failure, and no create on intent write failure; timer ticks
  for placement-loss pause and standalone missed escalation, `schedule/changed` subscription, timer
  cleanup on dispose, shutdown clean-stop recording, and logged timer reconcile errors.
- `review-round2.test.ts`: process-scoped HMR `started` preservation with production live-session
  lookup and `finish`; dead-session and new-process interruption without rerun; intent-only task
  adoption/pause under blocked placement, deselection delete + mark clear, ambiguous candidates
  untouched, row-disabled/bundle-removed teardown with empty bindings on marker-owned tasks while
  preserving user tasks; throwing `std:timer` getter fallback timer tick/dispose; persistent
  binding-write failure during blocked pause/deselection/teardown.
- `host-cleanup.test.ts`: exact new Host source/test file sets, absent obsolete files, no old
  inventory/list/sidebar/handoff identifiers, Host entry exports `name`, `inject`, `Config`,
  `apply`.

## GREEN (unchanged client and asset suites)

```text
pnpm exec vitest run packages/plugin-dependencies/test/client packages/plugin-dependencies/test/assets
```

- 5 test files passed, 41 tests passed (0 failed). No client or asset files were edited.

## Static checks

```text
pnpm exec tsc --noEmit --composite false --declaration false --declarationMap false -p packages/plugin-dependencies/tsconfig.json
```

- Exit 0.

```text
pnpm exec tsc -p tsconfig.check.json --noEmit
```

- Exit 0 (repo-wide typecheck including package sources and tests).

```text
pnpm exec biome check packages/plugin-dependencies/src/host packages/plugin-dependencies/test/host
```

- Exit 0.

## Notes

- `packages/mesh-core/lib/**` already present in this worktree (built by Lane 1) was used as a
  local prerequisite and was not modified or committed by Lane 2.
- Generated `lib/**`, manifests, client, assets, locale, scripts, and planning artifacts were not
  edited. See `notes.md` for evidence-seam documentation and minimal ambiguity resolutions.
