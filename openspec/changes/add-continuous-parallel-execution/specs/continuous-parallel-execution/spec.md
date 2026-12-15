## Purpose

Keep authorized work moving across one or more changes by filling compatible capacity, resolving blockers and preserving ownership through interruption.

## ADDED Requirements

### Requirement: Verified execution capabilities

The setup SHALL enable continuous execution by default only after isolated DSH capability checks and acceptance pass. A Host missing a required capability MUST withhold the affected operation and report the limitation.

#### Scenario: Unsupported unattended refill

- **WHEN** a controlled child finishes while its parent waits and the Host cannot activate a successor without a lead tool call
- **THEN** the probe fails and unattended refill is not advertised or enabled on that basis

### Requirement: Automatic scope registration

An eligible implementation request SHALL register its authorized scope and completion boundary before substantive managed writes without waiting for goal adoption, a checkpoint or an owner reminder.

#### Scenario: Ordinary implementation

- **WHEN** the owner requests implementation of one change without orchestration instructions
- **THEN** the accepted change enters planning before its first implementation edit

#### Scenario: Missing registration

- **WHEN** an implementation entry point attempts a managed write without an accepted scope
- **THEN** the Host withholds the write and directs the agent to register the scope

### Requirement: Independent scope authority

Before the first registration the Host MUST derive an authorization record from an unambiguous direct owner request, a user-selected structured action or an authenticated clarification. It SHALL bind the source event, root session, workspace, repository, scope revision, allowed units and paths, completion boundary and delegation restrictions. Model input and repository discovery alone MUST NOT grant authority.

#### Scenario: Explicit request

- **WHEN** a direct owner request unambiguously selects implementation of one approved change
- **THEN** the Host binds that change, its verified plan scope and the implementation boundary without requesting an orchestration decision

#### Scenario: Ambiguous scope

- **WHEN** a request leaves the authorized targets or write boundary unresolved
- **THEN** the Host withholds affected writes and launches until an authenticated owner clarification resolves the ambiguity and independent authorized work continues

### Requirement: Scope revision boundaries

The scheduler MUST bind work to the accepted inventory and its revision. Only an authorized scope change may add work or extend the completion boundary.

#### Scenario: Snapshot of active changes

- **WHEN** the owner requests all active changes and another change appears after inventory
- **THEN** the new change stays outside the execution

#### Scenario: Late plan

- **WHEN** a planner returns a result for a superseded scope revision
- **THEN** the scheduler discards its proposed assignments and reconciles current work

### Requirement: Execution restrictions

The scheduler SHALL respect read-only, sequential and delegation restrictions and MUST preserve existing approvals and stricter job limits.

#### Scenario: Exploration

- **WHEN** the request is limited to exploration
- **THEN** no implementation worker, writing worktree or implementation edit is created

#### Scenario: Sequential task

- **WHEN** the owner requires one agent or a localized task has no independent work
- **THEN** the lead can finish without a delegation wave

#### Scenario: Restricted operations

- **WHEN** a planner requests publication or an unapproved destructive operation
- **THEN** the scheduler grants no permission and continues unrelated authorized work

### Requirement: Complete work accounting

The scheduler SHALL associate every unfinished unit and task with known work, active planning or a concrete waiting reason. Each planned unit SHALL retain one accountable owner across its independent lanes.

#### Scenario: Incomplete plan

- **WHEN** a plan covers only two of six remaining tasks
- **THEN** the other four remain visible for planning and the unit cannot complete

### Requirement: Incremental parallel planning

The scheduler SHALL use available bounded read-only planning capacity across units lacking current plans and validate each result independently against task membership, revisions, paths and prerequisites.

#### Scenario: Independent results

- **WHEN** one validated unit has ready work while another planner is still active
- **THEN** the ready work enters scheduling without waiting for the remaining planner

#### Scenario: Invalid proposal

- **WHEN** a planner proposes an out-of-scope path or an unknown dependency
- **THEN** the affected assignment is withheld with the reason and independent valid work remains eligible

### Requirement: Dependency release

The scheduler SHALL release work on its actual verified prerequisites and distinguish a committed contract available to a worker from a completed implementation.

#### Scenario: Early contract

