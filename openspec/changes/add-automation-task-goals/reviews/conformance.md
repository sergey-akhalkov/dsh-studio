# Conformance

- Base: `1ddb3249c` plus branch `add-automation-task-goals`
- Final code commit under review: `48a34c87b` (generated output `159da6e0a`, review bookkeeping only after)
- Gate: `node scripts/build.ts` → 27 packages, DSH 0.4.0-rc.1, 10 client bundles; `node scripts/generate.ts --check` → 928 generated files match; `tsc -p tsconfig.check.json --incremental false` → pass; `biome check .` → exit 0 (existing warnings/infos only, changed files clean); full affected suite via `node scripts/affected-tests.ts` → 297 files passed, 1 skipped; 3830 tests passed, 5 skipped; `node scripts/validate-repo.ts` → 2230 files, no problems.
- Note: `pnpm build`/prebuild auto-updated the pinned DSH to rc.2 as a pre-hook side effect; that unrelated update was reverted, DSH remains `0.4.0-rc.1`, and the gate above was rerun without the auto-update hook.
- Schedule boundary: production goal-loop and Dependencies communicate with the installed DSH SessionStore, AgentLoop, Goal Service, goal tools, goal-round driver, goal-loop plugin, and real Dependencies plugin entry. Schedule delivery inputs use the repository's `FakeSchedule` test double with the installed Schedule framing/contract; live ScheduleService was not mounted in the change's integration tests.

## `goal-loop` requirements

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Scheduled target-new goal trigger | `scheduleTargetKind`, `applyScheduledGoal`, deferred marker check, single-reminder parser in `src/host/index.ts` | runtime scheduled tests: target-new creation/objective, session/new_once/batch/deferred/missing/view-failure exclusions; pre-step integration target-new creation and non-new/rejected exclusions |
| Scheduled goal timing and reentrancy | separate `pendingSchedule`, async stream wrapper, abort rechecks, clear on turn end | runtime accepted/aborted/after-await abort tests; pre-step integration rejected/removed/throwing/async-lookup-abort tests; no SessionStore reentry |
| Scheduled goal state policy | create/resume/preserve matrix with durable classifier; owner-stopped active/disarmed not resumed | runtime active-armed, paused, validated-stop, recoverable disarmed, owner-stopped disarmed, later-delivery tests; classifier owner-paused max-tokens test |
| Scheduled occurrence non-extension and idempotence | pre-step durable identity guard plus no active-goal replacement; history failure rejects target-new candidate | runtime duplicate reject/fresh accept, history-read failure reject/zero forwarded, long prompt, persisted full-lifecycle duplicate test (unchanged model/tool counts and goal state after restart) |
| Scheduled trigger evidence isolation | schedule branch does not push direct-message evidence; turnEvidence only from source user | runtime schedule resume-evidence empty test; pre-step schedule traffic direct evidence test |
| Standard scheduled goal completion authority | hook never mutates completion; no alternate driver; stock tool authority preserved | runtime active goal preserved; pre-step integration first-turn `update_goal complete` rejected by stock authority and next standard goal round completes; full-lifecycle restart/completion tests |
| Durable owner-control classification | `classifyGoalContinuation` tracks persisted goal-round ids/revisions, owner Stop, owner pause, clears on create/resume; used by cold discovery/re-arm/service | runtime classifier owner Stop, explicit resume, ordinary-abort + owner pause, max-tokens + owner pause; restored attachment tests; service continuation test |
| Recoverable continuation classification | technical aborted matching goal-round pause, queue-failed/prompt-rejected, validated-stop classified recoverable; cold attach arms recovery | runtime classifier technical pause/retryable/validated-stop tests; restored technical attach test; full-lifecycle technical pause recovery |

## `dependency-maintenance` requirements

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Goal creation after admission | `createOccurrenceGoal` after started persistence; exact live Agent lookup; only none/complete goal created; foreign unfinished untouched | admission.test: success deterministic objective, refusal none, foreign active/paused/blocked/validated-stop untouched, duplicate replay |
| Occurrence goal objective and bootstrap marker | `occurrenceGoalObjective`, bootstrap `goal-deferred` marker, prompt hash reconciliation | admission.test objective occurrences/finish requirement; bootstrap marker + old prompt reconcile test; full-lifecycle objective used |
| Admission and goal failure containment | refusal creates no goal; Goal Service/Agent lookup/create failures logged, admission/instructions preserved | admission.test missing-goals/missing-agent/throwing-agent/create-failure logs; refusal/duplicate replay cases |
| Occurrence survives continuable goal turns | goal-aware `sessionEnded`/goalChanged using shared continuation query/classifier; validated-stop and technical states preserve started | admission.test normal/validated-stop/turn-end tests; full-lifecycle normal admitted round, technical pause recovery, real-driver journal started check |
| Terminal stop interrupts occurrence | owner Stop/pause/clear/round-limit/completion without finish interrupt; later delivery no revive | admission.test owner abort/terminal/reconcile tests; full-lifecycle owner Stop plus interrupted replay and restart owner-stop test |
| Restart recovery keeps the same occurrence | startup reconciliation consults persisted session events + goalLoop.classify; recoverable keeps started, owner stop interrupts; same occurrence finish once | admission.test restart cases (active/technical pause/queue-failed/owner stop); full-lifecycle restart owner-stop and finish-crash tests |
| Restart interruption without recoverable goal | stale/current-process non-recoverable or absent matching goal transitions to unknown interrupted; running in-flight work protected | admission.test foreign/paused/terminal/reconcile cases; full-lifecycle restart owner-stop test |
| Recorded outcome satisfies occurrence goal | finish records outcomes/links/summary/blocker; recorded outcome is standard-round evidence | admission.test outcome matrix; full-lifecycle finish `recorded: true` payload and standard `update_goal complete` |
| Already-finished finish returns persisted outcome | terminal recorded states return already-finished with outcome fields; unknown/interrupted returns interrupted without outcome | admission.test replay/interrupted cases; full-lifecycle crash-before-result replay preserving failed outcome/summary and standard completion |
| Unsuccessful finish leaves work open | invalid outcome/session/no-started remain open; interrupted replay returns no outcome | admission.test invalid/no-starter/interrupted replay cases; full-lifecycle owner-stop interrupted replay |
| No completion shortcut in Dependencies | no Goal Service complete/clear calls; completion only standard goal round | source inspection; full-lifecycle standard `update_goal complete` results; admission foreign-goal no mutation assertions |

## Proposal goals and design decisions

- D1 DSH target-new eligibility via Schedule view: runtime+pre-step tests, deferred/bootstrap exclusions.
- D2 deferred bootstrap marker: bootstrap asset, prompt reconciliation test, omitted goal in full-lifecycle bootstrap.
- D3 Dependencies occurrence goal direct Goal Service creation: objective/foreign/refusal/failure tests.
- D4 shared durable continuation classification and restart lifecycle: goal-loop classifier/service tests, Dependencies shared helper tests, real-driver restart/technical-pause/owner-stop scenarios.
- D5 standard goal-round completion only: pre-step authority test, full-lifecycle finish/replay/complete tests, no complete/clear shortcut source check.
- D6 occurrence rules and isolation: duplicate guard across restart, evidence isolation, foreign goal matrix, owner controls.
- D7 no UI prototype: no new interface control or screen; existing session goal state only. GIF applicability recorded separately in integration review.
