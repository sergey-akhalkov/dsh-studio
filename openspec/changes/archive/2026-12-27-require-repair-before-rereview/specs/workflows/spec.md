# Spec Delta

## MODIFIED Requirements

### Requirement: Turn-close gate

When a root turn stops and an active run has an open `blockTurnClose` step that is owned and not deferred, the engine SHALL steer and refuse the close up to `maxBlocks`. After the cap it SHALL allow the close once and record a visible `VIOLATION` that is not a pass. A run that has reached its owned `review` step MUST NOT be released by that budget: while a due review unit that is not awaiting repair has no live review the engine SHALL record no pass and no `VIOLATION` and MUST keep the run open; a unit whose current settlement is `FINDINGS` is awaiting repair and permits the repair handoff close under `Repair handoff for settled findings`, without approval and without review-start steering. Every close refusal that has no terminal outcome of its own SHALL be steered under one per-turn delivery bound of `maxBlocks` — a review refusal, a terminal published `ERROR`, a failed dispatch, the parity-report refusal, and an engine-owned progress or lane refusal: while the bound is not reached the engine SHALL submit the refusal and hold the turn open; once it is reached the engine SHALL submit no further such refusal in that turn, MUST NOT hold the turn for the refusing obligation, and MUST continue evaluating every unrelated obligation (verification, checkpoint, completion) under its own rules. The checkpoint and run-step obligations keep their own per-turn budget and their own visible `VIOLATION` close, so every close obligation is bounded and no state is held forever. Ending the turn after the bound MUST NOT release, settle, cancel, or close the review run; the next turn SHALL evaluate it again and submit its own bounded refusal. While every due unit has a live review the close SHALL be allowed as a waiting close with no `VIOLATION` and no message. A review run whose recorded change has been archived MUST NOT hold the close: its failed or blocked review is not a due unit. An unresolved run MUST be settled cancelled once instead of being advanced into a review, so it releases its slot without recording a failed attempt; a terminal run MUST stay unchanged. It MUST fail open on an internal error and MUST NOT evaluate a subagent turn.

A user stop SHALL win over the gate: when the turn's abort signal is set, the gate MUST NOT start a
review, persist an outcome, or submit a message, and a message it already submitted SHALL be removed
from the agent inbox when that signal aborts, so no queued gate message resumes a stopped turn.

#### Scenario: Close is refused

- **WHEN** a required owned step is open at the turn stop
- **THEN** the close is refused and the steer names the step and evidence

#### Scenario: Cap allows a marked close

- **WHEN** a non-review run reaches `maxBlocks` refusals
- **THEN** the turn closes once with a visible `VIOLATION` and is not reported as a pass

#### Scenario: Review close has no cap

- **WHEN** a due review unit that is not awaiting repair has no live review at the turn stop
- **THEN** the close is never recorded as a pass or a `VIOLATION` regardless of prior refusals, the run stays open, and a round starts only for a unit whose current digest and coverage are not already settled

#### Scenario: A repair handoff closes without approval

- **WHEN** every outstanding review unit is a current `FINDINGS` settlement awaiting repair and no independent obligation is open
- **THEN** the close is allowed with no message, no `VIOLATION`, and no approval; the findings remain visible and no reviewer starts

#### Scenario: Review refusals are bounded per turn

- **WHEN** the model attempts the close more than `maxBlocks` times in one turn while a due review unit has no live review, a review start keeps failing, a terminal published `ERROR` remains unresolved in `review_error`, or the review status is unavailable and the owned-review fallback refuses
- **THEN** every attempt leaves the run open, exactly `maxBlocks` review-refusal messages are submitted for that turn across every review-refusal steer site, no later attempt submits a review-refusal message, no `VIOLATION` is recorded for a review obligation, and the turn may end after the bound

#### Scenario: A failed review start stays retryable

- **WHEN** the review refusal bound is reached while the latest review start has failed
- **THEN** the next turn retries the start under a fresh bound, and the failed start still keeps the unit due and the run open

#### Scenario: An unavailable review status is never released

- **WHEN** the owned-review fallback refuses because the review status is unavailable and the bound is reached
- **THEN** the unit stays due, no `VIOLATION` is recorded, the turn may end, and the next turn refuses again under its own bound

#### Scenario: An unrelated obligation still holds the turn

- **WHEN** the review refusal bound is reached while a verification, checkpoint, or completion obligation is also open
- **THEN** the review submits no message but that other obligation is still evaluated and applies its own reference and hold rules

#### Scenario: An ended turn does not release the run

- **WHEN** a turn ends after the review refusal bound with the run still open
- **THEN** the run is unchanged, it is not settled, cancelled, or closed, and the next turn evaluates it again

#### Scenario: A new turn restores the review refusal delivery

- **WHEN** a later turn attempts its first close while a due review unit still has no live review
- **THEN** the refusal text is submitted once again and the close is refused

#### Scenario: An archived change's run does not hold the close

- **WHEN** an open review run's recorded change has been archived at the turn stop
- **THEN** the close is evaluated without that run and is not refused for it

#### Scenario: An archived review run is settled cancelled once

- **WHEN** a stored unresolved review run's recorded change is archived at the turn stop
- **THEN** no review round starts, the close is not refused for it, the run is cancelled with a reason, and a later close leaves it unchanged

#### Scenario: A date-prefixed entry is the dated layout

- **WHEN** a change's own name starts with a date and its entry in the archive collection carries no date prefix
- **THEN** the entry is read as the dated layout of its suffix, the original name is not treated as archived, and its review keeps refusing until the entry carries a date

#### Scenario: A terminal archived review run is unchanged

- **WHEN** the stored review run's recorded change is archived and the run is already terminal
- **THEN** the run is not rewritten and its stored file stays byte-identical

#### Scenario: Live review allows the waiting close

- **WHEN** every due review unit has a live review
- **THEN** the close is allowed with no message and no `VIOLATION`

#### Scenario: A stopped turn is never steered

- **WHEN** the turn's abort signal is set before the gate dispatches or submits anything
- **THEN** no review starts, no message is submitted, and the stopped turn is not resumed

#### Scenario: A submitted gate message does not survive a stop

- **WHEN** the gate submitted a steering message and the turn's abort signal aborts before the message is claimed
- **THEN** the message is removed from the inbox and no new turn starts from it

#### Scenario: Internal error fails open

- **WHEN** the gate throws while evaluating a run
- **THEN** the turn closes and the error is recorded in the run

#### Scenario: Subagent turn is exempt

- **WHEN** a subagent turn stops
- **THEN** the gate does not evaluate it

#### Scenario: An owned refusal is bounded per turn

- **WHEN** an engine-owned progress or lane gate refuses the close more than `maxBlocks` times in one turn while the state stays unchanged
- **THEN** exactly `maxBlocks` close-refusal messages are submitted for that turn across every shared-budget site, no later attempt submits one, the turn may end, and every obligation stays due

#### Scenario: A new turn starts a fresh budget

- **WHEN** a later turn changes implementation files again with no coverage
- **THEN** its first close refuses again under a fresh budget and its own bound

#### Scenario: An unchanging turn is not refused by the progress gate

- **WHEN** a later turn changes no implementation file
- **THEN** the progress gate does not refuse the close, while completion and the archive remain governed by the review obligations

#### Scenario: A checkpoint or run-step obligation keeps its own budget

- **WHEN** the shared delivery bound is reached while a checkpoint or a run-step obligation is open
- **THEN** that obligation still applies its own per-turn budget and may allow one close recorded as a visible `VIOLATION`

#### Scenario: The bound is shared across refusal sites

- **WHEN** a review refusal has spent the last unit of a turn's refusal budget
- **THEN** no engine-owned progress or lane refusal is steered in that turn, the turn may end, and nothing is released, settled, approved, or unblocked

### Requirement: Owned task-review gate

When `task-review` is `own`, the workflow SHALL start the review through the review executor only when
no matching `PASS`, current `FINDINGS`, or terminal `ERROR` settlement binds the run's unit at its
current reviewed inputs; a matching `PASS` SHALL settle the review step from that record without
starting a review. The unit
SHALL be the lane unit of `Lane review unit` or a per-task unit. It SHALL accept a matching `PASS` as
intermediate turn-close evidence and SHALL refuse the close while the unit's latest record is missing
or a terminal `ERROR`; a current `FINDINGS` record SHALL place the unit in `needs_repair` and allow
the repair handoff close without approval. A matching `FINDINGS` or terminal `ERROR` MUST suppress an
ordinary review start and MUST NOT be bypassed by an explicit `workflows start`. Changed relevant
inputs restore ordinary eligibility. Direct owner authorization may permit one exceptional unchanged
round for `FINDINGS` or `invalid-output`. A confirmed `CYBER_POLICY` permission refusal retains its
existing operator-confirmed recovery path. A `FINDINGS` or `ERROR`
record that does not match the unit's current reviewed inputs leaves the unit due for review.
Every start selector SHALL resolve to its review unit under `Explicit task review selection` before
disposition lookup: an explicit task id for the sole checked task of a resolvable section resolves to
that section unit, while an explicit task id in a multi-task section with no current section
settlement remains that task's task-scoped unit. A current section `FINDINGS`, terminal `ERROR`, or
accepted `PASS` MUST be consulted for any selector naming a task in that section and MUST NOT be
bypassed by reading only a per-task path. When a single-task section has no authoritative section
record yet, the disposition lookup MUST also consult an existing current task-scoped record for that
task using its original `taskId` and digest binding; a current task `FINDINGS` or terminal `ERROR`
remains suppressing until replaced.
Digest-based suppression SHALL apply only to settled verdicts: an exhausted transport attempt that
delivered no verdict remains eligible for a fresh round at the same digest when automatic starts are
enabled, unless a prior blocking settlement is preserved by an owner-authorized exceptional round.
Before advancing any nonterminal task-review run it SHALL compare the run's checked task id with
`openspec/changes/<change>/tasks.md` and cancel the run as `superseded` when the id is absent, regardless
of which step is pending, and MUST NOT start a second run for the same unit while a live-session run for
that unit is open. A failed review start SHALL remain retryable across closes and MUST NOT become
terminal or release the close. The completion-coverage and work-progress checks SHALL still refuse a
final tick without a portable `PASS`, and the archive gate SHALL still require a `PASS` for every
checked task. The workflow SHALL start every due unit of a change in one pass, in parallel.

When `reviewAutostart` is false, every automatic start above is skipped: the due unit stays due,
the panel reports it without a run, and the close steer names the explicit `workflows` start.

A plan created after the watcher baseline SHALL count every checked task as newly checked, and
outstanding due units SHALL be restored from persisted involvement and the active changes before
the first panel read after a restart. A start SHALL be admitted by the executor the run activates
first, with the review guard applied when the workflow reaches its review step. A parked intake
refusal SHALL name the spec-review start, and an oversized section's per-task refusal SHALL carry
that task's settlement.
#### Scenario: Review is started

- **WHEN** a unit has no current `PASS`, no matching `FINDINGS` or terminal `ERROR` settlement, the workflow is `own`, no live run covers it, and its latest terminal record does not match its current reviewed inputs
- **THEN** the workflow starts the review through the review executor and records the run

#### Scenario: Matching record settles the start step

- **WHEN** a unit already has a matching `PASS` record
- **THEN** the review step settles from that record without starting a review and the run advances to its coverage step

#### Scenario: Section unit covers approved tasks

- **WHEN** a section contains an approved checked task and one missing task
- **THEN** the one lane run covers every checked task in the section, preserves a matching per-task approval byte-identically, and publishes only the missing or nonmatching approvals

#### Scenario: Single missing task keeps the task unit

- **WHEN** a section has exactly one checked task without a current `PASS`
- **THEN** the previous per-task selection is retired and that section's lane unit is selected

#### Scenario: All due units start together

- **WHEN** two or more sections are due at one close and `reviewAutostart` is true
- **THEN** the workflow starts every due lane unit in that pass and no lane waits for another

#### Scenario: Removed task is superseded

- **WHEN** a task-review run's checked task id is no longer present in `tasks.md`
- **THEN** the run is cancelled as superseded before the next advance, regardless of which step is pending, and names the missing task

#### Scenario: Restored task starts a fresh run

- **WHEN** a superseded run's task text is restored and checked again
- **THEN** the cancelled run is not resumed and a fresh task-review run starts for the restored task

#### Scenario: Duplicate run is suppressed

- **WHEN** a task-review run for the same change and unit is open in a live session
- **THEN** no second run starts for that unit

#### Scenario: Created plan is new work

- **WHEN** a plan is created after the watcher baseline with an already checked section
- **THEN** its due row appears before any close, and the section start is offered

#### Scenario: Restart serves the outstanding row

- **WHEN** the host restarts while an integration review is due but not started, and the first panel read follows
- **THEN** the row and its explicit start are served from persisted involvement

#### Scenario: Automatic admission treats a shrunk section as an overlap

- **WHEN** a task is unchecked while a live review covers the larger checked set and `reviewAutostart` is true
- **THEN** the automatic start reports the overlap, creates no second run, keeps the current section due, and offers its start after the live run settles

#### Scenario: Evidence step starts with autostart disabled

- **WHEN** a definition collects evidence before its review step and `reviewAutostart` is false
- **THEN** the evidence step starts and no reviewer starts until an explicit review start

#### Scenario: Intake names its spec review

- **WHEN** an intake run parks at its owned spec-review step with no verdict and no live reviewer
- **THEN** its refusal names the spec-review start, and executing that command advances the intake after its `PASS`

