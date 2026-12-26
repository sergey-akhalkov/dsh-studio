# Spec Delta

## MODIFIED Requirements

### Requirement: Zero-latency event handlers

DSH event handlers registered by Workflows SHALL perform only bounded in-memory work, including generation checks, event submission and prepared decision consumption. Handlers MUST NOT await filesystem, Git, network, recovery, history verification, due loading, admission or file locks, snapshot creation, digesting, reviewer activation, publication or another session. Message and tagged worker lane guards may suspend only for the bounded readiness notification specified below.

#### Scenario: Ordinary command during blocked background work

- **WHEN** a session executes an ordinary tool while recovery, history verification, Git, snapshot preparation, a worker event, and admission locks are deliberately held unresolved
- **THEN** `agent/pre-step`, `tools/pre-execute`, `tools/execute`, and `tools/result` complete with their own work within the published millisecond budget and the tool proceeds without waiting for those operations

#### Scenario: Close under a large history and held locks

- **WHEN** `agent/turn-stopping` is emitted in a workspace with 2,149 signed runs, a large journal, and held admission and run locks
- **THEN** the handler reads only the current prepared projection and returns within its millisecond budget, either with the prepared gate decision or an immediate safe refusal/steer, never waiting for history, dispatch, or a lock

#### Scenario: Lane preparation is unresolved

- **WHEN** a message or tagged worker requires background lane verification
- **THEN** only the affected invocation can suspend for a bounded readiness notification
- **AND** unrelated tools and sessions continue within their existing budgets

### Requirement: Handler latency budgets

Each handler SHALL measure own work excluding `next()`, requested tool execution and separately recorded bounded lane guard suspension. Pre-step, ordinary pre-execute/execute/result and protected lookup SHALL meet p95 at most 2 ms and max at most 10 ms. Turn-stopping SHALL meet p95 at most 5 ms and max at most 15 ms. Workflows mutation receipts SHALL meet p95 at most 2 ms, p99 at most 5 ms and max at most 20 ms. A repeatable ceiling breach is P0.

#### Scenario: Sustained load matrix

- **WHEN** the full load matrix (0/12/2,149/10,000 runs, 1/4/8/16 sessions, slow journal, slow Git, held locks, concurrent writer) is replayed in an isolated profile
- **THEN** handler p50/p95/max and event-loop lag stay within budget and no handler has a long tail caused by workflow work outside its own synchronous prefix

#### Scenario: Stop while worker is blocked

- **WHEN** the user stops a turn while the background runtime is blocked on a lock or external operation
- **THEN** handler return and cancellation acknowledgement do not wait for that worker operation, and no side effect is committed for the stopped generation

#### Scenario: Lane guard timing remains observable

- **WHEN** a lane guard suspends and resumes within one invocation
- **THEN** its suspension duration is recorded separately from handler own work and downstream execution
- **AND** work before and after the suspension remains subject to the existing handler budget

## ADDED Requirements

### Requirement: Retry-safe Change Lead write admission

Workflows SHALL determine current Change Lead assignment independently of the model's call ID. An assigned lead SHALL write only in its canonical workspace under a valid shared repository writing reservation. An unavailable assignment check MUST NOT authorize a write.

#### Scenario: Ordinary write without a Change Lead assignment

- **WHEN** an authoritative lookup establishes that the calling session has no active Change Lead assignment and the target passes existing authorization
- **THEN** the write proceeds without a preliminary proof refusal or a replay of the same call ID
- **AND** no Change Lead writing slot is consumed

#### Scenario: Assigned lead writes with a fresh call ID

- **WHEN** an assigned lead invokes or retries an eligible write with a fresh call ID
- **THEN** the current assignment and repository capacity determine admission
- **AND** the actual invocation holds its reservation during execution and releases it on completion or failure

#### Scenario: Writing capacity or authority is unavailable

- **WHEN** repository writing capacity is exhausted, assignment verification fails or the assigned lead targets a different canonical workspace
- **THEN** the applicable refusal is returned without executing the write
- **AND** a later eligible invocation can proceed when the blocking condition is resolved

### Requirement: Complete patch write protection

Workflows SHALL recognize every file targeted by a supported `apply_patch` operation and apply the existing authorization, Change Lead workspace and writing-capacity rules to the complete target set. A patch with an unsafe or indeterminate target MUST NOT execute.

#### Scenario: Equivalent edit and patch

- **WHEN** an `edit` and an `apply_patch` request target the same file under equivalent authority
- **THEN** both receive equivalent authorization and Change Lead admission decisions

#### Scenario: Multi-file patch contains an unsafe target

- **WHEN** a patch includes an allowed file and a later add, update, delete or move target that violates existing write restrictions
- **THEN** the complete patch is refused before execution
- **AND** both the source and destination of a move receive the applicable checks

#### Scenario: Unrecognizable patch targets

- **WHEN** a model patch does not provide sufficient valid information to determine its targets
- **THEN** the operation is refused without modifying any file

#### Scenario: Patch invalidates prepared review inputs

- **WHEN** a recognized patch modifies review inputs
- **THEN** Workflows invalidates the prepared review inputs through the same mechanism used for direct file writes

### Requirement: Shell write classification respects write intent

A working directory outside the current workspace SHALL NOT by itself classify a shell command as a write. Workflows SHALL retain destination validation for recognized shell writes.

#### Scenario: Read-only command in a sibling worktree

- **WHEN** a session runs a test script or Git diff and status inspection in a sibling worktree without a recognized write operation
- **THEN** the command proceeds without Change Lead write preparation or a writing reservation

#### Scenario: Recognized shell write escapes the workspace

- **WHEN** a Change Lead invokes a recognized writer, output redirection or change-creation command whose destination escapes its canonical workspace
- **THEN** the write is refused before execution

