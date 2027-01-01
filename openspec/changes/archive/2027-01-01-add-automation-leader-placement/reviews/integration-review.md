# Integration Review — add-automation-leader-placement

- Change: `add-automation-leader-placement`
- Worktree: repository worktree `add-automation-leader-placement`
- Branch: `add-automation-leader-placement`
- Base commit: `1e18da3a9b1c149b3aca47cfb52fcf9823e10b95`
- Target-branch update merged before PR: `origin/main` at `01fa6d2ab85149eef7ad7d92999578ff55f7c08b` merged into the branch in `a930cf6c6` with no conflicts
- Eligible code commit after refreshed lane PASS: `4274be10e` (lane PASS recorded at `4274be10e`; lane review record committed in `15488547d`)
- Combined feature tree reviewed in round 2: `d7efb7d02`; merged tree reviewed in rounds 3-4: `a930cf6c6`; final corrected review record: `1809a4769` (later review-record bookkeeping does not stale PASS)
- Reviewer route: preferred Codex, actual independent read-only `subagent_codex` sessions (the backend cannot continue a session, so each review round used a fresh reviewer); no credentials, tokens, keys, or secret values were included
- Reviewers: `integration-review-placement` at `4a4461423` (BLOCKED); `integration-rereview-placement` at `d7efb7d02` (PASS, invalidated by the later merge/base change); `integration-rereview2-placement` at `e013f5f77` (round 3, BLOCKED on record wording); `integration-rereview3-placement` at `1809a4769` (round 4, PASS)
- Scope: combined tree, lane review `lane-1.md`, delta spec `specs/automation-placement/spec.md`, `proposal.md`, `design.md`, `tasks.md`, and full gate results

## Seam pass (task 2.1)

Inspected the full combined diff `git diff 1e18da3a9b1c149b3aca47cfb52fcf9823e10b95..f91b236c4`.
There is one reminder parser/filter implementation (`parseScheduleMessage`, `locateScheduleMessage`,
`filterScheduleMessages`), one durable registry (`PlacementRegistry`), one service installation in
`src/host/index.ts`, and one canary entry. The two `filterScheduleMessages` calls in `onPreStep` are
intentional: the pre-`next()` pass detects whether any leader-only reminder is present, and the
post-`next()` pass filters the actual decision messages so later listener changes are preserved.
No duplicate state mechanism, adapter, or safe simplification was found; no code changed in the seam
pass.

The later integration-review repairs in `4274be10e` were re-inspected: they add one registry
snapshot in `onPreStep` and one shared unrecognized-Schedule warning helper, with no duplicate
parser, filter, or state mechanism.

Verification:

`DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-remote-agents/test/host/automation-placement.test.ts packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts packages/plugin-remote-agents/test/host/host-runtime.test.ts`

Result after the review repairs: 3 test files passed, 53 tests passed.

## Conformance matrix (task 2.2)

### Shared automation placement service (delta requirement)

| Scenario | Implementation evidence | Test and command evidence | Status |
| --- | --- | --- | --- |
| Consumer creates a leader-only task | `createAutomationPlacement` service in `src/host/automation-placement.ts`; `installAutomationPlacement` publishes `automationPlacement`; `src/host/index.ts` installs it for the active row | `automation-placement.test.ts`: `creates a leader-only task with a default new_once target and persists the mark`; `canary` test creates `canary-leader` through `createLeaderTask`; `host-runtime.test.ts` asserts `automationPlacement` is provided | Met |
| Start-from-existing creation uses a new Session | Default `target` is `{ kind: 'new_once' }`; validated targets are `new_once` and `new` | `creates a leader-only task with a default new_once target and persists the mark`; source inspection of target validation | Met |
| Mark and clear an existing task | `setLeaderOnly` verifies via Schedule `view`, persists mark; `clear` removes idempotently; no Schedule `edit` call changes task fields | `marks and clears an existing task without editing Schedule` | Met |
| Restart preserves marks | Registry file `<stateDir>/automation-placement.json` loaded on construction | Service test reopens the registry; `runs pending tasks as ordinary while unloaded and restores persisted marks after reload`; real lifecycle remount asserts restored marks | Met |
| Existing-session target is refused | `createLeaderTask` rejects `target.kind === 'session'` before `schedule.create` | `refuses an existing-session target before creating a task` | Met |
| Missing Schedule task is refused | `setLeaderOnly` maps Schedule `schedule_not_found` to `task-not-found` and writes no mark | `refuses to mark a task that Schedule does not contain` | Met |