- **WHEN** a contract is present in the checkout revision and two consumers require only its interface while a third requires running behavior
- **THEN** the first two become eligible and the third waits for the implementation

#### Scenario: Local-only contract

- **WHEN** the lead has edited the contract but the worker's checkout cannot see it
- **THEN** the dependent work remains blocked

### Requirement: Work-conserving dispatch

On a plan, dependency, capacity, worker, review or integration event the Host SHALL admit compatible ready work until no additional authorized lane fits. It MUST NOT wait for a lead tool call, checkpoint or unrelated assignment to finish.

#### Scenario: Single change

- **WHEN** six independent writing lanes are ready with six compatible slots
- **THEN** all six are admitted in the same pass before awaiting any worker result

#### Scenario: Continuous refill

- **WHEN** a worker exits while the lead waits and another compatible lane is ready
- **THEN** the Host initiates the next assignment without waiting for the wave to finish

### Requirement: Repository writing capacity

The scheduler SHALL count reserved and active writing slots once across participating sessions sharing a Git common directory. It MUST respect the configured limit and available capacity. Read-only planning and review activity MUST NOT claim writing slots.

#### Scenario: Concurrent scopes

- **WHEN** two executions share a limit of eight with six active writers and one pending writing reservation
- **THEN** at most one additional writer is admitted across both executions

### Requirement: Verified capacity wait

The Host SHALL classify an otherwise ready lane as `capacity_wait` only while its authenticated queue entry matches the active execution, owner session, scope revision, lane fingerprint and current saturated capacity. A wait MUST retain the unfinished work without claiming a worker, reservation, dependency, remedy or completion.

#### Scenario: Ninth ready lane

- **WHEN** eight active writers occupy all eight slots and a ninth independent lane is ready
- **THEN** the ninth lane remains queued with a verified capacity reason and consumes no slot

#### Scenario: Slot released after turn close

- **WHEN** a writer releases a compatible slot after a valid intermediate close with one queued lane
- **THEN** the Host invalidates the wait and initiates that lane exactly once without a new lead call or owner reminder

#### Scenario: Invalid wait

- **WHEN** the execution changes revision, the lane changes fingerprint or compatible capacity is free
- **THEN** the old wait cannot defer admission or excuse missing assignment evidence

### Requirement: Exclusive assignment reservation

Before dispatch the Host MUST exclusively reserve the lane and compatible write scope, prepare a sibling worktree at the authorized revision and obtain the existing root reservation. It MUST refuse conflicting or unverifiable reservations.

#### Scenario: Competing sessions

- **WHEN** two sessions request the same lane or overlapping write paths in different worktrees
- **THEN** one assignment proceeds and the other retains an observable conflict

#### Scenario: Occupied destination

- **WHEN** the proposed worktree already contains unrelated work
- **THEN** the launcher preserves it and starts no writer there

### Requirement: Confirmed activation

The scheduler SHALL persist assignment intent before submission and bind confirmed execution to the observed child, parent, attempt, lane fingerprint and reserved working directory.

#### Scenario: Unconfirmed submission

- **WHEN** the provider has accepted a request but a matching child has not been confirmed
- **THEN** the assignment remains pending and supplies no live-worker evidence

### Requirement: Event reconciliation

The Host SHALL reconcile missed or duplicate events against current authorization, assignments, runtime observations, Git and review evidence. Reconciliation MUST NOT repeat a settled side effect.

#### Scenario: Lost end event

- **WHEN** a completion event is missed and the runtime confirms the worker ended
- **THEN** the next reconciliation reconsiders its work and capacity

#### Scenario: Duplicate completion

- **WHEN** two listeners report the same completed integration
- **THEN** the target revision is reconciled and the integration is not repeated

### Requirement: Bottleneck detection

The scheduler SHALL record material obstacles with a stable cause, affected lanes, age and last confirmed progress. It SHALL investigate unused capacity when substantial work remains without an adequate decomposition.

#### Scenario: Undiscovered parallel work

- **WHEN** one large lane remains and no current analysis explains why spare capacity cannot be used
- **THEN** the scheduler requests bounded read-only decomposition and suppresses duplicate investigations of unchanged state

#### Scenario: Dependency cycle

