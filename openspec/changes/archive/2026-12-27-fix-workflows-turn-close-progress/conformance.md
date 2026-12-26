# Implementation conformance evidence

Final conformance check of the delivered tree against `proposal.md`, `design.md`, and both delta specs (`workflows`, `workflow-observability`).

## Goals and decisions

- **Immediate close within handler budgets** — `src/host/index.ts` turn-close handler returns only bounded in-memory decisions; `test/runtime/turn-close-isolated.test.ts` (sequential return and own-work budgets), `test/runtime/turn-close-budget.test.ts` (held admission, 2,149 signed runs), and `test/runtime/handler-cutover.test.ts` cover p95/max budgets and pending delivery.
- **Progress across retries without duplicate review/trigger work** — `closePreparations`, `record()` deferred application, and `syntheticCloseTurns` in `src/host/index.ts`; `test/runtime/turn-close-regressions.test.ts`, `turn-close-repair-queue.test.ts`, `turn-close-repair-observation.test.ts`, and `host-wiring.test.ts` scripted-model regressions.
- **Visible 30-second timeout with preserved obligations** — `src/host/close-preparation.ts`, expiry/obligation capture/finalization in `src/host/index.ts`, and warning surfaces in `health.ts`/`api.ts`; `test/runtime/turn-close-repair-timeout.test.ts`, `handler-cutover.test.ts`, `health.test.ts`, `api.test.ts`, and `runs.test.ts`.
- **Passive pending diagnostic** — `PENDING_CLOSE_STEER` and delivery gating in `src/host/index.ts`, with no `workflows start` remedy; `test/runtime/turn-close-regressions.test.ts` and `host-wiring.test.ts`.
- **No-progress steps do not renew the logical close** — write-only external activity, synthetic continuation tracking, and checkpoint applicability recheck in `src/host/index.ts`; `test/runtime/turn-close-regressions.test.ts`, `turn-close-repair-queue.test.ts`, and the real batch regression in `host-wiring.test.ts`.
- **Single-source deadline and blocking-ticket diagnostics** — `CLOSE_PREPARATION_TIMEOUT_MS`/warning text in `close-preparation.ts`, oldest pending significant ticket selection in `index.ts`, and health/API projection; `test/health.test.ts`, `test/api.test.ts`, `test/runtime/turn-close-regressions.test.ts`.
- **Bounded 4,096-byte journal records** — `src/host/journal.ts` `capRecord()` aggregation, priority omission, metadata restoration and phase trimming; `test/journal.test.ts` cases for 42/76 evaluations, multibyte metadata, omitted counts, run links and phases.
- **Short workspace admission for review starts** — two-phase preparation in `src/host/index.ts` `startOrResumeReview*`, admission lock helpers and shared-fact caches; `test/runtime/review-admission-transaction.test.ts`, `recovered-run-prepare.test.ts`, `test/review-host.test.ts`, `test/admission-lock.test.ts`, and `test/review-scheduler.test.ts`.
- **D1 single owner/deadline** — ownership tokens and retained deadline in `closePreparations`/`preparedTurnCloses`/`preparePreparedClose`, rebased pending revisions and expiry/cancellation guards in `src/host/index.ts` and `handlers/prepared-decisions.ts`; `test/runtime/prepared-decisions.test.ts`, `turn-close-regressions.test.ts`, `turn-close-repair-timeout.test.ts`, and `turn-close-prep-repairs.test.ts` fourth-read deadline and ready-publication cases.
- **D2 observation/preparation/application/delivery separation** — ordered record tickets, `deferredRecordQueues`, `waitForRecordBoundary`, background preparation and sealed submission in `src/host/index.ts`; `test/runtime/turn-close-repair-observation.test.ts`, `turn-close-repair-queue.test.ts`, `turn-close-repair-admission.test.ts`, `turn-close-prep-repairs.test.ts` (synthetic read and admission spans), and `handler-cutover.test.ts`.
- **D3 early facts and immediate decisions** — condition context/cached review facts and synchronous lookups in the turn-close listener (`src/host/index.ts`, `src/host/condition.ts`); `test/runtime/handler-cutover.test.ts`, `turn-close-isolated.test.ts`, `condition.test.ts`.
- **D4 fail-open only for unresolved close preparation** — expiry warning, frozen obligation identities, terminal historical persistence and protected gates in `src/host/index.ts`, `src/host/health.ts`, `src/host/resume.ts`; `test/runtime/handler-cutover.test.ts`, `turn-close-repair-timeout.test.ts`, `runs.test.ts`, `archive-authorization.test.ts`, `merge-authorization.test.ts`, `integration-readiness.test.ts`, and `review-recovery-repairs.test.ts` strict verify/retro timeout cases.
- **D5 synthetic retries vs genuine activity** — `gateContinuations`, `syntheticCloseTurns`, `syntheticStopEvents`, write recognition and explicit retry eligibility in `src/host/index.ts`/`gates.ts`/`triggers.ts`; `test/runtime/turn-close-repair-queue.test.ts`, `turn-close-regressions.test.ts`, `turn-close-prep-repairs.test.ts` (shell/edit confirmation and synthetic read), `triggers.test.ts`, and `host-wiring.test.ts`.
- **D6 applicable conditions and bounded diagnostics** — `definitionEventsOf`, `conditionsFor`, `condition.ts` and `journal.ts`/`api.ts`/client overview; `test/condition.test.ts`, `triggers.test.ts`, `journal.test.ts`, `health.test.ts`, `api.test.ts`, `client-overview.test.ts`, `client-view-interaction.test.ts`.
- **D7 review preparation outside admission** — `startOrResumeReview*`, `prepareRecoveredRun`, shared `cachedReviewFact` facts and admission wait/hold spans; `test/runtime/review-admission-transaction.test.ts`, `recovered-run-prepare.test.ts`, `review-host.test.ts`, `admission-lock.test.ts`, `turn-close-prep-repairs.test.ts` admission timing case, and `review-recovery-repairs.test.ts` cases for outside-admission task selection, policy/retry-policy checks, and digest reuse.
- **D8 passive pending close and bounded no-progress loops** — passive pending text, all-suppressed guidance, read-only non-renewal and real batch/repair tests in `src/host/index.ts`, `src/host/tools.ts`, `src/client/locale.ts`; `test/runtime/turn-close-regressions.test.ts`, `turn-close-prep-repairs.test.ts`, `test/tools.test.ts`, and `host-wiring.test.ts` real scripted batch regression.
- **Design return: observation/application/boundary** — ordered significant tickets, gap reconciliation and cancellation propagation in `src/host/index.ts`; `turn-close-repair-observation.test.ts`, `turn-close-repair-queue.test.ts`, `turn-close-repair-admission.test.ts`.
- **Design return: sealed result and shared budget** — `submitEstablished`, sealed proposals, pending diagnostics outside refusal budget, timeout warnings spending no budget; `src/host/gates.ts` and `src/host/index.ts`; `gates.test.ts`, `host-wiring.test.ts` shared-budget cases.
- **Design return: obligation lifecycle** — preliminary vs expired captures, deterministic historical outcomes and replay blocking in `src/host/index.ts`; `turn-close-repair-timeout.test.ts`, `handler-cutover.test.ts`, `host-wiring.test.ts` historical recovery cases.
- **Design return: admission and recovery transactions** — final freshness/live coverage under admission, recovered-run prepare/publish, single winner; `review-admission-transaction.test.ts`, `recovered-run-prepare.test.ts`, `review-resume.test.ts`, `review-host.test.ts`.
- **Design return: close-retry investigation** — passive pending wording, no-progress non-renewal, single 30-second source and blocking-ticket diagnostics; `close-preparation.ts`, `index.ts`, `tests/turn-close-regressions.test.ts`, `health.test.ts`, `api.test.ts`.

