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
- `packages/plugin-workflows/src/host/index.ts:5938` defines workspace admission. Its callers include the tool, trigger, intent, adoption, pre-execute, and close paths. The explicit tool start refreshes selection and resolves live coverage under admission near line 12845.
- `packages/plugin-workflows/src/host/review-snapshot.ts` builds the temporary index, snapshot commit, detached checkout, thread context, frozen artifacts, and digest. Several operations share a failure handler.
- `packages/plugin-workflows/src/host/index.ts:7978-7981` and `8072-8075` capture snapshot failures for whole and task scope. An exception currently becomes `the snapshot could not be built`.
- `packages/plugin-workflows/src/host/runs.ts:76` already carries `fallbackReason`. `settleStep` at lines 798-824 updates `step.at` whenever the state changes.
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

Use the existing provider-start confirmation in `review-scheduler.ts` and `review.ts` for `activationAt`. Entering the scheduler, constructing a request, or beginning an asynchronous provider call does not prove activation.

Persist phase facts with the existing authenticated run updates and lifecycle guards in `index.ts`. Merge by run, review step, and attempt identity so a stale write cannot remove a newer fact or attach one attempt's activation to another attempt's verdict. Carry forward cycle-level request and admission facts across retries. A replacement attempt must use its own preparation and activation facts. Repeated settlement and recovery must preserve established event times.

Use fixed optional fields, finite timestamp values, and allowlisted literals. Exclude prompts, finding text, diffs, machine paths, credentials, exception strings, and arbitrary metadata. Existing records without these fields remain readable.

**Alternatives considered**

- Deriving every duration from `step.at` and run creation would mix repeated state updates, recovery, and waiting.
- A separate telemetry store would duplicate persistence, retention, privacy, and recovery responsibilities.
- Treating provider dispatch as confirmed activation would make failed starts look like reviewer execution.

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

A live or retained entry may read the authenticated run's matching step when available. Resolve by the run and review unit so two review steps of one run cannot exchange measurements. If the run has been pruned or cannot be authenticated, retain the existing safe record projection and report the unavailable measurements as unknown.

Use the existing refresh path. Reading these values must never initiate advancement, refresh approval evidence as a side effect, or start a reviewer.

**Alternatives considered**

- Persisting derived durations would introduce a second representation that could disagree with the timestamps.
- Showing only total elapsed time would conceal the distinction between startup, execution, and completion.
- A new dashboard or polling loop would add operating cost and duplicate the existing Workflows surface.

### D3. Remove the redundant limit read and shorten measured admission work

In `tools.ts`, perform `host.listRuns()` and the generic live-slot count only inside the non-review branch. Preserve permission checks, confirmation for high-risk definitions, selector validation, the single-start response shape, and the existing `all: true` branch.

This removes the read performed solely for a limit that review definitions do not use. Authenticated reads required for recovery, live coverage, resume selection, and deduplication remain necessary.

Measure the real request-to-admission interval through the Host path in `index.ts`. Inspect the shared admission callers at lines 3664, 4872, 6966, 8531, 9589, 9604, 11287, and 12845. Use the existing preparation and revision-check pattern from pre-execute admission where the measurements identify a reusable expensive read.

Keep the following decisions inside workspace admission.

1. Recheck the originating turn, session generation, user cancellation, and active change.
2. Refresh the selected unit and its checked-task coverage against the current plan.
3. Validate any prepared authenticated history against the current store revision.
4. Resolve authoritative identity, live full coverage, partial overlap, and interrupted-run eligibility.
5. Commit exactly one fresh or resumed reservation and make its in-flight coverage visible before releasing admission.

When a prepared read is stale, refresh outside the shared hold where possible and fall back to authoritative verification under the hold if the store keeps changing. Existing cancellation checks must remain effective during preparation and reacquisition.

Keep snapshot construction and provider execution outside the shared reservation decision. Preserve per-unit thread serialization, independent-unit parallelism, and the existing scheduler's identity rules.

Two concurrent starts for the same unit must return the winning live run id and produce one reviewer activation. A partial overlap must retain its existing refusal. A stored run without a live executor must retain its existing recovery or fresh-start behavior.

**Alternatives considered**

- Removing the workspace lock would permit duplicate reviewers and stale coverage decisions.
- Moving every read outside the lock would allow a concurrent write to invalidate the selection before reservation.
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

Measure natural failures using the categories, reproduce the most frequent failing stage on a representative isolated workspace, and correct its cause in the shared builder. Record the observed distribution and compare an equivalent replay before and after the correction. The historical 58% fallback rate alone does not establish which stage failed.

Preserve existing frozen-input membership, digest binding, snapshot leases, cleanup ordering, thread isolation, and real-index protection. A live review continues to use the existing mutation guard, including change-and-restore detection. `reviewed-inputs-changed` remains a permanent failure with no published `PASS` or new portable approval.

**Alternatives considered**

- Keeping the generic message prevents attribution of the dominant failure.
- Storing raw errors would expose unbounded content and machine-specific details.
- Forcing live review or relaxing the mutation guard would increase the risk of accepting work the reviewer never saw.
- Guessing the dominant Git failure before collecting stage evidence could change a healthy path while leaving the actual problem intact.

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

**Alternatives considered**

- Restarting every interrupted run would repeat paid reviewer work after a successful publication.
- Trusting only the stored run status would miss crashes between record and run-file writes.
- Completing every recovered run carrying a `PASS` would bypass independent remaining obligations.

