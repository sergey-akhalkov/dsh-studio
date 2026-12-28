# Spec Delta

## Purpose

Lets one quorum-selected lead session delegate work to durable helper sessions on paired PCs and lets a person at any paired PC inspect, reach and continue the current leader and helper sessions.

## ADDED Requirements

### Requirement: One bound lead session per term

At most one lead session SHALL be bound to the active leader lease per term and epoch. Only that session's orchestration tools may mutate the task board or dispatch work; other sessions on the leader PC and all sessions on other PCs MUST be refused. Lead-session creation, binding and replacement MUST be authorized by an enrolled owner-device authenticator.

#### Scenario: Two sessions on the leader PC

- **WHEN** two sessions are open on the active leader PC and only one is bound
- **THEN** only the bound session can call orchestration tools and the other receives a refusal

#### Scenario: Leadership changes

- **WHEN** the lease moves to a new term or leader
- **THEN** the previous binding stops authorizing orchestration until a human binds a session for the new term

#### Scenario: Human creates a lead session remotely

- **WHEN** the owner uses a paired PC with a valid owner-device signature to create and bind a lead session on the current leader
- **THEN** that session becomes the only lead session for the current term

#### Scenario: Model, helper or relay node tries to bind

- **WHEN** the lead model, a helper, or a node without a valid owner-device signature attempts to create, replace or bind the lead session
- **THEN** the attempt is refused

### Requirement: Remote-agents owner-device authority

Remotely relayed approvals and answers that release tools, lead-session binding or replacement, and membership, role or revocation changes SHALL require a signature from an enrolled owner-device authenticator with human user verification. Owner signing authority MUST be opt-in per owner UI device regardless of voter or worker role, separate from node pairing, non-exportable, unreadable or unusable by models and helpers, and absent on headless, unattended or helper-only nodes.

#### Scenario: Owner device is enrolled separately

- **WHEN** the owner explicitly enrolls an owner UI device with a platform or hardware authenticator
- **THEN** its public key joins the trusted owner set while pairing or voter/worker role alone grants no owner authority and headless, unattended or helper-only nodes hold no owner signing authority

#### Scenario: Worker PC with owner UI enrolls

- **WHEN** the owner enrolls an authenticator on a paired PC whose cluster role is worker
- **THEN** its public key joins the trusted owner set and that PC can authorize lead binding, administration and remote approvals with user verification like any other owner UI device

#### Scenario: Model or helper tries to sign

- **WHEN** a lead model or helper uses its normal file, shell or computer tools to look for a signing key or a silent signing API
- **THEN** no owner private key or silent signer exists in the Harness home or Host process, and a valid proof cannot be produced without the authenticator's user verification

#### Scenario: Relay or replay cannot alter authority

- **WHEN** a relay alters, reuses or omits a signed proof, or a signer is not in the trusted owner set
- **THEN** the applying node or voter refuses the command and changes nothing

### Requirement: Owner-device enrollment and trust updates

The first owner-device public key SHALL be established only by explicit local confirmation on an unconfigured PC during initial cluster setup and then replicated as the initial owner-trust state. Later owner-device enrollment or removal MUST be a replicated command carrying a valid proof from an already-trusted owner device, verified by every voter; pairing, node role or local admin UI alone MUST NOT grant or alter owner authority.

#### Scenario: First owner device bootstrap

- **WHEN** the owner enables cluster setup on an unconfigured PC and explicitly confirms local authenticator enrollment
- **THEN** that public key becomes the initial replicated owner trust, with no remote bootstrap path

#### Scenario: Add a second owner device

- **WHEN** an already-trusted owner device signs a replicated command adding another device's public key
- **THEN** every voter verifies and applies the owner-trust update once, and the new device can sign with user verification

#### Scenario: Self-enrollment without an existing owner

- **WHEN** a paired PC, node or local admin UI without proof from an already-trusted owner device tries to add or remove an owner key
- **THEN** the change is refused and owner trust is unchanged

#### Scenario: Revoke an owner device

- **WHEN** an already-trusted owner device signs a replicated command removing another owner key
- **THEN** the key is removed from trust once and later signatures from it are refused

#### Scenario: Stable authenticator origin

