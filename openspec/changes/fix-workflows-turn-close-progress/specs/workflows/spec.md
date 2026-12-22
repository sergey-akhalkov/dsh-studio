# Spec Delta

## MODIFIED Requirements

### Requirement: Review condition

A trigger MAY declare a `condition`, a bounded JSONLogic predicate over the event, the change's
checked and unchecked tasks and lanes, the current whole-spec and task records with their digests,
the current spec and worktree digests, and the session's involvement. The engine SHALL evaluate it
only for events matching its kind and filters and MUST refuse non-JSONLogic predicates and unknown
context fields. A false condition SHALL produce no run and no steer.

#### Scenario: Condition gates the run

- **WHEN** the trigger fires and its condition is false
- **THEN** no run starts and no steer is emitted

#### Scenario: Condition sees the records and digests

- **WHEN** a condition references `records.spec.pass` and `digests.spec`
- **THEN** it evaluates against the current whole-spec record and the current change artifact digest

#### Scenario: Involvement sources are bounded

- **WHEN** a condition reads `session.involved`
- **THEN** it is true for the session's own write/edit, change creation, persisted involvement, or a supported shell write (Set-Content, Add-Content, Out-File, New-Item, Copy-Item, Move-Item, Rename-Item, Remove-Item, cp, mv, rm, touch, tee, redirection, or pipeline, using the destination for copy/move and the source path for rename)
- **AND** a shell form outside that set does not establish involvement in Release A

#### Scenario: Invalid condition fails load

- **WHEN** a definition's `condition` is not JSONLogic or names an unknown context field
- **THEN** the definition is refused at load with the definition and field

#### Scenario: Prose does not gate condition evaluation

- **WHEN** a change's `tasks.md` contains a URL, a custom-scheme address, an inline-code slash, or an absolute path in task or lane-title prose
- **THEN** the context builds with that text unchanged, the condition evaluates normally, and no definition is suppressed

#### Scenario: Path inputs keep the guard

- **WHEN** `event.path`, `event.command`, or a lane's owned paths carry an absolute drive or POSIX path, a UNC path, or a traversal
- **THEN** the context build fails instead of passing that value into a predicate

#### Scenario: URLs are not filesystem paths

- **WHEN** a guarded value contains a non-`file:` URL, including query parameters such as `https://example.invalid/?a=1&next=/archive`, in a literal path field or as a quoted shell argument
- **THEN** it is not rejected as a filesystem path, while a `file:` URL, an ordinary absolute path, and an unquoted URL followed by a shell redirection into an absolute path (`https://example.invalid>/etc/private/token.txt`) still are

#### Scenario: A context build failure records an error

- **WHEN** the condition context cannot be built for an event
- **THEN** every applicable condition-bearing definition records `error` with a bounded detail instead of `false`, the health record names the cause, and unconditional definitions still evaluate for that event

#### Scenario: Only applicable conditions repeat across involved changes

- **WHEN** an event is evaluated for multiple involved changes
- **THEN** the first pass evaluates every definition and subsequent passes evaluate only conditional definitions matching the event kind and filters
- **AND** each non-matching definition records its applicable `event-mismatch` or `filter-mismatch` reason once per definition event

#### Scenario: No condition applies

- **WHEN** an ordinary `fs.change` event matches no conditional definition
- **THEN** no condition context, worktree digest or integration readiness check is performed for those conditions
- **AND** the event still receives its unconditional evaluations and required involvement updates

#### Scenario: Applicable conditions share current facts

- **WHEN** multiple applicable definitions require the same review facts, digest or settlement for one change, scope and revision during preparation
- **THEN** the shared computation runs once and each applicable definition receives its result
- **AND** changed inputs invalidate the affected facts before another decision uses them

### Requirement: Prepared gate authority and fail-closed protected operations

Gate decisions SHALL be prepared in memory with explicit evaluatedThrough, definitions, store, change, session and turn boundaries, operation fingerprint and owner generation. Ordinary tools proceed from the last verified projection. Protected operations SHALL execute only with an exact current ALLOW decision or return structured PENDING/DENY immediately with a reason. Missing, stale, failed or unavailable authority NEVER becomes ALLOW.

