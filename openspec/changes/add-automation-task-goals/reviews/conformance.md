# Conformance

- Base: `1ddb3249c` plus branch `add-automation-task-goals`; `origin/main` at `1b49ea8e2` (v11.0.0-rc125) merged in `7fa55d96f`; merged vendored outputs refreshed in `d1edca6f9`; a later `origin/main` update at `84abd8170` (only the unrelated `align-openspec-lifeline-dock` OpenSpec proposal) merged in `0b9180690`.
- Code/test evidence through `4665cb685`; generated output rebuilt in `3a37fc22c` (rc.1) and merged outputs in `7fa55d96f`/`d1edca6f9` (rc125, installed DSH `0.4.0-rc.2`); full affected suite rerun on the merged tree.
- Pre-merge gate on `3a37fc22c` (source `4665cb685`, DSH `0.4.0-rc.1`): `node scripts/build.ts` → 27 packages, 10 client bundles; `node scripts/generate.ts --check` → 928 generated files match; `tsc -p tsconfig.check.json --incremental false` → pass; `biome check .` → exit 0 (existing warnings/infos only, changed files clean); `node scripts/affected-tests.ts` → exit 0 full affected suite (run twice); `node scripts/validate-repo.ts` → 2231 files, no problems; `openspec validate add-automation-task-goals --strict` → valid.
- Merged final gate on `d1edca6f9` (merge `7fa55d96f` of `origin/main` `1b49ea8e2`, installed DSH `0.4.0-rc.2`): `node scripts/build.ts` → 27 workspace packages, DSH 0.4.0-rc.2, 11 client bundles; `node scripts/generate.ts --check` → 937 generated files match (27 plugins, 1 library); `tsc -p tsconfig.check.json --incremental false` → exit 0; `biome check .` → exit 0 (existing warnings/infos only, changed files clean); `node scripts/affected-tests.ts` → exit 0 full affected suite (3,989 passed, 5 skipped; 305 files passed, 1 skipped); `node scripts/validate-repo.ts` → 2261 files, 27 plugin packages, no problems; `pnpm exec openspec validate add-automation-task-goals --strict` → valid. Targeted goal-loop (80) and Dependencies host/assets (141 across 10 files) suites also passed on the merged tree.
- Post-second-merge gate on `0b9180690` (merge of `origin/main` `84abd8170`, docs-only unrelated OpenSpec proposal; DSH `0.4.0-rc.2`): `node scripts/build.ts` → 27 workspace packages, DSH 0.4.0-rc.2, 11 client bundles; `node scripts/generate.ts --check` → 937 generated files match; `tsc -p tsconfig.check.json --incremental false` → exit 0; `biome check .` → exit 0; `node scripts/affected-tests.ts` → exit 0 full affected suite; `node scripts/validate-repo.ts` → 2261 files, no problems; `pnpm exec openspec validate add-automation-task-goals --strict` → valid.
- Targeted suite after final code changes: goal-loop runtime (54, including classified direct re-arm guard, lookup-uncertain duplicate fail-closed, deferred duplicate, 5s blocked-backoff, 5s restored technical-pause backoff, absent-classification fail-closed, round-limit reason), schedule-service integration (3: real Schedule target-new goal, existing-session reminder exclusion, combined real ScheduleService + Dependencies admission/finish), pre-step integration (15), and full-lifecycle integration (8, including technical-pause and retryable-block across actual Host restart) all passed.
- Pre-merge note: `pnpm build`/prebuild auto-updated the pinned DSH from rc.1 to rc.2 as a pre-hook side effect; that side effect was reverted while the branch was still on the rc.1 base, and the pre-merge gate was rerun with direct scripts without the auto-update hook. After merging `origin/main` at `1b49ea8e2`/rc125, DSH `0.4.0-rc.2` is the intended pinned base and the merged gate above ran with direct scripts.
- Schedule boundary: production goal-loop and Dependencies communicate with the installed DSH SessionStore, AgentLoop, Goal Service, goal tools, goal-round driver, goal-loop plugin, and real Dependencies plugin entry. `test/schedule-service.integration.test.ts` mounts the real installed `dsh-schedule` service and verifies actual target-new delivery (goal before model request), existing-session reminder delivery (no hook goal), and Dependencies admission/finish driven by a real ScheduleService delivery. Dependencies deterministic lifecycle tests use the repository's `FakeSchedule` test double so admission/history failures can be controlled deterministically; technical-pause and retryable-block across an actual Host restart use the real driver and production classifier (`a251da289`, `4665cb685`), with the retryable `prompt-rejected` state seeded via host Goal Service directly rather than through the driver's pre-step rejection path; runtime tests cover the 5s blocked and restored technical-pause backoff on restore and goal-change. Scheduled re-arm without durable continuation evidence fails closed (`4665cb685`).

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
| Recoverable continuation classification | technical aborted matching goal-round pause, queue-failed/prompt-rejected, validated-stop classified recoverable; cold attach arms recovery with 5s backoff for restored technical pauses | runtime classifier technical pause/retryable/validated-stop tests; restored technical attach test (no resume at 4999ms, one at 5000ms); full-lifecycle technical pause recovery and restart |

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
- D2 deferred bootstrap marker: bootstrap asset, prompt reconciliation test, and runtime deferred-exclusion test (the Dependencies bootstrap delivery reaches no hook-created goal).
- D3 Dependencies occurrence goal direct Goal Service creation: objective/foreign/refusal/failure tests.
- D4 shared durable continuation classification and restart lifecycle: goal-loop classifier/service tests, Dependencies shared helper tests, real-driver restart/technical-pause/owner-stop scenarios.
- D5 standard goal-round completion only: pre-step authority test, full-lifecycle finish/replay/complete tests, no complete/clear shortcut source check.
- D6 occurrence rules and isolation: duplicate guard across restart, evidence isolation, foreign goal matrix, owner controls.
- D7 no UI prototype: no new interface control or screen; existing session goal state only. GIF applicability recorded separately in integration review.

