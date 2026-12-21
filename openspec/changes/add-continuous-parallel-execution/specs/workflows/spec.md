## ADDED Requirements

### Requirement: Managed execution configuration

Workflows SHALL validate `continuousExecution.enabled` as boolean, `continuousExecution.maxWriteLanes` as a positive integer and `continuousExecution.assessmentIntervalSeconds` as an integer from 1 through 900, defaulting to 900 when omitted. Disabling the feature or engine MUST prevent new managed admissions.

#### Scenario: Invalid interval

- **WHEN** the supplied interval is null, a string, zero, negative, fractional or above 900
- **THEN** validation fails naming `continuousExecution.assessmentIntervalSeconds`

#### Scenario: Shorter interval

- **WHEN** the interval is 600
- **THEN** ten quiet active minutes trigger assessment without delaying events or changing checkpoint cadence

#### Scenario: Invalid limit

- **WHEN** the limit is zero or fractional
- **THEN** configuration fails naming the field

#### Scenario: Disabled scheduling

- **WHEN** continuous execution is disabled
- **THEN** no new managed work starts and retained status remains readable

### Requirement: Qualified continuous execution enablement

Enabling continuous execution MUST be refused while committed isolated running-Host qualification is negative. The shipped setup keeps `enabled: false` with the verified repository ceiling of eight writing lanes and a 900-second interval.

#### Scenario: Unconfirmed enablement

- **WHEN** configuration requests `continuousExecution.enabled: true` while Host qualification is negative
- **THEN** validation fails naming `continuousExecution.enabled` and the shipped setup stays disabled

### Requirement: Execution registration action

The workflows tool SHALL accept `execution_begin` with scope, completion and optional parallel, bind the caller to Host-verified workspace, parent and authority and return executionId, scopeRevision, state, resolved scope, completion, parallel and writingLimit. The action MUST reconcile with automatic intake and cannot narrow the outcome.

#### Scenario: Repeated request

- **WHEN** the same owner registers the same active scope and boundary twice
- **THEN** both calls identify the same execution

#### Scenario: Unauthorized expansion

- **WHEN** the request seeks integration beyond implementation authority
- **THEN** the Host returns `SCOPE_NOT_AUTHORIZED` and starts nothing for it

#### Scenario: Expansion on the first call

- **WHEN** the first call adds targets or paths, selects unauthorized active changes, raises completion or relaxes delegation
- **THEN** it returns `SCOPE_NOT_AUTHORIZED` before creating any execution, worktree, reservation or child for the call

#### Scenario: Missing or stale authority

- **WHEN** another session's authorization or a superseded revision is used
- **THEN** the Host returns `SCOPE_NOT_AUTHORIZED` or `SCOPE_REVISION_STALE` respectively without dispatch

#### Scenario: No reliable interpretation

- **WHEN** the only proposed authority is classification or model input
- **THEN** the Host returns `OWNER_DECISION_REQUIRED` and awaits authenticated resolution

#### Scenario: Missing outcomes

- **WHEN** a proposal covers only A of A, B and C
- **THEN** the Host returns `SCOPE_INCOMPLETE` with bounded gaps and retains all three under the original intake

### Requirement: Execution status action

The workflows tool SHALL accept `execution_status` with executionId and return authorized state, revision, coverage, assessment deadlines, capacity, unit counts, assignments, blockers, remedies, idle reasons and decision needs without mutation.

#### Scenario: Read during recovery

- **WHEN** an authorized caller inspects an uncertain assignment
- **THEN** status shows recovery without starting a retry or adoption

### Requirement: Execution stop action

The workflows tool SHALL accept `execution_stop` with executionId for the authorized owner, use the direct stop path and return state, admissionEnabled, cancellationRequested and preservedWorktrees.

#### Scenario: Repeated stop

- **WHEN** the owner stops twice
- **THEN** admission stays disabled without repeated cancellation or cleanup

#### Scenario: Foreign execution

- **WHEN** an unauthorized caller requests cancellation
- **THEN** the Host refuses and leaves the workers unaffected

### Requirement: Execution action failures

All three actions MUST return bounded failures with ok=false and an error containing code, message, executionId, laneId, retryable, requiresOwner and details. Unavailable identities SHALL be null.

#### Scenario: Unknown execution

