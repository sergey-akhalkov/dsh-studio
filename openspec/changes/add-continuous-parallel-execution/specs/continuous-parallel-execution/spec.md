## Purpose

Keep all authorized work moving by repeatedly finding and assigning independent work, testing remedies and preserving ownership through interruption.

## ADDED Requirements

### Requirement: Verified execution capabilities

The setup SHALL enable continuous execution only after isolated capability and acceptance tests pass for the supported runtime and entry points. Missing capabilities MUST block affected actions, remain visible and prevent unsupported rollout claims.

#### Scenario: Unsupported unattended refill

- **WHEN** a waiting parent must call a tool to start a ready successor
- **THEN** the probe fails and unattended refill stays disabled

#### Scenario: Unsupported lead return

- **WHEN** a successor runs but the authorized lead cannot resume after a valid close or recoverable restart
- **THEN** the full lifecycle fails acceptance and the outstanding lead action remains visible

#### Scenario: Unconfirmed qualification

- **WHEN** configuration requests continuous execution before positive isolated running-Host qualification proves the required capabilities
- **THEN** the Host refuses enablement and the shipped setup keeps the feature disabled

### Requirement: Automatic scope registration

The Host SHALL intercept eligible goal and ordinary implementation intake, register the complete authorized outcome before substantive managed writes and schedule assessment without requiring a model call, orchestration prompt, goal adoption or checkpoint.

#### Scenario: Ordinary implementation

- **WHEN** the owner asks to implement one change
- **THEN** the Host registers and inventories it before its first edit even if the lead omits `execution_begin`

#### Scenario: Missing registration

- **WHEN** an entry point attempts a managed write with no accepted scope
- **THEN** the Host withholds it and resolves registration first

#### Scenario: Opaque write channel

- **WHEN** a reachable shell, code runner, child or other tool cannot enforce the boundary
- **THEN** the channel is confined or disabled before exposure or that entry point fails qualification

#### Scenario: Outside authorized path

- **WHEN** a root or confirmed writer targets a path outside its current authorization or assignment scope, including normalized, absolute, aliased or escaping paths
- **THEN** the Host denies the write before execution and nothing is written

#### Scenario: Unauthorized writer

- **WHEN** a session has no current write authorization, confirmed assignment or verified confinement
- **THEN** the Host withholds its managed write and opaque channels until registration or confinement resolves the gap

### Requirement: Independent scope authority

The Host MUST independently bind the direct owner event, structured owner selection or authenticated clarification to the root, turn, workspace, repository, goal epoch if any, revision, full outcomes, plan, paths, completion and delegation limits. Model output, message role and discovery alone grant nothing.

#### Scenario: Explicit request

- **WHEN** the owner unambiguously selects an approved change
- **THEN** its verified plan and implementation boundary apply without another scheduling decision

#### Scenario: Ambiguous scope

- **WHEN** targets, paths or an outcome are unresolved
- **THEN** the Host retains the gap, seeks authenticated clarification and withholds affected actions while separately authorized work continues

### Requirement: Scope revision boundaries

Only a verified owner revision SHALL change the requested outcome or authority. The Host MUST retain every uncovered obligation and reconcile current work before admitting revised assignments.

#### Scenario: Snapshot of active changes

- **WHEN** another change appears after the requested active inventory is pinned
- **THEN** it stays outside the execution

#### Scenario: Late plan

- **WHEN** a planner returns for a superseded revision
- **THEN** the scheduler discards its assignments and reconciles current work

#### Scenario: Partial registration

- **WHEN** the owner requests A, B and C but only A is proposed or implemented
- **THEN** B and C remain mandatory even without lanes or checkboxes

### Requirement: Execution restrictions

The scheduler MUST honor read-only, one-agent, sequential, permission, plan approval, provider and stricter job limits throughout reassessment and dispatch.

#### Scenario: Exploration

- **WHEN** the request is exploratory
- **THEN** no implementation worker, writing checkout or implementation edit is created

#### Scenario: Sequential task

- **WHEN** only implementation delegation is forbidden or a localized task has no independent work
- **THEN** the lead implements alone and permitted assessment and mandatory independent review still apply