#### Scenario: Protected command with stale authority

- **WHEN** a user issues an archive, merge, or goal-completion command while definitions are loading, the store revision changed, or a required owner observation is still pending or poisoned
- **THEN** the command returns immediate structured PENDING or DENY with a reason and no protected mutation occurs

#### Scenario: Catalog load failure

- **WHEN** definition loading fails during a cold start
- **THEN** the missing catalog is not treated as an empty catalog, protected commands fail closed immediately, and a later successful load restores prepared authority without a host restart

#### Scenario: Close uses prepared decision

- **WHEN** all events required by an open turn have been evaluated by the runtime and the prepared close decision is current
- **THEN** `agent/turn-stopping` returns that decision without re-reading history, Git, or due state

#### Scenario: Close preparation is behind

- **WHEN** the close projection is behind the latest significant observation and its preparation deadline has not expired
- **THEN** the handler returns an immediate safe pending refusal within the existing delivery bound and the runtime catches up in the background

#### Scenario: Preparation timeout cannot authorize a protected command

- **WHEN** a turn finishes after unresolved close preparation and an archive, managed merge, goal completion or other protected operation lacks current authority
- **THEN** the operation receives immediate PENDING or DENY with a reason and no protected mutation occurs
- **AND** a subsequent operation requires its own current authorization after recovery

## ADDED Requirements

### Requirement: Immediate turn-close decision

Workflows SHALL return a current close decision or an immediate bounded pending diagnostic for a live root turn within p95 5 ms and maximum 15 ms. The handler MUST NOT wait for background readiness or probe filesystem locks. Earlier preparation MAY collect reusable facts, but close-triggered runs and obligation application SHALL require an actual close observation.

#### Scenario: Cold close under contention

- **WHEN** a root turn stops with 2,149 signed runs, a large journal, held admission and run locks and unresolved background preparation
- **THEN** the sequential Workflows listeners return within the handler budget without waiting for a timer, filesystem operation, run history, Git or admission
- **AND** the pending diagnostic does not authorize a protected operation

#### Scenario: Preparation is ready before close

- **WHEN** significant earlier activity has prepared current facts and the turn has not yet attempted to close
- **THEN** no close-triggered run or obligation is applied solely because those facts became available
- **AND** the actual close uses the current facts without repeating their expensive preparation

#### Scenario: Current waiting close

- **WHEN** every due review unit has live coverage and no independent obligation holds the turn
- **THEN** the prepared waiting close returns without a message, approval or `VIOLATION`

### Requirement: Single current preparation for a logical close

Workflows SHALL maintain at most one current close preparation per workspace, session, turn and session generation. Repeated attempts with unchanged inputs SHALL reuse its work or result. Preparation SHALL include required prior observations in causal order and MUST NOT wait for unrelated recording work. Obsolete preparations MUST NOT publish results or release a successor's ownership.

#### Scenario: Repeated close during a slow evaluation

- **WHEN** a root turn repeatedly attempts to close while its unchanged preparation is evaluating 15 involved changes
- **THEN** only one heavy close evaluation runs and every retry observes the same preparation and deadline
- **AND** a ready decision remains available for the next eligible close attempt

#### Scenario: Significant prior observations remain ordered

- **WHEN** a tool result, workspace change or session observation precedes close and affects its obligations
- **THEN** the decision includes that observation before applying the dependent obligation
- **AND** a missing required observation leaves the affected authority unresolved

#### Scenario: Later recording does not extend the required boundary

- **WHEN** subsequent observational events enter the session queue while the required close boundary is being processed
- **THEN** preparation can proceed once the captured significant observations have been applied
- **AND** ordinary tool results retain their call IDs in the writable journal while slow review preparation continues

#### Scenario: Superseded preparation finishes late

- **WHEN** genuine activity changes the revision and an older preparation finishes or its watchdog fires after a replacement begins
- **THEN** the old attempt cannot publish a decision, deliver a message, commit a stale side effect or clear the replacement
- **AND** the current preparation can complete normally

#### Scenario: Stop or disposal interrupts preparation

