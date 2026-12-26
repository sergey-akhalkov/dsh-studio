# Spec Delta

## ADDED Requirements

### Requirement: Review cycle timestamps

Each review step SHALL retain a bounded optional `phases` object containing only the observed timestamps `requestedAt`, `admittedAt`, `snapshotPreparedAt`, `activationAt`, `verdictAt`, `coverageAt`, and `settledAt`. Only confirmed provider activation SHALL supply `activationAt`. An absent event MUST remain unknown. The timestamps MUST NOT grant approval or change the meaning of existing step fields.

#### Scenario: Completed task review records its cycle

- **WHEN** a task review proceeds from a start request through admission, input preparation, confirmed reviewer activation, verdict publication, successful completion coverage, and settlement
- **THEN** the review step carries the observed timestamp for each event, including the coverage and settlement of `complete-review`

#### Scenario: Admission includes the original request

- **WHEN** a review start spends time preparing or waiting for workspace admission before its run exists
- **THEN** `requestedAt` precedes that work and `admittedAt` records the successful reservation of the actionable run

#### Scenario: Provider activation is unavailable

- **WHEN** a provider supplies no confirmed activation event
- **THEN** `activationAt` is absent and no dispatch, admission, or verdict timestamp substitutes for it

#### Scenario: Preparation fails before activation

- **WHEN** preparation fails or the attempt is cancelled before dispatch and the engine finishes waiting for startup
- **THEN** the attempt has no `activationAt` and the activation-dependent durations remain unknown

#### Scenario: Startup completes without provider confirmation

- **WHEN** the reviewer can return a result but supplies no confirmation of activation for this attempt
- **THEN** completing the startup wait or receiving a verdict supplies no `activationAt`, even if an earlier attempt confirmed activation

#### Scenario: A retry uses its own activation

- **WHEN** an earlier reviewer attempt fails and a later attempt publishes the verdict
- **THEN** the recorded activation belongs to the attempt that produced the verdict or remains unknown when that activation was not observed

#### Scenario: Repeated state changes preserve measured events

- **WHEN** a run is re-evaluated, settled again from the same evidence, or recovered after a Host restart
- **THEN** existing observed phase timestamps retain their event times and an ordinary step-state update does not replace them

#### Scenario: An older run has no phase data

- **WHEN** the engine reads a valid authenticated review run created before phase recording was available
- **THEN** the run remains readable and the absent measurements remain unknown

#### Scenario: Review measurements carry no content

- **WHEN** review-cycle measurements are persisted
- **THEN** the new diagnostic fields contain only bounded timestamps and fixed literals, with no prompt, finding text, diff, secret, or machine path

#### Scenario: Publication, coverage, and persistence are distinct boundaries

- **WHEN** a verdict publication is confirmed, coverage is verified, and the completion settlement is written
- **THEN** `verdictAt` is stamped only after confirmed authoritative publication, `coverageAt` records the verified coverage boundary, and `settledAt` is recorded only after the settlement write is persisted
- **AND** a failed verdict write or failed settlement write leaves the unconfirmed boundary absent, and the independent boundaries are not required to be equal

#### Scenario: Automatic events request time starts at entry

- **WHEN** a review start is initiated by a file event, tool admission, trace, or turn close
- **THEN** `requestedAt` is captured when the originating event enters the Host, before preparation, waiting for admission, or resume work

#### Scenario: Automatic adoption keeps the originating event time

- **WHEN** the owner's first live pre-step, tool-result, or turn-close event resumes a stranded review through automatic adoption after a journal read or queue wait
- **THEN** `requestedAt` comes from that originating event's Host-entry time, not from when adoption later begins, and any phases already recorded on the run keep their established timestamps
- **AND** a failed separate reservation write does not drop the newly admitted phase from the run state later persisted by the advance

#### Scenario: Cancellation during role preparation dispatches no child

- **WHEN** the originating cancellation predicate becomes true while a role review reads its stored role or thread context, even without an aborted `AbortSignal`
- **THEN** no continuation or fresh role activation is dispatched, startup rejects with the stopped-before-dispatch error, and no `activationAt` is recorded

