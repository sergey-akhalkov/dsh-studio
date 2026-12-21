# Design

## Context

The shipped Workflows engine owns review admission, execution, evidence, and gate decisions. The owner and the root agent currently see a run's lifetime and verdict without enough information to separate startup, reviewer execution, and completion.

The accepted intake measurements cover 68 runs over 16.55 hours.

| Observation | Measurement |
| --- | --- |
| Completed `task-review` lifetime | P50 51.8 minutes |
| Run creation to stored verdict | P50 7.0 minutes |
| Five sequential section starts | 41.3 minutes combined |
| Time before those five run files existed | 29.6 minutes combined |
| First start to last verdict | 61.5 minutes |
| Stored `PASS` to completion | More than one hour in 4 of 13 matched runs |
| Snapshot fallback for `add-backlog-automation` task reviews | 22 of 38 runs, approximately 58% |

A concurrent merge changed 37 reviewed files during one live-fallback review and caused a ready verdict to be discarded. The mutation guard protected the approval boundary. The missing diagnostic is why the frozen snapshot was unavailable.

The following existing paths constrain the design.

- `packages/plugin-workflows/src/host/tools.ts:459-464` reads the run store before testing whether the definition is exempt from the generic run limit.
- `packages/plugin-workflows/src/host/index.ts:8443-8458` performs another authenticated run-store listing inside `startRunForUnlocked` solely for the generic limit check. A fresh explicit review start reaches this operation under workspace admission near lines 12963-12972.
- `packages/plugin-workflows/src/host/index.ts:5938` defines workspace admission. Its callers include the tool, trigger, intent, adoption, pre-execute, and close paths. The explicit tool start refreshes selection and resolves live coverage under admission near line 12845.
- `packages/plugin-workflows/src/host/review-snapshot.ts` builds the temporary index, snapshot commit, detached checkout, thread context, frozen artifacts, and digest. Several operations share a failure handler.
- `packages/plugin-workflows/src/host/index.ts:7978-7981` and `8072-8075` capture snapshot failures for whole and task scope. An exception currently becomes `the snapshot could not be built`.
- `packages/plugin-workflows/src/host/runs.ts:76` already carries `fallbackReason`. `settleStep` at lines 798-824 updates `step.at` whenever the state changes.
- `packages/plugin-workflows/src/host/review.ts:2987-3005` and `3040` can return an already resolved `started` promise without confirmed provider activation. `review-scheduler.ts:1327-1334` uses that promise to finish the startup wait.
- `packages/plugin-workflows/src/host/tools.ts:485-488` reads a run for `status` through a Host operation that currently calls `recoverIfNeeded` in `index.ts:12722-12724`. A failed recovery write leaves recovery eligible for another attempt.
- `packages/plugin-workflows/src/host/api.ts:363` obtains session runs through `projection.ts`. The current engine-run projection and the durable history metadata reader in `review-status.ts:1185-1238` parse run JSON without verifying its HMAC.
- `packages/plugin-workflows/assets/definitions/task-review.json` declares the `review` executor followed by the `main` step `complete-review`, whose evidence source is `task-review-coverage`.
- `packages/plugin-workflows/src/host/review.ts` publishes portable approvals before the local task verdict. `review-scheduler.ts` coordinates publication, cancellation, rollback, and attempt settlement.
- `packages/plugin-workflows/src/host/evidence.ts` and `parity.ts` implement completion evidence and portable coverage. Completion coverage is deferred while unchecked tasks remain.
- `packages/plugin-workflows/src/host/index.ts` already reconciles recovered review records and reclaims pending completion across sessions on a later close. The new path must also work when that close never arrives.

The interface contract is `mockup: none`. The change adds diagnostic values to existing surfaces and requires no mockup capture or visual verification task.

## Goals / Non-Goals

**Goals**

- Measure the actual review cycle from the originating request through deterministic completion using the existing authenticated run store.
- Make the selected input mode and the cause of fallback available before verdict publication.
- Remove redundant start work while maintaining one reviewer per live unit and the existing admission decisions.
- Complete an eligible coverage step promptly from independently published evidence, including when another session supplies the final approval.
- Share evidence verification between ordinary advancement and recovery so a restart cannot repeat a settled review.

**Non-Goals**