- **WHEN** the user stops the turn, the plugin is disposed or the session generation changes during preparation
- **THEN** Workflows immediately revokes the affected preparation and unclaimed gate messages and signals cancellation to waiting and executing work
- **AND** no late completion starts a reviewer, persists a gate outcome or resumes the stopped turn

### Requirement: Limited turn-close preparation timeout

Workflows SHALL limit close preparation to 30 seconds including queue and admission waits. Expiry SHALL retain a terminal warning and lift only the preparation hold. Independent gates and budgets still apply. Reviews stay due across turns. Workflows SHALL capture applicability in memory at expiry and retain one visible failure per unmet `retro` or `verify` obligation at turn end even if no run exists. Pending refusals SHALL count toward a shared turn cap that can only decrease.

#### Scenario: Unresolved preparation reaches its deadline

- **WHEN** a live root turn's close preparation remains unresolved for 30 seconds
- **THEN** the preparation terminates and the turn receives one visible warning steer naming the phase, elapsed duration, processed and total changes, queue wait and termination reason
- **AND** the next unchanged synthetic close can finish without another preparation refusal or a new preparation deadline

#### Scenario: Outstanding obligations survive expiry

- **WHEN** unresolved preparation expires with mandatory review, checkpoint or verification work outstanding
- **THEN** each outstanding obligation remains due while its originating turn is open and the timeout records no review `PASS` or `VIOLATION`
- **AND** a current independent checkpoint or verification decision still applies its own evidence rules and delivery budget
- **AND** mandatory reviews remain open and due across turns until their existing settlement rules are satisfied

#### Scenario: A timed-out code-writing turn ends with unfulfilled obligations

- **WHEN** a substantial code-writing turn reaches the preparation timeout and ends with applicable `retro` and `verify` obligations still lacking evidence
- **THEN** each original obligation retains its identity, originating turn context, evidence and prior violation history with a visible `unfulfilled (close preparation timeout)` failure outcome
- **AND** neither outcome is a `PASS`, `VIOLATION`, cancellation, `completed` or `not-applicable` result
- **AND** a synthetic retry before the turn actually ends cannot produce that historical outcome

#### Scenario: Admission prevents run creation before the first close timeout

- **WHEN** a live root turn has made four tool calls including a code write that makes both `retro` and `verify` applicable, has supplied no checkpoint or verification evidence and workspace admission remains held throughout its first 30-second close preparation
- **THEN** no run record for either obligation exists at expiry and Workflows delivers one timeout warning
- **AND** Workflows captures the originating turn's already-observed pre-step, tool-result and workspace facts in memory and identifies both obligations under the existing applicability rules without waiting for admission, reading the store or invoking a run starter
- **AND** each obligation retains its deterministic identity, originating session, turn, applicability context and evidence independently of the expired preparation
- **AND** both obligations remain due while the turn is open and genuine activity in that turn can still satisfy or invalidate their evidence
- **AND** the absence of a run record cannot discard either obligation or classify it as `not-applicable`

#### Scenario: Turn-end failure persistence waits for admission without holding close

- **WHEN** the timed-out turn ends with applicable `retro` and `verify` obligations still unfulfilled and admission or the store remains unavailable
- **THEN** Workflows queues each terminal outcome idempotently by deterministic obligation identity and allows the turn to finish without waiting for storage
- **AND** consuming the timeout warning or replacing the preparation cannot discard the queued outcomes
- **AND** when admission is released and the store becomes writable, Workflows SHALL persist exactly one visible authenticated run and step failure per applicable obligation without requiring another event or a new trigger evaluation
- **AND** each existing run is transitioned once or, if no run existed, its historical record is written directly in the existing terminal failure states with reason `unfulfilled (close preparation timeout)`
- **AND** the records preserve the originating session, turn, identity, applicability context, evidence and prior violation history
- **AND** the timeout produces no `PASS`, `VIOLATION`, cancellation, `completed` or `not-applicable` outcome

#### Scenario: Delayed observations cannot reactivate expired obligations