#### Scenario: Settlement requires a durable terminal verdict

- **WHEN** the terminal review persist returns a stale, revision-rejected, disposed, or interrupted state instead of saving the terminal step and verdict
- **THEN** `settledAt` is not stamped, because the run read under the lock does not confirm the persisted terminal step and verdict
- **AND** a normal terminal persist is confirmed under that lock before `settledAt` is written

### Requirement: Review phase durations in status

`workflows status` SHALL report measured review-cycle durations from the recorded phase boundaries for starting, live, and settled reviews. An interval whose endpoints are missing, invalid, or out of order MUST be reported as unknown. Status MUST read authenticated state without initiating or retrying recovery. The existing run identity, next step, liveness, attempts, and failure information MUST remain available.

#### Scenario: Completed cycle exposes measured intervals

- **WHEN** status reads a completed task review with all phase timestamps
- **THEN** it reports admission, snapshot preparation, provider activation, reviewer execution, verdict-to-coverage, coverage-to-settlement, post-verdict completion, and total cycle durations from their corresponding timestamps

#### Scenario: Starting review exposes partial measurements

- **WHEN** admission and snapshot preparation have finished but the reviewer has not confirmed activation
- **THEN** status reports the measured admission and preparation durations and reports the activation-dependent intervals as unknown

#### Scenario: Settlement has not occurred

- **WHEN** a `PASS` has been published and completion coverage is still outstanding
- **THEN** status shows the available measurements and reports the unfinished settlement intervals as unknown

#### Scenario: A measured zero is distinguishable from missing data

- **WHEN** two observed endpoints have equal timestamps and a different interval has an absent endpoint
- **THEN** status reports zero for the measured interval and unknown for the interval with the missing endpoint

#### Scenario: Status remains observational

- **WHEN** a caller requests the phase durations of a review
- **THEN** the read starts no reviewer, advances no step, and changes no approval or gate decision

#### Scenario: Status does not retry failed recovery

- **WHEN** a Host recovery write failed with valid coverage available and a caller requests `workflows status` for the still-pending run
- **THEN** status reads the last authenticated state without starting or retrying recovery, advancing any step, writing the run, or activating a reviewer
- **AND** the outstanding retry remains available to the next eligible engine event

### Requirement: Single review start limit exemption

A single `workflows start` for a definition with the review gate SHALL skip enumeration of the run store for the generic open-run limit both during tool preflight and inside the Host start operation. A non-review start SHALL retain the existing limit check. Review admission MUST continue to verify the selected unit, current live coverage, and authorization.

#### Scenario: Exempt start avoids the generic listing

- **WHEN** a caller starts one permitted review definition
- **THEN** the start performs no whole-store read solely to count generic open-run slots and proceeds through review admission

#### Scenario: Fresh review creation skips the internal limit listing

- **WHEN** a single review start reaches the Host reservation for a fresh run after authenticated coverage and resume checks
- **THEN** the Host creates the run without another enumeration for the generic limit, even when every generic slot is occupied
- **AND** the required authenticated reads for live coverage, deduplication, and recovery remain effective

#### Scenario: Non-review limit remains enforced

- **WHEN** a caller starts a non-review definition and the generic open-run limit has been reached
- **THEN** the existing limit check reads the required run state and refuses the start

#### Scenario: Two concurrent starts select one unit

- **WHEN** two permitted starts concurrently request the same review unit with the same current coverage and no current accepted PASS settles that unit, so a new round is required
- **THEN** exactly one reviewer starts and both callers receive the winning run id, with the second call reporting the live covering run and starting no additional reviewer

#### Scenario: Concurrent starts with a current accepted PASS

- **WHEN** two permitted starts concurrently request a unit already settled on a current accepted PASS with current portable approvals
- **THEN** both reuse that PASS, report the settled outcome with zero reviewer activations, and start no additional reviewer

#### Scenario: Selection changes during preparation

- **WHEN** a section's checked-task selection changes while a start prepares for admission and an existing live run covers only part of the refreshed selection
- **THEN** admission refuses the partial overlap and names the live run without starting another reviewer

#### Scenario: Stop during preparation or admission