- Changing `reviewers`, model selection, reasoning effort, `timeouts.review`, the `codex` to `flash` fallback chain, `reviewAutostart: false`, or `reviewQueue`.
- Changing the verdict schema, independent review requirement, P0/P1 rubric, round budget, focused re-review rules, or explicit fresh-round behavior.
- Changing lane selection, snapshot diff bounds, reviewed-input membership, historical task-review semantics, or approval identity.
- Introducing a new scheduler, pool, persistent event store, dependency, configuration option, UI page, or polling loop.
- Changing profile defaults, gate ownership, waiting-close behavior, archive requirements, or HMAC verification of runs, receipts, and definitions.
- Automatically satisfying arbitrary `main` steps, human approvals, intake obligations, or unrelated workflow steps.

## Decisions

### D1. Record review-cycle events on the authenticated review step

Extend the review step in `packages/plugin-workflows/src/host/runs.ts` with optional bounded data. The following table defines the contract for the step identified by its review step id.

| Field | Value and event boundary |
| --- | --- |
| `phases.requestedAt` | Epoch milliseconds when the originating review start request enters the Host, before admission preparation or waiting |
| `phases.admittedAt` | Epoch milliseconds when the engine commits the winning review reservation and makes the run actionable |
| `phases.snapshotPreparedAt` | Epoch milliseconds when the frozen snapshot or guarded live-input preparation is ready |
| `phases.activationAt` | Epoch milliseconds when the provider confirms activation of the reviewer attempt |
| `phases.verdictAt` | Epoch milliseconds when the authoritative verdict publication succeeds |
| `phases.coverageAt` | Epoch milliseconds when the required current portable coverage is established and verified |
| `phases.settledAt` | Epoch milliseconds when the review cycle's required settlement is persisted |
| `reviewMode` | `snapshot` or `live`, absent until preparation selects the mode |
| `fallbackReason` | One fixed category for live fallback, absent for a successful snapshot |

Keep the existing `requestedAt` and `at` fields and their meanings. The new `phases` object belongs to the review step even when `complete-review` supplies the coverage and settlement events.

For a task review awaiting deterministic coverage, `settledAt` represents completion of that obligation. For a review without that obligation, it represents the applicable terminal review settlement. A published verdict cannot supply a missing completion event.

Capture the request timestamp at the originating entry point and carry it into the winning run. The tool already passes a request time into its Host start operation, which currently receives it as `_at`. Bind automatic and resumed starts to their actual request boundaries too. A caller joining a live run must preserve the winner's timestamps.

Separate the scheduler's technical startup wait from evidence of actual provider activation. Preserve the existing `started` promise for startup deadlines, failure classification, and retry behavior. Its resolution alone cannot populate `activationAt`.

Carry an optional, attempt-specific activation confirmation from the runner through `review.ts` and `review-scheduler.ts`. Capture the timestamp at the confirmed provider activation boundary and persist it only for the corresponding attempt.

- In `subagent-adapter.ts`, use the successful publication of the native provider activation as the source of confirmation. A continuation must supply actual confirmation for its own attempt before it can contribute an activation timestamp.
- In the Host runner wrapper in `index.ts`, preserve the distinction between an actual runner confirmation and the resolved fallback used when no current runner or `awaitStart` implementation exists.
- In `beginReviewAttempt` in `review.ts`, preparation failure, cancellation before dispatch, and a runner without `awaitStart` must leave activation unavailable even when the technical startup wait resolves successfully.
- In `review-scheduler.ts`, retain the existing retry, timeout, cancellation, and teardown decisions. Consume the separate confirmed activation fact only for the attempt that owns it. A rejected or superseded attempt cannot supply activation evidence to its successor.

Entering the scheduler, constructing a request, beginning an asynchronous provider call, or receiving a completed verdict cannot establish an otherwise unobserved activation.

Persist phase facts with the existing authenticated run updates and lifecycle guards in `index.ts`. Merge by run, review step, and attempt identity so a stale write cannot remove a newer fact or attach one attempt's activation to another attempt's verdict. Carry forward cycle-level request and admission facts across retries. A replacement attempt must use its own preparation and activation facts. Repeated settlement and recovery must preserve established event times.

Use fixed optional fields, finite timestamp values, and allowlisted literals. Exclude prompts, finding text, diffs, machine paths, credentials, exception strings, and arbitrary metadata. Existing records without these fields remain readable.

**Alternatives considered**

- Deriving every duration from `step.at` and run creation would mix repeated state updates, recovery, and waiting.
- A separate telemetry store would duplicate persistence, retention, privacy, and recovery responsibilities.
- Treating provider dispatch as confirmed activation would make failed starts look like reviewer execution.
- Stamping every successful resolution of `started` would fabricate activation after preparation failure, pre-dispatch cancellation, and execution by a runner without activation reporting.