### Leader-only reminder gate (delta requirement)

| Scenario | Implementation evidence | Test and command evidence | Status |
| --- | --- | --- | --- |
| Leader passes the reminder | `onPreStep` returns `next()` unchanged when `isActiveLeader()` is true; host wires `runtime.leaseStatus().active === true` | `passes a leader-only reminder on the active leader without touching Schedule state`; real `delivers Run now on the leader...`; real lifecycle leader phase | Met |
| Non-leader suppresses the reminder | Follower removes leader-only Schedule reminders before enter; no `user/message`, `step/start`, or model request | `suppresses a leader-only reminder on a follower without calling next()`; real Run now/timed/submit/mixed tests and lifecycle follower assertions | Met |
| Missing leadership suppresses the reminder | `isLeader` treats false or throwing `leaseStatus()` as non-leader; missing/throwing leadership covered in unit harness | `suppresses when leadership is missing or the lookup throws` | Met |
| Ordinary task is unaffected | Filter only removes registered leader-only Schedule reminders; non-Schedule Messages and ordinary reminders pass through | `leaves ordinary tasks and non-schedule user Messages unchanged on a follower`; real mixed-batch and submit tests | Met |
| Mixed batch keeps ordinary tasks | `filterScheduleMessages` rewrites only the `reminders_json` payload line; preserves id/source/content lines and blocks | Unit `rewrites a mixed batch without changing its Message id or source`, `rewrites only the batch payload...`, and real `rewrites a timed mixed batch on a follower and passes it whole on the leader`; real lifecycle batch assertions | Met |
| Manual and source triggers follow the same gate | Same `agent/pre-step` gate applies after Schedule `Run now` and `submit()` delivery | Unit `applies the same gate to manual and source-observation reminders`; real Run now and submit tests; real lifecycle leader/follower submit and unload/reload submit | Met |
| Fully suppressed step does not start | Empty claimed-list branch returns `{ kind: 'enter', messages: [] }` without `next()`; real loop records no step/model call | Unit `makes no user message, step, or model call for a fully suppressed turn`; real follower suppression assertions in Run now, timed, submit, and lifecycle tests | Met |
| Queued ordinary message continues after suppression | Effect-local `pendingWake` WeakSet; `agent/status` idle listener calls public `agent.wake()` when inbox has pending input | Unit `continues queued ordinary next-turn input after a suppressed reminder becomes idle`; real `continues a queued ordinary message after a suppressed reminder in a busy real Session`; real lifecycle queued input after suppression | Met |
| Ordinary message arrives before idle | Idle listener checks inbox at occupied `idle` status, covering input appended before idle | Unit `wakes once idle for an ordinary message appended before idle, and not when inbox is empty`; real busy and lifecycle tests queue ordinary input before releasing the held turn | Met |
| Other pre-step listeners keep their work | Pre-filter plus post-`next()` re-filter of actual decision messages; mixed-batch rewrite preserves listener lines/blocks; fully suppressed path avoids `next()` | Unit `keeps ordinary reminders and later listener context from a mixed batch`, `preserves later listener changes to an allowed reminder in a mixed batch`, `preserves later listener lines and blocks while filtering a mixed batch`, and multi-block suppression test; real lifecycle listener context appears in model requests | Met |
| Full-lifecycle multi-session load | Service, pre-step gate, idle wake, effect cleanup, and unload/reload wiring in `automation-placement.ts`; Schedule left unchanged | Unit `handles the full multi-session lifecycle across PCs, queueing, mixed batches, failover, and reload`; real `runs the full two-session lifecycle across leader, follower, unload/reload, and lease regain` with two Sessions, held model call, queued input, lease loss/regain, one-shot/recurring/mixed/submit, pending unload/reload, events/model requests/receipts/next occurrences | Met |

### Reminder recognition and rewriting (delta requirement)