- **WHEN** an authorized status request names a missing execution
- **THEN** the result has `EXECUTION_NOT_FOUND`, null laneId and no private runtime payload

### Requirement: Managed assessment lifecycle

Workflows SHALL initiate each mandatory semantic assessment independently of prompts, plan-gate applicability, checkpoint thresholds and goal continuation. It MUST track the oldest uncovered event, record actual validated results and recheck the current generation before closing or acting. The Host SHALL persist the quiet deadline from the last distinct initiation separately from the oldest uncovered trigger.

#### Scenario: Delayed provider

- **WHEN** an assessment lacks validated coverage after 60 seconds
- **THEN** the Host marks it overdue without creating another periodic model request

#### Scenario: No implementation change

- **WHEN** ordinary lane parity reports nothing on an idle close
- **THEN** the managed assessment still examines the authorized remainder

#### Scenario: Stale decision

- **WHEN** a release changes ownership while an assessment is pending
- **THEN** new evidence receives another pass and stale conclusions cannot settle the new state

### Requirement: Managed lead continuation

Workflows SHALL persist and drive lead-only obligations through a verified authorized lead context, observing acceptance and subsequent action. It MUST honor goal supervision, stop, budget, no-effect and delivery limits. Idle, offline or restarted parents without a verified route MUST leave visible outstanding work and fail unattended qualification.

#### Scenario: Idle lead

- **WHEN** a worker finishes after intermediate close with caller delivery
- **THEN** the Host obtains a permitted lead turn, verifies the tick, requests review, routes findings, verifies correction through PASS and releases the next wave without owner input

#### Scenario: Busy lead

- **WHEN** the lead is working while a handoff becomes ready
- **THEN** one pending obligation reaches the next permitted opportunity without another root or duplicate turn

#### Scenario: Offline lead

- **WHEN** the parent is offline or the Host restarts during handoff
- **THEN** the Host reconciles and verifies authorized return exactly once or preserves a blocked obligation without assuming delivery

#### Scenario: Continuation withheld

- **WHEN** the supervisor disallows another round or a stop wins
- **THEN** no execution request bypasses that decision

### Requirement: Managed worker observation

The Host SHALL route confirmed attempts through both existing evidence paths with one exact tag in captured start or assignment description metadata. A prompt, reservation, foreign child, catalog entry or message receipt alone MUST NOT assign work.

#### Scenario: Direct Host activation

- **WHEN** the runtime confirms the tagged attempt, actual reserved root and fingerprint
- **THEN** the owning session observes one live assignment without a second model start

#### Scenario: Stale heading

- **WHEN** the heading changes before confirmation
- **THEN** the old attempt cannot settle its replacement

#### Scenario: Continuation proof

- **WHEN** a resident child claims a new attempt in the observed run and correct checkout
- **THEN** the Host credits only that assignment without inventing a start event or worker-start remedy

### Requirement: Managed lane gate reconciliation

Both gates SHALL expand the same authenticated current snapshot before checking ownership, overlaps, modes, roots, live coverage and assignment. Each execution child MUST be checked separately. Only a verified capacity wait may defer an otherwise runnable missing assignment. Every exemption MUST be revalidated at close.

#### Scenario: Saturated implementation turn

- **WHEN** groups 2 through 9 are live, group 10 has a verified wait and other close conditions hold
- **THEN** both gates allow intermediate close without a ninth worker, refusal charge or completion

#### Scenario: Omitted live lane

- **WHEN** a waiting lane displaces a required live inline entry
- **THEN** the gate reports the omitted worker

#### Scenario: Unsupported excuse

- **WHEN** a claimed wait is forged, expired or no longer saturated
- **THEN** the Host reconciles and reports any still-dispatchable missing assignment

#### Scenario: Partial section

- **WHEN** two children share a plan tag but only one has a live assignment
- **THEN** the other remains independently gated unless legitimately deferred

### Requirement: Standalone start binding

The Host SHALL bind the exact checkpoint tag, reserved turn checkpoint ID, execution revision, owner session, lane, fingerprint, attempt and root before standalone dispatch. Both resolvers MUST validate the binding for pre-checkpoint, overflow and subsequently discovered lanes even when absent from the inline record.

#### Scenario: First standalone dispatch

- **WHEN** a managed worker starts before the first checkpoint
- **THEN** both resolvers recognize `checkpoint-lane: <checkpointId>/<laneId>` with confirmed evidence and no checkpoint file