- **WHEN** admission is released, abandoned preparation finishes, a historical write is retried or the next queue event is processed after the timed-out turn ends
- **THEN** Workflows checks the matching queued or persisted terminal outcome by deterministic obligation identity before applying any delayed trigger or run transition
- **AND** Workflows MUST NOT create, resume, reactivate or duplicate the expired preparation's `retro` or `verify` runs or invoke their run starters
- **AND** competing or repeated writes converge on one authenticated historical failure for each applicable obligation without changing a matching persisted outcome
- **AND** genuine work in a later turn remains eligible for fresh obligations under its own identity and the existing rules

#### Scenario: An empty next turn preserves the timed-out turn's outcomes

- **WHEN** the next turn after a timed-out code-writing turn closes without tool calls or writes
- **THEN** Workflows determines applicability of the preserved `retro` and `verify` obligations from their recorded originating turn context and evidence
- **AND** the empty turn's metrics cannot complete them as `not-applicable`, cancel them as stale, reopen them, duplicate them or silently approve them
- **AND** the historical outcomes remain visible without holding the new turn open for evidence belonging to the ended turn
- **AND** outstanding cross-turn review obligations remain due and are evaluated under their existing rules

#### Scenario: Later genuine work creates independent obligations

- **WHEN** a later turn performs genuine work that meets the checkpoint and verification applicability rules after an earlier turn ended with unfulfilled timeout outcomes
- **THEN** the later turn creates its own applicable obligations under the existing evidence and budget rules
- **AND** `work_checkpoint` records only the open turn and neither its record nor the later verification evidence satisfies the earlier obligations
- **AND** the earlier historical outcomes remain unchanged

#### Scenario: Ordinary applicability rules remain effective

- **WHEN** a run genuinely becomes non-applicable under its own turn's context and has no preserved timeout outcome
- **THEN** the existing `not-applicable` completion and pruning rules still apply
- **AND** ordinary stale-run handling remains effective for unrelated prior-turn runs

#### Scenario: Preparation expiry does not replace a current refusal

- **WHEN** preparation has already established a current gate refusal before the deadline
- **THEN** the existing gate and its delivery rules determine the close outcome
- **AND** elapsed preparation time cannot convert the refusal into a timeout approval

#### Scenario: Pending delivery shares the turn bound

- **WHEN** repeated preparation attempts and other shared-budget refusals consume the turn's `maxBlocks` delivery bound
- **THEN** no further shared-budget refusal is submitted in that turn and replacing preparation does not restore capacity
- **AND** the existing independent obligation budgets and outstanding review state remain unchanged

#### Scenario: A cold pending delivery precedes a smaller configured bound

- **WHEN** the applicable refusal reason is unknown, no shared cap has been fixed, the shared default is 3 and one pending preparation refusal is submitted before a current obligation requiring refusal with `maxBlocks` of 1 is discovered
- **THEN** the pending submission counts as one use and the effective turn cap tightens to 1 before another refusal can be delivered
- **AND** no further shared-budget refusal is submitted in that turn, the obligation remains due and independent checkpoint, verification and run-step budgets remain unchanged

#### Scenario: Pending delivery uses the current shared bound

- **WHEN** preparation needs a pending refusal before its applicable reason is known
- **THEN** delivery uses the existing shared turn cap or, if none has been fixed, the current in-memory `task-review` delivery setting with a fallback of 3
- **AND** every submitted pending or other shared-budget refusal counts against the same turn's usage

#### Scenario: A later limit cannot restore capacity

- **WHEN** the effective shared cap is fixed and a current obligation requiring refusal has a different configured `maxBlocks`
- **THEN** the effective cap becomes the smaller limit and all prior submissions remain charged
- **AND** reaching or exceeding the effective cap suppresses further shared-budget refusals even if a larger limit is discovered later
- **AND** a new turn starts a fresh budget

#### Scenario: Stale delivery consumes no capacity

- **WHEN** preparation proposes a refusal and its revision or generation becomes stale before delivery
- **THEN** the message is discarded without spending delivery capacity
- **AND** a current decision can use the remaining capacity
- **AND** a stale proposal, a capacity read or an unrelated definition that has no refusal neither fixes nor tightens the cap

#### Scenario: Recovery needs no reload

- **WHEN** delayed work clears or locks are released after a timeout and meaningful new activity occurs or a new turn begins
- **THEN** Workflows can obtain a fresh current preparation without restarting the Host, reloading the plugin or deleting state
- **AND** outstanding cross-turn obligations and applicable work in an open turn are evaluated again under their existing rules
- **AND** unfulfilled outcomes belonging to an ended turn remain visible without becoming obligations of the new turn