#### Scenario: Oversized task keeps its verdict

- **WHEN** an oversized section is refused per task and one covered task already settled `FINDINGS` at the current inputs
- **THEN** that task's status names the verdict, digest, record, and repair guidance, and no reviewer starts for unchanged inputs

#### Scenario: Dispatch failure is bounded

- **WHEN** a review start fails with a transient class and `reviewAutostart` is true
- **THEN** the attempt retries with bounded backoff up to `maxAttempts` and the unit stays due

#### Scenario: Exhausted dispatch is terminal

- **WHEN** the transport retries for one attempt are exhausted, `reviewAutostart` is true, and no prior blocking `FINDINGS` or terminal `ERROR` settlement exists for the unit
- **THEN** a nonterminal `ERROR` is recorded and the run may fail, but the unit stays due and the next close starts a new round at the same digest under the existing retry policy because no verdict was delivered; the obligation never becomes terminal. Only a terminal published `ERROR` such as `invalid-output` suppresses an ordinary unchanged fresh round; an owner-authorized exceptional attempt follows `Preservation during an owner-authorized round`

#### Scenario: Failed step resumes

- **WHEN** a failed task-review run is resumed
- **THEN** its review step reopens and a later advance starts the review again only when no matching current blocking settlement exists; a preserved blocking settlement is not replaced and zero reviewers start

#### Scenario: FINDINGS is refused

- **WHEN** the review returns `FINDINGS`
- **THEN** the unit enters `needs_repair`, no approval is granted, the findings remain visible, no review-start command is issued, and the turn may end as a repair handoff

#### Scenario: ERROR closes an intermediate turn but does not approve

- **WHEN** the review returns a retryable `ERROR` (its failure class is transient, no prior blocking `FINDINGS` or terminal `ERROR` settlement exists, and `reviewAutostart` is true)
- **THEN** the unit stays unapproved, its nonterminal `ERROR` record remains retryable under the existing policy, and the next close may start a new round at the same digest; it is not suppressed as a terminal verdict

#### Scenario: PASS approves

- **WHEN** every checked task has a matching `PASS` record
- **THEN** the turn may close and the archive gate allows the archive

#### Scenario: Archive is gated

- **WHEN** a change has a checked task without a `PASS`
- **THEN** the archive gate refuses and names the run and the missing task

#### Scenario: Section with two missing tasks is one unit

- **WHEN** section 1 has two or more checked tasks without a matching `PASS` record
- **THEN** the workflow selects one lane unit for section 1 and starts no per-task review for its missing tasks

#### Scenario: Pending section run suppresses a duplicate

- **WHEN** a lane run for the change's section is running
- **THEN** the gate points at that run and starts no per-task or second lane run for its covered tasks

#### Scenario: Steer names the section

- **WHEN** the turn-close gate refuses for missing records in a section
- **THEN** the steer names the section key, the missing tasks, and the start action that covers them

#### Scenario: Review runtime remains

- **WHEN** no legacy task-review rule exists
- **THEN** the review executor, its queue, and its records still work

#### Scenario: Equivalent selectors consult the same unit settlement

- **WHEN** a resolvable section has one checked task and a current section `FINDINGS`, and an ordinary start names that task or omits selectors
- **THEN** background admission resolves the start to the section lane unit, settles from the stored section `FINDINGS`, and activates zero reviewers
- **AND** `workflows status` exposes the stored section verdict, diagnostic, and record path

#### Scenario: Two explicit task selections without a section verdict

- **WHEN** a section has two checked tasks, no current section settlement exists, and an ordinary start explicitly names one task, then another start explicitly names the other
- **THEN** each explicit task selection remains its own task-scoped unit, activates at most one reviewer for its task, and covers only that task; existing partial-overlap rules apply to a later section start

#### Scenario: Section FINDINGS blocks a task selector

- **WHEN** a section with two checked tasks carries current section `FINDINGS` and an ordinary start names either task
- **THEN** background admission consults the section unit's authoritative record, settles from its stored `FINDINGS`, and activates zero reviewers
- **AND** `workflows status` exposes the stored section verdict, diagnostic, and record path

#### Scenario: Legacy single-task verdict blocks section resolution

- **WHEN** a single-task section has no section record yet, but an existing current task-scoped `FINDINGS` or terminal `ERROR` record for that task matches its original binding, and an explicit task, no-selector, or automatic start resolves to the section
- **THEN** admission or advance consults that task record, settles from its stored blocking disposition, and activates zero reviewers
- **AND** `workflows status` exposes the stored verdict, diagnostic, and original record path

### Requirement: Restart reconciliation

On load, a durable review run with a matching authoritative record SHALL be reconciled to the terminal
state for its verdict, and the record MUST NOT be invalidated by the run-file state or recovery.
Approval SHALL be evaluated only through the existing verdict, scope, digest, and reviewer checks: a
`PASS` approves only when those checks accept it; `FINDINGS` and `ERROR` are preserved but never approve
archive or push. A run with no matching record SHALL be marked interrupted, never a `PASS`. When that
run's review step is still pending and the run is resumable by the next start (same session, same
definition, same stable review key, review step as pending step, no authoritative record naming the
run), the start SHALL resume it in place only if the unit has no matching current blocking settlement
(`FINDINGS` or terminal `ERROR`) and the round is otherwise eligible; a matching blocking settlement
from any publisher suppresses resume and ordinary activation. Otherwise the next close that dispatches
an eligible fresh round for the same unit SHALL settle the superseded run `cancelled` with a bounded
reason naming the restart.
Recovery, resume, and the supersede write MUST NOT synthesize a review record. A record naming the run
as publisher proves the round is published even when the run file was never updated; such a run MUST
NOT be resumed as verdict-less. Recovery SHALL class the record by what it proves: a `PASS` the step
contract accepts settles the review step and approves its covered unit, and the run completes only
when every remaining required step has independently settled (the intake's owner approval,
task-review's completion coverage); a record that settles the unit without approval (`FINDINGS`, or a
terminal `ERROR` such as `invalid-output`) settles the review step `blocked` with the record as its
evidence and the run `blocked`, grants no approval, and starts no reviewer while the unit's digest
and coverage are unchanged; a record that proves no attempt outcome (a start, transport, or
discarded-input `ERROR`) MUST NOT settle the unit and keeps the existing retry eligibility unless a
prior blocking settlement is preserved by an owner-authorized exceptional round. The
gated-flow branch applies only when the run's owned review step is its pending step and the record
names the run; it MUST NOT settle any other pending step.

#### Scenario: Crash before publication

- **WHEN** a run file is left `running` and no authoritative record exists
- **THEN** the run is marked interrupted, no PASS is synthesized, and the next start resumes it when it is resumable and no matching current blocking settlement exists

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
- **THEN** the run is settled `blocked` with the record, the unit is `needs_repair` without approval, and no reviewer starts while the digest and coverage are unchanged; only changed inputs or an owner-authorized unchanged round makes it eligible

#### Scenario: Transport error keeps retrying

- **WHEN** the record is a start, transport, or discarded-input `ERROR` that proves no attempt outcome and no prior blocking settlement is preserved by an owner-authorized exceptional round
- **THEN** the unit keeps its existing retry eligibility, is not settled `blocked`, and the next close may retry at the same digest

#### Scenario: Gated flow recovers only its review step

- **WHEN** a gated flow run is interrupted before its owned review step, with no record naming it
- **THEN** the run keeps its pending step and interrupted status; recovery settles no earlier or later step

#### Scenario: Recovered terminal ERROR stays blocked

- **WHEN** the crash-window record is a terminal `ERROR` the step contract does not accept
- **THEN** the review step stays blocked with the evidence on the next unchanged close and after a second restart, with zero provider activations

#### Scenario: Interrupted review run resumes

- **WHEN** the next start targets the unit of a resumable interrupted run and the unit has no matching current blocking settlement
- **THEN** the run is resumed in place with its existing id and pending step, and no supersede cancellation is written

#### Scenario: Different publisher settlement blocks resume

- **WHEN** run A published a current `FINDINGS` or terminal `ERROR` for a unit and a verdict-less interrupted run B of the same unit satisfies the restart resume key
- **THEN** recovery and the next start do not resume or activate B, A's settlement remains authoritative, and zero reviewers start while inputs are unchanged

#### Scenario: Interrupted review run is superseded

- **WHEN** the next close dispatches a fresh review round for the unit of a non-resumable interrupted run
- **THEN** the interrupted run is settled `cancelled` with the restart reason and the fresh run carries the review

#### Scenario: Recovery writes no record

- **WHEN** recovery marks a review run interrupted, the next start resumes it, or the next close supersedes it
- **THEN** no `PASS` or `ERROR` record is written by any of those writes

### Requirement: Lane review unit

A checked task without a current `PASS` SHALL belong to exactly one default review unit: the checked
tasks of its `tasks.md` level-2 section when that section resolves, or a per-task unit when it does
not. While a multi-task section has no current section settlement, an explicit task selection for a
checked task in that section is an independent task-scoped unit covering only the named task; a
section selection still resolves to the section unit covering every checked task of the section. A
section unit SHALL cover every checked task of the section, including tasks that already have a
`PASS`. `FINDINGS` and `ERROR` records MUST NOT satisfy a unit; only a current `PASS` does. An
unreadable plan keeps the per-task unit.

#### Scenario: One missing task is one lane unit

- **WHEN** a section has one checked task without a current `PASS` and its level-2 section resolves
- **THEN** the section is one review unit covering every checked task of the section, and its start uses the section selector

#### Scenario: Section selection still covers every checked task

- **WHEN** a resolvable multi-task section has no current section settlement and a start selects that section
- **THEN** the start resolves to the section's one lane unit covering every checked task of the section, including tasks that already have a `PASS`, and the explicit task-selection exception does not narrow it

#### Scenario: Explicit task selection covers only its task until section settlement

- **WHEN** a resolvable multi-task section has no current section settlement and a start explicitly names one checked task
- **THEN** the start resolves to an independent task-scoped unit covering only the named task, while a later section selection still covers every checked task; after a current section settlement exists, any task selector in that section resolves to and consults the section unit

#### Scenario: Task outside a section is per-task

- **WHEN** a checked task has no current `PASS` and belongs to no resolvable level-2 section
- **THEN** the unit is that single task and its start uses the task selector

#### Scenario: FINDINGS is not coverage

- **WHEN** a checked task's latest record is `FINDINGS`, a terminal `ERROR` such as `invalid-output`, or a nonterminal transport/start/discarded-input `ERROR`
- **THEN** `FINDINGS` places the unit in `needs_repair`, a terminal `ERROR` places it in `review_error`, and only a current `PASS` clears either unapproved obligation; a nonterminal `ERROR` leaves the unit unapproved under its existing retry policy and does not create terminal suppression

#### Scenario: Unreadable plan keeps per-task units

- **WHEN** the change's `tasks.md` cannot be read
- **THEN** the review units stay per-task instead of failing the gate

### Requirement: Parallel review admission

Every distinct review SHALL be admitted immediately: the engine MUST NOT impose a concurrency limit,
a waiting list, or an admission timeout on review runs, and a review start MUST NOT be refused
because the generic open-run limit is reached. When `reviewAutostart` is true, every eligible due unit
that no current matching verdict covers SHALL start in the same pass, and one debounced change batch
SHALL start at most one run per due unit, skipping a unit whose settled record still matches its unit
digest. When `reviewAutostart` is false, neither a change event nor a turn close SHALL start a review run: the
engine still evaluates the due units, the review panel reports a due unit that has no run, and the
close gate keeps its bounded steering naming the explicit `workflows` start call. Only reviews that
share one unit's provider thread SHALL serialize. A due row SHALL carry its obligation identity — the
covered checked-task ids for a task or section unit and the reviewed-inputs digest for a whole-scope
unit — and a live or settled review SHALL cover it only at that identity, never by observation
timestamps. A due unit SHALL be attributed to every session that observed it. A failed evaluation
SHALL keep the previously reported due rows and name a bounded close diagnostic; a successful
evaluation SHALL replace them, including when its result is empty. A start command SHALL carry a
bounded section selector that the explicit start resolves, and every advertised command SHALL fit the
explicit-start bound while automatic dispatch SHALL be sized by the fields it stores. A provider
active-child limit SHALL defer an attempt as a transient failure, not as an engine queue.

#### Scenario: All due lanes start together

- **WHEN** several lanes and a whole-scope review are due at one close and `reviewAutostart` is true
- **THEN** every unit starts its review in that pass and no unit waits for another

#### Scenario: No queue position

- **WHEN** more reviews are admitted than ever ran at once
- **THEN** each one starts immediately and the status reports no queue position or waiting time

#### Scenario: Same unit serializes

- **WHEN** two reviews would share one unit's provider thread
- **THEN** the second waits for the first because the thread is shared, not because of an engine cap

#### Scenario: Provider child limit retries

- **WHEN** the provider reports its own active-child limit
- **THEN** the attempt is classified transient, retried with backoff, and no engine queue is created

#### Scenario: Disabled autostart starts nothing

- **WHEN** a change event or a turn close makes a review unit due and `reviewAutostart` is false
- **THEN** no review run starts, the due unit is reported without a run, and the close steer names
  the explicit start call

#### Scenario: Enabled batch coalesces

- **WHEN** `reviewAutostart` is true and two changed paths in one debounced batch select the same unit
- **THEN** one review run starts for that unit, and a later batch where it is due again may start another

#### Scenario: Enabled close starts only eligible units