## workflows delta requirements

### Requirement: Review condition
- **Condition gates the run** — `src/host/condition.ts` JSONLogic evaluation and `src/host/index.ts` conditions gate; `test/condition.test.ts` "forwards a true condition to a run and suppresses a false one" and "records condition-false, not-ready, and would-fire".
- **Condition sees the records and digests** — condition context builder in `condition.ts` exposes tasks, lanes, records, spec/worktree digests and involvement; `test/condition.test.ts` "carries the tasks, lanes, records, digests, and session involvement" and "exposes records.spec.pass and the worktree digest".
- **Involvement sources are bounded** — bounded change/path/tool involvement sources in `condition.ts`/`involvement.ts`; `test/condition.test.ts` "accepts the bounded context roots" and `involvement.test.ts`.
- **Invalid condition fails load** — `validateDefinition` closed-schema condition validation; `test/condition.test.ts` "refuses an unknown context field, a path, and a non-JSONLogic operator" and "fails a definition load with the condition field".
- **Prose does not gate condition evaluation** — condition predicates operate only on structured context, never task/lane prose as commands; `test/condition.test.ts` "builds a context for this change plan without rejecting its prose" and path guard cases.
- **Path inputs keep the guard** — path inputs reject separators, `..`, drive/UNC forms; `test/condition.test.ts` "refuses ... a forbidden path in every field reference" and host-wiring lane-owner path error case.
- **URLs are not filesystem paths** — path guard excludes non-`file:` URLs; covered by `condition.ts` path guard and `test/condition.test.ts` path/field rejection cases.
- **A context build failure records an error** — `src/host/index.ts` condition error recording; `test/condition.test.ts` "records an error instead of a false condition".
- **Only applicable conditions repeat across involved changes** — conditional evaluation narrows by applicable definitions/involved changes in `index.ts`/`condition.ts`; `test/condition.test.ts` and `host-wiring.test.ts` conditional trigger cases.
- **No condition applies** — unconditional definitions still evaluate when no conditional definition matches; `test/condition.test.ts` "still evaluates an unconditional definition".
- **Applicable conditions share current facts** — shared revision-bound review facts/digest cache in `index.ts`/`condition.ts`/`integration-readiness.ts`; `host-wiring.test.ts` conditional start cases and `test/condition.test.ts`.

