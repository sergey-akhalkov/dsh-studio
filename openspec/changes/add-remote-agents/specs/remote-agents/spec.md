# Spec Delta

## Purpose

Lets one quorum-selected lead session delegate work to durable helper sessions on paired PCs and lets a person at any paired PC inspect, reach and continue the current leader and helper sessions.

## ADDED Requirements

### Requirement: One bound lead session per term

At most one lead session SHALL be bound to the active leader lease for a term and epoch. Only that session's orchestration tools may mutate the task board or dispatch work; other sessions on the leader PC and all sessions on other PCs MUST be refused. Only an authenticated human owner may create, bind or replace the lead session.

#### Scenario: Two sessions on the leader PC

- **WHEN** two sessions are open on the active leader PC and only one is bound
- **THEN** only the bound session can call orchestration tools and the other receives a refusal

#### Scenario: Leadership changes

- **WHEN** the lease moves to a new term or leader
- **THEN** the previous binding stops authorizing orchestration until a human binds a session for the new term

#### Scenario: Human creates a lead session remotely

- **WHEN** the owner uses a paired PC to create and bind a lead session on the current leader
- **THEN** that session becomes the only lead session for the current term

#### Scenario: Model tries to bind itself

- **WHEN** a lead or helper model attempts to create, replace or bind the lead session
- **THEN** the attempt is refused because only the human owner interface may perform the binding

### Requirement: Human access to the current leader

Any paired PC's DSH interface SHALL expose the current leader PC, whether a lead session is bound, and access to that session. An authenticated owner MUST be able to open it, send messages and create or bind a lead session on the current leader; after a leader change, access MUST follow the new leader.

#### Scenario: Failover while the owner is on the former leader

- **WHEN** PC-A loses leadership to PC-B
- **THEN** PC-A shows PC-B as the current leader and lets the owner view PC-B's lead session or create and bind one there

#### Scenario: Leader changes while a leader session is open

- **WHEN** leadership changes while the owner is viewing the former leader's session
- **THEN** the old session is shown as no longer orchestrating and access moves to the new leader

#### Scenario: New leader continues from the board

- **WHEN** a lead session is created or bound after failover
- **THEN** it continues from the replicated task board without requiring the old lead conversation

### Requirement: Replicated orchestration board and task lifecycle

Orchestration state SHALL be replicated through the committed cluster log as deterministic commands. It MUST contain tasks, dependencies, assignments, attempts, resource reservations, result references and the lead-session binding, and MUST NOT contain helper transcripts. Task state MUST distinguish accepted, assigned, running, waiting-human, done, stopped and unknown outcomes.

#### Scenario: Leader fails after assigning work

- **WHEN** a leader records an assignment and then fails
- **THEN** a new leader reconstructs the board, assignments and attempts before accepting new work

#### Scenario: Duplicate command arrives

- **WHEN** the same orchestration command is retried after an uncertain response
- **THEN** it is applied once by stable identity and the sender receives the recorded result

#### Scenario: Outcome is unknown

- **WHEN** the worker cannot confirm whether a task finished
- **THEN** the task remains unknown and is never reported as done without reconciliation

### Requirement: Durable helper sessions with follow-up

The orchestrator SHALL let the lead create or reuse a durable DSH helper session on a selected worker, send initial work and later follow-ups to the same session, and stop its current run. Helper sessions MUST survive leader loss and remain accessible to the owner; they are not local DSH subagents and one-shot-only behavior MUST NOT be used.

#### Scenario: Lead sends a follow-up

- **WHEN** the lead sends another prompt to an existing helper
- **THEN** it reaches that same durable session on the worker with its prior context

#### Scenario: Leader fails while a helper works

- **WHEN** the leader loses its lease but the worker and helper session stay available
- **THEN** the helper may finish its current run and the next leader can reconcile and address it

#### Scenario: Owner continues a helper

- **WHEN** the owner opens a helper session and submits a message
- **THEN** the message is delivered to that helper's durable session on its PC

#### Scenario: Stop request

- **WHEN** the lead stops a helper's current run
- **THEN** only that run is stopped and the later queued work is not silently discarded

### Requirement: Explicit parallel placement and worker capacity

The lead SHALL place tasks on different workers in parallel. Each worker MUST enforce a local concurrency limit and exclusive resource reservations such as builds, real-app tests, devices or ports; offline or saturated workers MUST NOT receive work, and initial placement MUST use explicit PC or resource constraints rather than hidden automatic load balancing.