- **WHEN** the originating user turn is stopped before its review reservation commits
- **THEN** that start commits no new or resumed run and activates no reviewer

#### Scenario: Batch start remains independent

- **WHEN** the caller requests `workflows start` with `all: true`
- **THEN** the existing batch selection, concurrent dispatch, authorization, duplicate reporting, and bounded response rules apply

#### Scenario: Prepared history belongs to one store revision

- **WHEN** another run-store write changes the revision while the preparatory history read is in flight
- **THEN** that reading is not reused as authoritative, the explicit start does not perform a second hidden listing after acquiring admission when the pinned read remained current, and candidate selection and live coverage use the same verified listing

### Requirement: Deterministic task-review completion

The engine SHALL settle an eligible pending `complete-review` step without another model turn once the independent reviewer's accepted `PASS` and all required current portable approvals satisfy `task-review-coverage`. It MUST re-read the required evidence, grant no approval itself, and leave the step open with its existing refusal when the evidence fails.

#### Scenario: Final approval settles the pending coverage step

- **WHEN** the last required current portable approval is published for an active change whose task-review run has an accepted `PASS`
- **THEN** the engine verifies the coverage and settles `complete-review` without another model turn, explicit evidence call, or turn close

#### Scenario: Another session supplies the final approval

- **WHEN** a task-review run is waiting for completion coverage and another session publishes the last required current approval for the same change
- **THEN** the eligible waiting run settles from the verified coverage without requiring its owning session to take a turn

#### Scenario: Several lanes await the same coverage

- **WHEN** several eligible task-review runs of one change await the same final portable approval
- **THEN** each eligible coverage step is re-evaluated and settles once when its evidence is current

#### Scenario: Matching stored PASS needs no reviewer

- **WHEN** an eligible task-review run reuses a current accepted `PASS` and its required portable approvals are already current
- **THEN** its coverage step settles without a reviewer activation or an additional model turn

#### Scenario: Coverage verifies the current checked set

- **WHEN** the change's task list is complete
- **THEN** the check requires a current portable `PASS` for every checked task in the change, including tasks attributed to another session

#### Scenario: Section coverage uses per-task approvals

- **WHEN** a section verdict covers several checked tasks
- **THEN** coverage verifies each covered task's portable approval and requires no approval keyed by the synthetic section record id

#### Scenario: Approval identity does not match

- **WHEN** a required approval has the wrong `rule`, `change`, `taskId`, or `verdict`, or its provider or model fails the declared reviewer binding
- **THEN** the coverage step stays open with the existing refusal and the completion check starts no reviewer

#### Scenario: Missing or malformed portable approval

- **WHEN** a required portable approval is absent, unreadable, malformed, or replaced by a `PASS` that exists only under `.dsh`
- **THEN** the coverage step stays open, completion is unapproved, and no portable approval or reviewer is created by the check

#### Scenario: Stale reviewed evidence

- **WHEN** the reviewed checked-task set or task identity has changed, or a digest required by the applicable evidence contract is stale
- **THEN** the previous evidence cannot settle the coverage step and the completion check starts no reviewer

#### Scenario: Later work preserves historical task evidence

- **WHEN** an unrelated worktree edit follows a valid historical task or section `PASS` and the reviewed task identities and required coverage remain current
- **THEN** the edit alone does not invalidate that task approval or require another task reviewer

#### Scenario: Unchecked tasks remain

- **WHEN** the existing evidence contract defers completion coverage because numbered tasks remain unchecked
- **THEN** the existing intermediate deferral applies and grants no final completion or archive approval

#### Scenario: Non-PASS evidence cannot approve work

- **WHEN** the applicable verdict is `FINDINGS` or `ERROR`
- **THEN** the deterministic completion path grants no approval and cannot treat that verdict as a portable `PASS`

#### Scenario: Failed publication cannot satisfy coverage

- **WHEN** a publication is incomplete, rolled back, discarded, or fenced
- **THEN** its provisional approvals cannot settle the coverage step or release completion

#### Scenario: Archived change cannot advance

- **WHEN** the change leaves the active change tree before the coverage check commits
- **THEN** no successful coverage settlement or reviewer activation occurs and the change directory is not recreated