### Requirement: Prepared gate authority and fail-closed protected operations
- **Protected command with stale authority** — pre-execute protected gate requires current signed authority/decision in `src/host/gates.ts`/`engine-gates.ts`; `test/runtime/integration-protected.test.ts` "rejects changed input digest, head and store revision without running the operation" and "turns a stale lease into a structured DENY", plus `host-wiring.test.ts` protected-refusal cases.
- **Catalog load failure** — failed definition catalog fails closed and records diagnostics; `test/runtime/intake-projections.test.ts` "distinguishes failed definitions from a successfully empty catalog" and `test/runtime/protected-execution.test.ts`.
- **Close uses prepared decision** — `consumePreparedClose`/`preparedTurnCloses` in `index.ts`; `test/runtime/prepared-decisions.test.ts` and `turn-close-regressions.test.ts`.
- **Close preparation is behind** — pending diagnostic is non-authorizing and protected operations remain refused; `test/runtime/handler-cutover.test.ts` "returns the bounded pending diagnostic immediately without waiting" and `archive-authorization.test.ts`/`merge-authorization.test.ts` stale-PASS cases.
- **Preparation timeout cannot authorize a protected command** — expiry never writes approval/authority and protected gates revalidate current evidence; `test/runtime/handler-cutover.test.ts` timeout case and `test/runs.test.ts`, `archive-authorization.test.ts`, `merge-authorization.test.ts` refusal cases.

### Requirement: Run resume
- **Interrupted run resumes at its pending step** — resume path in `src/host/index.ts`/`resume.ts`; `test/review-resume.test.ts` "resumes an interrupted same-key run from the tool start instead of a second run" and `test/runs.test.ts`.
- **Failed run reopens its failed step** — failed-step reopen logic in `resume.ts`/`index.ts`; `test/review-resume.test.ts` resume/reopen flows and `test/host-wiring.test.ts` run resume cases.
- **Historical close-preparation timeout is terminal** — `resume.ts` guards terminal timeout-failure records; `test/runs.test.ts` "refuses to cancel a historical close-preparation timeout failure" and `test/review-resume.test.ts` refusal cases.
- **Resume does not recreate a change** — resume keeps change identity/artifacts; `test/runs.test.ts` "resumes an interrupted intake after create-change at spec without recreating anything" and `test/runtime/recovered-run-prepare.test.ts` plus `review-recovery-repairs.test.ts` recovery freshness/cancellation cases.

### Requirement: Model interface
- **List definitions** — `workflows` tool list action in `src/host/tools.ts`; `test/tools.test.ts` definitions/list cases.
- **Allowed start** — `workflows` start model action and admission checks; `test/tools.test.ts` allowed start cases and `test/host-wiring.test.ts` public review start cases.
- **Refused start** — schema/selector/authority refusals; `test/tools.test.ts` and `test/owned-gates.test.ts`.
- **Interrupted run resumes** — model `start`/resume action; `test/tools.test.ts` and `test/review-resume.test.ts`.
- **Failed run resumes** — failed-step resume path; `test/tools.test.ts` and `test/review-resume.test.ts`.
- **Historical timeout run refuses resume** — terminal timeout refusal exposed by tool; `test/tools.test.ts` and `test/runs.test.ts`.
- **Historical timeout run refuses cancel** — terminal timeout refusal exposed by tool; `test/tools.test.ts` and `test/runs.test.ts`.
- **Dead-session run is cancellable** — cancel authorization in `tools.ts`/`index.ts`; `test/tools.test.ts` dead-session cases and `test/review-host.test.ts`.
- **Live foreign run is not cancellable** — session ownership check on cancel; `test/tools.test.ts` foreign-session cases.
- **Status reports review liveness** — status projection in `src/host/index.ts`/`review-status.ts`; `test/review-status.test.ts` and `test/tools.test.ts`.
- **Raw script is refused** — `workflows` input validation refuses raw script payloads; `test/tools.test.ts` schema refusal cases.
- **Adoption asks the user** — adoption confirmation path in `src/host/index.ts`/`tools.ts`; `test/adoption.test.ts` and `test/tools.test.ts` confirmation cases.

### Requirement: Batch review start report
- **All-suppressed report retains every unit** — `startDueReviews` batch response in `src/host/tools.ts`; `test/tools.test.ts` all-suppressed cases and `host-wiring.test.ts` "reports four FINDINGS units and one terminal ERROR in a real all-suppressed batch".
- **The report is bounded** — bounded unit/disposition report fields in `tools.ts`; `test/tools.test.ts` bounded report cases.
- **One unit fails without failing the call** — per-unit failure isolation in batch start; `test/tools.test.ts` batch failure cases.
- **Schema misuse fails the call** — closed action/selector validation in `tools.ts`; `test/tools.test.ts` schema misuse cases.