#### Scenario: Parallel tasks on two workers

- **WHEN** the lead has two independent tasks and two available workers
- **THEN** it can assign one task to each worker and both run concurrently

#### Scenario: Exclusive resource is already held

- **WHEN** a second task requests an exclusive resource already reserved on that worker
- **THEN** the worker queues or refuses the second reservation until the first releases it

#### Scenario: Worker is saturated or offline

- **WHEN** a worker is at its concurrency limit or offline
- **THEN** it is not offered for new work and the lead can choose another compatible worker

### Requirement: Workspace and repository isolation

Tasks MUST run in existing workspaces on the worker, and repository tasks MUST use a separate checkout or worktree at a pinned commit. Files MUST NOT be shared or synchronized implicitly between PCs; results return as commits, branches, patches or artifact references, and integration remains serial.

#### Scenario: Two tasks on one repository

- **WHEN** two repository tasks run for the same worker
- **THEN** each uses its own checkout or worktree and neither edits the other's working tree

#### Scenario: Requested workspace is unavailable

- **WHEN** a task names a workspace or path that is not registered and allowed on the worker
- **THEN** the worker refuses the task without creating the directory or changing files

#### Scenario: Results return to the lead

- **WHEN** a worker finishes a repository task
- **THEN** the result exposes its commit, branch, patch or artifact reference for serial integration

### Requirement: Human approval and worker authority

Dangerous helper actions SHALL require human approval unless the worker policy explicitly pre-authorizes them. The worker remains the authority; the lead model MUST NOT approve or reject on the owner's behalf, and a pending request MUST be visible to the human.

#### Scenario: Lead model attempts approval

- **WHEN** the lead model calls an approval endpoint for a helper action
- **THEN** the call is refused because only the human owner may decide

#### Scenario: Human approves inside the helper session

- **WHEN** the owner chooses Allow in the helper's pending approval
- **THEN** the worker admits that action once and the helper continues

#### Scenario: Request is denied or expires

- **WHEN** the owner denies the request or its time expires
- **THEN** the action is not performed and the helper reports the closed or unavailable outcome

### Requirement: Leader failure and task reconciliation

On lease loss, the old lead's orchestration calls MUST be refused and new dispatches MUST stop. Work already running on a worker MAY continue, and a task with unknown outcome MUST NOT be re-run automatically elsewhere. Results MUST carry term and attempt, stale results MUST be rejected, and cancellation MUST finish only after worker confirmation.

#### Scenario: Old leader is partitioned

- **WHEN** the old leader no longer has a majority lease
- **THEN** its orchestration tools stop dispatching new work and any late call is rejected

#### Scenario: New leader reconciles in-flight work

- **WHEN** a new leader takes over a task that may still be running
- **THEN** it queries the worker and records the observed attempt instead of assigning it elsewhere

#### Scenario: Stale attempt result arrives

- **WHEN** a result for an earlier attempt or term arrives after a newer attempt started
- **THEN** the result is rejected as stale and does not alter the current attempt

#### Scenario: Cancellation is acknowledged

- **WHEN** a worker confirms that the named run stopped
- **THEN** the task records a stopped outcome; before confirmation it remains stopping or unknown

### Requirement: Worker-side run limits

Every remote task MUST have a maximum run time and cost budget enforced on the worker even if the lead disappears. When a limit is reached, the worker MUST stop admitting further work for that task and report a terminal outcome that the next lead can reconcile.

#### Scenario: Budget expires while the lead is offline

- **WHEN** the lead is unavailable and a running task reaches its time or cost limit
- **THEN** the worker stops the task and records a terminal outcome without waiting for the lead

#### Scenario: Next leader reads the terminal outcome

- **WHEN** a new leader reconciles a task that hit a worker-side limit
- **THEN** it observes the terminal outcome and does not restart the task automatically

### Requirement: Remote agents section in the lead session

The bound lead session's Session panel SHALL include a `Remote agents` section listing its durable helpers with PC, task, status and elapsed time. It MUST be hidden when no helpers exist, MUST NOT appear for ordinary or helper sessions, and MUST expose pending human attention through the row and the panel's count or island.

#### Scenario: Bound lead session has helpers