- **WHEN** `reviewAutostart` is true and one close has a fresh due unit and a unit with a matching settled `FINDINGS` or terminal `ERROR`
- **THEN** the fresh unit starts exactly one round, the settled unit enters `needs_repair` or `review_error` without an ordinary fresh start, and no second reviewer starts for it

#### Scenario: Failed evaluation keeps the obligation

- **WHEN** the lane evaluation fails after the plan was read
- **THEN** the previously reported due rows stay, the close refusal names a bounded diagnostic for them, and no row is dropped without a PASS

#### Scenario: Recovery retries a failed read

- **WHEN** the involvement record or the task plan cannot be read on the first poll after a restart
- **THEN** recovery stays pending, the rows already evaluated are kept, and a later poll retries without a close or an edit

#### Scenario: Older settlement never hides a due unit

- **WHEN** a retained `PASS` was recorded at an older reviewed-inputs digest or an older covered set and a due unit is observed at the current identity, including after a backward clock adjustment
- **THEN** the due row stays visible with its explicit start and the older record does not cover it

#### Scenario: Two sessions see one due unit

- **WHEN** two sessions observe the same outstanding due unit and neither has started it
- **THEN** each session's feed still reports the unit and its explicit start

#### Scenario: Advertised command resolves

- **WHEN** a due unit's section heading is long or carries text a redaction would rewrite, and the advertised command is executed as returned
- **THEN** it starts exactly that section and the response carries no user-authored heading text

#### Scenario: One bound per mode

- **WHEN** a section fits automatic dispatch but its advertised explicit command would exceed the context bound
- **THEN** automatic dispatch still starts one section run, and the panel offers only the per-task starts that fit

### Requirement: Waiting close for a live review

While every due review unit has a live review run, the turn close SHALL be allowed as a waiting close and MUST NOT submit any steering, follow-up, or injected message to the agent: the turn ends so the asynchronous verdict can start the next one. The close MUST record no `VIOLATION`. Only a current `PASS` SHALL approve a unit or end its review obligation; `FINDINGS`, `ERROR`, and a failed start leave the obligation open and unapproved. A unit whose current digest and covered task set carry `FINDINGS` SHALL be `needs_repair`; it is not dispatch-due, requires no live review, and permits a repair handoff close with no message and no approval. When every outstanding review unit is live or awaiting repair, the close SHALL be allowed unless another independent obligation remains. A unit whose current inputs carry a terminal published `ERROR` SHALL keep its diagnostic and bounded refusal handling without an ordinary unchanged fresh-round command. A run that only has a pending review step with no executor MUST NOT make the waiting close. The close MUST NOT be approved by a refusal budget while an uncovered unit remains and no review is live.

#### Scenario: Waiting close is allowed

- **WHEN** every due unit has a live review and no other obligation is open
- **THEN** the close is allowed with no message to the agent and no `VIOLATION` is recorded

#### Scenario: Waiting close does not reopen the turn

- **WHEN** the gate allows the waiting close while several review runs are live
- **THEN** no step starts after it, and only the verdict delivery or a later user turn begins new work

#### Scenario: No PASS means no approval

- **WHEN** the turn closes as a waiting close
- **THEN** no unit is approved and the next close still requires a current `PASS`

#### Scenario: FINDINGS starts the next round

- **WHEN** a review settles `FINDINGS` at the unit's current digest
- **THEN** the unit is `needs_repair`, the close may end without approval or review-start steering, and the findings stay visible; the next ordinary round starts only when the reviewed digest or coverage moves, or after an owner-authorized exception; no reviewer starts for the unchanged digest

#### Scenario: ERROR is not a pass

- **WHEN** a review settles `ERROR` at the unit's current digest
- **THEN** a terminal `ERROR` places the unit in `review_error` and unapproved with bounded diagnostic handling, while a nonterminal transport/start/discarded-input `ERROR` keeps its existing retry eligibility and is not suppressed by the unchanged-input guard

### Requirement: Required integration review

`integration-review` SHALL be a required review for one OpenSpec change assembled in its own
branch and worktree. It MUST NOT be `nonCritical`, MUST NOT settle `completed-soft`, and MUST
iterate until a current `PASS` like the other reviews. The first exit round SHALL review the
complete assembled change. The agent archive path SHALL refuse while the current `PASS` is
missing, stale, or superseded by an unresolved review obligation when the plan is complete and
non-empty. The review and archive SHALL run in the change worktree. A current integration
`FINDINGS` or terminal `ERROR` suppresses ordinary dispatch at unchanged reviewed inputs and
conflict coverage; only changed inputs, a new conflict resolution, or a direct owner-authorized
exceptional round makes another round eligible, subject to integration readiness. The user-clicked
archive remains the explicit human archive override and MUST NOT grant managed merge authorization.

#### Scenario: Integration FINDINGS loops

- **WHEN** the integration review returns `FINDINGS`
- **THEN** the change stays incomplete and unapproved; the next ordinary round starts after the reviewed inputs or conflict coverage change, and an unchanged round requires owner authorization

#### Scenario: Archive requires integration PASS

- **WHEN** the task list is complete and non-empty and the current integration `PASS` is missing or stale
- **THEN** the agent's `openspec archive` call is refused and names the missing integration review

#### Scenario: User click overrides

- **WHEN** the user clicks archive while the integration record is stale
- **THEN** the click service still authorizes the archive as the explicit human override

#### Scenario: One full exit round covers the assembled change

- **WHEN** the change first becomes ready for integration review and no previous integration round covers it
- **THEN** one full review examines the combined implementation, plan, and completed task coverage in the change worktree

#### Scenario: A current exit PASS is reused

- **WHEN** an already reviewed change remains current and has no outstanding conflict obligation
- **THEN** another close, explicit start, or readiness evaluation reuses the `PASS` without starting another reviewer

#### Scenario: Independent exit reviews overlap

- **WHEN** two independent changes in separate worktrees become eligible for integration review at the same time
- **THEN** both reviews can run concurrently without either waiting for the other change to merge or archive

#### Scenario: Archive and merge have separate authorization

- **WHEN** a human authorizes an archive without a current integration `PASS`
- **THEN** the archive override grants no permission to perform a managed merge of that change

#### Scenario: Pending conflict review blocks the agent archive

- **WHEN** the task list is complete and a recorded conflict resolution has no covering integration `PASS`
- **THEN** the agent archive is refused even if the previous integration digest matches the current content

### Requirement: Live review coverage for starts

Subject to the unchanged-input settlement guard, a `workflows start` for a review SHALL reuse a fully covering run only when that run is live, and
SHALL refuse a partial overlap only when an overlapping run is live; the refusal MUST name the live
run. An `interrupted` run of the same session, definition, and stable review key whose pending step is
the review step, whose review step carries no verdict evidence, and whose unit record does not name it
SHALL be resumed by the start instead of starting a fresh run, and the start SHALL return that run's
id. A stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run,
MUST NOT refuse a start, and the start SHALL create a fresh run.

#### Scenario: Stale run does not refuse a start

- **WHEN** a review start overlaps only a stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run
- **THEN** a fresh run starts instead of the `overlaps ... does not cover it completely` refusal, unless a current matching settlement suppresses the start

#### Scenario: Live partial overlap still refuses

- **WHEN** a section start overlaps a live review that covers only part of the section
- **THEN** the start is refused and the message names the live covering run

#### Scenario: Fully covered start reuses the live run

- **WHEN** a review start's coverage is fully covered by a live run
- **THEN** the existing run handle is returned and no second reviewer starts

#### Scenario: Interrupted same-key run is resumed

- **WHEN** a review start matches a resumable interrupted run of the same session, definition, stable review key, and with no verdict evidence on its pending review step
- **THEN** that run is resumed and its review dispatched instead of a fresh run

#### Scenario: Competing start returns the winner

- **WHEN** two starts race and the requested candidate moves before one takes the run lock, while the winner now holds live coverage for the unit
- **THEN** both callers receive the winner's run id, one run is persisted, and one provider activation starts; only no live covering or overlapping run creates a fresh one

#### Scenario: Interrupted other-session run starts fresh

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run

### Requirement: Review round settlement

A review verdict SHALL settle its unit at the digest and coverage it reviewed. The publishing run
records the verdict on its review step, and the engine MUST NOT start another reviewer for that
unit while its reviewed digest, covered checked-task set, and any required integration conflict
resolution revision still match the verdict's, except for one explicitly owner-authorized fresh
round for a unit settled on `FINDINGS` or a terminal `ERROR`. A matching digest `PASS` accepted by
the current evidence contract, including portable approvals for every covered task, MUST NOT be
re-reviewed. A settled verdict is not liveness.

#### Scenario: A lane verdict is historical

- **WHEN** a later write changes the worktree after a task or section verdict was published
- **THEN** the verdict still settles the unit at the digest its publishing run recorded, and only a changed covered checked-task set, a changed task text, a changed reviewed digest, or an owner-authorized unchanged re-review makes the unit eligible for a new round

#### Scenario: Verdict settles its unit

- **WHEN** a review returns `FINDINGS` for the unit's current digest
- **THEN** the run records the verdict with its record path and digest, and no ordinary start activates a reviewer for that unit while the digest, covered task set, and any required conflict revision are unchanged; a direct owner-authorized exception may start one round

#### Scenario: Matching PASS is not re-reviewed

- **WHEN** the unit's current digest, coverage, and any required conflict revision carry a `PASS` record that the step's contract accepts, including portable approvals for every covered task
- **THEN** the step settles from that record and no reviewer starts

#### Scenario: Section PASS reuses its covered approvals

- **WHEN** a section `PASS` record covers the unit's checked tasks and every covered task's committed portable approval matches
- **THEN** the step settles from the record without a new reviewer, and the check never requires an approval keyed by the section record id

#### Scenario: A settled verdict covers every session

- **WHEN** the settled verdict was published by another session's run
- **THEN** it settles the unit in the same way and no session starts a second ordinary reviewer for it; only the host-mediated owner exception may authorize an unchanged round

#### Scenario: A fallback record settles its run

- **WHEN** snapshot creation failed and the run published a `FINDINGS` or `PASS` record at its fallback digest
- **THEN** the next close settles the step from that record and starts no ordinary reviewer while the recorded digest, coverage, and any required conflict revision are unchanged

#### Scenario: Changed conflict revision makes an integration unit due

- **WHEN** an integration unit has the same reviewed digest and covered tasks but its required conflict resolution revision changes to a new pair
- **THEN** the prior verdict does not suppress the unit and one ordinary round is eligible; while the required conflict revision still matches the verdict's binding, ordinary dispatch remains suppressed

#### Scenario: A later write keeps a task PASS historical

- **WHEN** a later task changes the worktree after an earlier task's `PASS`
- **THEN** the earlier `PASS` stays accepted as historical coverage, starts no round on its own, and the required integration review covers the current worktree

#### Scenario: An earlier PASS does not cover a later conflict

- **WHEN** a merge needs conflict resolution after an integration `PASS` and the resolution reproduces the reviewed content
- **THEN** the earlier `PASS` does not settle the new integration obligation and the resolved change requires a fresh verdict

#### Scenario: A later resolution supersedes an in-flight round

- **WHEN** another conflict requiring review is recorded after an integration reviewer captured its inputs
- **THEN** that review cannot settle the later conflict obligation even if both snapshots have the same digest

### Requirement: Review round restart eligibility

A fresh ordinary review round SHALL be eligible when the unit's applicable reviewed digest differs
from the settled verdict's digest, including a section source change with unchanged task texts, or when the unit's covered checked-task set, task text, or required integration conflict revision changed. An
ordinary explicit `workflows start` is a selection, not authorization, and MUST NOT start a reviewer
while a matching `FINDINGS` or terminal `ERROR` binds the unit's current inputs; one exceptional
unchanged round requires direct owner authorization. A historical task or section `PASS` MUST NOT become
due because a later write changed the worktree. When no prior blocking settlement exists, an attempt
that ended without a verdict — interrupted by a host restart, cancelled, or a failed start — MUST NOT
count as a settled round; the next start SHALL resume the interrupted verdict-less run when it is
resumable, otherwise the next close starts one fresh round and supersedes the predecessor. When a
prior `FINDINGS` or terminal `ERROR` exists, an owner-authorized exceptional round that ends without
a new verdict preserves that prior settlement and ordinary suppression. A published round is never
resumed as verdict-less, even when the crash left the run file unstamped.

When `reviewAutostart` is false, eligibility still follows the digest and coverage above, but the
engine starts no round automatically: the due unit is reported with its explicit start command.

An integration round MUST also satisfy integration readiness. After an integration `FINDINGS`,
a change to the change artifacts moves the reviewed digest, but the integration unit waits for a
new current whole-spec `PASS` and the remaining readiness conditions before it can start.

#### Scenario: Changed whole-scope digest starts one round

- **WHEN** a whole-scope unit's reviewed worktree or change artifacts change after a settled verdict, the unit is eligible, and `reviewAutostart` is true
- **THEN** the next close starts exactly one round for the unit at the new digest

#### Scenario: Changed coverage starts one round

- **WHEN** a checked task is added to a section unit after its settled verdict without changing the change-artifact digest and `reviewAutostart` is true
- **THEN** the unit is reviewed again because its covered task set changed

#### Scenario: Section repair opens eligibility

- **WHEN** a section settled on `FINDINGS`, without a current accepted `PASS`, is repaired in its reviewed source files while the covered checked tasks and their texts stay unchanged
- **THEN** its applicable reviewed digest changes, the unit becomes due, and an ordinary round may start under the normal admission rules