### D7. Verify latency at the actual event boundaries

Use the existing Vitest Host, scheduler, snapshot, tool, recovery, and client fixtures. Add regression cases before changing the corresponding behavior.

Use an isolated `DSH_HOME`, temporary Git workspace, and fake change for acceptance. Exercise the real Host start and publication paths with controlled reviewer outcomes for repeatable timing and concurrency measurements.

Measure the following cases.

1. A single exempt review start and a non-review start against equivalent run histories.
2. Competing starts for the same unit and independent starts for different units.
3. Successful snapshots and representative natural fallback failures.
4. Publication of the final required portable approval, including an approval supplied by another lane or session.
5. Host recovery with current, incomplete, stale, and absent evidence.

For completion latency, collect at least 20 eligible successful coverage transitions without issuing a model turn or close between publication and settlement. Measure wall-clock time from successful publication of the last required current approval to the durable settlement of the pending coverage step. Include the delay before evidence verification. Record the sample count, median, P95, maximum, and any missing settlements.

Use the nearest-rank P95 of the ordered samples. The acceptance limit is P95 ≤ 5,000 ms. A missing settlement is an acceptance failure. Exclude deliberately invalid evidence and cancelled runs from the successful latency distribution and verify their refusal behavior separately.

Use the existing Workflows surface to confirm that its diagnostic values agree with the authenticated run and `workflows status`. No new monitoring infrastructure is required.

**Alternatives considered**

- Timing only the evidence-check function would miss scheduling and persistence delays.
- Measuring from the reviewer request would mix provider runtime with completion latency.
- Using a single successful sample would provide no meaningful percentile.

## Risks / Trade-offs

- **A stale prepared read admits duplicate work** → Retain authoritative selection, coverage, revision validation, and atomic reservation inside workspace admission. Exercise concurrent starts with a controlled interleaving.
- **Diagnostic writes overwrite lifecycle evidence** → Merge facts at the executing review step through authenticated persistence and reject stale run generations.
- **Missing provider events appear as instantaneous execution** → Require both measured endpoints and render unknown when either is unavailable.
- **Snapshot diagnostics leak repository details** → Store only the fixed category and render fixed explanatory text.
- **A snapshot fix changes reviewed inputs** → Compare frozen membership, digests, real-index state, thread isolation, and mutation-guard behavior against existing fixtures.
- **An approval watcher observes partial publication** → Recheck authoritative evidence after the publication transaction and preserve rollback and fencing.
- **Automatic advancement races a model write or Stop** → Re-read under the existing run lock and preserve lifecycle, cancellation, and revision checks through persistence.
- **A valid historical approval is rejected by an unrelated worktree change** → Apply digest checks only where the existing evidence contract requires them.
- **Recovery repeats a paid review** → Reconcile publication and coverage before activation and count provider activations across consecutive restarts.
- **A timing test masks the delay it measures** → Independently observe the last successful approval publication and durable step settlement.

## Risk posture

- **Deployment model**: one DSH Host process per workspace; the change ships through the ordinary setup release and applies to a profile on restart. The engine runs locally, and the change adds no service, network endpoint, account, or daemon.
- **Threat model**: model-mediated writes to runs, approvals, receipts, and definitions are untrusted; the host key signs the engine's own writes, and a forged or modified run is refused after reload. A same-user shell remains outside the boundary. The completion path reads portable approvals and must never accept a record the approval boundary would reject.
- **Data loss here**: a lost or overwritten run, local record, portable approval, receipt, or checkpoint; a verdict discarded or attributed to another review unit; a completion or archive released without its required approvals.
- **Security exposure here**: writing a `PASS` the independent reviewer did not produce; settling an approval from stale or mismatched evidence; advancing a step after a user Stop; leaking prompt content, finding text, machine paths, or secrets into diagnostics or the read-only surface.
- **P1 defect budget**: the change intends to fix the measured review-cycle latency (P50 51.8 minutes end to end, 58% snapshot fallback) without changing the verdict, approval, or gate contracts. P1 findings about diagnostic completeness belong to this change; round-policy and reviewer-model changes stay out.

## Migration Plan

1. Introduce the optional review-step contract and its backward-compatible readers. Existing authenticated runs remain readable without backfilling timestamps.
2. Add measurement and fallback classification before making the measured admission and snapshot corrections.
3. Integrate deterministic coverage advancement and restart reconciliation using the existing evidence contracts.
4. Run each lane's focused tests and update its documentation. Keep generated output untouched by hand.
5. After live reviews settle, regenerate the affected output through `pnpm build` and `pnpm gen` as required, commit it, and pin the integration revision.
6. Run the isolated acceptance checks, strict OpenSpec validation, mockup check, generated-output drift check, and one full `pnpm check` on the pinned integration revision with the configured worker pool.
7. Deliver the change through the normal setup release without editing installed profiles.

Rollback uses the repository's normal version downgrade. The optional local diagnostic fields carry no approval authority. Portable approval files and verdict formats require no conversion. Existing authenticated evidence and the ordinary gate checks remain authoritative after rollback.

## Open Questions

How much of the original 29.6-minute pre-creation delay remains in a comparable five-section workload after deployment? The new phase measurements allow that comparison without changing the acceptance criteria or implementation plan.