#### Scenario: User Stop wins over completion

- **WHEN** the user stops the originating work while coverage advancement is pending
- **THEN** that advancement publishes no successful settlement, starts no reviewer, and cannot override the stopped state

#### Scenario: Concurrent advancement is idempotent

- **WHEN** ordinary run advancement and evidence-driven completion race on the same pending coverage step
- **THEN** the step settles at most once, the existing evidence remains authoritative, and no second verdict or approval is produced

#### Scenario: Other obligations remain independent

- **WHEN** completion coverage is current but another required workflow step is still unsatisfied
- **THEN** only the eligible coverage step settles and the remaining obligation continues to block completion

#### Scenario: Replaced or deleted reviewed task cannot settle

- **WHEN** the reviewed section task was replaced, deleted, or unchecked and a `PASS` exists for the new task identity or no tasks remain checked
- **THEN** coverage identity fails against the originating run's reviewed set, `complete-review` stays open, and the run does not complete

#### Scenario: Deferred completion step is not engine-owned

- **WHEN** `complete-review` resolves to effective ownership `defer` for the installed legacy configuration
- **THEN** deterministic completion and ordinary advancement do not settle that deferred step automatically

#### Scenario: Temporary approval during publication or rollback

- **WHEN** a publication writes a portable approval and its local verdict write fails or is fenced before rollback completes
- **THEN** completion waits for the publication transaction to settle, never observes the temporary approval as coverage, and the rollback removes it without completing another run

#### Scenario: Final check re-reads Stop and archive state

- **WHEN** a user Stop or archive move lands after coverage verification but before the final persistence commit
- **THEN** the commit predicate refuses the write, no successful completion is recorded, and the run remains unsettled

#### Scenario: Persistence failure leaves settlement unknown

- **WHEN** the coverage check succeeds but the durable completion write fails or is delayed
- **THEN** `settledAt` is absent on failure and recorded only after the successful write, so the measured coverage-to-settlement interval includes the write delay

### Requirement: Task-review coverage settlement latency

The P95 elapsed time from successful publication of the last required current portable approval to durable settlement of an eligible `complete-review` step SHALL be at most five seconds in the acceptance run. The measurement MUST include the delay before verification and MUST NOT depend on another model turn.

#### Scenario: Acceptance measures the entire completion delay

- **WHEN** the acceptance run observes eligible approval publications and their corresponding durable coverage settlements without intervening model turns
- **THEN** the measured P95 is at most 5,000 milliseconds and every eligible publication has a corresponding settlement

#### Scenario: Representative acceptance uses genuine accepted reviews

- **WHEN** the acceptance workload supplies at least twenty independently eligible task-review runs from real Host starts with controlled reviewer `PASS` outcomes
- **THEN** each pending coverage step is verified from its own final portable approval publication, the actual mode/fallback distribution is recorded separately from forced fixture regressions, and any missing durable settlement fails the run

#### Scenario: Delayed verification counts toward latency

- **WHEN** the engine receives the last required approval and verification begins later
- **THEN** the elapsed interval includes that delay and the time required to persist the settlement

## MODIFIED Requirements

### Requirement: Main-agent obligation

For a `main` step, the engine SHALL steer the root agent with the step prompt, the exact evidence contract, and the workspace-relative path the verifier checks, and SHALL repeat the steer while the step is open, bounded by `maxBlocks`. The owned review and waiting close rules SHALL take precedence over these generic steering and `maxBlocks` violation rules. The engine MUST NOT mark the step done from the model's text and MUST NOT start a child instead. The owned task-review `complete-review` step SHALL also be eligible for deterministic settlement from its verified `task-review-coverage` evidence without requiring a steer or another model turn.

#### Scenario: Step is steered

- **WHEN** a run reaches a `main` step that remains open after any applicable deterministic coverage check and neither the owned review nor the waiting close rules govern the close
- **THEN** the root agent receives the step prompt and the evidence contract

#### Scenario: Steer shows the checked path

- **WHEN** a main step's evidence is a draft file
- **THEN** the steer shows the same `.dsh/workflows/drafts/<name>/<artifact>.md` path the verifier checks