#### Scenario: Changed conflict revision opens eligibility

- **WHEN** an integration unit's applicable digest is unchanged but its required conflict resolution revision changes
- **THEN** the unit becomes due and may start a new ordinary round

#### Scenario: Changed artifacts after integration FINDINGS wait for a new whole-spec PASS

- **WHEN** an integration unit settled on `FINDINGS` and its change artifacts change so the integration digest moves while the required whole-spec `PASS` is stale or missing
- **THEN** the integration unit does not auto-start; after a new current whole-spec `PASS` restores integration readiness, the next eligible evaluation may start one integration round

#### Scenario: Same source edit after PASS stays historical

- **WHEN** a section with matching accepted portable approvals has one of its reviewed source files changed while the covered checked tasks and their texts stay unchanged
- **THEN** the snapshot digest changes but the historical accepted `PASS` remains valid under existing task-approval rules and does not by itself make the section dispatch-due; the required integration review covers the current worktree

#### Scenario: Same conflict revision stays suppressed

- **WHEN** an integration unit's required conflict resolution revision still matches the settled verdict's binding and the applicable digest is unchanged
- **THEN** an ordinary start activates no reviewer

#### Scenario: Explicit start begins a fresh round

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR`
- **AND** its reviewed digest or coverage changed, a new conflict resolution is outside coverage, or an owner-authorized exception is recorded
- **THEN** one eligible round starts for that unit and no automatic path is required
- **AND** a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it

#### Scenario: Explicit start does not re-review unchanged findings

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR` with unchanged reviewed digest and coverage, no new conflict resolution, and no owner-authorized exception
- **THEN** no new reviewer starts for that unit

#### Scenario: Owner authorization begins an unchanged round

- **WHEN** the owner directly confirms one exceptional round for a unit settled on `FINDINGS` or a terminal `invalid-output` `ERROR`
- **THEN** one round starts for that unit; a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it

#### Scenario: An explicit start settles after its verdict

- **WHEN** an explicit `workflows start` publishes its verdict and the turn closes again without another explicit request
- **THEN** the normal settlement applies: no reviewer starts, no approval is granted, and a `FINDINGS` verdict permits a repair handoff while an `ERROR` keeps its diagnostic

#### Scenario: Verdict-less attempt is not settled

- **WHEN** a review run was interrupted, cancelled, or failed to start before any verdict, no prior blocking settlement exists for the unit, and `reviewAutostart` is true
- **THEN** its unit stays eligible; the next start resumes it when resumable, otherwise the next close starts one fresh round and supersedes the predecessor; when `reviewAutostart` is false the unit stays due and the close names its explicit start

#### Scenario: Verdict-less run resumes in place

- **WHEN** the next start targets the unit of a resumable interrupted verdict-less run
- **THEN** the run continues at its pending review step with the same id; it uses the prior thread when a valid entry exists and the provider accepts it, otherwise a fresh thread

#### Scenario: Published round is not resumed

- **WHEN** an interrupted run's unit record names it as the publisher and its step still carries that verdict
- **THEN** the candidate is not resumed; the recovery classes apply (a PASS approves its unit, a settling non-PASS holds it without approval, a retryable ERROR stays eligible), and a changed digest or an owner-authorized unchanged round starts a new round

#### Scenario: Resolved conflict with unchanged content

- **WHEN** an integration unit becomes ready after conflict resolution, its prior verdict does not cover that resolution, its digest is unchanged, and `reviewAutostart` is true
- **THEN** the next evaluation starts exactly one fresh integration round for that resolution

#### Scenario: Conflict review respects disabled autostart

- **WHEN** a resolved conflict requires integration review and `reviewAutostart` is false
- **THEN** the obligation stays due with the explicit integration start command and no automatic reviewer starts

#### Scenario: Clean merge does not restart review

- **WHEN** a clean automatic merge preserves the reviewed implementation and there is no outstanding conflict obligation
- **THEN** the merge alone starts no integration round

### Requirement: Settled verdict surfacing

A current `FINDINGS` SHALL place the unit in `needs_repair` without approval and allow a repair
handoff close; initial and repeated messages MUST name the verdict, digest, record, and finding counts
and direct the lead to fix reproduced P0s and blocking conformance gaps, including P1 conformance gaps, and defer only non-blocking P1 observations, without offering an ordinary fresh round as
an alternative to repair. A terminal `ERROR` SHALL remain visible with its failure class and bounded
diagnostic without starting an ordinary unchanged round. A pending review step without a live
executor MUST NOT justify a waiting close.

#### Scenario: FINDINGS surfaces with the next action

- **WHEN** the close evaluates a unit settled on `FINDINGS` at its current digest
- **THEN** the unit is `needs_repair` and unapproved, the close may end as a repair handoff, and the text names the verdict, digest, record, and finding counts
- **AND** the guidance directs the lead to repair reproduced P0s and blocking conformance gaps, including P1 conformance gaps, retain and defer only non-blocking P1 observations, and re-review after the reviewed inputs change
- **AND** it does not offer an ordinary fresh start as an alternative to repair

#### Scenario: ERROR surfaces with its failure class

- **WHEN** the close evaluates a unit settled on a terminal `ERROR` at its current digest
- **THEN** the unit is `review_error` and unapproved, and the text names the failure class, digest, and record without starting an ordinary unchanged round or offering one as a routine remedy

#### Scenario: A blocked run is not live coverage

- **WHEN** a review run's review step is pending and no executor holds it and it waits on no live covering review
- **THEN** the close does not treat that run as a live review and does not become a silent waiting close because of it

#### Scenario: A foreign verdict refuses the close without a local run

- **WHEN** another session published a current `FINDINGS` verdict and this session's close owns no review run for the unit
- **THEN** the unit is `needs_repair` and unapproved, the close may end with the verdict, digest, record, and repair guidance visible, and no reviewer starts

#### Scenario: A settled verdict starts no reviewer

- **WHEN** the close evaluated a unit settled at its current digest
- **THEN** no reviewer child starts for that unit until the digest or coverage changes or the owner authorizes one exceptional unchanged round

#### Scenario: Initial mixed findings distinguish repair from deferral

- **WHEN** an initial review settles on `FINDINGS` containing a reproduced P0, a blocking P1 conformance gap, and a scheduled non-blocking P1 observation
- **THEN** the settlement message directs the lead to repair the P0 and the blocking conformance gap and retain the non-blocking P1 observation for deferral in the local review record
- **AND** the message does not require the non-blocking P1 observation to be fixed before re-review
- **AND** the run remains blocked and no approval is published

#### Scenario: A conformance gap is a repair obligation

- **WHEN** an initial or repeated `FINDINGS` includes a blocking conformance gap whose general severity is P1
- **THEN** the message directs the lead to repair that conformance gap and does not defer it as a scheduled observation

#### Scenario: Repeated mixed findings preserve the same guidance

- **WHEN** the same mixed verdict is presented through stored settlement, scheduler reconciliation, recovery, a turn-close refusal, or an integration-readiness refusal
- **THEN** each applicable repair instruction distinguishes repair of reproduced P0s and blocking conformance gaps at either severity from deferral of non-blocking P1 observations
- **AND** existing verdict details, finding counts, class summaries, and evidence references are preserved where applicable
- **AND** presenting the verdict changes neither its structured settlement nor its blocking effect

#### Scenario: A historical P1-only FINDINGS remains unapproved

- **WHEN** a previously recorded `FINDINGS` contains only non-blocking P1 observations
- **THEN** the engine retains the recorded verdict and places the unit in `needs_repair` without approval
- **AND** the guidance does not demand repair of those non-blocking observations, does not offer an ordinary fresh start as a remedy, and never silently converts the record into a `PASS`

#### Scenario: A historical conformance gap remains blocking

- **WHEN** a previously recorded `FINDINGS` contains a conformance gap whose general severity is P1
- **THEN** the gap remains a repair obligation and deferral cannot convert the record into a `PASS`

#### Scenario: The delivery bound grants no approval

- **WHEN** the per-turn refusal delivery bound is exhausted while a terminal published `ERROR` or uncovered review obligation remains
- **THEN** the turn may end while the unit remains unapproved and completion remains unapproved

### Requirement: Unconsumed explicit review retry

An interrupted run with an unconsumed ordinary explicit review request MUST NOT resume against a
matching `FINDINGS` or terminal `ERROR` at the unit's current digest and coverage; the automatic close
and trigger SHALL return the matching settlement without activating a reviewer. Such a request may
resume only for changed inputs or after direct owner authorization for one unchanged round. A close
with only the matching settlement starts nothing.

#### Scenario: Explicit retry is resumed once

- **WHEN** a matching `FINDINGS` or terminal `ERROR` occupies the unit path and an interrupted run with an unconsumed ordinary explicit request matches the unit
- **THEN** the close resumes nothing and activates no reviewer, `workflows status` exposes the stored verdict, diagnostic, and record path, and an unchanged round requires owner authorization

#### Scenario: Automatic resume preserves the explicit request

- **WHEN** the close resumes an interrupted unconsumed explicit round against an older `FINDINGS` or terminal `ERROR` and rebinds its coverage without an explicit flag in the start selection
- **THEN** the provider activates once only when the refreshed inputs or coverage no longer match that settlement or the owner authorized the unchanged round; otherwise no reviewer starts and the following close does not repeat it

### Requirement: Matching PASS settles explicit retry

An unconsumed explicit retry SHALL settle from a matching `PASS` at the unit's digest and coverage
without activating a reviewer. A matching `FINDINGS` or terminal `ERROR` SHALL suppress the retry
unless the inputs or coverage changed or the owner directly authorized one exceptional unchanged round.

#### Scenario: Matching pass uses no reviewer

- **WHEN** an unconsumed explicit retry finds a matching PASS at the unit's digest and coverage
- **THEN** the unit settles from that PASS with zero provider activations

#### Scenario: Non-pass retry activates once

- **WHEN** an unconsumed ordinary explicit retry finds a matching `FINDINGS` or terminal `ERROR` at unchanged inputs and coverage
- **THEN** admission or advance settles from the stored verdict with zero provider activations, and `workflows status` exposes the verdict, diagnostic, and record path
- **AND** another round requires changed applicable inputs or the exceptional authorization applicable to that settlement

#### Scenario: Older verdict alone starts nothing

- **WHEN** only the older settled verdict exists for the unit
- **THEN** the close starts no reviewer and the unit waits for a changed digest or an owner-authorized unchanged round

### Requirement: Review resume fallback

When no candidate is resumable, an eligible review start SHALL create a fresh run as today. A run whose unit's
authoritative record names it as publisher MUST NOT be resumed; an eligible explicit retry gets a fresh run id.
The restart cleanup SHALL settle a non-resumable predecessor `cancelled` with its bounded restart
reason and MUST NOT publish a record.

#### Scenario: Other session falls back

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run and the predecessor is not resumed

#### Scenario: Published round is not resumed

- **WHEN** the unit's authoritative record names the candidate as its publishing run, or the pending review step still carries its verdict evidence
- **THEN** the candidate is not resumed; the publication's effect follows the recovery classes: an accepted PASS approves its covered unit, a settling non-PASS holds it without approval, and a retryable ERROR allows another attempt at the same digest; an eligible fresh round after changed inputs or owner authorization gets a fresh run id

#### Scenario: Retryable error keeps the unit retryable

- **WHEN** the record naming the candidate is a start, transport, or discarded-input `ERROR`
- **THEN** the candidate is not resumed in place, but the unit keeps retry eligibility at the same digest and a new attempt may start only when no prior blocking settlement is preserved by an owner-authorized exceptional round

#### Scenario: Same-section predecessor is cleaned up

- **WHEN** a non-resumable predecessor uses the same stable section key but its stored covered tasks and the fresh selection are disjoint
- **THEN** the restart cleanup still settles that predecessor `cancelled` with the bounded reason and publishes no record

#### Scenario: Cancelled predecessor is not revived

- **WHEN** the candidate was cancelled or settled between the start's read and its run lock
- **THEN** the start rechecks live coverage: a fully covering live run's id is returned, a live partial overlap is refused, and a fresh run is created only when no live run covers or overlaps

#### Scenario: Fallback publishes no record

- **WHEN** the restart cleanup settles a non-resumable predecessor `cancelled`
- **THEN** the run carries the bounded restart reason and no review record is written

### Requirement: Bounded review and repair guidance

Shipped guidance SHALL budget one initial review and at most one repair and re-review per unit.
The lead SHALL use the first sufficient in-scope repair, preserve safety checks, repair reproduced
P0s and blocking conformance gaps at either severity, and defer only non-blocking P1 observations
in existing local records without editing reviewed inputs. A P0 or blocking conformance gap after
re-review MUST send the work back to design or park the change. The budget MUST NOT grant approval or cap engine review
eligibility. Only a current `PASS` ends the obligation.

#### Scenario: The initial review has only scheduled observations

- **WHEN** the initial review identifies only non-blocking P1 observations, no qualifying P0 or blocking conformance gap exists, and all required conformance rows are `met`
- **THEN** the reviewer returns `PASS`, the local record retains the observations, and no repair round is required

#### Scenario: A conformance gap requires repair

- **WHEN** the initial review identifies a blocking conformance gap whose general severity is P1
- **THEN** the verdict is `FINDINGS`, the lead repairs the gap within the approved contract, and the gap is not deferred as a scheduled P1 observation

#### Scenario: The lead selects the first sufficient repair