### D2. Derive durations at the read boundary

Share the interpretation of review-cycle timestamps between `tools.ts`, `projection.ts`, and `review-status.ts`. Extend the corresponding client data contracts and existing detail rendering in `client/panel.tsx`, `client/run-detail.tsx`, `client/review-panel-view.ts`, and `client/review-header.tsx` as needed.

| Displayed interval | Calculation |
| --- | --- |
| Admission | `admittedAt - requestedAt` |
| Snapshot preparation | `snapshotPreparedAt - admittedAt` |
| Provider activation | `activationAt - snapshotPreparedAt` |
| Reviewer execution | `verdictAt - activationAt` |
| Verdict to coverage | `coverageAt - verdictAt` |
| Coverage to settlement | `settledAt - coverageAt` |
| Post-verdict completion | `settledAt - verdictAt` |
| Total cycle | `settledAt - requestedAt` |

Calculate only intervals whose endpoints are present, valid, and ordered. A missing or invalid endpoint produces `unknown`. Equal observed endpoints may produce a measured zero. A review without a coverage obligation has no coverage measurement.

Preserve the current `workflows status` prefix, next step, liveness, attempts, and failure class. Append bounded diagnostic values. Preserve the existing review feed's `live`, `due`, and `settled` arrays, session scoping, history bound, and row identity.

**Observational status reads**

Provide a read-only authenticated run lookup for the `status` action in `tools.ts` and its Host wiring in `index.ts`. Use `readAuthenticatedRun` with the Host's existing authentication authority and resolved workspace. The lookup must return the last authenticated durable state without calling `recoverIfNeeded`, `recoverRuns`, or any advancement or persistence operation.

Keep recovery available to the existing lifecycle and state-changing operations. Preserve their current authentication and ownership checks. A failed startup recovery write must remain eligible for retry by the next appropriate engine event after a status read.

Ensure that the Host's pre-execute and tool-result handling for an identified `workflows` `status` request cannot initiate a recovery retry, interrupted-review adoption, or coverage advancement on behalf of that read. Preserve ordinary observation and journaling, the existing authorization guards, and independent recovery triggered by other eligible events.

Exercise this boundary through the registered Host tool with a failed recovery write and current coverage. Verify that the status response reflects the still-pending signed run, the durable bytes and pending step remain unchanged, and the next eligible recovery event can still reconcile it.

**Authenticated API projections**

Pass a Host-owned, read-only authenticated run lookup through `WorkflowApiServices` and the route registration in `index.ts`. Bind it to the Host's authentication authority and the workspace resolved from the requesting live session. Keep the key and authentication object inside the Host.

Use that lookup throughout the two existing projection paths.

1. For `GET /api/workflows/runs`, pass the lookup from `api.ts` through `sessionRuns`, `workspaceRuns`, and `engineRuns` in `projection.ts`. Obtain the review-cycle diagnostics from the authenticated run matching the requested run and step.
2. For `GET /api/workflows/reviews/live`, carry the same authenticated lookup through the review-feed service into the live and retained projections in `review-status.ts`. Use the verified run for review-cycle metadata associated with durable review records in `settledFromRecords`. Apply the same rule to the in-memory settlement tail and the merged feed.

Resolve diagnostics by workspace, run, review unit, and executing step. Preserve session attribution and the existing distinction between the workspace and bounded session-list request forms. Two review steps of one run cannot exchange measurements.

The existing JSON readers in `projection.ts` and `review-status.ts` do not establish authorization to project the new fields. Use the authenticated reader's returned object for diagnostic values. Never combine a successful signature check with measurements from a separate unverified JSON read.

When authentication is unavailable, the file has been modified after signing, the run is missing or pruned, or the identity does not match, omit the unverified diagnostic fields and report unavailable intervals as unknown. Preserve independently valid review history and existing safe legacy projections. Existing free-form fallback text must not bypass authentication or the fixed category vocabulary.

Keep the bounded durable history cache for the existing review records. Resolve the diagnostic enrichment against authenticated current run state at the read boundary, including on a warm history-cache hit. A cached or in-flight history read must not introduce measurements from a modified run file.

Use the existing refresh path. Reading these values must never initiate advancement, refresh approval evidence as a side effect, or start a reviewer.

**Alternatives considered**

