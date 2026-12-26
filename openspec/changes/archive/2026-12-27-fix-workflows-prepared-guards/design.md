# Design

## Context

The baseline is 7.10.2 at `1b78160a7`.

The supplied incident analysis recorded 22 Change Lead preparation errors across two root sessions, no successful root `write` or `edit`, and successful `apply_patch` operations against files rejected by the write guard. Child sessions exhibited the same preparation failures.

The root sessions also recorded 47 state-preparation refusals across 26 worker starts, 19 messages and two workflow starts. Forty repeated message or worker operations eventually succeeded with fresh call IDs. Their median observed retry interval was 51.2 seconds, including the time until the next model action.

The health snapshot reports a writable journal, six listeners and eight triggers. Recorded pre-execute events have no matched triggers. Lane guard refusals can occur before journal recording.

The 7.10.1 and 7.10.2 changes addressed turn-close preparation. The tool guards retained their earlier preparation behavior.

## Goals / Non-Goals

**Goals**

- Eliminate the permanent Change Lead preparation loop.
- Protect equivalent file modifications consistently.
- Let promptly prepared lane decisions complete in the original invocation.
- Preserve cancellation, reservation ownership, fail-closed decisions and handler own-work budgets.

**Non-Goals**

- Redesign the background runtime, execution registry or review engine.
- Introduce new public APIs, settings, dependencies or persistence.
- Rewrite general write attribution, evidence collection or counters.
- Add a new performance harness or load and fault matrix.
- Change archive, managed merge, goal completion, mutation receipt or turn-close behavior.

## Decisions

### D1. Remove the redundant Change Lead proof

The `tools/execute` listener currently looks up a one-use proof keyed by workspace, session, generation, call ID, tool and targets. A model retry receives a fresh call ID and misses the prepared proof again.

The acceptance harness hides this behavior by automatically redispatching the same payload. The existing execution path already performs an authoritative assignment lookup and write admission after consuming the proof.

Remove `prepareChangeLeadProof`, its private maps, unused proof types and the preliminary preparation refusal. Keep the existing background execution path as the single authoritative check.

An unassigned session continues normally. An assigned lead must satisfy the current generation, canonical workspace and shared writing-capacity checks. Preserve the actual call ID for reservation ownership and release in `finally`. Registry failures remain fail-closed.

Deleting the redundant preparation stage avoids maintaining a second assignment cache and its invalidation rules.

### D2. Recognize complete patch intent

Extend `recognizeFileWrite` in `gates.ts` to recognize the supported DSH `apply_patch` argument format. Cover add, update, delete and move headers, including the source and destination of a move.

Reuse the existing file-write intent and normalization helpers. Preserve conflicting `path` and `file_path` handling for single-file tools. Distinct patch targets are legitimate. Reject recognized patches whose targets cannot be determined safely.

Update `authorizationWriteDecision` to inspect every target. The Change Lead listener already iterates recognized targets and must validate the complete set before execution. Preserve host-owned exceptions and reject unsafe workspace escapes.

The existing `tools/result` invalidation uses `recognizeFileWrite`, so extending the recognizer should cover patches without a separate invalidation mechanism.

Review existing attribution and counter consumers only for demonstrated inconsistencies introduced by the fix. Change them only where a regression or required behavior establishes the need.

### D3. Classify shell writes before checking the working directory

`shellWritePaths` currently returns an escape as soon as the declared working directory is outside the workspace.

Move the external-directory decision behind recognized write intent. Reuse existing command segmentation, quoting, writer and redirection detection.

A read-only command in a sibling worktree returns empty paths with no escape. Recognized writes retain destination validation, including relative destinations resolved from their working directory and recognized change-creation commands.

This preserves escape protection without treating every external working directory as evidence of a write.

### D4. Wait briefly for lane preparation

Use the existing turn-close preparation notification pattern in the message and tagged worker guards. Reuse their current preparation maps and background producers.

Set one monotonic deadline of 1,000 ms per guarded invocation. Share it across all preparation stages. This leaves scheduling margin below the existing 1,500 ms held-lock regression ceiling.

Register a completion notification without a lost-wakeup window. Wake waiters when preparation settles, including failure paths. Re-read the prepared outcome after waking and continue immediately when ready.

Keep filesystem, Git, registry and lock operations in the existing background producers. The continuation waits only for readiness notification, cancellation or deadline expiry. Do not poll or add synchronous lock probes.

Check Stop, disposal, session generation and current operation identity before continuation. Clean up timer and waiter registrations on every exit. An expired invocation cannot dispatch the tool when background preparation finishes later.

Return the existing retryable refusal only when preparation remains unresolved. Record an own-pending refusal only when that refusal is actually returned.

Immediate refusal reproduces the incident. Unbounded waiting would expose sessions to storage and lock delays.

### D5. Preserve lane ownership and revalidation

For `send_message`, consume a promptly prepared outcome in the original invocation. Keep one-use decisions, recipient resolution, settled-writer root reacquisition and existing conflict denials.