#### Scenario: One agent without a review conflict

- **WHEN** the owner bans all children and no independent child review is due
- **THEN** the authorized lead performs reassessment and may finish alone once all obligations are verified

#### Scenario: Full child ban

- **WHEN** the owner forbids every child and a required independent review needs one
- **THEN** the lead reassesses within authority, no child starts and the conflict blocks completion until authenticated resolution permits the required review

#### Scenario: Restricted operations

- **WHEN** a planner proposes publication or an unapproved destructive action
- **THEN** no permission is granted and independent authorized work continues

### Requirement: Complete work accounting

Every outcome, task and derived planning, recovery, decision, handoff, correction, verification, review, synchronization or integration obligation SHALL have an accountable unit owner, current state and evidence or next action. Unknown coverage MUST stay open.

#### Scenario: Incomplete plan

- **WHEN** two of six tasks have lanes
- **THEN** the other four remain visible for planning and the unit cannot complete

### Requirement: Milestone reassessment

At intake, every managed root turn close attempt and checkpoint, worker settlement or failure, review result, resource release, dependency or integration transition, goal or scope change, recovery and progress deadline the Host SHALL initiate fresh semantic decomposition and bottleneck review of the entire remaining authorized inventory. A valid plan, active work, full pool or unchanged inputs MUST NOT suppress it.

#### Scenario: Quiet close

- **WHEN** a turn has no tick, edit, goal or substantial pause
- **THEN** the close still records a review of the whole remainder independently of ordinary gate triggers

#### Scenario: Full pool

- **WHEN** all writing slots are busy and one active lane is coarse
- **THEN** the assessment examines its remaining pieces and records safe splits or an evidenced constraint before slots free up

#### Scenario: Concurrent milestones

- **WHEN** a checkpoint and settlement precede capture and a review result follows it
- **THEN** one assessment may cover both earlier event IDs and another covers the later result without losing or replaying effects

### Requirement: Bounded progress review

The Host SHALL assess immediately at milestones and on each quiet active interval (default 900 seconds). It MUST disarm the timer on stop or completion and suspend it during sole verified owner or external waits. Within 60 seconds of the oldest uncovered trigger it MUST record validated coverage or visible overdue work with cause and bounded recovery. Polls, retries, restarts and identical results MUST NOT postpone deadlines.

#### Scenario: Quiet hour

- **WHEN** an active execution has no events for one hour after intake at defaults
- **THEN** the timer triggers exactly four assessments at minutes 15, 30, 45 and 60, excluding intake

#### Scenario: Intervening milestone

- **WHEN** a result arrives ten minutes after intake with the default interval
- **THEN** assessment starts immediately and the next quiet deadline is minute 25 without extending earlier coverage debt

#### Scenario: Only external action remains

- **WHEN** only an authenticated owner decision or a Host-verified external wait remains
- **THEN** the quiet timer is suspended until authorized release triggers immediate reassessment and active work rearms it

#### Scenario: Terminal execution

- **WHEN** execution stops or completes
- **THEN** no assessment timer remains and late callbacks cannot rearm it

#### Scenario: Unchanged serial plan

- **WHEN** a lane declared sequential remains open through two quiet intervals
- **THEN** each expiry produces a new semantic challenge to that decision even if the plan digest is unchanged

#### Scenario: Outstanding assessment

- **WHEN** analysis times out or capacity is unavailable
- **THEN** the gap remains due with a retry condition and prevents completion while safe dispatch continues

### Requirement: Assessment evidence

Each assessment SHALL bind its triggers, revision, input evidence, coverage, alternatives, bottlenecks, decisions, accountable actions and next check. For each unfinished item it MUST identify disjoint work or a specific verified constraint with a release test. An active or confirmed assignment establishes only the executor and MUST NOT substitute for that decomposition or justified constraint. Stale, partial or unsupported conclusions MUST NOT clear review debt.

#### Scenario: Working coarse lane

- **WHEN** a confirmed assignment covers unfinished work without decomposition or a justified limitation and unlock condition, even while the writing pool is full
- **THEN** the Host rejects the conclusion, retains the gap and seeks a corrected split or evidenced constraint