### Requirement: Immediate turn-close decision
- **Cold close under contention** — synchronous turn-close handler in `src/host/index.ts` returns pending without waiting; `test/runtime/handler-cutover.test.ts` "returns the bounded pending diagnostic immediately without waiting" and `turn-close-budget.test.ts` held admission case.
- **Preparation is ready before close** — `preparedTurnCloses` lookup/consumption; `test/runtime/prepared-decisions.test.ts`, `turn-close-regressions.test.ts`, and `turn-close-prep-repairs.test.ts` generation-change first-close case.
- **Current waiting close** — live coverage/waiting path preserves silent wait; `test/runtime/turn-close-isolated.test.ts` concurrent-session readiness and `test/gates.test.ts` live waiting coverage.

### Requirement: Single current preparation for a logical close
- **Repeated close during a slow evaluation** — preparation joining by base/revision/deadline in `index.ts`; `test/runtime/turn-close-isolated.test.ts` "stays responsive across two concurrent sessions..." and `turn-close-regressions.test.ts` "keeps one deadline for read-only steps...".
- **Significant prior observations remain ordered** — ordered record tickets/deferred queues; `test/runtime/turn-close-repair-observation.test.ts` and `turn-close-repair-queue.test.ts`.
- **Later recording does not extend the required boundary** — boundary captured once (`requiredBoundary`) and later tickets excluded; `test/runtime/turn-close-repair-observation.test.ts` and `turn-close-repair-queue.test.ts`.
- **Superseded preparation finishes late** — token/ownership-checked publish and cleanup; `test/runtime/prepared-decisions.test.ts` "keeps a superseded attempt from publishing or clearing its successor", `runtime/crash-boundary.test.ts`, and `turn-close-prep-repairs.test.ts` shell-write/edit confirmation cases.
- **Stop or disposal interrupts preparation** — cancellation propagation and steering revocation; `test/runtime/handler-cutover.test.ts` revoke/cancel cases and `turn-close-repair-timeout.test.ts`.

### Requirement: Limited turn-close preparation timeout
- **Unresolved preparation reaches its deadline** — timer/expiry path in `index.ts`/`close-preparation.ts`; `test/runtime/handler-cutover.test.ts` timeout case and `turn-close-repair-timeout.test.ts`.
- **Outstanding obligations survive expiry** — retention/finalization path in `index.ts`; `test/runtime/turn-close-repair-timeout.test.ts` and `handler-cutover.test.ts`.
- **A timed-out code-writing turn ends with unfulfilled obligations** — timeout obligation capture/finalize with retro+verify; `test/runtime/handler-cutover.test.ts` "delivers one timeout warning and persists unfulfilled retro and verify after admission release", plus `review-recovery-repairs.test.ts` cases for unfinished retro decisions, later-inapplicable retro, and strict verify commands/check timing.
- **Admission prevents run creation before the first close timeout** — held admission expiry preserves obligations; `test/runtime/handler-cutover.test.ts` and `turn-close-repair-timeout.test.ts`.
- **Turn-end failure persistence waits for admission without holding close** — queued terminal outcomes/idempotent persistence in `index.ts`; `test/runtime/turn-close-repair-timeout.test.ts`, `handler-cutover.test.ts`, and `review-recovery-repairs.test.ts` strict retro/verify timeout cases.
- **Delayed observations cannot reactivate expired obligations** — terminal obligation dedupe/guards in `index.ts`; `test/runtime/turn-close-repair-timeout.test.ts` and `host-wiring.test.ts` historical outcomes.
- **An empty next turn preserves the timed-out turn's outcomes** — historical outcome retention/recovery; `test/runtime/turn-close-repair-timeout.test.ts` and `handler-cutover.test.ts`.
- **Later genuine work creates independent obligations** — genuine activity/new turn isolation in `index.ts`; `test/runtime/handler-cutover.test.ts` and `turn-close-regressions.test.ts`.
- **Ordinary applicability rules remain effective** — shared checkpoint/verify applicability checks in `index.ts`/`evidence.ts`, with full checkpoint options and verdict cached from ordinary close evaluation for timeout/finalization; `test/host-wiring.test.ts` goal-epoch/assumption checkpoint cases, `review-recovery-repairs.test.ts` "shares the strict verify applicability and satisfaction condition", and `turn-close-prep-repairs.test.ts` fresh-checkpoint timeout capture without synchronous handler reads.
- **Preparation expiry does not replace a current refusal** — sealed refusal/submitEstablished path; `test/runtime/handler-cutover.test.ts` and `host-wiring.test.ts` shared refusal budget cases.
- **Pending readiness is a non-charged diagnostic** — pending delivery bypasses review refusal budget; `test/host-wiring.test.ts` "does not charge pending readiness diagnostics against review refusals".
- **Pending readiness does not spend refusal capacity** — budget accounting only on actual submission; `test/host-wiring.test.ts` refusal-budget cases and `test/gates.test.ts`.
- **A cold pending diagnostic precedes a smaller configured bound** — pending before cap affinity; `test/host-wiring.test.ts` "does not charge pending readiness diagnostics..." and shared-budget cases.
- **Pending readiness does not use or fix the refusal bound** — `reviewDeliveryFor`/cap fixing in `gates.ts`; `test/gates.test.ts` and `host-wiring.test.ts`.
- **A later limit cannot restore capacity** — tighten-only delivery budget in `gates.ts`; `test/gates.test.ts` "caps the refusals with a visible violation and restores the budget on a new turn".
- **Stale delivery consumes no capacity** — ownership/generation check before submission; `test/gates.test.ts` and `test/runtime/handler-cutover.test.ts`.
- **Recovery needs no reload** — expiry/recovery path in `index.ts`; `test/runtime/turn-close-isolated.test.ts` timeout/recovery cases and `test/host-wiring.test.ts`, plus `review-recovery-repairs.test.ts` "cancels a recovered-run reclaim admission wait when the close attempt stops".