- Persisting derived durations would introduce a second representation that could disagree with the timestamps.
- Showing only total elapsed time would conceal the distinction between startup, execution, and completion.
- A new dashboard or polling loop would add operating cost and duplicate the existing Workflows surface.
- Reusing the recovery-capable run lookup for `status` would let a read retry a failed recovery write and settle a pending step.
- Extending the existing raw JSON projections directly would allow modified run files to supply invented timings or fallback categories.
- Passing the Host key into projection or client data would expand the trust boundary unnecessarily.

### D3. Remove the redundant limit reads and shorten measured admission work

In `tools.ts`, perform `host.listRuns()` and the generic live-slot count only inside the non-review branch. Preserve permission checks, confirmation for high-risk definitions, selector validation, the single-start response shape, and the existing `all: true` branch.

Apply the same exemption inside `startRunForUnlocked` in `index.ts:8443-8458`. Evaluate `isReviewDefinition(definition)` before calling `listAuthenticatedRuns()` for `atRunLimit()`. A review definition skips that listing and generic capacity calculation. A non-review definition keeps the authoritative Host limit check, including the existing reserved-start accounting.

Both checks matter. The explicit fresh review start reaches `startRunForUnlocked` through the creation callback near `index.ts:12963-12972` while workspace admission is held. Removing only the tool-level listing would leave a redundant whole-store read in the serialized operation.

Authenticated reads required for recovery, live coverage, resume selection, and deduplication remain necessary. The optimization must preserve those reads and their validation.

Cover both boundaries with separate regression assertions.

- At the tool boundary, observe `host.listRuns()` for review and non-review requests.
- At the registered Host boundary, exercise a fresh explicit review start through the real admission and creation path. Use test-only observation of the authenticated listings to distinguish the generic capacity reads from the reads required by live coverage, recovery, and resume selection. Verify zero listings attributable to the generic limit in both the tool preflight and the internal creation operation. Verify that required coverage reads still occur and that the non-review Host limit remains enforced.

Measure the real request-to-admission interval through the Host path in `index.ts`. Inspect the shared admission callers at lines 3664, 4872, 6966, 8531, 9589, 9604, 11287, and 12845. Use the existing preparation and revision-check pattern from pre-execute admission where the measurements identify a reusable expensive read.

Keep the following decisions inside workspace admission.

1. Recheck the originating turn, session generation, user cancellation, and active change.
2. Refresh the selected unit and its checked-task coverage against the current plan.
3. Validate any prepared authenticated history against the current store revision.
4. Resolve authoritative identity, live full coverage, partial overlap, and interrupted-run eligibility.
5. Commit exactly one fresh or resumed reservation and make its in-flight coverage visible before releasing admission.

When a prepared read is stale, refresh outside the shared hold where possible and fall back to authoritative verification under the hold if the store keeps changing. Existing cancellation checks must remain effective during preparation and reacquisition.

Keep snapshot construction and provider execution outside the shared reservation decision. Preserve per-unit thread serialization, independent-unit parallelism, and the existing scheduler's identity rules.

Two concurrent starts for a unit that needs a new round must return the winning live run id and
produce one reviewer activation; a unit already settled on a current accepted PASS reuses that
record with zero activations. A partial overlap must retain its existing refusal. A stored run
without a live executor must retain its existing recovery or fresh-start behavior.

**Alternatives considered**

- Removing the workspace lock would permit duplicate reviewers and stale coverage decisions.
- Moving every read outside the lock would allow a concurrent write to invalidate the selection before reservation.
- Removing only the tool preflight would leave the generic limit listing inside the actual Host reservation.
- Increasing the reviewer timeout, changing the model, or adding another pool would leave the measured pre-run delay untouched.
- Enabling automatic review starts would change the shipped behavior on every machine.

### D4. Classify snapshot fallback at the failing stage

Use one fixed vocabulary at the shared snapshot builder in `review-snapshot.ts`. Report the decisive failing stage exactly once, including exceptions that currently reach the generic Host catch handlers.

| Category | Failing operation |
| --- | --- |
| `repo-root` | Repository root or canonical repository/change path resolution |
| `change-outside-root` | Change containment validation |
| `scratch-ignore` | Scratch-directory creation or establishment of the required Git ignore rule |
| `unmerged-index` | Inspection of unmerged index entries or detection of an unmerged index |
| `tree` | Reviewed-path enumeration, temporary index construction, or input tree creation |
| `commit` | Snapshot commit construction |
| `worktree` | Safe checkout replacement, lease creation, or detached worktree construction |
| `artifact-copy` | Creation or copying of the frozen change artifacts |
| `digest` | Computation of the frozen artifact digest |
| `thread-context` | Required review-thread baseline or context preparation that prevents safe snapshot use |