- **WHEN** an authenticator registration or assertion comes from a relying-party ID or origin different from the profile's configured DSH owner-authority origin
- **THEN** it is refused rather than creating or accepting a second credential, and enrollment uses the stable origin shared by desktop, web dev and installed hosts

### Requirement: Owner-device loss recovery limit

Losing all trusted owner devices SHALL leave no remote recovery path; normal enrollment and administration MUST NOT proceed until every voter is reset locally and the cluster is rebootstrapped from an unconfigured state.

#### Scenario: All owner devices are lost

- **WHEN** no trusted owner device remains
- **THEN** normal enrollment and administration cannot proceed until each voter is reset locally and the cluster is rebootstrapped from an unconfigured state, with no remote recovery path

### Requirement: Replicated owner decisions

For replicated remote-agents decisions (membership, roles, revocation, owner-device enrollment or removal, lead binding or replacement), the signed proof and authorization context MUST be in the replicated command and verified deterministically by every voter before apply. Trusted owner keys and consumed proof ids MUST remain in replicated state across failover and restart.

#### Scenario: Replicated role or membership change

- **WHEN** a proof-carrying role or membership command is proposed
- **THEN** every voter verifies the proof and applies it once, and only trusted nodes receive the resulting roster updates

#### Scenario: Revoked node does not receive updates

- **WHEN** the owner revokes a node
- **THEN** the node is removed from trust and receives no further roster updates or work, only a terminal rejection on its next contact

#### Scenario: Leader or follower tampers with a command

- **WHEN** a leader proposes a membership or binding command with a missing or altered proof
- **THEN** every voter rejects it and no replicated state changes

#### Scenario: Failover and replay

- **WHEN** a leader fails or restarts after proposing a proof-carrying command, or an old command is replayed
- **THEN** voters verify it once and consumed proof ids in replicated state prevent a second application

### Requirement: Proof freshness and deterministic verification

The proposing leader SHALL check a proof's freshness against current time and the trusted owner key against current state before admitting a replicated command; voters MUST NOT reject the committed command for wall-clock expiry and MUST deterministically verify its signature, action, target, payload hash, owner trust at that log position and unconsumed proof id. A worker receiving a relayed decision SHALL check freshness and owner trust once at ingress and consume the proof durably.

#### Scenario: Proof expires after admission

- **WHEN** a leader admits a fresh proof, fails before commit, and the command commits after expiry or with voter clocks ahead
- **THEN** the new leader commits it once and voters do not reject it for wall-clock expiry

#### Scenario: Clock skew across voters

- **WHEN** voters' clocks differ from the proposer or from each other
- **THEN** the verification outcome depends only on the admitted proof and replicated state, not on local wall time

#### Scenario: Expired proof at ingress

- **WHEN** an already-expired proof reaches the proposing leader or a worker for a relayed decision
- **THEN** ingress refuses it and no state changes

#### Scenario: Replay after restart

- **WHEN** an applied proof is replayed after restart or failover
- **THEN** its consumed proof id in replicated state rejects it even if its expiry time has passed

### Requirement: Local worker approval authority

A worker's local owner UI MAY decide its local approvals by local OS/user authority without remote proof or owner signing authority; remotely relayed decisions MUST carry owner-device proof.

#### Scenario: Local worker decision

- **WHEN** the local owner UI on a worker approves an action at that worker
- **THEN** the worker admits that local decision without needing a remote proof

### Requirement: Worker owner-trust freshness

Before accepting a remotely relayed decision, a worker SHALL verify it against an owner-trust revision confirmed by the active quorum within the configured maximum staleness. When the worker is partitioned, cannot confirm current trust, or detects a newer trust revision, it MUST fail closed for remote decisions while local owner UI authority remains available.

#### Scenario: Revoked owner key before worker sync

- **WHEN** an owner key was revoked before the worker's last trust sync and the worker later receives a decision signed by that key
- **THEN** the worker refreshes or refuses the decision and does not apply it

#### Scenario: Partitioned worker has stale trust

- **WHEN** a worker cannot confirm current owner trust within the configured staleness bound
- **THEN** it refuses remotely relayed decisions while local owner UI approvals remain available

### Requirement: Human access to the current leader