### Requirement: Synthetic close retry identity
- **Repeated pending steers** — gate continuation identity and synthetic observation dedupe; `test/runtime/turn-close-repair-queue.test.ts` synthetic retry dedupe, `turn-close-regressions.test.ts`, and `turn-close-prep-repairs.test.ts` "preserves synthetic continuation identity across a read-only step".
- **Cancellation does not duplicate retro** — obligation dedupe key/retention across synthetic cancellation; `test/runtime/turn-close-repair-queue.test.ts` and `trigger` tests.
- **Genuine work follows a pending steer** — user input/write recognition excludes synthetic continuation; `test/runtime/turn-close-repair-queue.test.ts` "keeps a genuine user message after a pending gate continuation out of the synthetic guard" and `turn-close-prep-repairs.test.ts` shell-write/edit regression cases.
- **Explicit review retry remains eligible** — `forgetSettledTriggerKey`/explicit review retry path; `test/review-resume.test.ts` and `test/runtime/turn-close-regressions.test.ts`.
- **Failed task review still owns completion coverage** — failed task-review coverage in `gates.ts`/`index.ts`; `test/gates.test.ts` and `test/owned-gates.test.ts`.

### Requirement: Short workspace admission for review starts
- **Slow explicit or automatic preparation** — two-phase review preparation in `index.ts`/`review-scheduler.ts`; `test/runtime/review-admission-transaction.test.ts`, `test/review-host.test.ts`, and `review-recovery-repairs.test.ts` "prepares the confirmed retry policy outside workspace admission" / "releases admission while checking a stored policy refusal for an explicit start".
- **No eligible live coverage** — `liveReviewCoverage` fast empty path in `index.ts`/`review.ts`; `test/review.test.ts`/`test/review-scheduler.test.ts`.
- **Inputs move before commit** — freshness revalidation and re-prepare in `index.ts`; `test/runtime/review-admission-transaction.test.ts`, `review-scheduler.test.ts`, and `review-recovery-repairs.test.ts` cases for reservation persistence and stale recovery proof.
- **History cannot be proven current** — authenticated history proof outside/under admission in `index.ts`/`runs.ts`; `test/runtime/review-admission-transaction.test.ts` and `review-host.test.ts`.
- **Competing starts select the same unit** — single winner/partial-overlap refusal in `index.ts`; `test/review-admission-transaction.test.ts`, `review-host.test.ts`, `test/runtime/crash-boundary.test.ts`, and `review-recovery-repairs.test.ts` "uses fresh live coverage when a competing reservation appears during a resumed integration review".
- **Snapshot and activation cannot retain admission** — release before snapshot/reviewer activation with recheck; `test/review-host.test.ts`, `review-scheduler.test.ts`, `review-quiet-host.test.ts`.
- **Admission timing reflects individual acquisitions** — shared-wait/shared-hold spans around every admission acquire/hold/reacquire, with a separate close-operation trace when the step trace has already flushed or no step is open; `test/admission-lock.test.ts`, `test/runtime/turn-close-prep-repairs.test.ts` "measures shared-wait and shared-hold separately for one admission acquisition" and "records automatic close admission spans without waiting for another pre-step", plus `review-recovery-repairs.test.ts` admission-release cases.

### Requirement: Passive pending close diagnostic
- **Pending text offers no close action** — `PENDING_CLOSE_STEER` in `index.ts`/locale; `test/runtime/turn-close-regressions.test.ts` and `handler-cutover.test.ts`.
- **Model continues permitted repair after pending** — pending text allows permitted work without start/close remedy; `test/runtime/turn-close-regressions.test.ts` "starts fresh preparation after a genuine source repair during a pending close" and `host-wiring.test.ts` scripted-model batch regression.