Keep optional thread restoration failures that already permit a safe fresh thread on the snapshot outside the fallback path. Preserve the supported unborn-repository case and best-effort cleanup behavior.

A later cleanup failure must not overwrite the original category. A cancellation must remain a cancellation. A successful snapshot must clear an earlier attempt's live-mode diagnostic when that attempt is replaced.

Replace the free-form fallback propagation in both preparation branches of `index.ts`. Store the selected mode and category on the executing review step before provider activation, and preserve them through later run writes. Render human-readable explanations from fixed category mappings. For `scratch-ignore`, retain actionable guidance to make `.dsh/` Git-ignored without recording a machine path or raw Git output.

**Distinguish required protective fallback from builder defects**

Measure natural failures using the categories and record the representative isolated workload, total starts, successful snapshots, and counts per category. Establish the cause of each reproduced failure before selecting a correction. The historical 58% fallback rate alone does not establish which stage failed or whether a builder defect exists.

Classify the observed causes for the measurement report.

- **Required protective fallback.** The current repository or change state prevents a safe snapshot under the accepted input contract. Unresolved real-index conflicts require guarded live review under `Task review snapshot` in `openspec/specs/workflows/spec.md`. An unusable repository root, an unsafe change path, unavailable ignored scratch space, or an unprovable checkout ownership or thread baseline must retain its existing protective behavior while the condition persists.
- **Confirmed builder defect.** A repeatable fixture satisfies the snapshot safety and input requirements, yet the shared builder fails because of an implementation defect. A category identifies the failing stage. It does not by itself establish the cause.
- **Unconfirmed failure.** The observed failure cannot be reproduced or the available evidence cannot establish a builder defect. Record its frequency, observed category, and reproduction conditions without weakening any guard.

Keep these distinctions in the measurement report and test fixtures. The persisted `fallbackReason` remains one of the ten fixed literals.

If the workload identifies one or more reproducible builder defects, select the most frequent confirmed defect, capture its failing regression fixture, and correct it in the shared builder. Repeat an equivalent workload and verify that the safe fixture now receives a frozen snapshot and the defect-specific fallback count decreases.

If the most frequent category contains required protective refusals, retain those refusals and select the most frequent confirmed defect from the remaining evidence. If no reproducible builder defect exists, record the measured distribution and that result. Complete the classification and protective-fallback regressions without a speculative builder correction or an unsupported reduction claim.

A fixture with unresolved index entries must continue to produce `live` and `unmerged-index` under the mutation guard, regardless of how frequently that condition occurs.

Preserve existing frozen-input membership, digest binding, snapshot leases, cleanup ordering, thread isolation, and real-index protection. A live review continues to use the existing mutation guard, including change-and-restore detection. `reviewed-inputs-changed` remains a permanent failure with no published `PASS` or new portable approval.

**Alternatives considered**

- Keeping the generic message prevents attribution of the dominant failure.
- Storing raw errors would expose unbounded content and machine-specific details.
- Forcing live review or relaxing the mutation guard would increase the risk of accepting work the reviewer never saw.
- Guessing the dominant Git failure before collecting stage evidence could change a healthy path while leaving the actual problem intact.
- Requiring the most frequent category to become a successful snapshot could contradict mandatory safety refusals, including the unmerged-index rule.

### D5. Advance deterministic completion after verified publication

Keep the shipped `task-review.json` definition, its `main` executor, and its `task-review-coverage` evidence contract. Add a narrowly scoped engine advancement path for the pending `complete-review` step of an eligible task-review run.

Use the successful publication and settlement path in `review.ts`, `review-scheduler.ts`, and `index.ts` to initiate the check after publication is authoritative and cancellation or rollback has been resolved. Retain the queue settlement observer's existing read-only responsibility. The engine owns the advancement.

A matching stored `PASS` reused during ordinary advancement must enter the same completion check. An observed portable approval change through the existing change watcher and `review.record` event must also re-evaluate eligible pending runs for that active change. This allows another lane or session to supply the last required evidence without requiring a root turn.

Use the existing authenticated run store to find pending candidates for the affected change. For each candidate, take its existing run lock, re-read the authenticated state, and recheck its lifecycle and pending step. Keep the publication and run-lock ordering safe by performing the follow-up after the publication critical section.

The deterministic check must use the existing evidence and coverage rules in `evidence.ts` and `parity.ts`.