Any paired PC's DSH interface SHALL expose the current leader PC, whether a lead session is bound, and access to that session. An owner MUST be able to open and send to that session; with an enrolled owner-device authenticator, an owner MUST be able to create or bind a lead session on the current leader. Replacing an existing lead binding MUST require explicit confirmation naming it, and access MUST follow a leader change.

#### Scenario: Failover while the owner is on the former leader

- **WHEN** PC-A loses leadership to PC-B
- **THEN** PC-A shows PC-B as the current leader and lets the owner view PC-B's lead session or, with an enrolled owner device, create and bind one there

#### Scenario: Replacing an existing lead session

- **WHEN** a lead binding already exists and the owner chooses to replace it
- **THEN** the interface names the current leader and session, requires confirmation, and a cancel or missing valid owner-device signature changes nothing

#### Scenario: New leader continues from the board

- **WHEN** a lead session is created or bound after failover
- **THEN** it receives a board summary and unresolved attention items from replicated state without requiring the old lead conversation

### Requirement: Remote lead-session view

Opening the current leader from another PC SHALL show a full plugin-owned lead-session view with live history, composer, pending questions or approvals, task-board summary and attention, a Remote agents section and return navigation. On the leader PC the same lead session uses the native Session panel activity; the remote view MUST present the same session identity and data.

#### Scenario: Owner opens the leader from another PC

- **WHEN** the owner opens PC-B's lead session from PC-A
- **THEN** the view shows its history and composer, allows an authorized message, and offers return navigation

#### Scenario: Remote view shows Remote agents

- **WHEN** the leader session viewed from another PC has helpers
- **THEN** the remote lead-session view includes the Remote agents section with the same helper data as the leader PC

#### Scenario: Reconnect preserves the view

- **WHEN** the connection to the leader drops and returns while the owner views or types in the lead session
- **THEN** the view resumes from its event cursor and the typed draft is preserved

### Requirement: Replicated orchestration board and task lifecycle

Orchestration state SHALL be replicated through the committed cluster log as deterministic commands. It MUST contain tasks, dependencies, assignments, attempts, resource reservations, result references and the lead-session binding, and MUST NOT contain helper transcripts. Task state MUST distinguish blocked, accepted, assigned, running, waiting-human, done, stopped and unknown outcomes.

#### Scenario: Leader fails after assigning work

- **WHEN** a leader records an assignment and then fails
- **THEN** a new leader reconstructs the board, assignments and attempts before accepting new work

#### Scenario: Duplicate command arrives

- **WHEN** the same orchestration command is retried after an uncertain response
- **THEN** it is applied once by stable identity and the sender receives the recorded result

#### Scenario: Outcome is unknown

- **WHEN** the worker cannot confirm whether a task finished
- **THEN** the task remains unknown and is never reported as done without reconciliation

### Requirement: Task dependency graphs

The lead SHALL be able to add and remove dependency edges between tasks. Self, unknown and cyclic edges MUST be rejected; a task with unfinished prerequisites MUST stay blocked and MUST NOT be assigned or started. A stopped or unknown prerequisite MUST keep dependents blocked until reconciled or the edge is removed.

#### Scenario: Cycle is rejected

- **WHEN** adding an edge would make a task depend on itself through a cycle
- **THEN** the command is rejected and the dependency graph is unchanged

#### Scenario: Dependent task waits for prerequisites

- **WHEN** a task has an unfinished prerequisite
- **THEN** the task stays blocked and cannot be assigned or started

#### Scenario: Prerequisite finishes

- **WHEN** all prerequisites of a blocked task reach done
- **THEN** the task becomes ready and may be assigned without running automatically

#### Scenario: Prerequisite stops or is unknown

- **WHEN** a prerequisite is stopped or its outcome is unknown
- **THEN** dependents remain blocked until the prerequisite is reconciled or the dependency edge is explicitly removed

#### Scenario: Dependency added to a running or done task

- **WHEN** adding a dependency edge would make a running or done task depend on another task
- **THEN** the command is refused and the dependency graph is unchanged

#### Scenario: Lead inspects graph state

- **WHEN** the lead reads task status
- **THEN** the result shows dependencies, blocked state and unsatisfied prerequisites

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

- **WHEN** two repository tasks run on the same worker
- **THEN** each uses its own checkout or worktree and neither edits the other's working tree

#### Scenario: Requested workspace is unavailable