- **WHEN** unfinished lanes wait on one another in a cycle
- **THEN** the scheduler identifies the cycle for analysis and keeps unrelated work runnable

### Requirement: Outcome-based remedies

The scheduler SHALL initiate an authorized remedy for a material bottleneck and check its expected release condition. Ineffective attempts MUST cause reconsideration without resetting the cause's age.

#### Scenario: Contract extraction

- **WHEN** several lanes await an interface that can be isolated
- **THEN** the scheduler prioritizes contract preparation and keeps the cause open until the required revision is available

#### Scenario: Failed remedy

- **WHEN** a remedial assignment finishes without releasing the blocked lanes
- **THEN** the scheduler records the ineffective attempt and evaluates another route rather than repeating the same investigation

### Requirement: Recoverable ownership

The scheduler SHALL preserve outstanding obligations, worktree contents and verified progress across interruption. It MUST reconcile prior attempts and current authorization before bounded continuation or reassignment.

#### Scenario: Context exhaustion

- **WHEN** a worker exits with unfinished tasks and a confirmed worktree
- **THEN** a permitted continuation or successor receives the verified revision, remaining tasks, evidence and next action

#### Scenario: Crash during activation

- **WHEN** the Host restarts after submission but cannot establish whether the child is alive
- **THEN** the assignment remains reserved in recovery and no replacement writer starts solely because time elapsed

#### Scenario: Retry limit

- **WHEN** permitted recovery attempts are exhausted
- **THEN** the affected lane reports the unresolved failure and independent safe work continues

### Requirement: Stop precedence

An accepted stop MUST durably disable new execution actions, request cancellation of owned active operations where supported and preserve existing work. No late event or restart may reopen that execution.

#### Scenario: Stop races with dispatch

- **WHEN** the user stops execution while a reservation is preparing and a review is due
- **THEN** no new worker, retry, review or integration starts after the stop is accepted

#### Scenario: Late result

- **WHEN** a stopped worker reports success after recovery
- **THEN** the observation cannot resume execution or grant a successor ownership

### Requirement: Coordinated integration

The scheduler SHALL serialize integration per authorized target and defer operations that would invalidate live review inputs or interrupt a live reviewer.

#### Scenario: Concurrent deliveries

- **WHEN** two verified lanes are ready for the same target
- **THEN** one integrates at a time while unrelated compatible work continues

#### Scenario: Live fallback

- **WHEN** a review uses live files and a planned write or build would disrupt it
- **THEN** the conflicting operation waits for safe inputs or settlement

### Requirement: Evidence-bound completion

The scheduler MUST verify every obligation at the accepted completion boundary against authoritative evidence before declaring completion. It MUST leave out-of-scope actions unexecuted.

#### Scenario: Stale integration check

- **WHEN** the integrated revision changes after the final gate
- **THEN** the earlier gate cannot complete the new revision

#### Scenario: Implementation boundary

- **WHEN** implementation and its required checks finish without authorization to archive or merge
- **THEN** the execution can complete without archiving or merging

#### Scenario: Missing evidence

- **WHEN** a worker reports completion while a required approval is missing
- **THEN** the unit remains unfinished with the missing obligation identified

### Requirement: Scheduling measurements

The Host SHALL measure decision latency separately from worktree preparation and provider startup, track avoidable idle slot-seconds and report review and integration wait, retries and scope coverage.

#### Scenario: Idle time accounting

- **WHEN** three compatible slots remain unused for ten seconds while three additional compatible lanes are ready
- **THEN** avoidable idle capacity increases by thirty slot-seconds

#### Scenario: Genuine dependency

- **WHEN** all remaining work needs an unavailable implementation
- **THEN** unused slots are explained by that dependency and accrue no avoidable slot-seconds

### Requirement: Controlled scheduling targets

On a healthy local Host with a controlled runtime the scheduler SHALL achieve p95 decision latency at most two seconds after capacity becomes available, reconcile at least every five seconds and achieve p95 review admission latency at most five seconds after eligibility.

#### Scenario: Representative workload

- **WHEN** a controlled thirteen-change fixture exceeds the available writing slots
- **THEN** the measured decision and review admission percentiles and reconciliation intervals meet their bounds without owner scheduling reminders