- Verify the active change, current task plan, and the reviewed unit's checked-task selection.
- Verify the authoritative review evidence against its rule, scope, task or section identity, reviewer binding, and applicable digest.
- Re-read the required `reviews/<taskId>.json` files and validate `rule`, `change`, `taskId`, `verdict`, declared provider and model, and any digest required by the existing evidence contract.
- For a section, check the portable approvals of its covered checked tasks. Never require an approval named after the synthetic section record id.
- Preserve historical task and section approvals when later unrelated worktree edits occur. A required digest mismatch or a changed checked-task identity remains a refusal.
- Preserve the existing intermediate deferral while unchecked tasks remain. A deferred intermediate step grants no completion or archive approval. When the task list is complete, the coverage check includes every checked task of the change, including tasks attributed to another session.
- A local `.dsh` record cannot substitute for a required portable approval.

If current evidence satisfies the pending check, persist its existing evidence and settle it once. Complete the run only when every required step is independently satisfied. If coverage is missing, malformed, stale, or mismatched, preserve the current refusal and leave the obligation open. The completion path must never dispatch a reviewer, manufacture evidence, write an approval, tick a task, or archive a change.

Recheck Stop, cancellation, disposal, run generation, and the expected stored revision before committing. A concurrent ordinary advance may win. The later writer must observe the settled state and do nothing.

For timing, capture the availability of the last required approval from successful publication when the engine observes it, and confirm that evidence before recording coverage. When recovery discovers pre-existing coverage without a trustworthy publication boundary, record the observed successful check and leave unavailable historical intervals unknown. Do not infer publication time from portable approval `time`, which can represent an earlier attempt boundary.

**Alternatives considered**

- Waiting for the next root turn preserves the measured post-verdict delay.
- Automatically accepting a local verdict would bypass the portable approval boundary.
- Completing every `main` step with a successful check would change unrelated workflows.
- Treating each lane's `PASS` as proof of whole-change coverage would release completion before the other required approvals exist.
- Polling the store on a new timer would duplicate existing publication, watcher, and recovery events.

### D6. Reconcile evidence before restart activation

Reuse startup recovery in `resume.ts`, the reconciliation and reclamation logic in `index.ts`, and the identity checks in `review-restart.ts` and `review.ts`.

Before a recovered round can activate a provider, re-read its authoritative record and current coverage at the applicable recorded identity. Apply the same evidence verification and deterministic completion decision used by D5.

| Recovered state | Decision |
| --- | --- |
| Current accepted `PASS` and current required coverage | Settle the review and eligible coverage step without another activation |
| Current accepted `PASS` with outstanding completion coverage | Preserve the settled review and keep the coverage obligation open |
| Current `FINDINGS` or terminal `ERROR` | Preserve the blocked verdict and existing explicit fresh-round remedy |
| Start, transport, or discarded-input `ERROR` | Preserve the existing retry eligibility |
| Missing or stale authoritative evidence | Apply the existing interrupted-run, portable recovery, resume, and fresh-round rules |
| Archived change, cancellation, or user Stop | Perform no reviewer activation or successful advancement |

Preserve the existing crash window between portable publication and local record publication. Existing valid portable recovery remains available where the current recovery contract permits it. An unreadable record must never be treated as proof of absence.

A record naming the run as publisher prevents verdict-less resume even if the run file was never updated. A later model turn or a second Host restart must not activate a reviewer for the same current settled round.

Keep existing selection, session ownership, explicit retry, store identity, and autostart rules. The recovery path writes no synthetic review record and cannot satisfy an intake's human approval.

Recovery retries remain attached to eligible engine events. The observational status and diagnostic projection paths described in D2 must neither initiate nor consume a pending recovery retry.

**Alternatives considered**

- Restarting every interrupted run would repeat paid reviewer work after a successful publication.
- Trusting only the stored run status would miss crashes between record and run-file writes.
- Completing every recovered run carrying a `PASS` would bypass independent remaining obligations.

### D7. Verify latency at the actual event boundaries

Use the existing Vitest Host, scheduler, snapshot, tool, recovery, and client fixtures. Add regression cases before changing the corresponding behavior.

Use an isolated `DSH_HOME`, temporary Git workspace, and fake change for acceptance. Exercise the real Host start and publication paths with controlled reviewer outcomes for repeatable timing and concurrency measurements.

Measure the following cases.