## Scenario matrix

Evidence abbreviations: `runtime` = `packages/plugin-goal-loop/test/runtime.test.ts`; `prestep` = `packages/plugin-goal-loop/test/pre-step.integration.test.ts`; `schedule` = `packages/plugin-goal-loop/test/schedule-service.integration.test.ts`; `lifecycle` = `packages/plugin-goal-loop/test/full-lifecycle.integration.test.ts`; `admission` = `packages/plugin-dependencies/test/host/admission.test.ts`.

| Scenario | Evidence type | Exact test/evidence |
| --- | --- | --- |
| Fresh target-new task creates a goal | unit + integration | runtime `creates one active armed goal...`; schedule `delivers a target-new automation task...`; prestep target-new test |
| Reminder or reusable-session task gets no hook goal | unit + integration | runtime `excludes session/new_once targets...`; schedule existing-session reminder test; prestep non-new/rejected test |
| Batch delivery gets no hook goal | unit | runtime exclusions batch case; parser negative framing test |
| Unknown Schedule task is ignored | unit | runtime exclusions missing id/view failure |
| Deferred bootstrap creates no hook goal | unit | runtime deferred exclusion and parser negative tests; admission bootstrap marker/reconciliation test |
| Accepted message gets a goal before the request | integration | prestep accepted schedule test; schedule actual target-new `observed[0]` active/armed; runtime before-consumption test |
| Downstream rejection creates no goal | integration | prestep removed/rejected schedule test; runtime aborted/no-mutation test |
| Listener error or abort creates no goal | integration + unit | prestep throwing/async-lookup-abort tests; runtime aborted test |
| Existing active goal is preserved | unit | runtime scheduled state policy active-armed test |
| Owner controls stay closed | unit | runtime paused/blocked tests; lifecycle restart owner-stop goal unchanged test |
| Disarmed active goal is resumed | unit | runtime recoverable disarmed test; restored attach test |
| Later delivery does not revive an owner-stopped active goal | unit + integration | runtime stopped active/disarmed test; lifecycle restart owner-stop later-delivery test |
| Sessions stay independent | integration (indirect for mixed schedule/direct) | prestep `keeps two root sessions isolated`; runtime direct multi-session isolation; separate schedule-session tests show no cross-session mutation |
| New occurrence does not extend an active goal | unit | runtime scheduled state policy existing active goal unchanged; duplicate/fresh identity parser tests |
| Duplicate occurrence has no repeated work | unit + integration | runtime duplicate pre-step and history-failure reject tests; lifecycle persisted duplicate after restart |
| Schedule message cannot confirm a user-only action | unit | runtime `keeps schedule triggers out of direct-human resume evidence` |
| Direct human evidence stays authoritative | unit + integration (indirect for same-turn mix) | runtime direct-message hook/validator suite and schedule evidence-isolation test; prestep direct resume tests |
| First schedule turn cannot complete the goal through the hook | integration | prestep first-turn `update_goal complete` authority rejection test |
| Next standard goal round completes the recorded task | integration | prestep authority/next-round test; lifecycle Dependencies normal standard-round completion |
| Technical stop and restart recover a scheduled goal | unit + integration | runtime technical-pause/retryable classifier tests and restored backoff; lifecycle technical pause recovery scenario |
| Plugin row disabled | unit/source | goal-loop existing off-switch/unit coverage and plugin-row design; no new driver added (source inspection) |
| Owner Stop survives restart | unit + integration | runtime classifier/restored attach owner-stop tests; lifecycle restart owner-stop test |
| Explicit user resume clears owner-stop classification | unit | runtime classifier explicit resume test |
| Technical pause recovers after restart | unit + integration | runtime technical-pause classifier/restored attach 5s backoff tests; lifecycle technical pause recovery and actual Host restart |
| Retryable block recovers after restart | unit + integration | runtime `queue-failed`/`prompt-rejected` classifier and 5s blocked-backoff tests; admission restart queue-failed scenario; lifecycle retryable `prompt-rejected` across actual Host restart (block seeded via Host Goal Service) |
| Successful admission creates one occurrence goal | integration | admission success/objective test; lifecycle admitted Dependencies standard round |
| Refused admission creates no goal | unit | admission refusal/duplicate replay tests |
| Foreign or owner-controlled goal is untouched | unit | admission parameterized active/paused/blocked/validated-stop matrix |
| Goal objective names the admitted work | integration | admission objective assertions; lifecycle journal/finish asserts occurrence |
| Bootstrap prompt reconciles to deferred marker | unit | admission bootstrap marker/prompt reconciliation test |
| Goal service failure does not revoke admission | unit | admission missing-goals/missing-agent/throwing-agent/create-failure tests |
| Replayed admission creates no goal or second start | unit | admission duplicate/replay refusal tests |
| Normal turn end preserves an active occurrence | integration | lifecycle normal admitted standard-round test (journal started before finish) |
| Technical stop preserves continuation | unit + integration | runtime technical-pause classifier/restored-attach 5s backoff tests; lifecycle technical pause recovery and restart |
| Technical pause and retryable block preserve continuation | unit + integration | lifecycle technical pause recovery; admission technical-pause/queue-failed synthetic state tests |
| Validated stop waits without losing the occurrence | unit | admission validated-stop turn-end test |
| Owner Stop or pause interrupts without a finish | unit + integration | admission owner abort/terminal tests; lifecycle owner Stop and interrupted replay test |
| Owner Stop during initial admitted turn survives restart | integration | lifecycle restart owner-stop test (journal started before restart, production classifier interrupts) |
| Completion without finish is interrupted | unit | admission goalChanged/terminal continuation false test |
| Restart during admitted work resumes and finishes | unit + integration | admission restart recoverable test; lifecycle finish-replay crash test restarts and completes |
| Restart after technical pause or retryable block resumes | unit + integration | admission restart technical-pause/queue-failed cases; runtime restored backoff tests; lifecycle actual Host restart for both modes |
| No second admission on recovery | unit | admission duplicate replay/restart refusal assertions |
| Restart after terminal owner stop stays interrupted | unit + integration | admission terminal restart case; lifecycle restart owner-stop test |
| Recorded non-success outcome satisfies the occurrence goal | unit + integration | admission outcome matrix; lifecycle crash-replay failed outcome completes standard round |
| Crash after persistence before tool result recovers | integration | lifecycle finish-result-block/restart/replay test; admission sequential replay test |
| Interrupted occurrence is not finish evidence | integration + unit | lifecycle interrupted replay test; admission interrupted replay test |
| Unsuccessful finish leaves work open | unit | admission invalid/no-started-occurrence tests |
| Finish does not bypass goal authority | integration | prestep authority test; lifecycle finish + standard `update_goal complete` results |