#### Scenario: Repetition is bounded

- **WHEN** the step stays open across `maxBlocks` closes and neither the owned review nor the waiting close rules govern those closes
- **THEN** the gate allows the close with a visible violation and no further steer

#### Scenario: Text claim is not evidence

- **WHEN** the model writes that the step is complete without the required artifact
- **THEN** the step remains open

#### Scenario: Verified task coverage needs no model turn

- **WHEN** the owned `complete-review` step has its required current portable approval evidence
- **THEN** the engine settles it from that evidence without waiting for a model response or starting a child

#### Scenario: Completed review waits silently for the last live review

- **WHEN** all tasks are checked, task A's review has an accepted current portable `PASS`, and task B is the only task still missing a current portable `PASS` and has a live review
- **THEN** the deterministic coverage check leaves task A's owned `complete-review` step open, and the gate allows the silent waiting close with no steer and no `VIOLATION`, even at `maxBlocks`
- **AND** completion and archive remain blocked while task B's approval is missing
- **AND** once task B's accepted `PASS` is published as the last required current portable approval, the engine re-verifies `task-review-coverage` and automatically settles task A's `complete-review` step without another model turn or turn close

#### Scenario: Unrelated main steps retain their contract

- **WHEN** another `main` step requires a draft, human input, or other evidence
- **THEN** task-review coverage cannot settle that step or replace its required evidence

### Requirement: Review fallback visibility

When a review of any scope cannot use its frozen snapshot and falls back to the live worktree, the
engine SHALL record a bounded reason on the run while it runs and after it settles, alongside any
verdict or error. When the cause is the missing Git ignore rule for the `.dsh/` scratch directory, the
reason MUST name that cause and the next action.

Before reviewer activation, the review step SHALL record `reviewMode` as `snapshot` or `live` once preparation selects the mode. A live fallback SHALL record exactly one `fallbackReason` from `repo-root`, `change-outside-root`, `scratch-ignore`, `unmerged-index`, `tree`, `commit`, `worktree`, `artifact-copy`, `digest`, or `thread-context`. A successful snapshot MUST carry no fallback category. Status SHALL expose the selected mode and applicable category before the verdict and after settlement.

#### Scenario: Snapshot skipped because `.dsh` is not ignored

- **WHEN** a review cannot build its snapshot because `.dsh/` is not Git-ignored
- **THEN** the run detail says the review is on the live worktree and names the missing `.dsh/` ignore rule and its fix, both while the run is live and after it settles
- **AND** the recorded mode is `live` and the category is `scratch-ignore`

#### Scenario: Snapshot skipped for another reason

- **WHEN** a review cannot build its snapshot because the repository or change path cannot be resolved, the change lies outside the repository, or the index has unmerged entries
- **THEN** the run detail names that cause in a bounded form and still reports the live-worktree review, including after settlement
- **AND** the corresponding category is `repo-root`, `change-outside-root`, or `unmerged-index`

#### Scenario: Unreachable repository root is not a scratch failure

- **WHEN** Git cannot prove the repository root even though the change path is readable
- **THEN** the fallback category is `repo-root`, not `scratch-ignore`

#### Scenario: Unmerged entries require guarded fallback

- **WHEN** the real Git index contains unresolved conflicts at snapshot preparation
- **THEN** the review uses guarded live inputs and reports exactly `unmerged-index`, leaves the real index unchanged, and does not manufacture a frozen snapshot

#### Scenario: Snapshot preparation succeeds

- **WHEN** a review prepares a frozen snapshot successfully
- **THEN** the review step and status report `snapshot` before the verdict and carry no `fallbackReason`

#### Scenario: Registered review start records mode and category

- **WHEN** a real Host review start prepares a safe snapshot or is forced to guarded live inputs by the real index
- **THEN** the authenticated run and status project the selected mode, the single applicable category, and the same measured intervals as the read surface

#### Scenario: Preparation has not selected a mode

- **WHEN** a review request has been admitted but input preparation has not selected its mode
- **THEN** `reviewMode` and `fallbackReason` are absent