1. A single exempt review start and a non-review start against equivalent run histories, distinguishing generic limit listings at both start boundaries from required authenticated coverage reads.
2. Competing starts for the same unit and independent starts for different units.
3. Successful snapshots and representative natural fallback failures, reporting required protective refusals separately from confirmed builder defects and unconfirmed failures.
4. Publication of the final required portable approval, including an approval supplied by another lane or session.
5. Host recovery with current, incomplete, stale, and absent evidence.

For completion latency, collect at least 20 eligible successful coverage transitions without issuing a model turn or close between publication and settlement. Measure wall-clock time from successful publication of the last required current approval to the durable settlement of the pending coverage step. Include the delay before evidence verification. Record the sample count, median, P95, maximum, and any missing settlements.

Use the nearest-rank P95 of the ordered samples. The acceptance limit is P95 ≤ 5,000 ms. A missing settlement is an acceptance failure. Exclude deliberately invalid evidence and cancelled runs from the successful latency distribution and verify their refusal behavior separately.

Use the existing Workflows surface to confirm that its diagnostic values agree with the authenticated run and `workflows status`. Exercise the registered run-detail and review-history routes with a valid signed fixture and the same file modified after signing. Verify that the modified file supplies no diagnostic values, including after warming the history cache.

No new monitoring infrastructure is required.

**Alternatives considered**

- Timing only the evidence-check function would miss scheduling and persistence delays.
- Measuring from the reviewer request would mix provider runtime with completion latency.
- Using a single successful sample would provide no meaningful percentile.

## Risks / Trade-offs

- **A stale prepared read admits duplicate work** → Retain authoritative selection, coverage, revision validation, and atomic reservation inside workspace admission. Exercise concurrent starts with a controlled interleaving.
- **A redundant limit read survives inside admission** → Observe the authenticated store listings on the real fresh-run creation path as well as the tool preflight.
- **Diagnostic writes overwrite lifecycle evidence** → Merge facts at the executing review step through authenticated persistence and reject stale run generations.
- **A resolved startup wait creates a false activation** → Require attempt-specific provider confirmation and test preparation failure, pre-dispatch cancellation, and runners without activation reporting.
- **Missing provider events appear as instantaneous execution** → Require both measured endpoints and render unknown when either is unavailable.
- **A status read retries recovery** → Use a dedicated authenticated read path and verify unchanged durable state after a failed recovery write.
- **Modified run JSON supplies false measurements** → Pass the Host-authenticated lookup through both API projection paths and test signed, modified, and cached responses.
- **Snapshot diagnostics leak repository details** → Store only the fixed category and render fixed explanatory text.
- **A frequent protective refusal is mistaken for a defect** → Classify reproduced causes independently of frequency and retain mandatory guarded fallback fixtures.
- **A snapshot fix changes reviewed inputs** → Compare frozen membership, digests, real-index state, thread isolation, and mutation-guard behavior against existing fixtures.
- **An approval watcher observes partial publication** → Recheck authoritative evidence after the publication transaction and preserve rollback and fencing.
- **Automatic advancement races a model write or Stop** → Re-read under the existing run lock and preserve lifecycle, cancellation, and revision checks through persistence.
- **A valid historical approval is rejected by an unrelated worktree change** → Apply digest checks only where the existing evidence contract requires them.
- **Recovery repeats a paid review** → Reconcile publication and coverage before activation and count provider activations across consecutive restarts.
- **A timing test masks the delay it measures** → Independently observe the last successful approval publication and durable step settlement.

## Risk posture

- **Deployment model** — One DSH Host process per workspace. The change ships through the ordinary setup release and applies to a profile on restart. The engine runs locally, and the change adds no service, network endpoint, account, or daemon.
- **Threat model** — Model-mediated writes to runs, approvals, receipts, and definitions are untrusted. The host key signs the engine's own writes, and a forged or modified run is refused after reload. A same-user shell remains outside the boundary. The completion path reads portable approvals and must never accept a record the approval boundary would reject.
- **Data loss here** — A lost or overwritten run, local record, portable approval, receipt, or checkpoint. A verdict discarded or attributed to another review unit. A completion or archive released without its required approvals.
- **Security exposure here** — Writing a `PASS` the independent reviewer did not produce, settling an approval from stale or mismatched evidence, advancing a step after a user Stop, or leaking prompt content, finding text, machine paths, or secrets into diagnostics or the read-only surface.
- **P1 defect budget** — The change intends to fix the measured review-cycle latency (P50 51.8 minutes end to end, 58% snapshot fallback) without changing the verdict, approval, or gate contracts. P1 findings about diagnostic completeness belong to this change. Round-policy and reviewer-model changes stay out.

