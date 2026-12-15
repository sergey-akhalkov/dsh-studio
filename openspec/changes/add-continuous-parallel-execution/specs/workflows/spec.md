## ADDED Requirements

### Requirement: Managed execution configuration

The workflows Host SHALL validate continuousExecution.enabled as a boolean and continuousExecution.maxWriteLanes as a positive integer. The verified setup SHALL enable continuous execution with eight writing slots. Disabling the feature or engine MUST prevent new managed admissions.

#### Scenario: Invalid limit

- **WHEN** the writing limit is zero or fractional
- **THEN** configuration fails with the offending field

#### Scenario: Disabled scheduling

- **WHEN** continuous execution is disabled
- **THEN** no new managed work starts and existing status remains readable

### Requirement: Execution registration action

The workflows tool SHALL accept execution_begin with scope, completion and optional parallel. It MUST bind the request to Host-verified workspace, parent and authorization and return executionId, scopeRevision, state, resolved scope, completion, parallel and writingLimit.

#### Scenario: Repeated request

- **WHEN** the same owner registers the same active scope revision and boundary twice
- **THEN** both responses identify the same execution

#### Scenario: Unauthorized expansion

- **WHEN** the request names integration beyond the accepted implementation scope
- **THEN** the Host refuses it with SCOPE_NOT_AUTHORIZED and starts nothing

#### Scenario: Expansion on the first call

- **WHEN** the first `execution_begin` adds a change or path, selects all active changes, raises the completion boundary or enables delegation beyond the independent authorization
- **THEN** the Host returns `SCOPE_NOT_AUTHORIZED` before creating an execution, worktree, reservation or child

#### Scenario: Missing or stale authority

- **WHEN** a request relies on another session's authorization or a superseded scope revision
- **THEN** the Host refuses foreign authority with `SCOPE_NOT_AUTHORIZED` and stale authority with `SCOPE_REVISION_STALE` without dispatch

#### Scenario: No reliable interpretation

- **WHEN** only a model proposal or an intent classification supplies the requested write scope
- **THEN** the Host returns `OWNER_DECISION_REQUIRED` for the unresolved scope and waits for an authenticated answer before admitting it

### Requirement: Execution status action

The workflows tool SHALL accept execution_status with executionId and return the authorized execution's state, scope revision, capacity, unit counts, lane assignments, blockers, remedies, idle reasons and decision needs without changing execution.

#### Scenario: Read during recovery

- **WHEN** an authorized caller inspects an uncertain assignment
- **THEN** the response identifies recovery and reading it starts no retry or adoption

### Requirement: Execution stop action

The workflows tool SHALL accept execution_stop with executionId for the authorized owner and use the same cancellation path as a direct stop. It SHALL return state, admissionEnabled, cancellationRequested and preservedWorktrees.

#### Scenario: Repeated stop

- **WHEN** the owner stops an execution twice
- **THEN** admission remains disabled and no duplicate cancellation or cleanup is initiated

#### Scenario: Foreign execution

- **WHEN** a caller without authority requests another execution's cancellation
- **THEN** the request is refused and its workers remain unaffected

### Requirement: Execution action failures

The three execution actions SHALL return bounded failures containing ok=false and an error with code, message, executionId, laneId, retryable, requiresOwner and details. Unavailable identities SHALL be null.

#### Scenario: Unknown execution

- **WHEN** an authorized status request names a missing execution
- **THEN** the error code is EXECUTION_NOT_FOUND with a null laneId and no private runtime payload

### Requirement: Managed worker observation

The Host SHALL route confirmed scheduler activations through the owning session's existing lane evidence checks using the captured start identity and the exact existing lane tag. A reservation, prompt text or foreign child MUST NOT satisfy either gate.

#### Scenario: Direct Host activation

- **WHEN** the runtime confirms a correctly tagged worker in its reserved root with a matching fingerprint
- **THEN** the owning session observes one live assignment without a second model-issued start

#### Scenario: Stale heading

- **WHEN** the plan heading changes before confirmation
- **THEN** the old assignment cannot settle the replacement lane

### Requirement: Managed lane gate reconciliation

The plan and checkpoint gates SHALL evaluate the same current Host snapshot. They MUST defer the missing-start check only for verified capacity waits, preserve all live-worker and overlap checks and re-evaluate changed evidence before allowing a close. A model claim, stale snapshot or missing reservation evidence MUST NOT create an exemption.

#### Scenario: Saturated implementation turn

- **WHEN** groups 2 through 9 have confirmed live writers, group 10 has a verified capacity wait and all other close obligations are satisfied
- **THEN** both gates allow the intermediate close without demanding a ninth worker, consuming a refusal or marking group 10 complete