| Scenario | Implementation evidence | Test and command evidence | Status |
| --- | --- | --- | --- |
| One-shot and batch ids are recognized | `locateScheduleMessage` requires pinned reminder headers and parses `schedule_id_json` / `reminders_json` from any text block; pinned `0.4.0-rc.1` Schedule renderers inspected | Unit `parses one-shot and batch framing and leaves non-schedule messages unparsed`; real Schedule deliveries in integration tests | Met |
| Rewritten batch stays a valid reminder | Rewrite replaces only the payload line with surviving reminders, preserving Message id, source, and other content | Unit `rewrites a mixed batch without changing its Message id or source` and listener preservation regressions; real timed mixed-batch test asserts receipt id and surviving ordinary prompt | Met |
| Unrecognized Schedule format is left alone | Unknown Schedule messages are kept unchanged and warned once per step, including on leader and empty-registry branches; `[SCHEDULE CHANGE]` notices are recognized as non-reminder notices | Unit `leaves ordinary user messages untouched and warns on unrecognized Schedule framing`, `leaves Schedule change notices unchanged on a follower`, `warns about an unrecognized Schedule message on the leader`, and `warns about an unrecognized Schedule message when the registry is empty on a follower` | Met |
| Source observation keeps its payload | Non-leader filtering leaves allowed source observations intact; suppression drops only leader-only reminder framing | Unit `keeps source observation text on an allowed one-shot reminder` and `applies the same gate to manual and source-observation reminders`; real `suppresses submit on a follower and preserves its observation on the leader`; lifecycle submit assertions | Met |

### Placement failure boundaries (delta requirement)

| Scenario | Implementation evidence | Test and command evidence | Status |
| --- | --- | --- | --- |
| Plugin is disabled or unloaded | Effect cleanup disposes runtime and removes both listeners/service; Schedule continues ordinary delivery while plugin absent | Unit `removes the service and deferred wake on unload`; real `runs pending tasks as ordinary while unloaded and restores persisted marks after reload`; real lifecycle pending unload path | Met |
| Unload removes a deferred wake | `dispose()` sets disposed, clears WeakSet, and listener removal runs in effect cleanup; idle listener checks `disposed` | Unit `removes the service and deferred wake on unload` | Met |
| Registration fails after creation | `createLeaderTask` compensates by deleting the new task via Schedule `edit` and reports `registry-failed` if cleanup succeeds/fails | `removes a newly created task when persisting the mark fails` | Met |
| Schedule is unavailable | Lazy `ctx.get('schedule')` maps absent/throwing Schedule to `AutomationPlacementError('schedule-unavailable')` without creation | `rejects with a named error when Schedule is unavailable` | Met |
| No exactly-once promise | Gate runs only at `agent/pre-step`; no in-flight cancellation or cross-occurrence claim; README/design state the limitation | Unit lifecycle changes leadership while a held model call is in progress and the started call completes; source inspection shows no mid-step cancellation path; README line claims no exactly-once execution | Met |

### Proposal goals and design decisions