#### Scenario: Forged or replayed tag

- **WHEN** a predicted tag lacks its Host attempt or uses another parent's binding
- **THEN** neither resolver assigns the lane

#### Scenario: New lane after close

- **WHEN** a later assessment releases a new or overflow lane absent from the previous inline list
- **THEN** both resolvers verify its current binding without altering the earlier checkpoint or waiting for a model amendment to start

### Requirement: Lead-owned task handoff

Only the lead SHALL tick verified tasks in the exclusively handed-off sibling containing their code. The Host MUST resolve the checked unit from that checkout. Workers MUST NOT tick or publish approvals.

#### Scenario: Two independent handoffs

- **WHEN** separate siblings deliver different sections of one change
- **THEN** the lead serializes ticks in their respective checkouts and each review reads its own code and checked section before current portable PASS publication

#### Scenario: Tick absent from reviewed input

- **WHEN** only the original checkout has the tick or the reviewed code changed
- **THEN** admission waits for reconciliation without borrowing another checkout's evidence

#### Scenario: Children of one section

- **WHEN** two subsets deliver code for the same section
- **THEN** the lead reconciles applicable inputs in one verified checkout and the review covers the complete checked section with no independent child approvals

### Requirement: Execution-owned review requests

Workflows SHALL issue scoped named starts for every eligible managed unit through its owning context before awaiting any result. It MUST retain permissions, independent review, coverage, settlement and retry rules without changing passive `reviewAutostart` or manufacturing user confirmation. A full child ban MUST block required child review until authenticated resolution. Completion still requires independent PASS.

#### Scenario: Required reviewer forbidden

- **WHEN** a required review conflicts with an authenticated ban on all children
- **THEN** the unit stays blocked with `OWNER_DECISION_REQUIRED`, no child or self-approval and no completed execution, done checkpoint or linked goal completion

#### Scenario: Scoped starts with passive autostart off

- **WHEN** two managed units and an unrelated unit are due with autostart off
- **THEN** both managed units receive named requests in their owning checkouts and the unrelated unit stays due without a run

#### Scenario: Concurrent explicit start

- **WHEN** an explicit start already covers the same unit
- **THEN** its run supplies coverage without a duplicate

#### Scenario: Restricted definition

- **WHEN** a definition requires missing direct permission
- **THEN** the Host reports the gap and starts no reviewer for that unit

### Requirement: Managed review feedback

Findings SHALL return to the accountable owner. With unchanged task text and ticks, the scheduler SHALL request one explicit named start per unit, settled FINDINGS run and corrected content digest only after a verified handoff ties that run to changed affected code and passing targeted checks. Workflows MUST preserve historical verdicts, permissions, live coverage and retry rules.

#### Scenario: Code-only correction

- **WHEN** the lead verifies that handoff and committed fix in the owning checkout with passive autostart off
- **THEN** one scoped `workflows start` requests independent review even with unchanged checked tasks, reconciling duplicate delivery and manual starts with the same round

#### Scenario: No verified correction

- **WHEN** only the commit identity, unrelated content or an unsupported correction claim changes
- **THEN** the scheduler leaves FINDINGS assigned without another round

#### Scenario: Unchanged findings

- **WHEN** the same settled findings appear twice
- **THEN** correction stays assigned without another review or fabricated approval

### Requirement: Managed outcome guard

Workflows MUST separately guard execution completion, `work_checkpoint` with `done` before persistence and `update_goal` with `complete` for linked work from intake onward. Unknown coverage or any remaining obligation SHALL prevent completion independently of installation or success of the existing involvement and task-review guard.

#### Scenario: Unchecked or unregistered work

- **WHEN** only A has a PASS while B is unplanned and C is recovering under the linked request
- **THEN** no done record is written, the goal stays active and both gaps remain visible even before an execution ID exists

#### Scenario: Independent checks

- **WHEN** a linked standalone outcome lacks evidence and task review is absent
- **THEN** the managed check still refuses completion while unrelated goals and non-completion actions are unaffected

#### Scenario: Complete scope

- **WHEN** all linked obligations are verified at the current revision
- **THEN** the managed guard clears and ordinary checks still apply

## MODIFIED Requirements

### Requirement: Lane-assignment fan-out gate