### Requirement: No-progress close activity
- **All-suppressed batch does not renew close preparation** — all-suppressed batch result leaves external revision/deadline unchanged; `test/runtime/turn-close-regressions.test.ts` and `host-wiring.test.ts` "keeps one close deadline when a scripted model answers pending readiness with suppressed batch starts".
- **Read-only step does not renew an unresolved close** — read-only tool result keeps synthetic identity and external activity; `test/runtime/turn-close-repair-queue.test.ts` and `turn-close-prep-repairs.test.ts` "preserves synthetic continuation identity across a read-only step" and "supersedes pending close only for confirmed foreground shell writes and actual edits" (including `-WhatIf` and comparison-only shell commands).
- **Read-only step makes checkpoint verification applicable inside one logical close** — recheck applicability inside the original deadline and rebind the same attempt to its fresh revision; `test/runtime/turn-close-regressions.test.ts`, `turn-close-prep-repairs.test.ts` "keeps the original deadline when a fourth read makes checkpoint applicable", and "reaches ready when a fourth read moves applicability before evaluation completes".
- **Post-expiry read makes a new obligation applicable without another preparation** — retained expired outcome updated without new attempt/warning; `test/runtime/turn-close-repair-timeout.test.ts` and `test/runtime/turn-close-regressions.test.ts`.

### Requirement: Single timeout warning per open turn
- **A second expiry in the same turn updates diagnostics without a second warning** — warning dedupe by workspace/session/turn with a fresh warning allowance for the next turn; `test/runtime/turn-close-prep-repairs.test.ts` "updates one timeout warning per open turn and warns again in the next turn".

### Requirement: Close-timeout blocking ticket diagnostic
- **Timeout warning names the blocking ticket and actual deadline** — `oldestPendingSignificantRecord` and single-source 30s text in `index.ts`/`close-preparation.ts`; `test/runtime/turn-close-regressions.test.ts` "keeps one deadline for read-only steps and names the blocking ticket at expiry" and `turn-close-prep-repairs.test.ts` "reports no blocking ticket after record-wait when a late pre-step arrives".

## workflow-observability delta requirements

### Requirement: Trigger evaluation reason
- **Matched shadow trigger records would-fire** — `src/host/triggers.ts` evaluation reason path; `test/triggers.test.ts` and `test/evaluate.test.ts`.
- **Filter mismatch is explained** — filter mismatch diagnostics/redaction; `test/triggers.test.ts` "records a filter mismatch and a non-applicable evaluation" and `test/evaluate.test.ts` filter mismatch cases.
- **Duplicate is explained** — dedupe reason/dedupe key handling; `test/evaluate.test.ts` dedupe cases and `test/triggers.test.ts`.
- **Active trigger records its run** — active run starter records runId on successful creation; `test/triggers.test.ts` "carries the created run id on the run-created evaluation".
- **Inapplicable trigger records not-applicable** — applicability path in `triggers.ts`; `test/triggers.test.ts` non-applicable evaluation case.
- **Workflow history remains scoped and complete for retained evaluations** — definition-scoped history/links in `src/client/overview.tsx` and API; `test/client-overview.test.ts` "filters evaluations to the definition and links only a run-carrying one" and "shows multiplicity and keeps each retained run link once...".
- **Only an actual run identity creates a link** — run link rendered only for real runId; `test/client-overview.test.ts` link cases and `test/evaluate.test.ts`.
- **Synthetic close retry is explained** — synthetic observation records dedupe reason without new run; `test/runtime/turn-close-repair-queue.test.ts` "journals tool results while a stop observation waits, and records a synthetic retry dedupe" and `host-wiring.test.ts` scripted batch regression.

### Requirement: Session event journal
- **An event is recorded** — `src/host/journal.ts` bounded record/append and observation listener; `test/journal.test.ts` "records each observed event in order with its bounded fields".
- **Retention prunes old data** — retention/rotation in `journal.ts`; `test/journal.test.ts` retention and rotation cases.
- **Trigger-heavy records always fit** — `capRecord` bounded record size; `test/journal.test.ts` 42/76 evaluation cases and `test/runtime/turn-close-isolated.test.ts` "bounds 42- and 76-evaluation journal records...".
- **Metadata alone is oversized** — metadata fallback bounds all serialized candidates; `test/journal.test.ts` multibyte/oversized metadata case and `test/redact.test.ts`.
- **Ordinary records remain compatible** — fitting v1 record unchanged; `test/journal.test.ts` "leaves a fitting version-one record byte-identical without additive fields".
- **Diagnostic limits cannot discard workflow observations** — journal compaction applies only diagnostics, while workflow observations/runs remain durable; `test/journal.test.ts` "keeps every trigger evaluation when oversized metadata must be truncated" and `test/runtime/turn-close-isolated.test.ts`.