| Goal or decision | Evidence | Status |
| --- | --- | --- |
| One shared per-PC service and one pre-step listener, no consumer duplicate parsing | `automationPlacement` provided from one effect in `src/host/index.ts`; parser/filter/service live only in `src/host/automation-placement.ts`; canary consumes the service | Met |
| Leader decision uses active quorum-backed lease, not bound lead Session | Host wiring passes `runtime.leaseStatus().active === true`; unit covers missing/throwing leadership; design rationale recorded | Met |
| Gate reads one registry snapshot per step; concurrent service writes affect only later steps | `onPreStep` snapshots `leaderOnly = new Set(registry.list())` before the waterfall and uses the same `isMarked` predicate for both passes; regression `uses one registry snapshot across next() and applies concurrent clears to later steps` verifies `clear()` inside `next()` still suppresses the current step and affects later steps only | Met |
| Keep Schedule receipts, Sessions, next occurrences, and target behavior unchanged | Gate only filters pre-step Messages; Schedule tasks unmodified; unit asserts Schedule views unchanged; real tests assert receipt delivery and +60s next occurrences, including one-shot ended status | Met |
| Ordinary tasks, user Messages, mixed batches, `Run now`, `submit()`, queued continuation, later listeners remain correct | Gate/unit/real integration matrix rows above; lifecycle test covers two Sessions and busy queueing | Met |
| Durable local registry is atomic, local-only, corrupt-registry loud failure, and no task replication | `PlacementRegistry` temp-write + rename; local mark file per PC; corrupt registry test; design non-goal for replication; no cluster code path changed | Met |
| `createLeaderTask` defaults `new_once`, rejects `session`, supports compensation and stable error codes | Service implementation and `automationPlacement service` tests; README documents `schedule-unavailable`, `task-not-found`, `session-target-unsupported`, `invalid-request`, `registry-failed` | Met |
| Test-only canary exported separately, flat `every_seconds`, not in shipped setup/defaults | `src/host/canary.ts`, package `./canary` export; unit canary tests; real schedule contract inspected for flat `every_seconds`; the feature diff adds no canary row/default (the merged upstream release only version-bumps the setup package); `validate:repo` passed | Met |
| Host-only change; no DSH, Schedule, Automation editor, Git cleanup, or Client UI changes; additive migration and rollback | Feature diff against the original base `1e18da3a9` touches only `packages/plugin-remote-agents`, its setup vendored copies, OpenSpec change files, and `pnpm-lock.yaml`; the merge of target branch `origin/main` at `01fa6d2ab` adds only upstream release `v11.0.0-rc117` version bumps and worktree-guidance/AGENTS documentation (including root `package.json` version `11.0.0-rc117`), not DSH pins or feature code. `dsh.json` and `pnpm-workspace.yaml` remain unchanged from the original base, no DSH core/Client/UI/setup-default behavior changed, and rollback removes the new Host module/export/wiring while leaving Schedule data/ordinary task behavior intact | Met |
| Pinned DSH `0.4.0-rc.1` discipline | All gate commands ran with `DSH_SKIP_UPDATE=1`; `dsh.json` runtime remains `0.4.0-rc.1` and no DSH dependency pin moved; the merged upstream release changes only package versions to `11.0.0-rc117`; new plugin test devDependencies are all `0.4.0-rc.1` (existing `@deepseek-ai/cordis` `4.3.0`) | Met |
| Full-lifecycle multi-session load scenario from proposal | Real `runs the full two-session lifecycle across leader, follower, unload/reload, and lease regain` covers two live Sessions, busy held model call, queued ordinary input, one-shot, recurring, mixed batch, `submit()`, leader/follower/lease loss/regain, pending unload and reload, and Schedule receipts/next occurrences; unit lifecycle covers the fake multi-session queue/failover/reload scenario | Met |

## Full gate (task 2.3)

All commands ran from the change worktree on the pinned tree with `DSH_SKIP_UPDATE=1`:

- `pnpm install --frozen-lockfile` — PASS on the merged lockfile (`Lockfile is up to date`; 28 workspace projects; lockfile policy check passed).
- `pnpm check` — PASS: typecheck, lint, build (`26 workspace package(s), DSH 0.4.0-rc.1`, 10 client bundles), and Vitest on the merged base. Test totals: `286 passed | 1 skipped (287)` files; `3745 passed | 5 skipped (3750)` tests; duration 74.87s.
- `pnpm gen:check` — PASS: `gen:check: 898 generated files match (26 plugin(s), 1 library(ies))`.
- `pnpm validate:repo` — PASS: `validate-repo: 2149 file(s) scanned, 26 plugin package(s), AGENTS.md 13275 bytes (budget 16000), no problems`.
- `pnpm build` followed by `git diff --exit-code` — PASS: build reported 26 workspace packages and DSH `0.4.0-rc.1`; `git diff --exit-code` exited 0 with no generated drift.
- `dsh.json` — `runtime` and `enginesDsh` remain `0.4.0-rc.1` / `>=0.4.0-rc.1`; the upstream release merge sets root/workspace package version to `11.0.0-rc117` (the target branch's own release bump) without moving any DSH dependency pin; plugin test dependencies remain pinned to `0.4.0-rc.1`.

Environment note: the gate ran on Node `26.15.1` / pnpm `11.28.5`; the repository manifests declare Node `>=24.22.3 <25`, so this is an environment limitation rather than a claim that Node 24 was exercised.

## GIF pass (task 2.5)

Not applicable. This change has no visible Client UI behavior: it adds only a Host service,
Host pre-step/status listeners, a test-only Host canary export, Host tests, and documentation. No
Client slot, page, control, journey, prototype, or visual artifact was added or changed. No GIF or
stale visual artifact is presented as current.

## Rollback and failure boundaries

- Rollback removes the additive Host module, `src/host/index.ts` installation, package `./canary`
  export, and its tests/docs. Schedule tasks, delivery histories, and target Sessions are not
  migrated or deleted, and previously marked tasks revert to ordinary deliveries because the gate
  is gone.
- The gate is best-effort while the row is active: unload/disable removes the filter and leaves
  pending reminders ordinary; unrecognized Schedule-format Messages remain unchanged with a warning;
  a corrupt registry refuses service initialization; registry-write failure compensates newly
  created tasks; leadership lookup errors treat the PC as non-leader; no exactly-once guarantee is
  claimed across leadership changes.
- Deferred/non-blocking items: the test adapter's `abort()` releases only not-yet-started holds
  (test cleanup hardening only); supported-Node 24 validation is not available in this environment;
  live two-PC canary acceptance and any future Automation editor toggle remain owner follow-ups
  outside this change.

## Integration review verdict

**PASS** at `1809a4769` on the merged tree (`a930cf6c6` code).

The round-2 independent read-only reviewer found no blocking findings. The updated matrix rows
match source and tests; lane PASS at `4274be10e` applies; no code or test changed after lane PASS
except OpenSpec Markdown bookkeeping. The reviewer independently confirmed 53 affected tests,
`gen:check`, `validate:repo`, and 38 JS/declaration files matching in-memory compilation. The full
gate result was verified from this record; the round-2 reviewer did not rerun the writing
`check`/`build` commands. The reviewer made no file changes and wrote no PASS record.

After that PASS, `origin/main` advanced to `01fa6d2ab` (release `v11.0.0-rc117` and a worktree
guidance change). Merging it in `a930cf6c6` changed the base and package versions, so task 2.6
required the full gate rerun above and a fresh integration review round on the merged tree. No
feature source or test changed in the merge; the conformance matrix remains applicable.

Round 3 at the merged tree was **BLOCKED** only for a documentation evidence error: the host-only
scope row still said the combined diff left root `package.json` unchanged relative to the original
base, which became false after the upstream release/guidance merge. The code/merge had no
regressions, both earlier blockers remained closed, pins/scope/rollback/failure/GIF records were
confirmed. The row now separates the original-base feature diff from the merged target-branch
update explicitly.

Round 4 at `1809a4769` was **PASS**: the only change from `e013f5f77` was the
`integration-review.md` evidence correction; code, tests, generated files, lane PASS at
`4274be10e`, DSH pins, and setup defaults were unchanged. The reviewer confirmed the original-base
and merged-target comparisons and that no blocking finding remains. The reviewer did not rerun
build/test commands; the merged full gate results above were verified from the record.

### Review history

- `4a4461423` — **BLOCKED** by `integration-review-placement` on two confirmed defects: the
  post-`next()` filter re-read the mutable registry instead of using one snapshot, and
  leader/empty-registry early returns skipped unrecognized Schedule-format warnings.
- `4274be10e` (code) / `15488547d` (lane review record) — both defects fixed with regressions,
  lane review refreshed to PASS at `4274be10e`, and the full gate rerun with 3744 passing tests.
- `d7efb7d02` — **PASS** by `integration-rereview-placement`: both prior blockers closed at the
  cause with meaningful regressions, updated matrix accurate, no new blockers.
- `a930cf6c6` — merge of `origin/main` `01fa6d2ab`; base/package version changed, so integration
  PASS at `d7efb7d02` is stale and round 3 is required after the merged full gate.
- `e013f5f77` — **BLOCKED** by `integration-rereview2-placement` only for the host-only matrix row
  claiming root `package.json` was unchanged relative to the original base after the merged
  upstream release; no code regressions found. Record wording corrected.
- `1809a4769` — **PASS** by `integration-rereview3-placement`: documentation-only correction
  verified against both bases; no code/test/generated changes; no blocking finding remains.

### Closed findings

1. **Post-`next()` filter re-read a mutable registry.** `onPreStep` now captures `leaderOnly` once
   before the waterfall and uses one snapshot predicate for both passes; the regression
   `uses one registry snapshot across next() and applies concurrent clears to later steps` proves a
   `clear()` inside `next()` still suppresses the current step and affects later steps only.
2. **Unrecognized Schedule warnings skipped on leader/empty-registry branches.** `onPreStep` now
   scans and warns before those early returns through the shared warning helper; regressions cover
   both states through `onPreStep`, and the matrix row now cites those tests.

### Non-blocking limitations

- Supported Node 24 was not exercised in this environment; the gate ran on Node `26.15.1` and the
  record discloses this.
- Test-adapter active-hold cleanup hardening and the live two-PC canary acceptance remain the
  deferred owner follow-ups named above.