For a session-attributed change with any non-serial lane the gate SHALL report every dispatchable unchecked non-serial lane outside the current, assigned, serial or complete set, even one. Managed children are evaluated individually. Verified capacity waits defer dispatch only. A matching tagged assignment or serial resource tail satisfies the lane. The gate MUST fail open on unreadable plans.

#### Scenario: Unassigned lane on an implementation turn

- **WHEN** a turn ticks a task or changes implementation files and leaves a dispatchable non-current lane unassigned
- **THEN** the gate reports it with the exact calls

#### Scenario: Completing one lane leaves another

- **WHEN** the turn ticks the last task of A and B alone remains dispatchable and unchecked
- **THEN** the gate reports B

#### Scenario: A single non-serial lane is reported

- **WHEN** the only non-serial lane is dispatchable, unchecked and unassigned
- **THEN** the gate reports it

#### Scenario: Another session owns the work

- **WHEN** a different session completed, assigned or serialized a lane
- **THEN** its evidence does not settle this session's gate

### Requirement: Lane assignment state

The engine SHALL keep session-scoped assignments keyed by lane and managed child identity. Assignment requires one exact tag, a live confirmed start or authenticated managed continuation, matching pre-dispatch fingerprint and valid root. Current and serial status retain the owned gate's rules. The first valid writer keeps its distinct root. Read lanes may share.

#### Scenario: Tagged worker assigns one lane

- **WHEN** a live worker starts with one matching plan tag and fingerprint
- **THEN** only that lane becomes assigned

#### Scenario: Serial note is revalidated

- **WHEN** the only peer sharing a noted middle lane's resource finishes or drops it
- **THEN** the note ceases to serialize the unchecked lane and the gate reports it

#### Scenario: Subdirectory cwd does not assign

- **WHEN** the write root is a lead subdirectory
- **THEN** the lane stays unassigned and is reported

#### Scenario: Shared sibling cwd does not assign

- **WHEN** a second writer uses the first writer's root
- **THEN** the first retains assignment and the second is reported

#### Scenario: Two read lanes share the lead root

- **WHEN** two correctly tagged readers start there
- **THEN** both remain assigned

#### Scenario: Concurrent root collision

- **WHEN** two writers race for one root
- **THEN** the first valid reservation wins and the other is reported

#### Scenario: Exited worker does not stay assigned

- **WHEN** the worker exits before close with work still runnable
- **THEN** its lane is unassigned and reported

#### Scenario: Two tags assign nothing

- **WHEN** the captured name and description contain two tags
- **THEN** neither assigns

#### Scenario: Untagged worker does not count

- **WHEN** a worker starts without the lane tag
- **THEN** the gate still reports the lane

#### Scenario: Renamed lane

- **WHEN** the heading fingerprint changes at the same position while a call is pending
- **THEN** the captured key and fingerprint cannot assign the replacement

#### Scenario: Read lane shares the root

- **WHEN** a lane declares read mode
- **THEN** its worker may share the lead root

#### Scenario: New-file lane is write

- **WHEN** the only path is a new root-level file and mode is omitted
- **THEN** a separate write checkout is required

#### Scenario: Current lane

- **WHEN** a matching lead checkpoint, progress note or most recent tick identifies current work
- **THEN** only one lead lane is current under the existing precedence and serial assignments require a current shared resource

### Requirement: Owned checkpoint gate

With `retro` in `own`, Workflows SHALL request a fresh substantial-close checkpoint and verify lanes, remedy and age before allowing close. It MUST retain the tool and record with legacy automation off. Only an authenticated managed capacity deferral may temporarily withhold the pending start and its age refusal for intermediate close. Decision checks, other remedies and stop precedence remain mandatory.

#### Scenario: Checkpoint is requested

- **WHEN** a substantial turn stops with retro owned
- **THEN** the workflow requests the checkpoint and requires a fresh record

#### Scenario: Remedy is verified

- **WHEN** a checkpoint names a remedy
- **THEN** the verifier requires executed evidence or the narrowly scoped capacity deferral, which leaves it unfulfilled

#### Scenario: Membership refresh after start

- **WHEN** a fresh checkpoint updates only membership after a verified remedy in the same logical close
- **THEN** both gates validate current coverage and the authenticated original action proof without requiring a second start or crediting a new remedy

#### Scenario: Assumed decision is verified

- **WHEN** the tool authenticated the pending ask, declared default and reversible assumption at write time and the supervisor still confirms eligibility
- **THEN** the workflow accepts it without asking again