#### Scenario: Git construction stages are distinguishable

- **WHEN** snapshot preparation falls back because input-tree construction, commit construction, or detached checkout construction fails
- **THEN** it reports exactly one corresponding category of `tree`, `commit`, or `worktree`

#### Scenario: Unborn HEAD must be proven before a root snapshot

- **WHEN** `rev-parse HEAD` fails with an exit-128 Git error
- **THEN** a parentless snapshot commit is built only if `HEAD` is a symbolic ref to a branch confirmed absent, and otherwise the failure is classified as `commit` even when a commit exists

#### Scenario: Snapshot cancellation is not a fallback

- **WHEN** cancellation arrives during the mandatory thread-context read or the frozen-artifact copy
- **THEN** snapshot preparation rejects with the aborted signal instead of calling `onUnavailable` or returning a success, and any partial checkout is cleaned up

#### Scenario: Frozen artifact preparation fails

- **WHEN** snapshot preparation falls back because copying the change artifacts or computing their frozen digest fails
- **THEN** it reports exactly one corresponding category of `artifact-copy` or `digest`

#### Scenario: Required thread context is unavailable

- **WHEN** review-thread context cannot be prepared safely and prevents use of the snapshot
- **THEN** the live review reports `thread-context`

#### Scenario: A secondary failure does not replace the cause

- **WHEN** a snapshot operation fails and subsequent cleanup also reports a failure
- **THEN** the run retains exactly the original fallback category and carries no raw exception or Git output in that field

#### Scenario: Live reviewed inputs change

- **WHEN** a reviewed input changes during a live-fallback review, including an edit restored before settlement
- **THEN** the review retains its live mode and fallback category, reports `reviewed-inputs-changed`, and publishes no `PASS` or new portable approval

### Requirement: Restart reconciliation

On load, a durable review run with a matching authoritative record SHALL be reconciled to the terminal
state for its verdict, and the record MUST NOT be invalidated by the run-file state or recovery.
Approval SHALL be evaluated only through the existing verdict, scope, digest, and reviewer checks: a
`PASS` approves only when those checks accept it; `FINDINGS` and `ERROR` are preserved but never approve
archive or push. A run with no matching record SHALL be marked interrupted, never a `PASS`. When that
run's review step is still pending and the run is resumable by the next start (same session, same
definition, same stable review key, review step as pending step, no authoritative record naming the
run), the start SHALL resume it in place; otherwise the next close that dispatches a fresh round for
the same unit SHALL settle the superseded run `cancelled` with a bounded reason naming the restart.
Recovery, resume, and the supersede write MUST NOT synthesize a review record. A record naming the run
as publisher proves the round is published even when the run file was never updated; such a run MUST
NOT be resumed as verdict-less. Recovery SHALL class the record by what it proves: a `PASS` the step
contract accepts settles the review step and approves its covered unit, and the run completes only
when every remaining required step has independently settled (the intake's owner approval,
task-review's completion coverage); a record that settles the unit without approval (`FINDINGS`, or a
terminal `ERROR` such as `invalid-output`) settles the review step `blocked` with the record as its
evidence and the run `blocked`, grants no approval, and starts no reviewer while the unit's digest
and coverage are unchanged; a record that proves no attempt outcome (a start, transport, or
discarded-input `ERROR`) MUST NOT settle the unit and keeps the existing retry eligibility. The
gated-flow branch applies only when the run's owned review step is its pending step and the record
names the run; it MUST NOT settle any other pending step.

Before activating a provider for a recovered review, the engine SHALL recheck the authoritative verdict and the applicable current coverage. An accepted current `PASS` SHALL resume settlement without another reviewer. Its eligible task-review coverage step SHALL settle from current portable evidence without waiting for another model turn. Missing or stale evidence MUST retain the existing resume, retry, and fresh-round rules.

#### Scenario: Crash before publication

- **WHEN** a run file is left `running` and no authoritative record exists
- **THEN** the run is marked interrupted, no PASS is synthesized, and the next start resumes it when it is resumable

#### Scenario: Crash between record and run file