### Requirement: Listener health
- **Disabled listener is unhealthy** — `src/host/health.ts` state machine; `test/health.test.ts` "distinguishes listener-down, journal-readonly, waiting, and healthy".
- **Quiet session is not a failure** — quiet-session health path; `test/health.test.ts`.
- **Successful truncation preserves writability** — truncation is not a storage failure; `test/health.test.ts` and `test/journal.test.ts`.
- **An append failure is reported** — `recordError`/append failure handling and `healthFor`; `test/health.test.ts` and `test/api.test.ts`.
- **Journal writability recovers** — successful append/probe restores writability; `test/health.test.ts` and `test/api.test.ts` "serves per-session close warnings during storage failure and recovers them independently".
- **Preparation timeout is distinct from listener failure** — timeout warning fields separate from listener state; `test/health.test.ts` "publishes a bounded redacted close warning and clears it on recovery" and `api.test.ts`/`runtime/handler-cutover.test.ts`.

### Requirement: Deterministic journal diagnostic compaction
- **Equivalent evaluations are aggregated** — `aggregateEvaluations` key includes runId and latest order; `test/journal.test.ts` "aggregates 42 equivalent evaluations...", "keeps distinct run links separate when the evaluation identity matches", and "orders aggregated evaluations by their latest occurrence".
- **Aggregation alone cannot satisfy the byte limit** — summary/subject/phase/row omission pipeline in `capRecord`; `test/journal.test.ts` "aggregates repeated evaluations before summary and subject shrinking alone can fit the record" and 76-evaluation cases.
- **Omitted outcomes remain observable** — exact omittedCount/omittedMatched counters; `test/journal.test.ts` 42/76 mixed-evaluation case and `test/runtime/turn-close-rework-p0.test.ts`.
- **Compaction is deterministic** — deterministic priority/order in `capRecord`; `test/journal.test.ts` "compacts 76 mixed evaluations deterministically with exact omitted counts" and "keeps all run links at the 4096-byte boundary before dropping the summary".
- **A record carries many distinct run links** — run-link priority rows and 4096-boundary restoration; `test/journal.test.ts` "keeps distinct run links exact..." and "keeps all run links at the 4096-byte boundary before dropping the summary".

### Requirement: Aggregated evaluation history and counters
- **Aggregated matches contribute their full count** — weighted counters in `src/client/overview.tsx`/API; `test/client-overview.test.ts` "weights counters..." and `test/api.test.ts` "exposes omitted outcomes separately...".
- **Omitted details affect attribution** — incomplete attribution labeling for omitted counts; `test/client-overview.test.ts` "reads the host top-level incomplete for groups and definition pages..." and `test/api.test.ts`.
- **An aggregated evaluation retains a diagnostic link** — multiplicity rows keep run links once; `test/client-overview.test.ts` "shows multiplicity and keeps each retained run link once...".
- **A matched evaluation survives only in the summary** — summary-only match contributes to health/counters without fake trigger link; `test/api.test.ts` "exposes omitted outcomes separately..." and `test/client-overview.test.ts`.
- **Earlier records remain usable** — absent counts read as one; `test/client.test.ts` "reads session omission counters tolerantly from the triggers route" and `test/journal.test.ts` fitting-record compatibility.

### Requirement: Visible close preparation timeout warning
- **Timeout during review preparation** — close timeout health/warning/API path in `index.ts`/`health.ts`/`api.ts`; `test/health.test.ts`, `test/api.test.ts`, `test/client.test.ts` "shows a session close warning beside a still-healthy state and exposes its details".
- **Timeout warning survives a synthetic retry** — warning retained while synthetic close consumes terminal outcome; `test/runtime/turn-close-regressions.test.ts` and `turn-close-repair-timeout.test.ts`.
- **Recovery preserves the diagnostic history** — warning clears on recovery while history stays readable; `test/client-view-interaction.test.ts` "keeps the close warning through a refresh, clears it on recovery, and retains compacted history" and `health.test.ts`.
- **Timeout occurs while the journal is unwritable** — warning health/API still exposes timeout distinct from journal failure; `test/api.test.ts` "serves per-session close warnings during storage failure..." and `health.test.ts`.

### Requirement: Blocking-ticket close-timeout diagnostics
- **Timeout names the blocking record ticket** — `oldestPendingSignificantRecord` restricted to record-wait/before boundary and warning formatting in `index.ts`; `test/runtime/turn-close-regressions.test.ts` and `turn-close-prep-repairs.test.ts` "reports no blocking ticket after record-wait when a late pre-step arrives".
- **Timeout wording matches the actual deadline** — single constant/text in `close-preparation.ts` used by health/API/warning; `test/runtime/handler-cutover.test.ts` "delivers one timeout warning and persists unfulfilled retro and verify after admission release", `test/health.test.ts` "publishes a bounded redacted close warning and clears it on recovery", and `test/api.test.ts` "serves per-session close warnings during storage failure and recovers them independently".

## Verification

## Review-repair conformance evidence