- **WHEN** a reproduced defect requires a repair
- **THEN** the guidance directs the lead to consider removing the unnecessary path, eliminating the state that permits the failure, simplifying or tightening the contract, reusing or consolidating existing mechanisms, and repairing the shared root cause, in that order
- **AND** the lead adds a local guard only when the preceding options cannot satisfy the approved contract

#### Scenario: One repair removes the cause

- **WHEN** the initial review reproduces a P0 and removing an unnecessary path resolves it without changing approved behavior
- **THEN** the lead removes the path, verifies the regression at the affected boundary, and obtains a re-review of the affected unit

#### Scenario: A blocker survives the repair round

- **WHEN** the re-review reproduces an unresolved or new in-envelope P0 or demonstrates an unresolved or new blocking conformance gap at either severity
- **THEN** the unit stays unapproved and the lead revisits the design or parks the change instead of continuing local patch rounds

#### Scenario: A repeated failure class prompts design reassessment

- **WHEN** successive findings expose the same structural cause
- **THEN** the lead reassesses the design before proposing another repair
- **AND** the concentrated finding class summary remains advisory and changes no review obligation

#### Scenario: A deferred observation returns without new evidence

- **WHEN** a later review encounters an accepted or deferred non-blocking observation without new evidence of a P0 or blocking conformance gap
- **THEN** the reviewer does not reopen it as blocking work or require another repair round
- **AND** focused review still confirms and reports the observation when the prior inventory requires it

#### Scenario: A proposed repair expands scope

- **WHEN** a suggested fix requires a new supported scenario, public behavior, or mechanism beyond the approved plan
- **THEN** the lead records the proposed scope change separately and keeps the repair within the approved contract

#### Scenario: The working budget cannot approve a unit

- **WHEN** the working budget is exhausted and the unit lacks a current `PASS`
- **THEN** the review obligation remains open and unapproved and the existing review, completion, merge, and archive rules continue to apply
- **AND** engine review eligibility remains uncapped, digest and coverage requirements remain enforced, and `maxBlocks` continues to bound steering

### Requirement: Review verdict contract

A review SHALL compute the scope digest, run the resolved reviewer with the bundled instruction
and change, task, and digest context, and accept one fenced JSON verdict echoing that digest.
The reviewer SHALL return `FINDINGS` for any reproducible in-envelope P0 or blocking conformance
gap, including a conformance ledger `gap` or a `spec-conformance` finding at severity P1.
A demonstrated failure of an approved requirement, scenario, proposal goal, or design decision is
a blocking conformance gap and MUST NOT be deferred. The reviewer SHALL return `PASS` only when
no such blocker exists and every required conformance row is `met`, listing any remaining
non-blocking P1 observations. The engine SHALL validate focused confirmations and the required
conformance ledger, reject a claimed `PASS` containing a P0, a conformance ledger `gap`, or a
`spec-conformance` finding as `invalid-output`, and never convert `FINDINGS` or `ERROR` into
approval. An ordinary request SHALL reuse a matching verdict. Only the applicable authorized
exception may start one more unchanged review.

#### Scenario: Passing review

- **WHEN** the reviewer returns zero P0/P1 findings with the matching digest in the reviewing session
- **THEN** the engine writes a `PASS` record carrying the reviewing session and settles the step from it

#### Scenario: Findings

- **WHEN** the reviewer reproduces at least one in-envelope P0 or demonstrates a blocking conformance gap, including one at severity P1
- **THEN** the engine writes a `FINDINGS` record and reports every blocking finding with evidence and fix
- **AND** the record retains any additional non-blocking P1 observations and the unit remains unapproved

#### Scenario: Malformed verdict

- **WHEN** the reviewer returns no single matching verdict, an invalid severity, or prose only outside a preserved exceptional settlement
- **THEN** an `ERROR` record is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Malformed verdict in an exceptional round preserves prior findings

- **WHEN** an owner-authorized exceptional unchanged round returns malformed output or invalid JSON while the unit has a current `FINDINGS` record
- **THEN** the prior `FINDINGS` record stays unchanged, the `invalid-output` diagnostic stays on the run, no replacement `ERROR` record is published, and the next ordinary start activates zero reviewers

#### Scenario: Matching verdict is reused

- **WHEN** the unit's record already holds a `PASS` accepted by the current evidence contract, including portable approvals for every covered task, or holds `FINDINGS` or terminal `ERROR`, at the current digest and required conflict revision binding
- **THEN** an ordinary request reuses that verdict with zero activations; a matching accepted `PASS` is never re-reviewed, while a directly owner-authorized unchanged round may start one new reviewer without granting approval

#### Scenario: Rejected local PASS does not suppress a required round

- **WHEN** a local section `PASS` exists at the current digest but a covered task's committed portable approval is missing or nonmatching and the current evidence contract rejects it
- **THEN** the local `PASS` does not satisfy the review obligation and an otherwise eligible round may proceed under the existing admission rules

#### Scenario: Scheduled observations remain visible

- **WHEN** a full spec, task, section, or integration review identifies only non-blocking P1 observations, no blocking conformance gap exists, and all required conformance rows are `met`
- **THEN** the reviewer returns `PASS` and lists those observations with their evidence and fixes
- **AND** the engine retains them in the local record and settles the review step without another round
- **AND** any committed portable task approval retains its existing empty findings array

#### Scenario: A claimed PASS contains a P0

- **WHEN** a reviewer returns `PASS` with a P0 finding
- **THEN** the engine rejects the verdict as `invalid-output` and writes no `PASS`

#### Scenario: A P1 conformance gap requires FINDINGS

- **WHEN** a full or focused review demonstrates a conformance ledger `gap` linked to a P1 finding or a P1 `spec-conformance` finding against an approved commitment, with no P0 finding
- **THEN** the reviewer returns `FINDINGS`, the unit remains unapproved in `needs_repair`, and the guidance requires repair of the blocking conformance gap
- **AND** only additional non-blocking P1 observations may be deferred

#### Scenario: A claimed PASS contains a P1 conformance violation

- **WHEN** a reviewer returns `PASS` with a conformance ledger `gap` linked to a P1 finding or with a P1 `spec-conformance` finding even when every required ledger row is `met`
- **THEN** the engine rejects the verdict as `invalid-output` and publishes no `PASS` or portable approval
- **AND** an owner-authorized exceptional round preserves its prior blocking settlement under the existing exceptional-publication rules

#### Scenario: The verdict record preserves its review context

- **WHEN** the engine publishes a valid review verdict
- **THEN** it atomically writes the definition, scope, task ID when task-scoped, digest, verdict, findings, reviewer identity, time, and reviewing session

#### Scenario: A stale whole-scope record cannot approve current inputs

- **WHEN** a whole-scope record binds a digest different from the current reviewed inputs
- **THEN** the engine ignores that record for current approval and applies the existing review restart rules

#### Scenario: A failure without a verdict remains retryable

- **WHEN** a start, transport, or discarded-input failure produces no verdict and no prior blocking settlement is preserved by an owner-authorized round
- **THEN** the engine retains the existing retry behavior
- **AND** terminal published `ERROR` records are classified from the authoritative record, including unusable output (`invalid-output`) and confirmed `CYBER_POLICY` permission refusals, while ordinary transport, start, and discarded-input failures retain their existing retry eligibility

### Requirement: Section run identity

The section run identity SHALL include the definition, change, section key, the sorted checked task
ids and texts, the frozen change-artifact digest, and the full snapshot content tree as evidence.
Freshness for eligibility SHALL use the applicable scoped binding (`scopeDigest`) when the recorded
review has one, and otherwise the full reviewed digest. Unchanged applicable content MUST reuse a
`FINDINGS` record for an ordinary request. Checking or unchecking a task, changing a covered task's
text, or changing a file inside the section's owned scope changes the applicable binding. For an
unresolved section without a current accepted `PASS`, including one settled on `FINDINGS`, that
change restores review eligibility. A change to an unrelated file outside the owned scope changes
the full snapshot digest but not the applicable binding and MUST NOT make the section due. A
historical accepted `PASS` retains its existing validity and is not made due by a later source write.

#### Scenario: Unchanged section reuses FINDINGS

- **WHEN** the same section is delegated again with unchanged content and a FINDINGS record exists
- **THEN** an ordinary request reuses that record without another paid run; only direct owner authorization may start one exceptional unchanged round without approval

#### Scenario: Newly checked task needs a new review

- **WHEN** a task is checked after the section PASS
- **THEN** the section digest changes and the task is covered only by a new section or task review

#### Scenario: Changed task text needs a new review

- **WHEN** a covered task's normalized text changes after the section PASS
- **THEN** the digest changes and the task is covered only by a new review

#### Scenario: Source change after FINDINGS opens review

- **WHEN** a section with `FINDINGS` has a reviewed source file inside its owned scope changed with unchanged covered task ids and texts
- **THEN** the applicable scoped binding and full snapshot digest change and the section becomes eligible for a new review

#### Scenario: Source change after PASS stays historical

- **WHEN** a section with matching accepted portable approvals has a reviewed source file changed with unchanged covered task ids and texts
- **THEN** the snapshot digest changes but the historical `PASS` stays accepted and does not by itself make the section dispatch-due; the required integration review covers the current worktree

#### Scenario: Unrelated file change leaves unit suppressed

- **WHEN** a section with current `FINDINGS` has an unrelated file outside its owned scope changed so the full snapshot digest changes while its applicable `scopeDigest` stays the same
- **THEN** the full digest remains evidence of the reviewed snapshot, the applicable binding still matches, the section stays suppressed, and zero ordinary reviewers start

### Requirement: Owned completion coverage

When the session's tick completes the change's task list, the owned task-review gate SHALL require a portable PASS for every checked task in the change, including tasks this session did not attribute. A missing record or terminal `ERROR` MUST keep completion and the archive blocked and the close unapproved, except that when every checked task still missing a portable `PASS` is either live or in `needs_repair`, the close SHALL be allowed with no message, no fresh-start steer, and no `VIOLATION`: a silent waiting close when all are live, a repair handoff when any is `needs_repair`; completion and the archive remain blocked. Uncovered tasks and terminal `ERROR` refusals SHALL obey the per-turn review delivery bound, after which the turn MAY end with completion still blocked. A nonterminal transport or start `ERROR` keeps its existing retry policy unless a prior blocking settlement is preserved by an owner-authorized round; only an intermediate turn that does not complete the list MAY close on such an `ERROR`.

#### Scenario: Final tick with an unapproved foreign task is refused

- **WHEN** the session's tick completes the task list, an earlier checked task from another session has no portable `PASS`, its review is not live, and it does not have a current `FINDINGS` settlement
- **THEN** the close stays unapproved and the steer names that task and its review call

#### Scenario: Final tick with a foreign task awaiting repair permits handoff

- **WHEN** the session's tick completes the task list, an earlier checked foreign task has a current `FINDINGS` settlement in `needs_repair` with no live review, and no other obligation is open
- **THEN** the close is allowed as a repair handoff with no message and no `VIOLATION`, while completion, the archive, and every approval remain blocked

#### Scenario: Final tick with an ERROR foreign task is refused

- **WHEN** the session's tick completes the task list and an earlier checked foreign task has only a terminal `ERROR` record with no live review
- **THEN** the close stays unapproved because `ERROR` is not a portable `PASS`

#### Scenario: Final tick waits on a live review

- **WHEN** the session's tick completes the task list and every checked task still missing a portable `PASS` has a live review
- **THEN** the turn close is allowed as the silent waiting close with no steer and no `VIOLATION`, completion and the archive stay blocked, and the next round's `PASS` releases completion

#### Scenario: Completed list with PASS coverage closes

- **WHEN** the session's tick completes the task list and every checked task has a portable `PASS`
- **THEN** the turn close is allowed and the archive is ready

### Requirement: Whole-spec review evidence

A whole-spec review record SHALL be read from `.dsh/workflows/records/spec-review/<change>/spec.json`.
The legacy `.dsh/delegation/spec-review/<change>/spec.json` path and the `defer` ownership path are
removed with the delegation plugin, so no enabled legacy switch can select a legacy record. The
record MUST match `rule: spec-review`, the change name, `phase: spec`, `scope: whole`, and a digest
equal to the current change spec digest; only `PASS` completes the step. A terminal published `ERROR`
(`isTerminalReviewRecord`), including `invalid-output` or a confirmed `CYBER_POLICY` permission refusal,
settles the attempt, MUST NOT approve, and keeps the unit in `review_error` without an ordinary
unchanged next round. Changed applicable inputs restore ordinary eligibility. An unchanged
`invalid-output` round requires direct owner authorization, while a confirmed `CYBER_POLICY` refusal
requires the existing operator-confirmed recovery. A nonterminal transport, start, or discarded-input
`ERROR` keeps its existing retry eligibility. A task-scoped record MUST NOT satisfy a whole-spec step.

#### Scenario: Whole-spec record completes the review step

- **WHEN** `.dsh/workflows/records/spec-review/auth/spec.json` has rule `spec-review`, change `auth`, phase `spec`, scope `whole`, verdict `PASS`, and the current spec digest
- **THEN** the review step is marked done with the record path and digest

#### Scenario: ERROR allows an intermediate close

- **WHEN** the whole-spec record is a nonterminal transport `ERROR` and no prior blocking settlement exists, and the next close starts a new review
- **THEN** the turn may close as a waiting close with the failure visible, no `PASS` exists, and the review continues on the same thread

#### Scenario: Terminal ERROR blocks an unchanged fresh round