- **WHEN** a record names the interrupted run as its publisher but the run file was never updated
- **THEN** recovery classifies the record: a `PASS` settles the review step and approves its covered unit while the run completes only when its remaining steps settle, a settling non-`PASS` blocks the run without approval, and a transport, start, or discarded-input `ERROR` keeps the unit retryable

#### Scenario: Crash after publication

- **WHEN** a run file is left `running` and its authoritative record is a current PASS after a restart
- **THEN** the review step is reconciled done, the gate treats the covered unit as approved, and the run completes only when its remaining required steps settle

#### Scenario: PASS at the crash point approves

- **WHEN** the record written before the crash is a current `PASS` the step contract accepts
- **THEN** the review step settles and its covered unit is approved, while the run stays open until the owner approval or completion coverage settles

#### Scenario: Gated flow PASS awaits approval

- **WHEN** an intake's spec-review PASS is recovered and its owner-approval step is still pending
- **THEN** the review step settles, the run stays open at the approval step, and no approval is synthesized

#### Scenario: FINDINGS at the crash point blocks without approval

- **WHEN** the record written before the crash is `FINDINGS` the step contract does not accept
- **THEN** the run is settled `blocked` with the record, the unit stays due, and only a changed digest or an explicit fresh round starts a reviewer

#### Scenario: Transport error keeps retrying

- **WHEN** the record is a start, transport, or discarded-input `ERROR` that proves no attempt outcome
- **THEN** the unit keeps its existing retry eligibility, is not settled `blocked`, and the next close may retry at the same digest

#### Scenario: Gated flow recovers only its review step

- **WHEN** a gated flow run is interrupted before its owned review step, with no record naming it
- **THEN** the run keeps its pending step and interrupted status; recovery settles no earlier or later step

#### Scenario: Recovered terminal ERROR stays blocked

- **WHEN** the crash-window record is a terminal `ERROR` the step contract does not accept
- **THEN** the review step stays blocked with the evidence on the next unchanged close and after a second restart, with zero provider activations

#### Scenario: Interrupted review run resumes

- **WHEN** the next start targets the unit of a resumable interrupted run
- **THEN** the run is resumed in place with its existing id and pending step, and no supersede cancellation is written

#### Scenario: Interrupted review run is superseded

- **WHEN** the next close dispatches a fresh review round for the unit of a non-resumable interrupted run
- **THEN** the interrupted run is settled `cancelled` with the restart reason and the fresh run carries the review

#### Scenario: Recovery writes no record

- **WHEN** recovery marks a review run interrupted, the next start resumes it, or the next close supersedes it
- **THEN** no `PASS` or `ERROR` record is written by any of those writes

#### Scenario: Current verdict and coverage resume settlement

- **WHEN** the Host restarts with a current authoritative task-review `PASS` and all required current portable approvals while the review or its coverage step is still pending
- **THEN** the engine verifies the evidence, settles the eligible remaining coverage step without another model turn, and performs zero provider activations

#### Scenario: Recovered PASS still lacks completion coverage

- **WHEN** a recovered review has a current accepted `PASS` and another required checked task lacks a portable approval
- **THEN** the review remains settled, completion stays open, and recovery starts no reviewer for the accepted unit

#### Scenario: Coverage arrives after recovery

- **WHEN** a recovered task-review run awaits coverage and a later publication supplies its last required current portable approval
- **THEN** the pending coverage step settles without another model turn or another activation of the recovered reviewer

#### Scenario: Approval watcher carries the change identity

- **WHEN** a recovered run awaits coverage and a portable approval file appears under a change's review directory
- **THEN** the watcher derives the change name from the approval path, triggers the deterministic coverage check, and settles the run durably without a turn-close event

#### Scenario: Stale evidence retains fresh-round eligibility

- **WHEN** recovery finds a verdict whose required digest or covered checked-task identity no longer matches
- **THEN** that verdict cannot settle the current unit and the existing fresh-round and autostart rules determine whether another reviewer may start

#### Scenario: Stop prevents recovered advancement

- **WHEN** a user Stop is recorded before a recovered review can commit advancement or activate a provider
- **THEN** the stopped advancement commits no successful settlement and activates no reviewer