#### Scenario: Unsupported serial claim

- **WHEN** an assessor repeats the heading or cites only a busy pool
- **THEN** the Host rejects the explanation, retains the gap and seeks a corrected split or constraint

#### Scenario: Empty remainder

- **WHEN** independent reconciliation proves every obligation settled
- **THEN** the Host records zero remaining work for that milestone without starting another assessor

### Requirement: Incremental parallel planning

The Host SHALL use bounded read-only planning across units, validate membership, revisions, owners, paths and prerequisites independently and release verified work immediately. It MUST revisit existing plans and preserve unplanned work. Default assessment MUST use the configured `reviewers.flash` subagent within owner and provider limits.

#### Scenario: Shipped route

- **WHEN** the setup assesses active work with children allowed
- **THEN** a bounded read-only `spawn` child uses `deepseek-flash` with `reasoningEffort: max` and no review authority

#### Scenario: Route unavailable

- **WHEN** the configured route cannot run and no owner restriction requires lead-only assessment
- **THEN** coverage stays visibly due with bounded recovery and no silent lead or Codex fallback

#### Scenario: Independent results

- **WHEN** one validated unit is ready while another planner is active
- **THEN** ready lanes enter scheduling immediately

#### Scenario: Invalid proposal

- **WHEN** a plan includes an unknown prerequisite or unauthorized path
- **THEN** the affected assignment is withheld with its reason and valid work stays eligible

### Requirement: Execution child lanes

A split MUST partition unfinished work into execution-scoped child identities with explicit task or deliverable subsets, disjoint write scopes and one accountable parent. The Host SHALL preserve the original review unit and require verified relinquishment before narrowing or transferring active ownership.

#### Scenario: Split inside a section

- **WHEN** one section contains two independently writable subsets
- **THEN** each receives a distinct assignment and neither settles the other or creates a new review unit

#### Scenario: Live broad owner

- **WHEN** an active writer still owns both subsets
- **THEN** the split stays proposed until a verified handoff atomically retires the broad reservation and accounts for all remaining work

### Requirement: Dependency release

The scheduler SHALL release work against actual verified prerequisites and distinguish an available committed interface from running behavior.

#### Scenario: Early contract

- **WHEN** two consumers can see the required interface commit and a third needs behavior
- **THEN** the first two become eligible and the third waits for implementation

#### Scenario: Local-only contract

- **WHEN** only the lead sees an uncommitted contract
- **THEN** the dependent worker remains blocked

### Requirement: Work-conserving dispatch

On every readiness or capacity change the Host SHALL reserve and initiate compatible authorized work until nothing else fits without waiting for a lead call, checkpoint, analysis result or wave boundary.

#### Scenario: Single change

- **WHEN** six independent lanes have six compatible slots
- **THEN** all six are admitted in one pass before awaiting any result

#### Scenario: Continuous refill

- **WHEN** one worker releases a slot while the lead waits
- **THEN** the next compatible assignment starts without waiting for its peers

### Requirement: Repository writing capacity

The Host SHALL count each reserved or active writing lane once across participating sessions sharing a Git common directory. Read-only analysis and review MUST consume no writing slots.

#### Scenario: Concurrent scopes

- **WHEN** six writers and one pending reservation share a limit of eight
- **THEN** at most one additional writer is admitted across both executions

### Requirement: Shared runtime capacity

The scheduler SHALL separately account for the actual per-tree child limit, all occupants and pending allocations. New writers MUST leave headroom for at least one semantic assessment and one review, crediting occupants in those roles. All eligible reviews still receive immediate engine admission.

#### Scenario: Default tree

- **WHEN** an otherwise empty eight-child tree has eight ready worker lanes
- **THEN** at most six new writers start and a planner and reviewer can both activate

#### Scenario: Runtime pressure

- **WHEN** other children or additional reviewers consume the headroom
- **THEN** actual pressure reduces writer admission, review attempts retain ordinary transient handling and overdue analysis precedes new writers on release

### Requirement: Verified capacity wait