- **WHEN** the current whole-spec record is a terminal `ERROR` (`invalid-output` or a confirmed `CYBER_POLICY` permission refusal) at the current digest and no applicable exceptional recovery is authorized
- **THEN** the unit remains in `review_error`, the next close activates no reviewer, the failure remains visible, and the change stays unapproved

#### Scenario: Legacy record is not consulted

- **WHEN** only `.dsh/delegation/spec-review/auth/spec.json` exists
- **THEN** the step reads no record and its ownership cannot select a legacy path

#### Scenario: Stale whole-spec record blocks

- **WHEN** the record's digest differs from the current change spec digest
- **THEN** the step is not done and the close steers a fresh whole-spec review

#### Scenario: Task-scoped record is not whole-spec evidence

- **WHEN** only a task-scoped `PASS` exists for the change
- **THEN** the whole-spec step remains open

### Requirement: Deferred spec-review

The contributed `spec-review` step SHALL be owned and SHALL start the whole-spec review through the
review executor only when no current whole-spec `PASS` or terminal `ERROR` record exists for the
change. A matching `PASS` SHALL complete the step. A matching terminal `ERROR` SHALL allow an
intermediate close with the failure visible, MUST NOT approve, and MUST NOT start a new ordinary round
while the digest is unchanged. A nonterminal transport, start, or discarded-input `ERROR` keeps its
existing retry eligibility and lets the next close start a new review when no prior blocking
settlement is preserved.

#### Scenario: Deferred spec-review does not dispatch

- **WHEN** the intake reaches the `spec-review` step and a current whole-spec PASS record already exists
- **THEN** the engine settles the step from that record and starts no review

#### Scenario: Legacy gate supplies the review

- **WHEN** the review executor writes a current whole-spec PASS record for the change
- **THEN** the step completes from that record without a second review run

#### Scenario: Terminal ERROR does not redispatch

- **WHEN** the change has a current terminal whole-spec `ERROR` record and unchanged inputs
- **THEN** a close starts zero reviewers and reports the terminal failure

#### Scenario: Retryable ERROR keeps retry

- **WHEN** the change has a nonterminal transport `ERROR` record and no prior blocking settlement
- **THEN** the next close may start the existing retry round under the normal policy

### Requirement: Review executor

A step MAY use the `review` executor with a `target`, an `instruction`, a `scope` (`whole` or
`task`), and an optional `phase`. The engine SHALL resolve the target from `reviewers`, run the
reviewer with the configured model and effort, render the unit key and the prepared digest into the
prompt, accept exactly one fenced JSON verdict that echoes the prepared digest, write the record, and
settle the step from a matching record. A task or section review SHALL read a frozen snapshot; a
whole-scope review SHALL read a frozen snapshot of its inputs. A malformed verdict, a digest mismatch,
a target failure, or a timeout SHALL write an `ERROR` record and publish no `PASS`. When such a failure
occurs in an owner-authorized exceptional unchanged round with a prior blocking settlement, the prior
settlement remains authoritative and the failure diagnostic stays on the run instead of replacing
it; a newly published verdict replaces the prior settlement under existing record rules. A
reviewed-input change SHALL discard a verdict only on the live fallback.

#### Scenario: Task review reads a frozen snapshot

- **WHEN** a task-scope review starts
- **THEN** it reads a frozen worktree snapshot taken at the start, so a later write neither enters nor invalidates its evidence

#### Scenario: Whole-scope review reads a frozen snapshot

- **WHEN** a whole-scope review starts
- **THEN** it reads a frozen snapshot of its worktree and change-artifact inputs, and a later write makes its record stale instead of discarding the verdict

#### Scenario: Task review settles from its record

- **WHEN** a task-scope review returns PASS for the prepared snapshot digest
- **THEN** the local record and the committed approval are written and the step is marked done with the record path

#### Scenario: Malformed verdict writes an error

- **WHEN** the reviewer returns prose, two fenced blocks, an invalid severity, or a digest that does not match outside a preserved exceptional settlement
- **THEN** an `ERROR` record is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Exceptional attempt failure preserves prior settlement

- **WHEN** an owner-authorized exceptional unchanged round fails or times out without a new verdict and the unit has a prior blocking `FINDINGS` or terminal `ERROR`
- **THEN** the prior settlement record remains authoritative, the attempt diagnostic stays on the run, and no `ERROR` record replaces the prior settlement

#### Scenario: Exceptional PASS replaces prior findings

- **WHEN** an owner-authorized exceptional unchanged round publishes a valid new `PASS`
- **THEN** the new `PASS` is authoritative and replaces the prior `FINDINGS` under existing record and approval rules

#### Scenario: Changed whole-scope inputs discard the verdict

- **WHEN** the snapshot is unavailable and a git-visible reviewed input changes while a whole-scope live-fallback review runs
- **THEN** the verdict is discarded, no `PASS` is published, and the error names the changed paths

#### Scenario: Disabled queue fails loud

- **WHEN** the row sets `reviewQueue.enabled` to false and no prior blocking settlement is preserved by an owner-authorized exceptional round
- **THEN** the review step publishes one `config` `ERROR` explaining that reviews run only through the queue, starts no reviewer, and discards any prepared snapshot; when a preserved blocking settlement exists, the prior record stays authoritative and the config diagnostic stays on the run

### Requirement: Asynchronous review runs

A queued or asynchronous review start SHALL return only its immediate submission or admission receipt
before background admission completes. The receipt MUST NOT promise a stored verdict or record path.
Background admission SHALL validate the definition, reviewer, and change (and an explicit unit when
supplied), apply the unchanged-input guard, and admit an eligible run through the review queue. When
a current blocking settlement matches, admission or advance MUST settle from the stored record with
zero reviewer activations. `workflows status` SHALL expose the stored verdict, diagnostic, and record
path. The bounded batch report SHALL identify suppressed units and their stored dispositions where
applicable. An eligible admitted run MUST start when the queue admits it, MUST continue in the
background, MUST write the digest-bound `PASS`/`FINDINGS`/`ERROR` record when it finishes, and MUST
stay visible in the status surface. A failed owner-authorized exceptional attempt that preserves a
prior blocking settlement keeps its failure diagnostic on the run and does not replace that
settlement. A newly published verdict still writes its normal record.
Multiple runs MUST proceed concurrently without an engine concurrency cap.

#### Scenario: Review starts and returns

- **WHEN** a queued or asynchronous review is requested
- **THEN** the call returns its immediate submission or admission receipt and the turn can continue before background admission completes
- **AND** a matching stored settlement is reused during admission or advance with zero reviewer activations, and `workflows status` exposes its verdict, diagnostic, and record path

#### Scenario: Concurrent reviews

- **WHEN** several reviews start for different units or changes
- **THEN** the runs proceed concurrently and each writes its own record

#### Scenario: Failed run

- **WHEN** a background review run fails after its retries and is not a preserved exceptional attempt
- **THEN** an `ERROR` record with the failure class is written and the status reports it

#### Scenario: Failed exceptional run keeps prior settlement

- **WHEN** an owner-authorized exceptional unchanged round fails after its retries while a prior blocking settlement exists
- **THEN** the run reports the failure diagnostic, the prior authoritative record is unchanged, and no replacement `ERROR` record is published

### Requirement: Load-time adoption of a stranded review

On the first eligible event after a host load, the host SHALL adopt each stranded review run that is
resumable, verdict-less, interrupted with the host-ended reason, and either an explicit round or an
automatic round while `reviewAutostart` is enabled. An eligible event is one from the run's owning
session that establishes a live turn and its cancellation state — a pre-step, a tool result while a
live turn is known, or the turn close — and an event that cannot establish the live turn leaves the
attempt available for the next one. Candidates are considered newest first, one unit gets one winner,
a rejected newer candidate does not consume the unit, and a stranded run whose change is archived is
settled cancelled once instead of adopted. It SHALL re-dispatch the run through the resume seam under
the run lock, keep its run id, recheck the selection and live coverage, and MUST NOT create a second
run for the unit. Adoption is subordinate to the unchanged-input eligibility guard: a matching current
`FINDINGS` or terminal `ERROR` settlement for the unit suppresses adoption and resume and activates
no reviewer while inputs are unchanged.

#### Scenario: A reloaded host adopts the stranded round

- **WHEN** the host loads with an interrupted, verdict-less review run whose review step is pending and no matching current blocking settlement exists for the unit
- **THEN** its first eligible event from the owning session re-dispatches that run once, and the gate sees a live review without a user start

#### Scenario: Matching settlement suppresses adoption

- **WHEN** a stranded verdict-less run of a unit exists and another run published a current matching `FINDINGS` or terminal `ERROR` settlement for that unit
- **THEN** adoption and resume activate zero reviewers, the stranded run is not re-dispatched, and the blocking settlement remains authoritative

#### Scenario: A tool result before any live turn leaves the attempt

- **WHEN** the first event after the load is a tool result and no pre-step has established the live owning turn
- **THEN** the adoption waits for the next eligible event instead of resuming on an unverified turn

#### Scenario: An archived change is settled, not adopted

- **WHEN** a stranded run's change is archived
- **THEN** the run is settled cancelled once with no reviewer activation

#### Scenario: Excluded interruptions start nothing

- **WHEN** the run was interrupted because its session ended, or it is an automatic round while `reviewAutostart` is disabled
- **THEN** the adoption starts zero reviewers

#### Scenario: Adoption refuses a fresh run

- **WHEN** the stranded run no longer matches the current selection or live coverage
- **THEN** the adoption attempt ends without creating a run, and the next start path decides

### Requirement: Interrupted review run resume

A review start SHALL resume an interrupted run of the same session, definition, and stable review
key when its pending step is the review step, that step carries no verdict evidence, and the unit's
authoritative record does not name it as publisher, dispatching the review on that run and returning
its id, only when the unit has no matching current blocking settlement (`FINDINGS` or terminal
`ERROR`). A matching blocking settlement from another publisher suppresses resume; changed inputs or
direct owner authorization for one unchanged round is required before dispatch. The resumed run SHALL
keep its id, pending step, unit key, and selection.

#### Scenario: Same-key interrupted run resumes

- **WHEN** a review start targets a unit whose matching interrupted run belongs to the same session and definition, uses the same stable review key, has the review step as its pending step, that step carries no verdict evidence, no authoritative record names that run, and no matching current blocking settlement exists
- **THEN** that run is resumed, its review is dispatched, and the start returns its existing run id with no second run

#### Scenario: Different publisher settlement blocks resume

- **WHEN** run A published a current `FINDINGS` or terminal `ERROR` for a unit and an interrupted verdict-less run B of the same unit and key has no verdict evidence
- **THEN** the start does not resume or activate B, zero reviewers start, and A's blocking settlement remains authoritative until inputs change or the owner authorizes an exception

#### Scenario: Interrupted publisher after record replacement is not resumed

- **WHEN** an interrupted run's review step still carries its own verdict record and a successor has since replaced the shared unit record
- **THEN** the run is not resumed as verdict-less and the start creates a fresh run

#### Scenario: Resume writes no verdict

- **WHEN** an interrupted run is resumed
- **THEN** no `PASS`, `FINDINGS`, or `ERROR` record is written by the resume itself

#### Scenario: Same thread when the entry is valid

- **WHEN** the resumed run prepares its snapshot and a valid thread entry exists
- **THEN** the entry is restored into the rebuilt snapshot and the provider resumes the prior conversation

#### Scenario: Fresh thread when the entry is missing

- **WHEN** the resumed run prepares its snapshot and the thread entry is absent or unusable, or the provider rejects the resume
- **THEN** the provider starts a fresh thread, the run id is still the resumed run, and no prior conversation is claimed

### Requirement: Reviewed change-artifact inputs

A whole-scope review whose digest includes the change-artifact digest MUST freeze the reviewed
change's artifacts in its snapshot, regardless of Git ignore rules, excluding the `reviews/` approval
directory. The live-worktree fallback MUST track the change artifacts including `.openspec.yaml`, so
the effective `skip_specs` declaration is a reviewed input: a marker change or an edit-read-restore
during the run MUST discard the verdict as `reviewed-inputs-changed` instead of publishing a `PASS`.
A task-scoped review MUST freeze the change directory in its snapshot and compute the digest from that
copy; the live fallback tracks the union including `.openspec.yaml`. In an owner-authorized
exceptional unchanged round with a prior blocking settlement, a discarded input change never
replaces that prior record with an `ERROR`; the diagnostic stays on the run. If the binding is
restored to match the prior verdict it remains authoritative and suppresses ordinary dispatch; if
reviewed inputs remain changed, the prior verdict is historical and normal eligibility applies at
the new binding.

#### Scenario: Change artifact changes during a whole-spec review

- **WHEN** a change artifact is edited while a whole-spec review runs
- **THEN** the frozen review publishes, no input-change `ERROR` is written, and the record is stale against the edited artifacts

#### Scenario: Task approval does not invalidate the spec review

- **WHEN** a portable `reviews/<taskId>.json` record is written while a whole-spec review runs
- **THEN** the review publishes, because the approval directory is excluded from the reviewed inputs

#### Scenario: Fallback tracks the union

- **WHEN** the snapshot was unavailable and a change artifact is edited while the fallback task review runs
- **THEN** no `PASS` is published, because the fallback tracks the union of the Git-visible worktree and the change artifacts

#### Scenario: Marker changes during a live fallback spec review

- **WHEN** the snapshot was unavailable and `.openspec.yaml` changes its `skip_specs` declaration while a whole-spec fallback review runs outside an owner-authorized exceptional round with a prior blocking settlement
- **THEN** no `PASS` is published, the record is an `ERROR` with failure class `reviewed-inputs-changed`, and the error names `.openspec.yaml`; in an exceptional round with a prior blocking settlement, no replacement `ERROR` is written, the diagnostic stays on the run, and the prior record is authoritative only while the restored binding matches it