#### Scenario: Omitted live lane

- **WHEN** a checkpoint substitutes a waiting lane for one of eight required live lanes
- **THEN** the checkpoint gate reports the omitted live lane even though the queue entry is authentic

#### Scenario: Unsupported excuse

- **WHEN** a runnable lane lacks a worker and its claimed wait is forged, expired or no longer saturated
- **THEN** the Host reconciles the lane and applies the ordinary missing-worker check if it remains dispatchable and unassigned

### Requirement: Standalone start binding

Before dispatching a managed standalone lane without a checkpoint the Host SHALL authenticate a binding between its reserved turn checkpoint ID, lane ID, fingerprint, execution revision, owner session, attempt and root. Both start resolvers MUST validate the binding and the existing single tag. Only a confirmed matching child supplies assignment evidence.

#### Scenario: First standalone dispatch

- **WHEN** the Host submits a bound standalone worker before the first `work_checkpoint` call
- **THEN** both resolvers recognize the same assignment through `checkpoint-lane: <checkpointId>/<laneId>` without requiring a checkpoint file

#### Scenario: Forged or replayed tag

- **WHEN** a start supplies the predicted tag without its matching Host attempt or reuses another parent's binding
- **THEN** neither resolver assigns the lane

### Requirement: Lead-owned task handoff

For managed OpenSpec work the lead SHALL own task ticks. After verified handoff of exclusive access it SHALL apply the specific tick in the sibling containing the verified implementation. The Host MUST resolve the checked unit against that same checkout before review admission. Workers MUST NOT tick tasks or publish approvals.

#### Scenario: Two independent handoffs

- **WHEN** workers in separate sibling worktrees deliver verified commits for different sections of one change
- **THEN** the lead serializes their tick writes in the respective checkouts and each review reads its own code and checked section before publication of current portable PASS records

#### Scenario: Tick absent from reviewed input

- **WHEN** only the lead checkout has the tick or the handed-off checkout no longer matches the verified work
- **THEN** review admission for that handoff waits for reconciliation without borrowing another checkout's tick or approval

### Requirement: Execution-owned review requests

The scheduler SHALL issue scoped start requests for all eligible managed review units through their owning workflows context before awaiting any result. It MUST preserve start permissions, current coverage, settlement and retry rules without changing global reviewAutostart or manufacturing user confirmation.

#### Scenario: Scoped starts with passive autostart off

- **WHEN** reviewAutostart is false and two eligible managed lanes and an unrelated unit are due
- **THEN** the execution requests both named starts in their owning worktrees and the unrelated unit stays due without a run

#### Scenario: Concurrent explicit start

- **WHEN** an explicit start already covers a managed unit
- **THEN** the existing run supplies coverage and no duplicate reviewer starts

#### Scenario: Restricted definition

- **WHEN** a definition requires direct user approval that is absent
- **THEN** the scheduler reports the unmet authorization and starts no reviewer for that unit

### Requirement: Managed review feedback

The scheduler SHALL return outstanding review findings to the accountable owner and evaluate eligibility again after correction. Scheduling MUST NOT issue a fresh-round override for unchanged settled findings.

#### Scenario: Unchanged findings

- **WHEN** reconciliation observes the same settled findings twice
- **THEN** the correction remains assigned without a duplicate review or fabricated approval

## MODIFIED Requirements

### Requirement: Lane-assignment fan-out gate

For a change attributed to the current session with at least one non-serial lane, the gate SHALL report every unassigned non-serial lane with unchecked tasks outside the current, assigned, serial, complete or Host-verified capacity-wait set. Only a tagged worker or matching serial resource tail satisfies assignment. A verified wait defers dispatch only. The gate SHALL report even one eligible lane and MUST fail open on an unreadable plan.

#### Scenario: Unassigned lane on an implementation turn

- **WHEN** a turn that ticked a task or changed implementation files leaves a dispatchable non-serial lane with unchecked tasks unassigned and outside the current lanes
- **THEN** the gate reports the lane with the exact calls

#### Scenario: Completing one lane leaves another

- **WHEN** the turn ticks the last task of lane A and lane B is the only remaining dispatchable unchecked lane
- **THEN** the gate reports lane B

#### Scenario: A single non-serial lane is reported

- **WHEN** the plan has exactly one non-serial lane and it is dispatchable and unassigned with an unchecked task
- **THEN** the gate reports that lane instead of reporting nothing

#### Scenario: Another session owns the work

- **WHEN** a different session completed, assigned, or serialized a lane
- **THEN** that evidence does not settle this session's gate