- **WHEN** a task names a workspace or path that is not registered and allowed on the worker
- **THEN** the worker refuses the task without creating the directory or changing files

#### Scenario: Results return to the lead

- **WHEN** a worker finishes a repository task
- **THEN** the result exposes its commit, branch, patch or artifact reference for serial integration

### Requirement: Human approval and worker authority

Dangerous helper actions SHALL require either a local owner-UI decision on the worker, a decision carrying a valid enrolled owner-device signature, or explicit worker policy that pre-authorizes them. The worker remains the authority; the lead model, helper and relay nodes MUST NOT approve or reject on the owner's behalf, and pending requests MUST be visible.

#### Scenario: Lead model attempts approval

- **WHEN** the lead model calls an approval endpoint for a helper action
- **THEN** the call is refused because it has no valid owner-device signature or local owner-UI authority

#### Scenario: Relay node forwards an unproven decision

- **WHEN** the leader node relays a decision without a valid owner-device signature
- **THEN** the worker refuses it and leaves the request pending

#### Scenario: Local worker owner decides

- **WHEN** the local owner UI on a worker approves an action at that worker
- **THEN** the worker admits the local decision without requiring a remote proof

#### Scenario: Human approves inside the helper session

- **WHEN** the owner chooses Allow in the helper's pending approval using an enrolled owner-device authenticator
- **THEN** the worker verifies the owner-device signature, admits that action once and the helper continues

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

### Requirement: Remote agents in lead-session views

The bound lead session's Session panel and the remote lead-session view on another PC SHALL include Remote agents listing its helpers with PC, task, status and time. It MUST be hidden when no helpers exist or the cluster is not configured, MUST NOT appear for ordinary or helper sessions, and MUST expose pending attention through the row and count or island.

#### Scenario: Bound lead session has helpers

- **WHEN** the owner opens the Session panel of the bound lead session on the leader PC
- **THEN** Remote agents lists each helper with its PC, task, status and time

#### Scenario: Remote lead view has helpers

- **WHEN** the owner opens the same lead session from another PC
- **THEN** its Remote agents section shows the same helper rows and attention state

#### Scenario: Ordinary or helper session

- **WHEN** the owner opens the Session panel of an ordinary local session or a helper session
- **THEN** no Remote agents section is shown

#### Scenario: Helpers are empty or cluster unconfigured

- **WHEN** the bound lead session has no helpers or the cluster is unconfigured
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
- **THEN** the lead-session view returns with its current data and Remote agents state

#### Scenario: Same helper opened from Cluster

- **WHEN** the owner opens the same helper from the Cluster block
- **THEN** the same remote session view and session identity open

#### Scenario: Remote helper is not in Subagents

- **WHEN** a helper session exists on another PC
- **THEN** it does not appear in the local Subagents catalog or become a local DSH child session

### Requirement: New Session target-PC selection

After Creator mode in the New Session row, a configured cluster's interface SHALL offer a PC selector listing the local and paired PCs with availability, leader role and free capacity. Selecting another PC MUST use target-aware workspace, branch and worktree controls and route creation and first prompt to a new ordinary session there; offline PCs MUST be unavailable and the session MUST NOT gain lead authority.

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

#### Scenario: No paired PCs

- **WHEN** the cluster is configured but has no other paired PC
- **THEN** the selector offers only the local PC and states that no other PCs are paired

### Requirement: Cluster block in the left sidebar

The left sidebar SHALL provide a Cluster block alongside Workspaces when the cluster is configured. It MUST show the leader PC with the current lead session pinned, other PCs with active and recent sessions and status, allow collapsing, opening sessions, and preselecting a PC in New Session; local Workspaces MUST stay usable.

#### Scenario: Leader changes

- **WHEN** PC-B replaces PC-A as leader
- **THEN** the pinned lead-session row moves to PC-B and the old lead session remains under PC-A marked as not leading

#### Scenario: Open a session from Cluster

- **WHEN** the owner activates a listed remote session
- **THEN** the same remote-session view opens as from Remote agents or direct session navigation

#### Scenario: Create from a PC row

- **WHEN** the owner activates the add-session control on PC-C
- **THEN** New Session opens with PC-C preselected

#### Scenario: Local Workspaces remain

- **WHEN** the Cluster block is present
- **THEN** local Workspaces and their sessions remain available in the sidebar