#### Scenario: Answered decision is verified

- **WHEN** the checkpoint carries the authenticated actual answer
- **THEN** the workflow accepts it and age recognizes the outcome, with a historical settlement requiring the full ask and question key and matching answerSeq and answerDigest

#### Scenario: Pending answer does not pass

- **WHEN** a user decision lacks an outcome
- **THEN** the workflow refuses and identifies the missing outcome without an age escape

#### Scenario: Pending ask as the last tool withholds

- **WHEN** the timed ask was last with no outcome checkpoint or trusted assumption
- **THEN** the supervisor withholds the close without steering a second question

#### Scenario: Stale record does not authorize

- **WHEN** a failed overwrite left an old record or the record changed after validation
- **THEN** the verifier requires the latest observed call and digest and rejects the obsolete decision

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck reaches its configured age outside a valid deferral
- **THEN** the workflow refuses until ownership or blocking state changes or an authenticated decision resolves it

#### Scenario: Tool remains

- **WHEN** checkpoint automation is off
- **THEN** the checkpoint tool still writes the record and Workflows reads it

#### Scenario: Final pending ask with a trusted assumption is not withheld

- **WHEN** the final timed ask has a trusted assumption
- **THEN** the supervisor writes no pending withholding and no retro run is created for that turn

#### Scenario: Final pending ask without an assumption withholds

- **WHEN** the final timed ask lacks an outcome and trusted assumption
- **THEN** the supervisor records pending withholding and the turn ends withheld

#### Scenario: Goal-less adoption checkpoint passes

- **WHEN** a continue checkpoint precedes goal adoption
- **THEN** it has no assumption or epoch and verifies normally

#### Scenario: Stale goal epoch refuses the close

- **WHEN** a material goal change makes a saved assumption's epoch stale
- **THEN** an amended checkpoint is required

#### Scenario: Merged assumption is verified at the next close

- **WHEN** the next checkpoint carries a Host-merged assumption
- **THEN** acceptance requires live supervisor confirmation of defaultOnPending, policy, reversibility, epoch, direct-message trust, readable authentic review and current grant eligibility

#### Scenario: Withdrawn grant refuses the close

- **WHEN** a saved assumption loses a unique matching unchanged grant or any live trust, review, epoch or switch check fails or is unreadable
- **THEN** the workflow names the invalid assumption and refuses until amendment with a fresh decision despite the saved digest

#### Scenario: Independent work does not satisfy the remedy

- **WHEN** a user decision has only independent progress without an answer or authenticated assumption
- **THEN** the close is refused through visible UNCHECKED and no next goal round starts

#### Scenario: Verified saturation

- **WHEN** the only outstanding remedy is a future start for an authenticated saturated queue with no useful alternative
- **THEN** the close may end waiting without consuming a refusal, passing the remedy or resetting age

### Requirement: Worker-assigned checkpoint lanes

A continue checkpoint SHALL cover every live task worker under its exact plan key and non-lead owner. For managed children the Host MUST resolve both that key and each distinct bound child. Worker targets require worker_start or user_decision. Lead action is allowed only for distinct lead-owned targets outside worker lanes. The gate SHALL steer on violations and fail open on unreadable checkpoints or plans.

#### Scenario: Worker lane is bound

- **WHEN** an assigned lane has matching non-lead checkpoint coverage
- **THEN** the worker owner rule applies

#### Scenario: Missing assigned lane is refused

- **WHEN** a live task worker lacks checkpoint coverage
- **THEN** the close is refused and the steer names the lane

#### Scenario: Lead action inside a worker lane is refused

- **WHEN** a lead action targets worker-owned paths
- **THEN** the gate requires worker_start or user_decision

#### Scenario: Earlier start satisfies the lane assignment

- **WHEN** a matching worker remains live at close
- **THEN** the lane needs no duplicate worker

#### Scenario: Earlier start does not satisfy a worker remedy

- **WHEN** a worker_start remedy follows a matching assignment
- **THEN** only a later successful start carrying the checkpoint and bottleneck IDs can satisfy it and any remedy steer names only that start

#### Scenario: Key mismatch does not satisfy

- **WHEN** the verified plan key differs from the exact worker tag or the bound child differs
- **THEN** the gate rejects that evidence and identifies the mismatched key