#### Scenario: Marker change-and-restore during a live fallback spec review

- **WHEN** the marker is changed and restored before a live fallback review settles
- **THEN** the changed `.openspec.yaml` stat still discards the verdict and no `PASS` is published; in an exceptional round with a prior blocking settlement, no replacement `ERROR` is written, the diagnostic stays on the run, and the prior record suppresses ordinary dispatch when the restored binding again matches that verdict

### Requirement: Review queue configuration and off switch

The review queue SHALL be configured by `reviewQueue` with `enabled` (default true), `maxAttempts`
(default 3), `baseDelayMs`, and `maxDelayMs`. The retired `concurrency`, `maxQueued`, and
`waitTimeoutMs` fields SHALL be accepted but MUST have no effect. Invalid values MUST fail plugin load
with the field. The engine runs reviews only through the queue, so `enabled: false` SHALL fail the
review step with a `config` `ERROR` and start no reviewer, except that an owner-authorized exceptional
round preserving a prior blocking settlement keeps that record authoritative and puts the config
diagnostic on the run.

#### Scenario: Defaults apply

- **WHEN** the row omits `reviewQueue`
- **THEN** the queue is enabled with the documented retry defaults

#### Scenario: Retired limits are ignored

- **WHEN** the row still sets `concurrency`, `maxQueued`, or `waitTimeoutMs`
- **THEN** the plugin loads and those values have no effect on admission or waiting

#### Scenario: Invalid configuration

- **WHEN** `maxAttempts` is zero or negative
- **THEN** plugin load fails with the field name and the accepted range

#### Scenario: Off switch fails loud

- **WHEN** `reviewQueue.enabled` is false and no prior blocking settlement is preserved by an owner-authorized exceptional round
- **THEN** the review step publishes one `config` `ERROR`, starts no reviewer, and discards any prepared snapshot; when a preserved blocking settlement exists, the prior record stays authoritative and the config diagnostic stays on the run

### Requirement: Review record store

Review records SHALL live under `.dsh/workflows/records/<definition>/<change>/` as `<phase>.json` for
whole scope and `tasks/<taskId>.json` for task scope. A task-scope `PASS` SHALL also write
`openspec/changes/<change>/reviews/<taskId>.json` atomically and before the local record; a failed
write SHALL publish an `ERROR` and no `PASS`, except that in an owner-authorized exceptional unchanged
round with a prior blocking settlement the failed publication SHALL roll back every partial approval,
keep the prior local record byte-identical and authoritative while the applicable binding still
matches, leave the failure diagnostic on the run, and publish no new `PASS`. The committed approval
MUST keep its unchanged field set and stay portable: no session id, run id, machine path, or error
text. Before the first portable approval write of an exceptional round, the publication transaction
MUST persist durable rollback data for every file it may create or replace. The new local verdict
commit is the commit point; a restart before that commit SHALL restore prior bytes only for
destinations still owned by that attempt's rollback record, preserve a newer successor approval
instead of overwriting it, defer restoration of an unreadable destination, remove only files created
by the attempt that still belong to it, keep the prior blocking record, and block completion,
readiness, and merge until rollback finishes. Rollback MUST remain unfinished while the Git index
contains a portable approval from that interrupted publication, including under a newly indexed
archived path. Recovery MUST retain the corresponding durable journal entry until the index no longer
contains that approval and the remaining rollback work is complete, even after every affected
working file has been restored or removed. Restoring a working file from the index MUST NOT release
the pending rollback. Recovery MUST NOT modify the Git index automatically. Affected approvals MUST
remain unavailable to the active-change audit, and the staged audit MUST refuse the unfinished
approval even when its indexed bytes match the working file. Completion coverage, integration
readiness, managed merge, and archive MUST remain blocked until rollback finishes. A missing
rollback journal means no pending rollback; an unreadable or malformed journal means the pending
state is unknown and MUST fail closed: withhold affected approvals and block completion,
integration readiness, managed merge, and archive until the journal can be read and recovery
finishes.

#### Scenario: Local and committed records are written

- **WHEN** a task review returns PASS
- **THEN** the committed approval is written first and the local record second, and both carry the same digest and verdict

#### Scenario: Failed approval publication publishes nothing

- **WHEN** the committed approval cannot be written
- **THEN** outside a preserved exceptional settlement the local record becomes `ERROR`, no `PASS` exists, and the run names the failed path; in an owner-authorized exceptional round with a prior blocking settlement the prior record stays byte-identical and authoritative, partial approvals are rolled back, and the diagnostic stays on the run

#### Scenario: Restart before local verdict rolls back portable approvals

- **WHEN** the host restarts after the last portable approval write of an owner-authorized exceptional round and before its new local verdict record is committed
- **THEN** recovery restores prior bytes only for destinations still owned by that attempt, preserves any newer successor approval, removes only files created by that attempt that still belong to it, keeps the prior `FINDINGS` or terminal `ERROR` record byte-identical and authoritative, keeps the failure diagnostic on the run, and completion coverage still refuses

#### Scenario: Successor approval survives exceptional rollback

- **WHEN** an exceptional publication replaced an earlier approval, crashed before its local verdict commit, and a later run has since written a successor approval at the same path
- **THEN** recovery preserves the successor approval byte-identically, does not restore the attempt's old bytes over it, and blocks completion/readiness/merge until the rollback state is resolved

#### Scenario: Unreadable destination defers rollback

- **WHEN** a portable approval destination that an unfinished exceptional publication created or replaced is unreadable during recovery
- **THEN** recovery defers restoration instead of dropping or overwriting evidence and keeps completion, integration readiness, and managed merge blocked

#### Scenario: Pending exceptional publication blocks completion

- **WHEN** a portable approval from an unfinished exceptional publication exists on disk or remains in the Git index while its rollback is pending
- **THEN** completion coverage, integration readiness, managed merge, and archive treat that approval as unavailable until recovery finishes the rollback

#### Scenario: A staged unfinished approval keeps rollback pending after working-file recovery

- **WHEN** an exceptional publication writes a portable approval, the approval is staged, the host stops before the local verdict commit, and recovery removes the created working file or restores its prior bytes
- **THEN** recovery retains the corresponding journal entry while the Git index still contains that publication's approval and leaves the index unchanged
- **AND** the active-change audit withholds the affected approval, the staged audit refuses it, and completion coverage, integration readiness, managed merge, and archive remain blocked

#### Scenario: Restoring the working file from the index cannot release rollback

- **WHEN** recovery has removed or restored the working file but the Git index still contains the interrupted publication's approval, and the working file is restored from that index
- **THEN** the journal entry remains pending, the active-change audit withholds the approval, and the staged audit refuses the commit even though the indexed and working-file bytes match
- **AND** recovery leaves the Git index unchanged and keeps completion coverage, integration readiness, managed merge, and archive blocked
- **AND** only after the index no longer contains that publication's approval and recovery finishes the remaining rollback work may the corresponding journal entry be cleared and the gates re-evaluated under their existing evidence rules

#### Scenario: Unreadable rollback journal fails closed

- **WHEN** a restart cannot read or parse the durable rollback journal after an exceptional publication may have written portable approvals
- **THEN** the engine does not treat the journal as empty: affected approvals are withheld and completion coverage, integration readiness, managed merge, and archive stay blocked until the journal is readable and recovery completes

#### Scenario: Rollback journal read recovers

- **WHEN** a transient read failure of the rollback journal clears and the journal is read successfully
- **THEN** recovery proceeds from the durable rollback data, restores owned destinations, and releases the gates only after rollback finishes

#### Scenario: Committed approval is portable

- **WHEN** a fresh clone runs the approval audit for a change with committed approvals and no `.dsh` state
- **THEN** every approval is readable and the audit result is unchanged

### Requirement: Explicit task review selection

A task-scoped review call SHALL accept an explicit task id; when present, the engine MUST review that
checked task after validating that it is checked and matches the review definition, instead of
selecting the next checked task. Parallel runs for different tasks MUST NOT collapse onto one task.
When the task id is absent, next-checked-task selection applies. A gate-suggested review MUST name the
explicit task id of the session's checked task. An explicit task id for the sole checked task of a
resolvable section resolves to that section unit; in a multi-task section with no current section
settlement it remains a task-scoped unit covering only the named task. Any selector naming a task in
a section with a current section settlement MUST consult that section unit's settlement before
dispatch and MUST NOT bypass a current section `FINDINGS` or terminal `ERROR`. If a single-task
section has no section record yet, resolution MUST consult an existing current task-scoped record at
its original `taskId` and binding, so an upgrade cannot bypass a current task `FINDINGS` or terminal
`ERROR`.

#### Scenario: Explicit task

- **WHEN** a review names a checked task in a multi-task section with no current section settlement
- **THEN** that task is reviewed as its own task-scoped unit covering only that task even when another task is next, while existing partial-overlap rules apply to a section start

#### Scenario: Parallel task reviews

- **WHEN** two task-review runs name different checked tasks in a multi-task section at the same time with no current section settlement
- **THEN** both tasks are reviewed independently while neither run covers the other task

#### Scenario: Unknown or unchecked task

- **WHEN** the named task is missing or unchecked
- **THEN** the call is rejected before a reviewer starts and names the allowed checked tasks

#### Scenario: Sole checked task uses its section unit

- **WHEN** a resolvable section has one checked task and an explicit start names that task
- **THEN** the start resolves to the section lane unit and consults the section's authoritative record before dispatch

#### Scenario: Section verdict blocks a task selector

- **WHEN** a section has two checked tasks with current section `FINDINGS` and an explicit start names one of them
- **THEN** background admission resolves the selector to the section, settles from its stored `FINDINGS`, and activates zero reviewers unless inputs change or the owner authorizes an exception
- **AND** `workflows status` exposes the stored section verdict, diagnostic, and record path

#### Scenario: Legacy task verdict survives section resolution

- **WHEN** a single-task section has no section record yet and an existing current task-scoped `FINDINGS` or terminal `ERROR` matches the task's original binding
- **THEN** an explicit task start, no-selector start, or automatic section start consults that current task record and activates zero reviewers

### Requirement: The class line never changes an obligation

The class line SHALL NOT approve, settle, or weaken any review obligation. Only a current `PASS`
ends the unit, the round count stays uncapped, and `maxBlocks` still bounds steering. A current
`FINDINGS` unit remains unapproved in `needs_repair` and permits a repair handoff close without
message or `VIOLATION`; a terminal `ERROR` or uncovered unit keeps its applicable refusal.

#### Scenario: A PASS adds no line

- **WHEN** the unit's settled record is a `PASS`
- **THEN** no class line is rendered and the unit is approved as today

#### Scenario: The line never approves

- **WHEN** a concentrated class is named in the refusal and the model does not reach a `PASS`
- **THEN** no record is approved; a current `FINDINGS` unit enters `needs_repair` and may close as a repair handoff, while a terminal `ERROR` or uncovered unit keeps its applicable close rule

#### Scenario: Repeated finding class still permits repair handoff

- **WHEN** a single task has a current `FINDINGS` settlement with two `path-boundary` findings, no other obligation is open, and inputs are unchanged
- **THEN** the next close permits the repair handoff without a refusal message or `VIOLATION`, and the unit remains unapproved

## ADDED Requirements

### Requirement: Review disposition and unchanged-input guard

Each review unit SHALL derive one disposition from its authoritative settlement, current input binding, and live coverage: `approved`, `live`, `needs_repair`, `review_error`, or `due`. Only `due` units are eligible for ordinary dispatch. Current `FINDINGS` and terminal published `ERROR` records, classified by `isTerminalReviewRecord`, MUST suppress ordinary fresh rounds; nonterminal `ERROR` keeps existing retry eligibility unless an exceptional round preserves a prior blocking settlement.

#### Scenario: Unchanged FINDINGS suppresses an explicit start

- **WHEN** `workflows start` names a unit whose current digest and coverage match a stored `FINDINGS` record
- **THEN** a queued or asynchronous start returns only its immediate submission or admission receipt, and background admission or advance settles from the stored `FINDINGS` record with zero reviewer activations
- **AND** `workflows status` exposes the stored verdict, diagnostic, and record path

#### Scenario: Batch start skips every unchanged non-passing unit

- **WHEN** a batch `start` selects a workspace where four sections carry current `FINDINGS` records and one carries a current terminal published `ERROR`
- **THEN** every suppressed unit reports its stored disposition with zero provider activations and no portable approval

#### Scenario: Batch report retains every suppressed unit

- **WHEN** a batch `start` encounters four unchanged `FINDINGS` units and one unchanged terminal `ERROR` unit
- **THEN** the bounded report names all five unit identifiers and their stored dispositions or failure classes, with the applicable settlement diagnostics, and does not collapse them into `no due review units`

#### Scenario: Changed inputs restore eligibility

- **WHEN** a relevant reviewed digest, covered checked-task set, task text, or required integration conflict revision changes for a unit settled on a non-`PASS` verdict
- **THEN** that unit becomes due and follows the existing admission rules; unchanged units remain suppressed

#### Scenario: Cancellation does not erase settlement

- **WHEN** a run that published a current `FINDINGS` or terminal `ERROR` record is later cancelled, interrupted, or recovered
- **THEN** the authoritative settlement remains in force and an ordinary start still activates no reviewer while inputs are unchanged

#### Scenario: Concurrent publication blocks a duplicate