- **WHEN** the owner opens the Session panel of the bound lead session
- **THEN** Remote agents lists each helper with its PC, task, status and time

#### Scenario: Ordinary or helper session

- **WHEN** the owner opens the Session panel of an ordinary local session or a helper session
- **THEN** no Remote agents section is shown

#### Scenario: Helpers are empty

- **WHEN** the bound lead session has no helpers
- **THEN** the Remote agents section is hidden

#### Scenario: A helper awaits the human

- **WHEN** a helper has a pending question or approval
- **THEN** its row shows the attention state and the section and panel count include it

### Requirement: Subagent-like drill-in to helper sessions

Activating a Remote agents row SHALL open the helper's durable remote session with its history, pending questions or approvals, composer and a breadcrumb back to the lead. It MAY open in the main area or right sidebar and MUST be the same session shown in Cluster, not a new local subagent.

#### Scenario: Open a helper from Remote agents

- **WHEN** the owner activates a helper row in Remote agents
- **THEN** the helper's remote session view opens with its history and composer

#### Scenario: Breadcrumb returns to the lead

- **WHEN** the owner follows the breadcrumb from the helper session
- **THEN** the lead session view returns with its current session and Remote agents state

#### Scenario: Same helper opened from Cluster

- **WHEN** the owner opens the same helper from the Cluster block
- **THEN** the same remote session view and session identity open

#### Scenario: Remote helper is not in Subagents

- **WHEN** a helper session exists on another PC
- **THEN** it does not appear in the local Subagents catalog or become a local DSH child session

### Requirement: New Session target-PC selection

After Creator mode in the New Session row, the interface SHALL offer a PC selector listing the local PC and paired PCs with availability, leader role and free capacity. Selecting a PC MUST make workspace, branch and worktree controls operate on that PC and route creation of the first prompt to a new ordinary session there; offline PCs MUST be unavailable and the session MUST NOT gain lead authority.

#### Scenario: Create a session on another PC

- **WHEN** the owner selects an online paired PC and submits the New Session form
- **THEN** a new ordinary session is created and receives the first prompt on that PC

#### Scenario: Selected PC is offline

- **WHEN** a paired PC is offline
- **THEN** its option is disabled and cannot be selected for creation

#### Scenario: Leader PC is selected

- **WHEN** the owner chooses the current leader PC in the selector
- **THEN** the new session is ordinary and is not bound as the lead session

#### Scenario: Creation fails

- **WHEN** the selected PC rejects or cannot complete session creation
- **THEN** the error names the cause and next action and the typed draft is preserved for retry

### Requirement: Cluster block in the left sidebar

The left sidebar SHALL provide a `Cluster` block alongside Workspaces. It MUST show the leader PC with the current lead session pinned, other PCs with their active and recent sessions, and online, offline and leader status; it MUST allow collapsing PCs, opening any listed session, and opening New Session with a PC preselected.

#### Scenario: Leader changes

- **WHEN** PC-B replaces PC-A as leader
- **THEN** the pinned lead-session row moves to PC-B and the old lead session remains under PC-A marked as not leading

#### Scenario: Open a session from Cluster

- **WHEN** the owner activates a listed remote session
- **THEN** the same remote session view opens as from Remote agents or direct session navigation

#### Scenario: Create from a PC row

- **WHEN** the owner activates the add-session control on PC-C
- **THEN** New Session opens with PC-C preselected

#### Scenario: Local Workspaces remain

- **WHEN** the Cluster block is present
- **THEN** local Workspaces and their sessions remain available in the sidebar

### Requirement: Offline and no-quorum human states

When a PC cannot reach the cluster or no leader is active, Cluster, target-PC and Remote agents surfaces SHALL state that no leader or PC is reachable. They MUST NOT create a local leader or local proxy session, and MUST return to current-leader behavior after connectivity returns without losing typed drafts.

#### Scenario: No quorum

- **WHEN** no majority exists and a person opens the leader or cluster surfaces
- **THEN** they report that no leader is reachable and disable leader creation locally

#### Scenario: Disconnected former leader

- **WHEN** a former leader PC is isolated from the rest of the cluster
- **THEN** it cannot create a local leader or proxy session and shows the disconnected state

#### Scenario: Connectivity returns

- **WHEN** the former leader reconnects and a new leader is active
- **THEN** its surfaces update to the new leader and preserve any draft input