### Requirement: Cluster administration and pairing surface

The Remote agents admin surface SHALL provide cluster enable or disable, this PC's node id and fingerprint, owner-device authenticator enrollment, pending join requests with approve or deny and matching-code confirmation, trusted-node roles, trusted owner devices, and revoke with confirmation. It MUST show expired, failed, unreachable, and authenticator-unavailable, unsupported, cancelled or timed-out states and refuse operations to non-owner peers or model sessions.

#### Scenario: Enable cluster setup

- **WHEN** the owner enables cluster setup on an unconfigured PC
- **THEN** the PC shows its identity fingerprint and starts only the configured local cluster service

#### Scenario: Enroll an owner device

- **WHEN** the owner enrolls an owner device on this UI
- **THEN** the private key stays non-exportable and node pairing or voter/worker role alone grants no owner authority

#### Scenario: Authenticator is unavailable

- **WHEN** no compatible authenticator is available, the owner cancels verification, or the prompt times out
- **THEN** enrollment or signing ends without changing trust and the surface offers retry or another compatible authenticator

#### Scenario: Approve a joining PC

- **WHEN** the owner confirms matching fingerprints on the trusted PC and the joining PC
- **THEN** the joining PC appears in the trusted roster with the selected role

#### Scenario: Reject or lose a join request

- **WHEN** a request has a mismatched code, is denied, expires or fails mid-exchange
- **THEN** the request closes with a named outcome and no node is added

#### Scenario: Change a node role

- **WHEN** the owner changes a trusted node's voter or worker role
- **THEN** the roster changes only after confirmation and trusted nodes receive the updated membership state

#### Scenario: Revoke a node

- **WHEN** the owner confirms revoking a node
- **THEN** it is removed from trust, receives no further roster updates or work, and gets only a terminal rejection on its next contact

#### Scenario: Non-owner tries administration

- **WHEN** a model session, helper or non-owner peer calls the admin surface
- **THEN** the request is refused without changing cluster configuration

### Requirement: Cluster activation states

The plugin SHALL distinguish disabled, unconfigured and configured states. Disabled: no network listener, discovery, main-shell selector, Cluster block or Remote agents section. Enabled/unconfigured: admin setup page is available, with no network or main-shell cluster UI. Configured: cluster starts and the three main-shell components appear with their empty, loading and offline states.

#### Scenario: Setup default is disabled

- **WHEN** the remote-agents bundle is installed with its default off state
- **THEN** it opens no network listener, advertises nothing and adds none of the three main-shell components

#### Scenario: Plugin enabled before cluster setup

- **WHEN** the owner enables the bundle but has not enabled cluster setup
- **THEN** the admin setup page is available and no network or main-shell cluster components appear

#### Scenario: Cluster is configured

- **WHEN** cluster setup is enabled and the PC has its identity
- **THEN** the cluster service starts and the three UI components become available in their specified states

#### Scenario: Cluster is disabled again

- **WHEN** the owner disables cluster setup
- **THEN** the cluster service stops and the three main-shell components are removed

### Requirement: Offline and no-quorum human states

When a paired PC cannot reach the cluster or no leader is active, Cluster, target-PC and lead or helper session surfaces SHALL state the unavailable state. They MUST NOT create a local leader or proxy session, and MUST follow the current leader and preserve typed drafts after connectivity returns.

#### Scenario: No quorum

- **WHEN** no majority exists and a person opens the leader or cluster surfaces
- **THEN** they report that no leader is reachable and disable leader creation locally

#### Scenario: Disconnected former leader

- **WHEN** a former leader PC is isolated from the rest of the cluster
- **THEN** it cannot create a local leader or proxy session and shows the disconnected state

#### Scenario: Connectivity returns

- **WHEN** the former leader reconnects and a new leader is active
- **THEN** its surfaces update to the new leader and preserve any typed input

#### Scenario: Target-PC draft loses its PC

- **WHEN** the selected target PC becomes offline or no quorum exists while a New Session draft is open
- **THEN** creation is disabled, the draft is preserved, and the PC is selectable again after reconnect

#### Scenario: Helper view loses connection

- **WHEN** a helper-session view loses connection to its PC
- **THEN** it shows the unavailable state, preserves the typed draft, and resumes from its event cursor after reconnect