For tagged workers, allow target resolution, root reservation and canonical-path revalidation to progress within the same invocation and deadline. Target preparation already starts root reservation in the background.

Keep the existing operation identity independent of call ID. Preserve the pending reservation across a genuine timeout and equivalent fresh-call-ID retry. Keep the original reservation owner distinct from the invocation receiving the result.

Before allowing a write start, retain the existing checks for effective cwd, canonical root, backing store, lane fingerprint, mode, change, tag and pending entry. A changed destination or retargeted junction must invalidate the earlier allow.

Preserve immediate tag validation, read-lane behavior, scoped child binding and reservation cleanup. A timed-out or cancelled invocation must never cause a duplicate launch or release another writer's reservation.

### D6. Prepare host readiness earlier

The two `workflows start` refusals use the generic pre-execute path. The available evidence does not establish which readiness prerequisite was missing in each call.

Schedule the existing coalesced `prepareHostState` from the early session preparation path. Reuse its authentication, definitions, recovery and history work. Avoid additional preparation when the existing state is ready or already being prepared.

Keep readiness publication and protected-operation checks unchanged. A genuinely cold or degraded protected operation can still return its existing immediate refusal.

Do not apply the lane preparation wait to generic pre-execute decisions.

### D7. Account for guard suspension in existing spans

`HandlerLatencyRecorder.measureWithNext` currently includes promise elapsed time outside `next()`. A bounded lane notification wait would otherwise appear as handler own work.

Extend the existing `HandlerSpan` and recorder with minimal accounting for the explicitly measured guard suspension interval. Keep downstream execution separate and retain the existing numerical budgets.

Count classification, scheduling and resumed decision processing as own work. Preserve elapsed-time visibility and existing accounting for unrelated handlers. Do not exempt arbitrary asynchronous work or replace the recorder.

### D8. Keep expensive turn-close preparation outside admission

`dispatchDueUnits()` held the workspace admission lock across plan reads, whole-scope and task-unit settlement, worktree digest calculation, review-unit construction and run starts for every due row. With 18 changes, 57 stored records (33 `FINDINGS`, 4 `ERROR`, 20 `PASS`) and 86 due rows this kept the lock for minutes and starved ordinary `tools/result` journal progress behind the per-session `recordQueues` head. `recordNow()` similarly recomputed the same full-workspace worktree digest for every conditional change inside admission (18+ times on the incident backlog), producing the archived 443.6 s hold.

Resolve involved/active changes, plan inputs, completion due rows, settled units and task review units outside the admission lock in `dispatchDueUnits()`. Cache scoped/input trees and worktree digests within one `taskUnitSettlementOf` resolver, and evaluate task review units across changes in parallel. In `recordNow()`, compute the shared workspace worktree digest once outside admission, then release admission around each pair's condition and whole-scope settlement evaluation and reacquire a freshly verified hold before `evaluateDefinitions()` can start or settle a run. Acquire admission only for the freshness proof, serialized starts/reservations and due-state reconciliation. Retain existing review eligibility, coverage and overlap rules; stale preparation cannot authorize a run because the revision proof and start checks still run under admission.

### D9. Bound turn-close preparation lifecycle

Add one 30 s deadline per background close attempt, covering its preceding record wait, evaluation and publication check. On expiry a watchdog marks the attempt expired, clears `preparingTurnCloses`, finishes the pending cache entry and wakes waiters; the expired attempt cannot publish or clear a replacement's state. Pass the expiry predicate into `evaluateTurnCloseRules()` so cooperative stop checks abort the attempt. Keep the separate 5 s handler readiness wait and never mark the user's turn stopped because the preparation budget expired.

### D10. Keep acceptance and retry semantics

The admission lock already releases local queue ownership on cancellation, timeout, acquisition failure and release; add deterministic timeout cleanup coverage and preserve token-specific file release and successor safety. Moving slow read-only work outside admission lets `recordQueues` drain observed results promptly. Keep the existing synthetic pending-step fence so an automatic pending-close retry does not bump external activity or invalidate its own prepared decision; genuine external activity (including ordinary non-owned tool results) still invalidates stale close revisions according to `closeExternalRevision`.

## Risks / Trade-offs

- [Slow preparation reaches the deadline] → Preserve the existing pending refusal and verify recovery with a fresh call ID after lock release.
- [Preparation completes after cancellation] → Recheck ownership and cancellation before continuation and prevent late dispatch.
- [A patch contains an unsafe later target] → Validate every target before executing any part of the patch.
- [A prepared reservation becomes stale] → Retain live canonical-path and pending-entry revalidation.
- [Timing changes hide handler work] → Test guard suspension and resumed own work separately with the existing deterministic recorder tests.

## Migration Plan

1. Reproduce the incident cases in existing regression suites without automatic same-payload retries.
2. Apply the scoped fixes and verify the affected suites and existing release gate.
3. Regenerate committed output, complete independent review and archive, then prepare 7.10.3.
4. Publish through the normal validated release workflow. No state migration is required.
5. Roll back through the documented version downgrade procedure if necessary, preserving existing Workflows state.