#### Scenario: Compound command contains a write

- **WHEN** a shell command contains an inspection followed by a recognized write
- **THEN** Workflows validates the write destination even when the inspection appears first

### Requirement: Bounded lane guard preparation

Workflows SHALL allow `send_message` and tagged worker starts to consume promptly prepared lane decisions in their original invocation. All preparation stages SHALL share a deadline of at most 1,000 ms per invocation. Unresolved preparation SHALL return a retryable refusal without dispatching the tool. A current decision SHALL authorize at most one execution.

#### Scenario: Consecutive eligible messages

- **WHEN** successive messages target an eligible recipient and their lane checks finish before the deadline
- **THEN** each message proceeds once in its original invocation without a mandatory preparation refusal

#### Scenario: Tagged write worker starts promptly

- **WHEN** target resolution, root reservation and canonical revalidation finish before the shared deadline
- **THEN** the original tagged worker invocation proceeds without separate retries for the preparation stages
- **AND** exactly one reservation is available for binding to the scoped child

#### Scenario: Held lane-root lock

- **WHEN** a held lane-root lock prevents preparation from completing before the deadline
- **THEN** the invocation returns a retryable refusal in less than 1,500 ms without launching a worker
- **AND** late preparation cannot launch the expired invocation

#### Scenario: Fresh call ID after a genuine timeout

- **WHEN** an equivalent invocation retries with a fresh call ID after the blocking condition is resolved
- **THEN** a valid pending reservation is preserved without duplication or self-collision
- **AND** subsequent binding or cleanup uses the actual reservation owner

#### Scenario: Destination or ownership changes

- **WHEN** a retry changes its cwd or lane identity, a junction is retargeted, or another writer owns the required root
- **THEN** the earlier allow cannot authorize the changed or conflicting operation
- **AND** an unsafe worker start or settled-writer resume is refused

#### Scenario: Cancellation during preparation

- **WHEN** Stop, disposal or a changed session generation invalidates a waiting invocation
- **THEN** the invocation cannot dispatch the tool after preparation completes
- **AND** cancellation releases the wait without waiting for the background operation

#### Scenario: Concrete lane refusal

- **WHEN** lane preparation establishes an existing validation or ownership refusal
- **THEN** the caller receives the applicable denial reason without an additional preparation refusal

### Requirement: Early host readiness preserves protected decisions

Workflows SHALL prepare existing host readiness in the background without delaying unrelated handlers. A workflow mutation whose prerequisites are ready SHALL proceed without an additional readiness refusal. Missing or degraded protected authority SHALL retain its existing fail-closed behavior.

#### Scenario: Workflow start after background preparation

- **WHEN** authentication, definitions, recovery and required host state are ready before `workflows start`
- **THEN** the call reaches the existing submitted-receipt path without a synthetic preparation retry

#### Scenario: Protected state is unavailable

- **WHEN** a protected operation lacks required current authority or its worker is degraded
- **THEN** the existing pending or denial behavior remains effective without applying the lane preparation wait
- **AND** no protected side effect occurs

### Requirement: Bounded workspace admission during close preparation

Workflows SHALL perform expensive read-only review settlement, digest and due-unit preparation outside the shared workspace admission lock. Admission SHALL serialize only freshness checks, run reservations, authoritative transitions and due-state commits. A close MUST NOT retain admission while scanning plans/records, calculating worktree digests or activating reviewers.

#### Scenario: Slow settlement with a large due backlog

- **WHEN** a close evaluates multiple changes with stored `FINDINGS`/`ERROR` records while digest or settlement preparation is slow
- **THEN** an unrelated eligible operation in the same workspace can acquire and release admission before the preparation finishes
- **AND** repeated whole-scope/task tree digest work is reused within that preparation pass

#### Scenario: Concurrent starts compete for one unit

- **WHEN** automatic close dispatch and another eligible start select the same review unit concurrently
- **THEN** the serialized admission decision preserves existing coverage and overlap rules
- **AND** at most one new run is committed for the same admission identity

### Requirement: Bounded turn-close preparation lifecycle

Workflows SHALL bound each complete background turn-close preparation attempt with a single 30 s deadline independent of the 5 s handler readiness wait. Completion, timeout, cancellation, disposal and failure SHALL release preparation ownership, finish the pending cache entry and wake waiters. An expired attempt MUST NOT publish a decision or clear a replacement's ownership.

#### Scenario: Background preparation never settles

- **WHEN** background close preparation remains unresolved past 30 s
- **THEN** preparation ownership and waiters are released and the expired attempt cannot publish
- **AND** a later eligible close can prepare again without restarting the host or deleting state

#### Scenario: Admission failure and timeout cleanup

- **WHEN** a local admission waiter times out or is cancelled, or an admitted operation exits with an error
- **THEN** local queue ownership and the owned file lock are released so the next contender can proceed
- **AND** token-specific cleanup never removes a successor's owner record

### Requirement: Tool-result continuity and retry-stable close decisions

Workflows SHALL preserve ordinary `tools/result` journal records during slow close preparation and MUST NOT let an automatic Workflows-owned pending-close retry invalidate its own prepared decision or restart expensive preparation for the same live turn and external revision.

#### Scenario: Ordinary result during slow preparation

- **WHEN** an ordinary tool completes while review settlement or digest preparation is slow and the journal is writable
- **THEN** its `tools/result` record is written with the matching call ID without waiting for the close preparation to finish

#### Scenario: Genuine activity changes close authority

- **WHEN** a genuine tool result, user input, workspace mutation or session change moves the close revision
- **THEN** the obsolete decision is invalidated and the current turn can obtain a bounded evaluation for current inputs