- **Cross-session activity isolation** — `bumpExternalActivity` now separates per-session user activity from shared workspace mutation epochs; `index.ts` `bumpSessionExternalActivity`/`bumpExternalActivity`; regression `test/runtime/turn-close-isolated.test.ts` "keeps another session's genuine user message from extending this close deadline".
- **Origin evidence and historical timeout precedence** — `captureTimeoutObligations` refreshes expired obligations from latest facts; `timeoutObligationStillUnfulfilled` takes the latest check/write evidence; `persistTimeoutOutcome`/`listTimeoutOutcomes` in `src/host/timeout-outcomes.ts` provide the signed durable queue independent of runs; `recoverIfNeeded` reloads it; `markSessionRunsInterrupted` skips frozen timeout obligations and `agent/disposed` awaits finalization before interruption. Tests: `handler-cutover.test.ts` "lets a successful post-expiry check satisfy verify before the next turn finalizes" and "reloads durable queued timeout outcomes after a host restart while admission is held".
- **Logical close obligation retention** — `logicalCloseObligations` in `index.ts` records activated `retro`/`verify` identities for the logical close across trigger-key release; synthetic duplicate predicates and the late-obligation loop consult it; genuine input, writes, commits or workspace changes clear it. Tests: `turn-close-regressions.test.ts` source-repair/synthetic continuation and timeout suites; `write-attribution.test.ts` confirmed write/Git cases.
- **Review diagnostic cancellation guards** — `persistReviewMode` and `persistReviewPhases` accept the attempt guard, check it before and after the run lock/read, and pass it into `writeCommit`; `advanceRun` supplies `reviewWriteAllowed` (stop, lifecycle, run/session generation). Existing stop/cancel review suites plus the source-repair/synthetic continuation regressions exercise the boundary.
- **Filter-aware routing** — `eventNeedsApplicationQueue` and `observational` use `triggerEventMatches` against active definitions, so a filter-mismatched tool result stays in the fast lane while recording `filter-mismatch`; test `turn-close-prep-repairs.test.ts` "keeps a filter-mismatched tool result in the diagnostic fast lane while admission is held".
- **Stop-only abort for shared Git/settlement facts** — `recordNowBody` derives `stopOnlySignal` from the attempt signal only when the cancellation predicate is true, passes it to `worktreeDigest`/`settledWholeScopeOf`, and checks it after async boundaries; normal preparation deadline abort leaves shared facts reusable.
- **Direct review resume** — `directResumeReview` in `index.ts` prepares integration readiness/conflict, whole-scope digest, authenticated history and revision proof outside admission and the run lock; under admission it revalidates currency, identity and live coverage, refuses complete/partial live coverage naming the winner or partial run, and commits through `commitResume` with the fixed run id. `Run resume` and `Short workspace admission` delta scenarios cover it.
- **Historical outcome drain** — `drainTimeoutOutcomes` prepares authenticated history and revision proof outside admission, then under admission revalidates the metadata-only run-store proof, obligation identity and state before writing under the run lock; `Run lifecycle` and timeout scenarios cover the restart/held-lock contract.
- **Admission instrumentation** — `acquireRecordAdmission` requests a standalone trace (`diagnostic: true`) for every acquisition when no step trace is inherited; the isolated/turn-close suites cover close, automatic and automatic-outside-step timing.
- **Combined load and real-catalog reduction** — `turn-close-isolated.test.ts` now seeds 2,149 runs, a large journal, 18- and 15-change involvement in the same workspace, full pre-step/pre-execute/execute/result lifecycle and both sessions, asserts close own/sequential p95/max and actual ordinary listener sequential p95 ≤ 2 ms/max ≤ 10 ms. `host-wiring.test.ts` "fs.change evaluation reduction" asserts 15 pre-compaction evaluations for 5 unconditional + 3 conditional + 1 mismatch definitions across 3 involved changes, with one filter-mismatch row.
- **Model-safe messages and redaction** — `hasGenuineUserInput` accepts only DSH producer sources `user` and `user-question-reply`; `boundedRecordTicketIdentity` admits only safe tokens unchanged by `redactText`/`redactPayload`; `confirmedGitCommit` recognizes only real commits; Bash arithmetic expansions are masked. Regressions in `turn-close-regressions.test.ts`, `write-attribution.test.ts`, and `handler-cutover.test.ts` cover service notifications, timeout identity, Git status/failed/dry-run vs confirmed commit, arithmetic comparisons, and actual pending gate delivery.
- **Read-only observability surface** — both delta files now reconcile close-preparation diagnostics with the read-only surface: owned close preparation may journal bounded pending/timeout diagnostics with no run; shadow triggers never act, and no protected authority is created.
- **Docs** — `docs/workflows.md` status, timeout, run lifecycle, source, Git, arithmetic, queue and direct-resume paragraphs updated to match the implementation.

## Verification status

- Earlier verification at revision `b1449455d` and the earlier 51/36 task-approval records predate the current review repairs and are not claimed as current. Static `tsc -p tsconfig.check.json --noEmit` passed after the repairs; lint/build/gen/verify:changed and fresh Workflows reviews are pending the final phase.
- `pnpm build` -> `pnpm gen` -> `pnpm verify:changed`, strict OpenSpec validation and `pnpm design:mockups:check fix-workflows-turn-close-progress` must run once the fresh reviews settle; then update this section with the pinned revision and results.