- **WHEN** a settlement matching a queued or starting review is published during admission
- **THEN** the final pre-activation check settles the queued attempt without provider activation and no duplicate reviewer starts

#### Scenario: Terminal published ERROR resists ordinary starts

- **WHEN** an ordinary explicit start finds a current terminal published `ERROR` (`invalid-output`) at unchanged inputs
- **THEN** a queued or asynchronous start returns only its immediate submission or admission receipt, and background admission or advance settles from the stored record with zero reviewer activations
- **AND** `workflows status` exposes the stored verdict, failure class, diagnostic, and record path, and only changed applicable inputs or direct owner authorization makes a new round eligible

#### Scenario: Confirmed CYBER_POLICY refusal takes precedence over the general owner exception

- **WHEN** the authoritative record is a confirmed `CYBER_POLICY` permission refusal at unchanged reviewed inputs and no operator-confirmed recovery applies
- **THEN** the unit is `review_error`, ordinary starts and `requestOwnerOverride` activate zero reviewers, and the stored refusal remains visible through `workflows status` with its diagnostic and record path
- **AND** a verified material change to the reviewed inputs or the existing operator-confirmed recovery may permit a new round, while a permission failure without a confirmed policy refusal is not terminal on that failure class alone

#### Scenario: Nonterminal transport ERROR keeps retry eligibility

- **WHEN** an attempt exhausts transport retries and publishes a timeout `ERROR`, or a start or discarded-input `ERROR` record exists at the same digest, including after restart, and no prior blocking `FINDINGS` or terminal `ERROR` exists for that unit
- **THEN** the unchanged-input guard does not suppress the existing retry policy, and an automatic or ordinary round may start at the same digest without owner confirmation

#### Scenario: Unfinished transport attempt keeps retrying

- **WHEN** an attempt fails before publishing any verdict and remains within its existing bounded retry policy
- **THEN** that attempt keeps its existing retry, attempt-count, and failure-class behavior and is not treated as a settled `ERROR`

### Requirement: Owner-authorized unchanged re-review

The `workflows` `start` action SHALL accept optional `requestOwnerOverride` for one explicit review unit. The flag requests, but does not grant, direct owner confirmation. A host-mediated, one-use authorization bound to the workspace, unit, coverage, digest, and settlement fingerprint SHALL permit one exceptional unchanged round for a current `FINDINGS` or terminal `invalid-output` settlement. Denial, timeout, unavailability, stale binding, stop, replacement, or replay MUST start nothing.

#### Scenario: Owner confirmation starts one exceptional round

- **WHEN** the owner directly answers yes to the host confirmation for one selected unchanged `FINDINGS` or terminal `invalid-output` unit
- **THEN** exactly one additional review round starts for that unit, and it still grants no approval

#### Scenario: Denial or unavailable confirmation starts nothing

- **WHEN** the owner denies, the prompt times out, or no direct question service is available
- **THEN** zero reviewers activate and the message states that direct owner confirmation is required

#### Scenario: Stale or replayed confirmation starts nothing

- **WHEN** the reviewed inputs, coverage, settlement publication, or live coverage changes after confirmation, or a prior confirmation is replayed
- **THEN** the exception is invalid, zero reviewers activate, and the owner may request a new confirmation

#### Scenario: Invalid override selection is refused

- **WHEN** `requestOwnerOverride` is used with a batch start, a non-review definition, another action, or an ambiguous task selector
- **THEN** the request is refused with zero reviewer activations

#### Scenario: Matching PASS still wins

- **WHEN** an override is requested for a unit that already has a matching accepted `PASS` or live review
- **THEN** the existing approval or live coverage is reused and zero additional reviewers start

### Requirement: Exceptional publication commit guard

Before the first portable approval write of an owner-authorized exceptional unchanged round, the host SHALL verify that the repository's staged-approval commit guard is active: the pre-commit hook is selected and runs the staged audit. If the guard is unavailable or unverifiable, the host MUST refuse the exceptional publication before any portable write, preserve the prior blocking verdict, and report the hook installation remedy.

#### Scenario: Active hook allows exceptional publication

- **WHEN** the pre-commit hook is selected and runs the staged audit, and the owner authorizes an exceptional unchanged round
- **THEN** the publication transaction may write portable approvals under the durable rollback guard

#### Scenario: Missing hook refuses before any portable write

- **WHEN** a fresh clone has not selected the pre-commit hook and the owner authorizes an exceptional unchanged round with a prior blocking settlement
- **THEN** the host writes no portable approval, keeps the prior blocking record byte-identical, leaves a diagnostic with the hook installation remedy on the run, and activates no ordinary round

#### Scenario: Unverifiable commit guard fails closed

- **WHEN** the host cannot verify that the selected pre-commit hook runs the staged approval audit
- **THEN** exceptional publication is refused before the first portable write and the prior blocking verdict remains authoritative

### Requirement: Preservation during an owner-authorized round

Until a new verdict is published, an owner-authorized unchanged round SHALL NOT replace or clear a prior blocking FINDINGS or terminal ERROR while the current applicable binding still matches that verdict. If the attempt ends without a new verdict, including exhausted retries, discarded input, cancellation, or restart, the prior record and diagnostics stay on the run when the binding is unchanged; if reviewed inputs remain changed, the prior verdict is historical and normal eligibility applies.

#### Scenario: Exhausted exceptional attempt preserves prior findings

- **WHEN** the owner confirms one unchanged round for a unit settled on `FINDINGS` at binding A and the attempt ends at unchanged binding A with exhausted timeout retries
- **THEN** the prior `FINDINGS` record remains authoritative and the unit stays in `needs_repair`, the timeout diagnostic stays on the run, an ordinary start or close activates no reviewer, and another unchanged round requires fresh owner confirmation

#### Scenario: Restart during an exceptional attempt preserves prior settlement

- **WHEN** the host restarts during an owner-authorized exceptional attempt before any new verdict is published while the current applicable binding still matches the prior verdict
- **THEN** the prior blocking `FINDINGS` or terminal `ERROR` remains in force, no ordinary round starts, and bounded retries remain confined to the consumed authorization

#### Scenario: Failed authorized attempt does not clear terminal ERROR

- **WHEN** the owner confirms one unchanged round for a unit settled on a terminal `ERROR` at unchanged binding and the attempt fails without a new verdict
- **THEN** the terminal `ERROR` remains the authoritative blocking settlement, the failed attempt is diagnostic only, and zero ordinary reviewers start

#### Scenario: Changed inputs remain eligible after a discarded exceptional attempt

- **WHEN** an owner-authorized exceptional attempt encounters a reviewed-input change to binding B that remains current, so no new verdict is published
- **THEN** the prior verdict at binding A is historical, no replacement `ERROR` record is written, and normal ordinary eligibility applies at binding B without owner confirmation

#### Scenario: Restored inputs preserve prior settlement

- **WHEN** a reviewed-input change during an owner-authorized exceptional attempt is restored so the current applicable binding again matches the prior verdict
- **THEN** the prior blocking record remains authoritative, its diagnostic stays on the run, and an ordinary start activates zero reviewers

#### Scenario: Exceptional PASS replaces prior FINDINGS

- **WHEN** an owner-authorized unchanged round publishes a valid new `PASS` for a unit settled on `FINDINGS` or terminal `ERROR`
- **THEN** the new `PASS` becomes the authoritative record under existing approval rules and replaces the prior blocking settlement

### Requirement: Repair handoff for settled findings

A current `FINDINGS` settlement SHALL place its unit in `needs_repair` without approval and allow the turn to close when no uncovered unit or other independent obligation remains. The repair handoff MUST preserve findings, issue no fresh-review steering, record no `VIOLATION`, and grant no portable approval, integration readiness, archive eligibility, or merge authorization. Mixed live and `needs_repair` units close; uncovered units and terminal published `ERROR` keep their existing handling.

#### Scenario: Only units awaiting repair remain

- **WHEN** every outstanding review unit has a current `FINDINGS` settlement and no other obligation is open
- **THEN** the turn closes without a message, without a `VIOLATION`, without approval, and with the findings still visible

#### Scenario: Live and awaiting-repair units mix

- **WHEN** one outstanding review unit is live and another is `needs_repair`
- **THEN** the close is allowed without steering or `VIOLATION`; the live verdict and the repair obligation remain separately pending

#### Scenario: Uncovered units still refuse the close

- **WHEN** any unit is due and has neither a live review nor a current settlement
- **THEN** the close still refuses and names the uncovered unit and its start action

#### Scenario: Repair handoff grants no approval

- **WHEN** a turn closes with a unit in `needs_repair`
- **THEN** task approval, whole-spec coverage, integration readiness, archive authorization, and managed merge all remain refused

#### Scenario: Missing portable approval is not duplicated

- **WHEN** a missing checked-task approval is explained by a current `needs_repair` unit
- **THEN** the generic completion-coverage check does not recreate a review-start refusal or demand another unchanged round

#### Scenario: Cancelled publishing run retains repair handoff

- **WHEN** the run that published a current `FINDINGS` record is cancelled and no local run remains
- **THEN** the unit is still `needs_repair`, the close may end without approval, and no reviewer starts

### Requirement: Archive and downgrade safety

Manual archive authorization SHALL NOT bypass an unfinished exceptional-publication rollback: before moving an active change directory to archive, pending rollback SHALL complete under the current version and MUST refuse the move without modifying the index while the index still contains an approval from that publication. The owner's ability to archive without task approvals otherwise remains unchanged. A downgrade requires completed recovery and verification that no pending rollback remains.

#### Scenario: Manual archive completes pending rollback first

- **WHEN** the owner archives an active change while a portable approval from an unfinished exceptional publication is pending rollback and the Git index no longer contains that publication's approval
- **THEN** the archive path completes rollback for that change before moving its directory, so the archived change contains no approval from the unfinished attempt

#### Scenario: Manual archive refuses while an unfinished approval remains staged

- **WHEN** the owner requests archive after recovery has removed or restored the working file but the Git index still contains the interrupted publication's approval, including after the working file was restored from the index
- **THEN** the archive path refuses the move, retains the journal entry, and leaves the Git index unchanged
- **AND** archive may proceed under the existing authorization rules only after the index no longer contains that approval and recovery completes rollback

#### Scenario: Owner archive still overrides task approvals

- **WHEN** the owner archives a change with missing or stale task approvals and no pending exceptional-publication rollback
- **THEN** the existing owner archive authorization remains available as before

#### Scenario: Downgrade requires recovery complete

- **WHEN** an operator prepares to downgrade to a bundle version without pending-rollback awareness
- **THEN** recovery under the current version completes first and verifies that no pending rollback remains before the older version reads portable approvals

### Requirement: Repair-first review guidance

Initial and repeated `FINDINGS` presentations SHALL name the unit, verdict, digest, record, and finding counts, direct repair of reproduced P0s and blocking conformance gaps at either severity, and direct local deferral of only non-blocking P1 observations. They SHALL require changed reviewed inputs for an ordinary re-review, MUST NOT offer an unchanged fresh round as an alternative to repair, and may present the owner exception only as a separate host-mediated action.

#### Scenario: Repeated presentations keep repair guidance

- **WHEN** a current `FINDINGS` verdict is shown at initial publication, stored settlement, queue settlement, recovery, status, turn close, or integration readiness
- **THEN** each presentation preserves the verdict details and directs repair of reproduced P0s and blocking conformance gaps at either severity and deferral of only non-blocking P1 observations without offering an ordinary fresh-start command

#### Scenario: Historical P1-only FINDINGS remains unapproved

- **WHEN** a stored `FINDINGS` record contains only non-blocking P1 observations
- **THEN** the unit stays in `needs_repair` and unapproved, the record is not converted into `PASS`, no repair of those non-blocking observations is demanded, and no ordinary fresh-start remedy is offered

#### Scenario: Owner exception is separate from routine guidance

- **WHEN** routine repair guidance is shown for an unchanged `FINDINGS` unit
- **THEN** it requires changed reviewed inputs before ordinary re-review and does not present an owner override as an equivalent substitute for repairing the findings

#### Scenario: OpenSpec panel drafts follow review disposition

- **WHEN** the OpenSpec panel renders a current `FINDINGS` or terminal `ERROR` unit
- **THEN** it distinguishes repair of reproduced P0s and blocking conformance gaps, including P1 conformance gaps, from deferral of non-blocking P1 observations and does not offer an ordinary retry command for a terminal unchanged `ERROR`
- **AND** transport-error retries remain available and a confirmed `CYBER_POLICY` refusal retains its existing operator-confirmed recovery guidance

### Requirement: All-suppressed batch next action

An all-suppressed batch `workflows start all:true` report SHALL state that zero reviews started and give the applicable next action for each disposition: repair current `FINDINGS`, or operator/owner-authorized recovery for terminal `ERROR`. It MUST NOT recommend retrying close, repeating the batch start or an ordinary unchanged review.

#### Scenario: All-suppressed batch directs repair or operator recovery

- **WHEN** a batch `workflows start all:true` selects four unchanged current `FINDINGS` units and one unchanged terminal published `ERROR` unit, and zero reviews start
- **THEN** the bounded result states zero started units, retains all five unit identities and their stored dispositions, and does not say `no due review units`
- **AND** it directs repair for the four `needs_repair` units and the applicable operator-confirmed or host-mediated owner recovery for the terminal `review_error` unit
- **AND** it does not recommend retrying close, repeating the batch start or an ordinary unchanged review, and grants no `PASS`, `VIOLATION` release or protected-operation authority