Only a currently saturated compatible resource with authenticated occupants SHALL justify `capacity_wait` for otherwise ready work. The wait MUST bind execution, owner, revision, generation, lane, fingerprint, limit and queue membership. It supplies no reservation, assignment, dependency, remedy or completion.

#### Scenario: Ninth ready lane

- **WHEN** eight writers occupy the repository limit and another independent lane is ready
- **THEN** the ninth queues without a slot

#### Scenario: Slot released after turn close

- **WHEN** a compatible slot opens after a valid intermediate close
- **THEN** the Host invalidates the wait and initiates the sole queued lane exactly once without a new lead call

#### Scenario: Invalid wait

- **WHEN** capacity becomes usable or the revision or fingerprint changes
- **THEN** the wait cannot excuse missing evidence or delay dispatch

### Requirement: Exclusive assignment reservation

The Host MUST reserve compatible paths, lane and writing capacity, verify a sibling at the authorized revision and obtain the existing root reservation before writer dispatch.

#### Scenario: Competing sessions

- **WHEN** two sessions request the same lane or overlapping paths across worktrees
- **THEN** one wins and the other retains a visible conflict

#### Scenario: Occupied destination

- **WHEN** the proposed sibling contains unrelated work
- **THEN** the launcher preserves it and starts no writer there

### Requirement: Confirmed activation

The Host MUST persist intent before submission and verify the actual parent, child, run, attempt, acceptance, lane fingerprint and working directory before crediting an assignment.

#### Scenario: Unconfirmed submission

- **WHEN** submission succeeds without a matching runtime observation
- **THEN** the attempt remains pending and supplies no live-worker evidence

### Requirement: Worker reuse

The scheduler SHALL prefer a verified compatible continuable worker, distinguish resident delivery, cold resume and fresh activation and require a new accepted assignment attempt for each transfer. Only proven release permits replacement.

#### Scenario: Resident continuation

- **WHEN** a compatible member accepts the new assignment in its live run
- **THEN** the Host binds the new attempt to that run without another activation or slot charge

#### Scenario: Cold or incompatible worker

- **WHEN** the member is offline or incompatible
- **THEN** a supported cold resume must confirm its actual run and capacity or a new worker starts after safe transfer

### Requirement: Event reconciliation

The Host SHALL reconcile missed and duplicate events against current authorization, assignments, runtime, Git and review evidence without repeating settled effects.

#### Scenario: Lost end event

- **WHEN** the runtime confirms a missed worker exit
- **THEN** the next reconciliation reconsiders its work and capacity

#### Scenario: Duplicate completion

- **WHEN** two listeners report the same completed integration
- **THEN** the target is reconciled and integration is not repeated

### Requirement: Bottleneck detection

Every assessment SHALL examine every unfinished unit for unnecessary serialization, stalled progress, shared dependencies and review or integration congestion. The Host MUST retain cause, affected work, owner, age and last verified progress.

#### Scenario: Undiscovered parallel work

- **WHEN** one large lane remains with unexplained spare capacity
- **THEN** the Host challenges its decomposition and suppresses duplicate auxiliary investigations only within the same assessment

#### Scenario: Dependency cycle

- **WHEN** lanes wait on one another
- **THEN** the Host identifies the cycle and leaves unrelated work runnable

### Requirement: Outcome-based remedies

The Host SHALL initiate authorized remedies promptly, verify release conditions and change route after ineffective attempts without resetting cause age.

#### Scenario: Contract extraction

- **WHEN** several lanes await an isolatable interface
- **THEN** the Host prioritizes its preparation and keeps the cause open until consumers can use the revision

#### Scenario: Failed remedy

- **WHEN** a remedy ends without releasing blocked work
- **THEN** the Host records its failure and considers another route

### Requirement: Recoverable ownership

The Host SHALL preserve outstanding obligations, checkout contents and verified progress across interruption and reconcile authority and attempts before bounded recovery.

#### Scenario: Context exhaustion

- **WHEN** a worker exits unfinished with a verified checkout
- **THEN** its permitted successor receives revision, remaining tasks, evidence, outstanding reviews and next action