## Migration Plan

1. Introduce the optional review-step contract and its backward-compatible readers. Existing authenticated runs remain readable without backfilling timestamps.
2. Add measurement and fallback classification before making the measured admission and any evidence-supported snapshot corrections.
3. Integrate deterministic coverage advancement and restart reconciliation using the existing evidence contracts.
4. Run each lane's focused tests and update its documentation. Keep generated output untouched by hand.
5. After live reviews settle, regenerate the affected output through `pnpm build` and `pnpm gen` as required, commit it, and pin the integration revision.
6. Run the isolated acceptance checks, strict OpenSpec validation, mockup check, generated-output drift check, and one full `pnpm check` on the pinned integration revision with the configured worker pool.
7. Deliver the change through the normal setup release without editing installed profiles.

Rollback uses the repository's normal version downgrade. The optional local diagnostic fields carry no approval authority. Portable approval files and verdict formats require no conversion. Existing authenticated evidence and the ordinary gate checks remain authoritative after rollback.

## Open Questions

How much of the original 29.6-minute pre-creation delay remains in a comparable five-section workload after deployment? The new phase measurements allow that comparison without changing the acceptance criteria or implementation plan.

## Review hardening clarifications

- **D1 boundaries are observed, not inferred.** `verdictAt` is stamped only after authoritative verdict publication succeeds; a failed write never stamps it. `coverageAt` records the verified coverage check, while `settledAt` is stamped only after the separate settlement write is durable and the run read under its lock confirms the terminal review step and verdict; failed, stale, disposed, interrupted, or revision-rejected writes leave that boundary unknown, and the values are not required to be equal. Automatic event starts capture `requestedAt` when the originating event enters the Host, and a retry resets the previous attempt's confirmed activation before its own runner starts. Automatic adoption from the pre-step, tool-result, and turn-close handlers carries that originating event's entry time as `requestedAt` across any journal-read or queue wait instead of sampling time when adoption begins, while phases already recorded on the run keep their established values. A separate reservation phase write that fails does not drop the newly admitted phase from the returned run state.
- **Stop checks cover the originating cancellation predicate.** A role continuation or fresh activation rechecks the originating cancellation predicate as well as its `AbortSignal` immediately before dispatch; a cancellation that flips during an asynchronous role or thread read dispatches no child and rejects startup with the stopped-before-dispatch error.
- **D2 status and projections use the executing step and unit identity.** Multi-step runs report the open or blocked executing review step (or the last review step for a pending completion step), not the first review step. Live and settled enrichment re-reads the authenticated run and checks run id, definition, session, change, unit, unit key, and covered task set before copying diagnostics, including on warm history-cache hits.
- **D3 admission binds history to one revision.** A preparatory listing reuses its runs only when the store revision did not move across the read. The explicit start passes that pinned list into candidate selection and live coverage instead of listing the store again under the shared hold; a read crossing a write is discarded for an authoritative read under the hold.
- **D5 completion is identity- and transaction-guarded.** Before settling `complete-review`, the engine proves the originating run's section checked-task set or individual task id is still current, the step is effectively owned (`own`, not `defer`), and no approval publication/rollback transaction is in flight. Completion waits for the transaction to settle so a temporary approval rolled back after a failed local write never satisfies coverage. Stop, disposal, session generation, archive removal, and run generation are rechecked before the coverage write and final settlement write; failed writes leave settlement absent.
- **D6 recovery and completion settle from the watcher.** The approval watcher derives the change name from the reviewed path (the event kind is not a change name), so a recovered waiting run settles without a turn close after the last current approval appears. Recovery finalizes coverage in a second write after the coverage observation, keeping `coverageAt` and `settledAt` distinct. Deferred ownership never auto-settles completion.
- **D7 acceptance separates representative and forced workloads.** Completion acceptance uses at least twenty real Host task-review starts with controlled reviewer `PASS` outcomes, atomically publishes each final approval with an independent delay, and measures from that rename to durable settlement. Snapshot fallback distribution is reported from actual starts separately from forced category fixtures; an unprovable Git root is `repo-root`, not `scratch-ignore`. Cancellation during mandatory thread-context preparation or the frozen-artifact copy rejects as cancellation without reporting `onUnavailable` and still cleans up any partial checkout. A parentless snapshot commit is built only after proving `HEAD` is a symbolic ref to a confirmed absent branch; an existing commit whose `rev-parse` fails is classified as `commit`, never as an unborn repository.