### Requirement: Synthetic close retry identity

Workflows SHALL identify its synthetic pending-close and timeout continuations by message source and stored preparation identity. An unchanged synthetic retry SHALL record `dedupe` without reactivating active `turn.stopping` definitions. It MUST NOT duplicate a `retro` obligation, advance external activity or restart heavy preparation.

#### Scenario: Repeated pending steers

- **WHEN** a Workflows-owned pending steer produces another model step and close attempt for the same preparation
- **THEN** the attempt is observable with the applicable `dedupe` evaluations and no active close definition starts another run
- **AND** the prepared decision and its original deadline remain current

#### Scenario: Cancellation does not duplicate retro

- **WHEN** a `retro` run is cancelled during a logical close and an unchanged synthetic retry follows
- **THEN** the existing checkpoint obligation identity is preserved and no replacement `retro` run starts solely from the retry

#### Scenario: Genuine work follows a pending steer

- **WHEN** a real user message, tool result or workspace mutation changes close inputs, even if its text resembles the pending diagnostic
- **THEN** Workflows invalidates obsolete facts and evaluates the changed obligations
- **AND** new work can make a previously fresh checkpoint stale again

#### Scenario: Explicit review retry remains eligible

- **WHEN** a cancelled or failed review releases its accepted trigger identities and the user explicitly requests an eligible fresh review
- **THEN** the synthetic close guard does not suppress the explicit request

#### Scenario: Failed task review still owns completion coverage

- **WHEN** a failed `task-review` run owns completion coverage for a change with unapproved checked tasks
- **THEN** close preparation continues to evaluate that coverage and neither retry suppression nor timeout approves completion

### Requirement: Short workspace admission for review starts

Explicit and automatic review starts SHALL prepare authenticated history, readiness, selection, digests, conflict identity and coverage outside workspace admission. Admission SHALL serialize only cancellation and freshness checks, live coverage and overlap decisions, reservations and authoritative writes. Snapshot creation and reviewer activation MUST occur after release.

#### Scenario: Slow explicit or automatic preparation

- **WHEN** an explicit start or automatic dispatch is delayed by Git, history verification, integration readiness, digesting or review coverage preparation
- **THEN** an unrelated eligible operation can acquire and release workspace admission before that preparation finishes
- **AND** repeated start or resume decisions reuse current prepared facts

#### Scenario: No eligible live coverage

- **WHEN** a whole-scope review start has no eligible live coverage candidates
- **THEN** coverage lookup returns empty without computing a whole-scope digest solely for that lookup
- **AND** the start still satisfies all mandatory review-input and eligibility checks

#### Scenario: Inputs move before commit

- **WHEN** authenticated history, checked selection, reviewed inputs, ownership or integration conflict identity changes before a prepared start commits
- **THEN** the stale selection cannot create or resume a run
- **AND** Workflows releases admission and prepares current facts within the remaining deadline or returns a retryable failure

#### Scenario: History cannot be proven current

- **WHEN** the prepared history revision cannot be verified under admission
- **THEN** the operation releases admission without performing a full authenticated history listing under the lock
- **AND** no run is committed from incomplete or unproven history

#### Scenario: Competing starts select the same unit

- **WHEN** an automatic start and an explicit start concurrently select the same review unit
- **THEN** the admission decision rechecks live coverage and reservations and commits at most one winning run
- **AND** complete coverage reuses the winning run while partial live overlap refuses the conflicting start and names the covering run

#### Scenario: Snapshot and activation cannot retain admission

- **WHEN** snapshot creation or reviewer activation is deliberately held after a run reservation
- **THEN** another eligible operation can acquire workspace admission
- **AND** cancellation prevents late reviewer activation for the cancelled reservation

#### Scenario: Admission timing reflects individual acquisitions

- **WHEN** an operation waits for admission, releases it for preparation and acquires it again
- **THEN** each acquisition reports its queue wait and actual hold separately
- **AND** preparation performed between acquisitions contributes to neither hold duration