#### Scenario: Crash during activation

- **WHEN** a restarted Host cannot establish child liveness
- **THEN** the reservation remains in recovery and elapsed time cannot authorize replacement

#### Scenario: Retry limit

- **WHEN** recovery attempts are exhausted
- **THEN** the unresolved failure stays visible and safe independent work proceeds

### Requirement: Stop precedence

An accepted stop MUST durably disable admission, revoke queued execution messages and request supported cancellation of owned operations while preserving work. No callback or restart may reopen it.

#### Scenario: Stop races with dispatch

- **WHEN** the owner stops during preparation with a review due
- **THEN** no new assessment, worker, lead continuation, retry, review, handoff or integration starts after acceptance

#### Scenario: Late result

- **WHEN** a stopped worker reports success after recovery
- **THEN** its observation cannot resume execution or grant ownership

### Requirement: Coordinated integration

The Host SHALL serialize integration per authorized target and defer operations that invalidate live inputs or interrupt reviewers.

#### Scenario: Concurrent deliveries

- **WHEN** two verified lanes target the same revision
- **THEN** one integrates at a time and unrelated compatible work continues

#### Scenario: Live fallback

- **WHEN** a write or build would disrupt a live review
- **THEN** the operation waits for safe inputs or settlement

### Requirement: Evidence-bound completion

Execution completion MUST require a current independent comparison with the full accepted outcome and authoritative evidence for every applicable obligation. Out-of-scope actions MUST remain unexecuted.

#### Scenario: Stale integration check

- **WHEN** the integrated revision changes after the final gate
- **THEN** the earlier gate cannot complete the new revision

#### Scenario: Implementation boundary

- **WHEN** implementation and required checks finish without archive or merge authority
- **THEN** execution can complete without either operation

#### Scenario: Missing evidence

- **WHEN** a worker claims completion without a required approval
- **THEN** the unit stays open with the missing obligation identified

### Requirement: Scheduling measurements

The Host SHALL measure milestone coverage and delay, decision latency, preparation, provider startup, review admission and activation, integration wait, retries, model consumption, elapsed time and avoidable idle slot-seconds separately. It MUST report timer and event counts, input and output tokens including retries and useful splits by cause.

#### Scenario: Shared assessment cost

- **WHEN** expiry and a milestone share one captured assessment
- **THEN** both triggers have coverage and the cost is counted once under events with missing usage marked unknown

#### Scenario: Idle time accounting

- **WHEN** three compatible slots sit unused for ten seconds with three additional compatible ready lanes
- **THEN** avoidable idle capacity increases by thirty slot-seconds

#### Scenario: Genuine dependency

- **WHEN** all remaining work needs unavailable behavior
- **THEN** the dependency explains unused slots with zero avoidable slot-seconds

### Requirement: Controlled scheduling targets

On a healthy controlled local Host p95 dispatch decision latency SHALL be at most two seconds from compatible availability, reconciliation gaps at most five seconds and p95 review admission at most five seconds from eligibility. The reserved review case MUST also confirm runtime start within five seconds. Milestones MUST initiate assessment immediately and active quiet gaps MUST stay within the configured interval (default 900 seconds).

#### Scenario: Representative workload

- **WHEN** thirteen changes exceed writing capacity
- **THEN** all bounds hold without owner reminders and transient rejections remain visible

### Requirement: Continuous concurrency acceptance

Rollout MUST require a controlled multi-wave test with an independent expected inventory and split opportunities withheld from the initial lane plan. It SHALL fail on any missed later split, missed assessment, unsafe transfer, missed compatible dispatch or unaccounted work.

#### Scenario: Late opportunities

- **WHEN** a later worker result exposes a split under saturation and a subsequent quiet deadline exposes another inside an unchanged section
- **THEN** both splits are discovered at their first applicable assessments and each compatible subset starts at the first safe opportunity while independent work is still running

#### Scenario: Negative controls

- **WHEN** the test disables post-intake decomposition, skips saturated assessments or reuses the first serial explanation on expiry
- **THEN** each mutation fails even if the original queue drains and all declared tasks pass
