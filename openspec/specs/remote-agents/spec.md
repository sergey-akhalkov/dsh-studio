# remote-agents Specification

## Purpose

Lets a person at any paired PC create, open and work in ordinary DSH sessions on other paired PCs in the native Workspaces and Conversation, while one quorum-selected lead session delegates work to durable helper sessions on worker PCs and the same mesh provides owner verification and administration.

## Requirements

### Requirement: One bound lead session per term

At most one lead session SHALL be bound to the active leader lease per term and epoch. Only that session's orchestration tools may mutate the task board or dispatch work; other sessions on the leader PC and all sessions on other PCs MUST be refused. Lead-session creation, binding and replacement MUST be authorized by an enrolled owner-device authenticator.

#### Scenario: Two sessions on the leader PC

- **WHEN** two sessions are open on the active leader PC and only one is bound
- **THEN** only the bound session can call orchestration tools and the other receives a refusal

#### Scenario: Leadership changes

- **WHEN** the lease moves to a new term or leader
- **THEN** the previous binding stops authorizing orchestration until a human binds a session for the new term

#### Scenario: Human binds a lead session from another PC

- **WHEN** the owner uses a paired PC with a valid owner-device signature to bind an existing session on the current leader
- **THEN** that session becomes the only lead session for the current term

#### Scenario: Model, helper or relay node tries to bind

- **WHEN** the lead model, a helper, or a node without a valid owner-device signature attempts to create, replace or bind the lead session
- **THEN** the attempt is refused

### Requirement: Remote-agents owner-device authority

Remotely relayed approvals and answers that release tools, lead-session binding or replacement, and membership, role or revocation changes SHALL require a signature from an enrolled owner-device authenticator with human user verification. Owner signing authority MUST be opt-in per owner UI device regardless of voter or worker role, separate from node pairing, non-exportable, unusable by models and helpers, and absent on headless or helper-only nodes.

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

### Requirement: Plugin-owned loopback owner verification

Each owner UI PC SHALL serve a fixed localhost origin (default `http://localhost:47823`, RP ID `localhost`, configurable only before enrollment) from the Host. The Host MUST issue single-use challenge-bound request ids, verify WebAuthn registration and assertion data itself, and store only the public key and credential metadata. No private key may enter the Harness home, Host process or model-accessible files. Unavailable verification or origin mismatch MUST fail closed with an explicit state.

#### Scenario: Fixed loopback origin

- **WHEN** the owner enrolls an authenticator through the plugin's loopback owner page
- **THEN** the Host verifies the registered credential against the configured fixed origin and stores only its public key and metadata

#### Scenario: Origin changes after enrollment

- **WHEN** a registration or assertion arrives from an origin or RP ID different from the configured fixed origin for an existing credential
- **THEN** it is refused and requires fresh enrollment rather than creating or accepting a second credential

#### Scenario: Owner page is unavailable

- **WHEN** the configured port is busy, no system browser is available, the authenticator is unsupported, or the owner cancels or times out
- **THEN** enrollment or the remote action ends with a named unavailable state and changes no trust or action state

#### Scenario: Verification data does not match

- **WHEN** a registration or assertion has a wrong challenge, origin, RP ID hash, a missing user-presence or user-verification flag, or a tampered COSE public key
- **THEN** the Host refuses it and changes no trust or action state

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

- **WHEN** an authenticator registration or assertion comes from a relying-party ID or origin different from the PC's configured plugin loopback owner origin
- **THEN** it is refused rather than creating or accepting a second credential, and enrollment uses the fixed loopback origin rather than any DSH page origin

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

Any paired PC's interface SHALL expose the current leader PC, whether a lead session is bound, and access through the leader PC's Workspaces and session rows. An owner MUST be able to open and send to that session and, with an enrolled owner-device authenticator, bind or replace a lead session. Replacing a binding MUST require explicit confirmation naming it, and access MUST follow a leader change.

#### Scenario: Failover while the owner is on the former leader

- **WHEN** PC-A loses leadership to PC-B
- **THEN** PC-A shows PC-B as the current leader in Workspaces and lets the owner open PC-B's lead session or, with an enrolled owner device, bind one there

#### Scenario: Replacing an existing lead session

- **WHEN** a lead binding already exists and the owner chooses to replace it
- **THEN** the interface names the current leader and session, requires confirmation, and a cancel or missing valid owner-device signature changes nothing

#### Scenario: New leader continues from the board

- **WHEN** a lead session is created or bound after failover
- **THEN** it receives a board summary and unresolved attention items from replicated state without requiring the old lead conversation

### Requirement: Remote lead-session view

Opening the current leader from another PC SHALL open the real remote session in the stock native Conversation and Session panel through the remote session bridge, with live history, composer, pending questions or approvals, Environment, Subagents, the relation section and native navigation. The bridged view MUST present the same session identity and data from the owning Host read model as on the leader PC.

#### Scenario: Owner opens the leader from another PC

- **WHEN** the owner opens PC-B's lead session from PC-A
- **THEN** the view shows its history and composer, allows an authorized message, and offers return navigation

#### Scenario: Bridged Conversation shows the lead relation section

- **WHEN** the leader session viewed from another PC has helpers
- **THEN** the bridged native Session panel includes the `Remote subordinary agents` section with the same helper data as the leader PC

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

### Requirement: Remote lead and helper relation sections

A lead session's Session panel SHALL include `Remote subordinary agents` after `Subagents`, listing its helpers and their attention. A helper session's panel SHALL include `Lead agent` after `Subagents`. Local and bridged remote sessions MUST get these sections through two `sessionPanelActivities` sources and Host data. Default orders are 210 and 211 while remaining user-reorderable. Empty sections MUST hide, and ordinary sessions MUST NOT show either section.

#### Scenario: Local lead session has remote helpers

- **WHEN** the owner opens the native Session panel of a local lead session that has remote helpers
- **THEN** `Remote subordinary agents` appears after `Subagents` with each helper's PC, task, status and time

#### Scenario: Helper session shows its lead

- **WHEN** the owner opens a helper session's Session panel on its own PC or through the bridged remote Conversation
- **THEN** `Lead agent` appears after `Subagents` and opens the related lead session

#### Scenario: Ordinary session

- **WHEN** the owner opens an ordinary local or remote session
- **THEN** neither relation section is shown

#### Scenario: Helpers are empty or cluster unconfigured

- **WHEN** a lead session has no helpers or the cluster is not configured
- **THEN** the relation sections are hidden

#### Scenario: User reorders sections

- **WHEN** the user reorders the Session panel sections
- **THEN** the relation sections remain available at their user-chosen position rather than forcing the default order

#### Scenario: A helper awaits the human

- **WHEN** a helper has a pending question or approval
- **THEN** its row shows the attention state and the section and panel count include it

### Requirement: Ordinary remote sessions from any paired PC

Any paired PC SHALL create and work in ordinary DSH sessions on any other paired PC through native Workspaces and Conversation, using only that PC's registered workspaces; manual remote workspace add/edit/delete is forbidden. New Session follows native blank-reuse and draft flow, continues the active remote workspace when no folder is chosen (otherwise local), and needs no lead binding, board task or budget. Sessions stay real on the owning Host.

#### Scenario: Create a session in a remote workspace

- **WHEN** the owner chooses the native New Session action on an online PC's registered workspace from another PC
- **THEN** a real DSH session is created in that workspace on the owning Host and opens in the native Conversation with its draft preserved

#### Scenario: Reuse a remote blank session

- **WHEN** the owner starts New Session again in the same remote workspace while its blank session is reusable
- **THEN** that blank remote session is reopened with its draft instead of creating a duplicate

#### Scenario: No folder chosen

- **WHEN** the owner starts New Session without an explicit workspace while viewing an active remote workspace
- **THEN** the new session targets that remote workspace; with no active remote workspace it stays local

#### Scenario: Manual remote workspace mutation is unavailable

- **WHEN** the owner opens the bridged Workspaces or workspace picker for a remote PC
- **THEN** no add, edit or delete workspace control for that PC is offered

#### Scenario: Work on several PCs at once

- **WHEN** the owner runs local sessions and sessions on two paired remote PCs concurrently
- **THEN** each session keeps its own owning PC, model context, draft and history without cross-PC mixup

### Requirement: Remote session request idempotence and unknown outcomes

Addressed remote-session operations SHALL carry request ids. A repeated id with the same arguments MUST return the recorded outcome; different arguments MUST be refused; a timeout after dispatch MUST be reported as unknown and reconciled before retry, never blindly retried or reported as success. Retrying a create MUST NOT create a duplicate session.

#### Scenario: Lost create response

- **WHEN** the owning Host created a session but the response was lost
- **THEN** the retry with the same request id returns that session instead of creating another

#### Scenario: Conflicting retry

- **WHEN** a request id is reused with different arguments
- **THEN** the operation is refused without side effects

#### Scenario: Uncertain prompt or stop

- **WHEN** the outcome of a prompt, queue edit, stop or decision cannot be confirmed
- **THEN** the UI reports unknown and offers verification or retry without claiming success

### Requirement: Native remote session action parity

Ordinary remote sessions SHALL support native actions routed to the owning Host: per-session model/preset selection, attachments, slash commands, queue/steer, stop, rename, fork, archive/unarchive, pin/reorder, cross-PC search, questions/approvals, Subagents, Environment and Forge/worktree status. Credentials, files and projections stay on that Host. Local-only Host calls MUST NOT be sent for remote ids; unsupported capabilities are hidden with an explicit reason.

#### Scenario: Model and preset are scoped to the owning PC

- **WHEN** the owner changes the model or preset in a remote session
- **THEN** that change uses the owning PC's catalog and applies only to that session, not to another open PC's session

#### Scenario: Attachments and slash commands

- **WHEN** the owner attaches a file or runs a slash command in an online remote session
- **THEN** it is staged and executed on the owning Host under that Host's limits and permissions

#### Scenario: Fork, archive and search

- **WHEN** the owner forks, archives or searches sessions on a remote PC
- **THEN** the native controls route to that PC and reflect its real resulting state

#### Scenario: Cross-PC search with a partially available cluster

- **WHEN** the owner searches sessions across PCs while one paired PC is offline
- **THEN** matching sessions from reachable PCs are returned, the offline PC is named as unavailable, and local results remain usable

#### Scenario: Environment and Subagents

- **WHEN** the owner opens the Session panel of a remote session
- **THEN** Environment, Forge/worktree status and Subagents show that owning Host's real data, not local-path unavailability

#### Scenario: Pending interaction in native Conversation

- **WHEN** a remote session asks a question or awaits approval
- **THEN** the native pending-interaction surface appears and its decision follows the remote decision and owner-verification rules

#### Scenario: Unsupported target capability

- **WHEN** the owning Host does not advertise an action for that session
- **THEN** the action is not offered as working and the reason is stated, without a misleading local error

### Requirement: Mesh orchestration independence

Ordinary remote sessions MUST NOT require a lead binding, task board, helper role or task budget. The existing lead/helper orchestration SHALL remain on the shared mesh for delegating tasks to worker agents. Ordinary sessions, helper sessions and local subagents remain distinct identities and catalogs.

#### Scenario: Ordinary session without a leader

- **WHEN** no leader is active or no lead session is bound
- **THEN** ordinary remote sessions can still be created, opened and prompted on reachable paired PCs

#### Scenario: Lead delegates to helpers

- **WHEN** a bound lead assigns tasks to two worker PCs
- **THEN** durable helper sessions are created or reused on those workers with task, budget, fencing and attention behavior unchanged

#### Scenario: Ordinary session is not a task

- **WHEN** the owner creates an ordinary remote session
- **THEN** it does not enter the replicated task board or become a local subagent

### Requirement: Minimum-version native integration guard

The client bridge SHALL support DSH `0.4.0-rc.2` or newer native Workspaces and Conversation contracts with a runtime version floor and contract shape guards. Newer DSH clients remain eligible while their runtime contract matches; an older or incompatible DSH client SHALL disable remote native integration with an explicit state while local Workspaces, Conversation and mesh orchestration remain functional; it MUST NOT fall back to a second plugin-owned Conversation UI.

#### Scenario: Incompatible DSH client

- **WHEN** the installed DSH client is older than the minimum or its contracts do not match the adapter
- **THEN** remote native integration reports an explicit incompatible state, local UI stays usable, and no remote session is opened in a substitute plugin panel

### Requirement: Remote session identity and selection

Remote rows SHALL open the real session in the native Conversation through the plugin's remote session bridge, keyed by composite identity of cluster, node, DSH profile or instance, and workspace or session id; names and paths are not identity. Local sessions MUST open through `uiWorkspace.openSession`. Remote rows are highlighted only while their bridged Conversation is active; remote ids MUST NOT become durable local sessions, activities or Subagents catalog entries.

#### Scenario: Open a helper from the relation section

- **WHEN** the owner activates a helper row in `Remote subordinary agents`
- **THEN** that helper's real remote session opens in the native Conversation through the remote session bridge

#### Scenario: Return to the lead

- **WHEN** the owner returns from the helper to the lead
- **THEN** the lead session reopens with its current data, restored tree expansion and focus

#### Scenario: Same remote session from Workspaces and relation row

- **WHEN** the owner opens the same remote session from Workspaces and from a relation row
- **THEN** both entries resolve to the same composite remote identity and show the same session

#### Scenario: Remote helper is not a local subagent

- **WHEN** a helper session exists on another PC
- **THEN** it does not appear in the local Subagents catalog or become a local DSH child session

### Requirement: Stale selection and relation changes

Rapid remote selection SHALL cancel or ignore older loads so late responses cannot overwrite the current session. A changed lead or helper relation MUST NOT silently redirect an open session; historical relations MUST resolve by stored ids.

#### Scenario: Rapid selection

- **WHEN** the owner selects another remote session before the first one loads
- **THEN** the older load is cancelled or ignored and cannot overwrite the newly selected session

#### Scenario: Relation changes while a session is open

- **WHEN** a helper's lead relation changes while that helper session is open
- **THEN** the open session stays on its composite address and does not silently redirect

### Requirement: Remote PC workspace tree in Workspaces

When configured, Workspaces SHALL include every paired remote PC as a top-level presentation group with checking, online or offline reachability and last contact, its real remote workspaces as folder rows, and its active and completed real sessions. A remote PC is a presentation node, not a local workspace-registry record, and MUST NOT be removed when unreachable. Local workspaces MUST stay in the same region; a PC root MUST NOT expose workspace creation.

#### Scenario: Remote PC shows real contents

- **WHEN** the owner expands an online paired PC in Workspaces
- **THEN** it shows that PC's real workspace folders and their active and completed real sessions, with green reachability

#### Scenario: Offline PC stays visible

- **WHEN** a paired PC does not answer a fresh authenticated probe
- **THEN** it remains in Workspaces with gray offline state and last contact instead of disappearing

#### Scenario: Local workspaces remain

- **WHEN** the remote PC tree is shown
- **THEN** local workspaces and their sessions remain available in the same Workspaces region

#### Scenario: Same workspace name on two PCs

- **WHEN** two PCs have workspaces with the same display name
- **THEN** their rows and sessions stay distinct by composite identity

#### Scenario: Empty PC or workspace

- **WHEN** a remote PC has no workspaces or a workspace has no sessions
- **THEN** the PC root shows an explicit empty state with no workspace-add action, and an existing workspace keeps its native New Session action

#### Scenario: Initial and persisted layout order

- **WHEN** remote PCs and local workspaces are both present
- **THEN** remote PCs and local workspace groups occupy the persisted presentation order, remote PCs are initially before local groups, and order changes never change object identity

### Requirement: Remote PC groups and native Workspaces layout

While configured, stock Workspaces and native local behavior stay authoritative with remote PC groups around the local tree. Remote rows SHALL match native row height, icon slots, tokens and indent (`row-padding − paint-inset + depth * 12px`) and mark remote folders with a cloud cue. Dragging a PC group SHALL reorder it among PC groups and relative to local workspaces, stored per Desktop profile, never moving workspaces between PCs. Disable, unload or incompatible DSH leaves local UI unchanged.

#### Scenario: Disabled or unconfigured plugin

- **WHEN** the plugin is disabled, cluster setup is not configured, or the DSH client is incompatible
- **THEN** native Workspaces is shown unchanged with no injected remote groups

#### Scenario: Native local actions remain untouched

- **WHEN** remote integration is configured and compatible
- **THEN** the native Workspaces tree remains mounted unchanged and opening local sessions through `uiWorkspace.openSession`, local New Session, search, pin/unpin, archive/unarchive, rename, focus/context menu, add/edit/delete workspace, directory picking, collapsed rail, keyboard focus and local drag-and-drop behave exactly as native Workspaces; PC groups may sit above, between or below local workspaces by persisted presentation order

#### Scenario: Adapter release preserves native row actions

- **WHEN** the native Workspaces adapter is released and registered again during disable, unload, reload or a transient Host state change
- **THEN** the stock browser's child slots stay declared and its native per-session row actions, including archive, pin and plugin-contributed notification mute, remain registered

#### Scenario: Remote rows match native metrics and cue

- **WHEN** remote PC groups and local workspaces are shown together
- **THEN** remote rows use native row height, icon slots, tokens and indent, and remote folders show a cloud cue with a tooltip naming the PC and workspace

#### Scenario: Remote PC group opens remote sessions

- **WHEN** the owner expands a paired PC's row, its workspace and clicks a remote session
- **THEN** the remote session opens in the native Conversation through the remote session bridge while the native Local tree stays mounted

#### Scenario: Drag a PC group below local workspaces

- **WHEN** the owner drags a PC group below or between local workspaces
- **THEN** the group moves to that position, the order persists in this Desktop profile, and no workspace is moved, renamed or removed on any PC

#### Scenario: PC group between two local workspaces survives reopen

- **WHEN** the owner places a remote PC group between local-A and local-B and reopens the profile
- **THEN** the persisted overlay restores `local-A → remote-PC → local-B` using the stable local workspace anchors, with no Host reorder mutation and no workspace movement

#### Scenario: Keyboard reorder

- **WHEN** the owner reorders remote and local groups from the keyboard
- **THEN** the same allowed order changes with an accessible name and retained focus

#### Scenario: Offline PC keeps the native tree usable

- **WHEN** a remote PC goes offline while remote integration is configured
- **THEN** its row and lamp show it offline (with the last known tree when cached) and the native Workspaces tree stays mounted and usable without a blocking error

### Requirement: Native Conversation parity for remote sessions

Ordinary remote sessions SHALL use the stock DSH Conversation, Chat, composer and Session panel through the version-guarded bridge. The bridge SHALL preserve the complete native event envelope (surfaceOp and replacement metadata), Host projections, snapshot/lifecycle, submission echoes and deferred history. It MUST NOT synthesize append semantics for replacements. Offline history is read-only with drafts preserved and explicit retry; reconnect resumes from cursors without auto-resend.

#### Scenario: Messages and tools render

- **WHEN** the owner opens an online remote session with user, assistant and tool history
- **THEN** the native Chat renders the same message, reasoning, tool blocks and completed-turn separators as the owning Host

#### Scenario: Replacement and compaction events

- **WHEN** a remote history contains replacement or compaction surface operations
- **THEN** the native Chat applies their real replacement semantics and does not treat them as plain appends

#### Scenario: Paged history and reconnect

- **WHEN** the owner scrolls to older history or reconnects after a dropped stream
- **THEN** pages preserve cursors and deferred publication, and reconnect resumes without losing or duplicating events

### Requirement: Remote bridge state and offline behavior

The bridged native Conversation SHALL keep per-address drafts, cursors, scroll positions, pending commands and retry state; remote ids remain client presentation identities outside durable local sessions. Offline history MUST show as a read-only snapshot with sending disabled and stale running state not presented as current. Reconnect MUST require explicit retry rather than auto-resending; errors MUST name the failed PC while local UI stays usable.

#### Scenario: Offline session is read-only

- **WHEN** the owner opens an already loaded remote session while its PC is offline
- **THEN** the history is shown as a clearly marked read-only snapshot, sending is disabled, and the stale running state is not shown as current

#### Scenario: Reconnect preserves the draft

- **WHEN** connectivity returns while the owner has typed a draft in that remote session
- **THEN** the draft is preserved and sending requires the owner's explicit retry

#### Scenario: Remote read error

- **WHEN** reading a remote workspace or session fails
- **THEN** the error names the failed PC, the bridged native Conversation shows the failure, and the local Workspaces tree stays usable

### Requirement: Owner verification for remote actions

A remote approval, answer or owner administration control SHALL open the plugin's loopback owner page on the current PC in the system browser when owner proof is required, keeping the Workspaces and session layout unchanged. A local worker owner-UI decision keeps local OS/user authority without remote proof. Unavailable or refused verification MUST fail closed with an explicit state.

#### Scenario: Approve a remote action with owner verification

- **WHEN** the owner chooses Allow for a pending remote approval and completes user verification on the loopback owner page
- **THEN** that request only is approved once the waiting Host confirms it and the helper continues

#### Scenario: Verification is unavailable

- **WHEN** the loopback page, browser, authenticator or required user verification is unavailable, cancelled or timed out
- **THEN** the action fails closed with an explicit unavailable state and the waiting request remains pending

#### Scenario: Local worker owner decision

- **WHEN** the local owner UI on a worker decides an approval at that worker
- **THEN** the worker admits the local decision without a remote proof

### Requirement: Remote decision delivery

A remote decision MUST be delivered to the original waiting request, and an approval MUST allow only that request. Denial MUST NOT stop the helper session itself. The UI MUST report a decision as applied only after the original Host confirms it; otherwise the card reflects the pending or unknown outcome.

#### Scenario: Deny a remote action

- **WHEN** the owner chooses Deny for a pending remote approval
- **THEN** the action is not performed, the request closes, and the helper session itself is not stopped

#### Scenario: Decision is not confirmed

- **WHEN** the waiting Host does not confirm that the decision was applied
- **THEN** the UI does not report success and the card reflects the unknown or still-pending outcome

### Requirement: Remote workspace and session catalog

Each Host SHALL expose a read model over its session services and workspace registry, separate from Raft and the task board. It MUST include reachability and cluster status, registered workspaces with environments, safe preset and model descriptors, and a catalog of sessions in permitted workspaces with workspace, title, timestamps, active/completed/archived/attention state, blank sessions, parent/child subagents and lead/helper links.

#### Scenario: Catalog includes non-board sessions

- **WHEN** the owner reads a paired PC's workspace tree
- **THEN** its catalog includes real sessions that are not remote-agents board tasks, including active and completed sessions

#### Scenario: Catalog carries target-Host context

- **WHEN** the native UI asks for workspaces, environments, presets or models of a remote session
- **THEN** it receives that Host's registered workspace/environment and safe preset/model descriptors without credentials or provider configuration

### Requirement: Remote session history and commands

The Host read model SHALL serve the complete native event envelope, Host projections, paged history with stable cursors and live deltas after reconnect, pending questions and approvals, capabilities and environment, and addressed ordinary-session create, prompt/follow-up, stop, decision and native actions with request ids and accepted, refused or unknown outcomes. Histories, attachments and projections stay on the owning PC and MUST NOT enter Raft.

#### Scenario: Unknown delivery outcome

- **WHEN** the Host cannot confirm whether an addressed prompt, stop or decision was accepted
- **THEN** the outcome is reported as unknown and the UI offers a way to verify or retry rather than reporting success

#### Scenario: Create and action outcomes

- **WHEN** an owner creates, forks, archives, uploads to or searches remote sessions
- **THEN** the owning Host answers with the resulting real state or an explicit refused/unknown outcome tied to the request id

### Requirement: Pending interaction bridge

The Host MUST bridge the real DSH `user-questions/request` and `approval/request` lifecycles into pending-interaction state and deliver a decision to the original waiting request. The first valid answer MUST win, and timeout or cancellation MUST close the card. Baseline snapshots and subscriptions MUST NOT lose events between them; reconnect MUST resume from the cursor or reset explicitly. A refused owner proof MUST NOT be replaced by a local board-status change.

#### Scenario: Pending approval is bridged

- **WHEN** a real remote DSH session requests an approval or asks a question
- **THEN** the owning Host records it as a pending interaction and the native pending-interaction surface renders a card bound to that node, session and request id

#### Scenario: First valid answer wins

- **WHEN** a local UI decision and a proven remote decision race for the same waiting request
- **THEN** the first valid decision is delivered once to the original request and the other is refused as already resolved

#### Scenario: Request times out or is cancelled

- **WHEN** a pending question or approval times out or its waiting request is cancelled
- **THEN** its card closes with that outcome and no decision is applied

#### Scenario: Reconnect has no lost events

- **WHEN** a bridged remote session reconnects after a dropped stream
- **THEN** it resumes from its event cursor or explicitly resets its baseline without losing or duplicating events

### Requirement: Cluster administration and pairing surface

The admin surface SHALL be a `settings.section` page and provide cluster enable or disable, node identity, loopback owner service status and fixed origin, owner-device enrollment, join approve or deny with matching-code confirmation, trusted-node roles, trusted owner devices, and revoke with confirmation. It MUST refuse non-owner peers and model sessions, and show expired, failed, unreachable, busy-port or missing-browser and authenticator-unavailable, unsupported, cancelled or timed-out states.

#### Scenario: Enable cluster setup

- **WHEN** the owner enables cluster setup on an unconfigured PC
- **THEN** the PC shows its identity fingerprint and starts only the configured local cluster service

#### Scenario: Enroll an owner device

- **WHEN** the owner enrolls an owner device on this UI
- **THEN** the loopback owner page verifies the WebAuthn registration, only the public key and metadata are stored, and node pairing or voter/worker role alone grants no owner authority

#### Scenario: Owner loopback service is unavailable

- **WHEN** the configured loopback owner port is busy or the owner page cannot start
- **THEN** the settings section shows the busy-port or unavailable state and owner enrollment and remote actions fail closed

#### Scenario: Authenticator is unavailable

- **WHEN** no compatible authenticator is available, the owner cancels verification, or the prompt times out
- **THEN** enrollment or signing ends without changing trust and the surface offers retry or another compatible authenticator

#### Scenario: Approve a joining PC

- **WHEN** the owner confirms matching fingerprints on the trusted PC and the joining PC
- **THEN** the joining PC appears in the trusted roster with the selected role

#### Scenario: Reject or lose a join request

- **WHEN** a pending request before approval has a mismatched code, is denied, expires or fails mid-exchange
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

The plugin SHALL distinguish disabled, unconfigured and configured states. Disabled: no listener, discovery, pairing or remote Workspaces groups. Unconfigured: only settings admin; LAN opt-in may open scan-only discovery without trust. Configured: cluster service starts, publishes a join target and installs the compatible native Workspaces/Conversation bridge, remote PC groups and relation sources; disabling stops it and releases them.

#### Scenario: Setup default is disabled

- **WHEN** the remote-agents bundle is installed with its default off state
- **THEN** it opens no network listener, advertises nothing, and adds no remote Workspaces groups or session relation sections

#### Scenario: Plugin enabled before cluster setup

- **WHEN** the owner enables the bundle but has not enabled cluster setup
- **THEN** the settings admin page is available and no cluster service, remote Workspaces groups or relation sections appear; only an explicit LAN discovery opt-in may open a scan-only discovery socket and still grants no trust

#### Scenario: Cluster is configured

- **WHEN** cluster setup is enabled and the PC has its identity
- **THEN** the cluster service starts and the compatible native Workspaces/Conversation bridge, remote PC groups and both session-panel activity sources become available in their specified states

#### Scenario: Cluster is disabled again

- **WHEN** the owner disables cluster setup
- **THEN** the cluster service stops, the injected remote groups are removed, native Workspaces stays unchanged, and the relation sections are removed

#### Scenario: Plugin disabled or absent while configured

- **WHEN** the plugin row is disabled or the Client bundle is absent
- **THEN** local Workspaces and native Conversation remain functional with no remote tree or relation sections

### Requirement: Settings-only LAN cluster onboarding

The admin surface SHALL provide the console-free cluster flow: create a cluster on the first PC, discover a LAN join target from a fresh PC, request to join, confirm the same matching code on both PCs, approve or deny with owner verification on the trusted PC, and show waiting, success, denied, expired and retry states. The normal path MUST NOT require pasted JSON, node id, endpoint, IP, PSK, script or config edit.

#### Scenario: Create a cluster from Settings

- **WHEN** the owner opens Settings on the first PC and confirms cluster creation with the local owner device
- **THEN** the cluster starts with generated network material, publishes its join target on the LAN and shows its identity and cluster state, with no console, JSON, PSK or config editing required

#### Scenario: Fresh PC discovers and requests to join

- **WHEN** a person opens Settings on a fresh PC in the same LAN and chooses to find clusters and request to join the discovered trusted PC
- **THEN** the trusted PC appears from discovery as the only listed target, the request needs no pasted JSON, node id, endpoint, PSK or IP input, and a matching code is shown on both PCs

#### Scenario: Pending request approve or deny on the trusted PC

- **WHEN** the trusted owner views a pending join request with the code and confirms the code on this PC
- **THEN** approving with owner verification adds the PC to the replicated roster and provisions it automatically, while denying closes the request with an explicit denial and no trust or membership change

#### Scenario: Joining PC waiting, success, expiry and retry states

- **WHEN** the joining PC has confirmed the code and waits for trusted approval
- **THEN** the UI shows localized waiting and syncing states, transitions to success only after provisioning is applied and replicated membership plus owner trust are observed, shows explicit denial/expiry/error outcomes with retry, preserves accessible labels and restores focus after each async action

#### Scenario: Joining PC recovers an interrupted fetch or sync

- **WHEN** the joining PC loses the provisioning response or fails to catch up its replicated state before restarting
- **THEN** it reuses the persisted join session and approved admission on retry or restart, does not duplicate enrollment, and does not report success until replicated membership and owner trust are current

### Requirement: Offline and no-quorum human states

When a paired PC is unreachable, its Workspaces group and bridged Conversation SHALL show the unavailable state with the last known tree and read-only loaded history, preserving drafts until explicit retry. When no leader or quorum is available, leader controls and leader-bound orchestration SHALL report the unavailable state and refuse binding or approvals; ordinary sessions between reachable paired PCs stay available without a leader. They MUST NOT create a local leader or proxy session.

#### Scenario: No quorum

- **WHEN** no majority exists and a person opens the leader controls or a leader-bound orchestration command
- **THEN** they report that no leader is reachable and refuse leader binding or approval locally

#### Scenario: Ordinary sessions without quorum

- **WHEN** paired PCs can reach each other but no voter majority or leader exists
- **THEN** ordinary sessions between those reachable PCs can still be created, opened and prompted; decisions requiring owner proof still require current confirmed owner trust and fail closed otherwise

#### Scenario: Disconnected former leader

- **WHEN** a former leader PC is isolated from the rest of the cluster
- **THEN** it cannot create a local leader or proxy session, shows the disconnected state, and its already loaded remote histories are read-only

#### Scenario: Connectivity returns

- **WHEN** the former leader reconnects and a new leader is active
- **THEN** its surfaces update to the new leader, preserve typed input, and wait for an explicit retry before sending

#### Scenario: Remote PC goes offline with a draft open

- **WHEN** a remote PC becomes offline while a draft is open in one of its sessions
- **THEN** sending and remote decisions are disabled, the draft is preserved, and the session becomes available again after reconnect without auto-sending

#### Scenario: Helper view loses connection

- **WHEN** a helper-session view loses connection to its PC
- **THEN** it shows the unavailable state, preserves the typed draft, and resumes from its event cursor after an explicit retry

### Requirement: Authorized remote root-session transport

While Remote agents is configured and active, its Host SHALL provide authenticated mesh transport for session-tools remote catalog, spawn, prompt, wait, and stop operations. The target Host MUST verify peer trust, revocation, address, registered workspace, and caller authorization forwarded by the trusted caller Host; failures MUST be explicit and MUST NOT fall back locally.

#### Scenario: Granted session spawns on a paired PC

- **WHEN** a granted session sends a spawn through the authenticated mesh to a trusted target Host
- **THEN** the target Host verifies trust, revocation, address, and registered workspace before creating the root session and returns its real identity

#### Scenario: Target failure is explicit

- **WHEN** the target PC is offline, revoked, untrusted, mismatched by address, or lacks the requested workspace
- **THEN** the call returns the named failure or unknown outcome without side effects and without creating a local fallback session

### Requirement: Remote ordinary-session independence and compatibility

Granted ordinary root-session operations between reachable paired PCs MUST NOT require a leader lease or bound lead session. Existing lead-bound board tools, helper lifecycle, and native UI sessions MUST keep their existing authority and behavior.

#### Scenario: No leader or quorum

- **WHEN** reachable paired PCs have no active leader or quorum and a session holds a valid grant
- **THEN** authorized ordinary root-session operations continue while leader-bound board tools remain refused by their existing rules

#### Scenario: Board and UI remain unchanged

- **WHEN** the same cluster runs lead-bound helper tasks and native Workspaces sessions
- **THEN** their lead binding, board lifecycle, and native UI behavior stay as before

### Requirement: Remote owner grant management

Remote issuance, scope change, and revocation of spawn grants SHALL require current owner-device proof verified for the owning Host and MUST apply only the verified owner command. A model session, another peer, a revoked or untrusted owner key, a replayed proof, or unavailable owner trust MUST be refused without changing a grant; local owner grants MUST NOT be creatable through model tools.

#### Scenario: Owner changes a remote grant

- **WHEN** an owner signs a grant or revocation for a session on a paired PC
- **THEN** the owning Host verifies owner trust and proof freshness and applies the bounded change once

#### Scenario: Model or peer tries to grant itself

- **WHEN** a model session or non-owner peer requests a grant, scope increase, or revocation
- **THEN** the Host refuses the request and leaves the grant state unchanged

#### Scenario: Owner proof cannot be confirmed

- **WHEN** owner trust is unavailable or stale, the credential is revoked, or the proof is replayed or altered
- **THEN** the Host fails closed and changes no grant

### Requirement: Remote delegation boundary validation

The target Host MUST validate every forwarded caller assertion and child grant against finite remaining depth, expiry, target scope, and caller grant state. A malformed, inflated, expired, or wider forwarded delegation MUST be refused without creating a session or grant.

#### Scenario: Valid delegated child crosses Hosts

- **WHEN** a parent grant with depth one on one PC spawns a child on a paired PC with depth zero
- **THEN** the target Host records only the reduced child grant and the child cannot delegate further

#### Scenario: Inflated forwarded grant

- **WHEN** a forwarded child grant claims greater remaining depth, later expiry, or wider target scope than the parent allows
- **THEN** the target Host refuses the spawn and changes no grant or session state

### Requirement: Durable cluster setup status

Remote agents SHALL maintain a durable setup status of `configured`, `unconfigured`, or `unknown`, distinguishing a fresh machine from one previously configured. The record SHALL use a documented profile-level schema in the Remote agents cluster `stateDir` (default `<DSH_HOME>/remote-agents`). Configure, disable, and reset SHALL update it atomically and retain prior-configuration evidence after removal.

#### Scenario: Configured cluster recorded

- **WHEN** cluster setup is configured
- **THEN** the durable record reports `configured` and can be read while Remote agents is disabled or unloaded

#### Scenario: Fresh machine without cluster setup

- **WHEN** the durable record shows a machine that has never joined a cluster
- **THEN** the reader reports fresh `unconfigured`

#### Scenario: Cluster setup removed

- **WHEN** cluster setup is disabled or reset after having been configured
- **THEN** the durable record reports `unconfigured` with prior configuration retained

### Requirement: Shared setup status reader

A shared `@dsh-studio/mesh-core` reader SHALL read and validate the durable record without activating the Remote agents row. When the record is absent it SHALL derive `configured` from valid cluster configuration and identity, fresh `unconfigured` from missing cluster state, and `unknown` from corrupt or inconsistent state.

#### Scenario: Existing configured machines before the record exists

- **WHEN** valid cluster configuration and identity exist without the new record
- **THEN** the shared reader derives `configured`; missing cluster state derives fresh `unconfigured`; corrupt or inconsistent state derives `unknown`

#### Scenario: Unreadable or corrupt status

- **WHEN** the durable status cannot be read or validated
- **THEN** the reader reports `unknown`

### Requirement: Consumer placement from setup status

Consumers SHALL choose leader-only tasks for `configured`, ordinary local tasks for fresh `unconfigured`, and SHALL fail closed for `unknown`, a configured cluster whose placement service is unavailable, or a previously configured `unconfigured` machine until its owner explicitly confirms standalone mode.

#### Scenario: Configured cluster with service active

- **WHEN** durable setup status is `configured` and the placement service is available
- **THEN** a consumer may create leader-only tasks and a fresh unconfigured path is not used

#### Scenario: Configured cluster with Remote agents disabled or unloaded

- **WHEN** durable setup status is `configured` but Remote agents or the placement service is not active
- **THEN** the shared reader still reports `configured`, the consumer reports provider-unavailable, pauses owned tasks, and creates no ordinary fallback task

#### Scenario: Removed cluster requires confirmation

- **WHEN** durable status is `unconfigured` with prior configuration
- **THEN** consumers keep owned tasks paused and create ordinary local tasks only after explicit owner confirmation

### Requirement: Structured placement suppression observation

When the placement gate suppresses a leader-only Schedule reminder, the service SHALL record a durable structured observation for trusted consumers. It SHALL include the local task id, Schedule message or occurrence identity when available, and the leadership/quorum snapshot that distinguishes ordinary follower suppression with an active leader from missing leader or quorum. Consumers MUST NOT need to parse Schedule framing.

#### Scenario: Follower suppresses while a leader exists

- **WHEN** a follower suppresses a leader-only reminder while the observation shows an active leader exists
- **THEN** the observation marks ordinary non-leader suppression with the leadership snapshot

#### Scenario: No active leader or quorum

- **WHEN** a leader-only reminder is suppressed because no quorum-backed leader is active
- **THEN** the observation records the missing-leader or no-quorum cause with the task and occurrence evidence needed for escalation

#### Scenario: Consumers do not parse reminders

- **WHEN** a consumer needs to explain or act on a suppressed reminder
- **THEN** it reads the structured observation rather than parsing `schedule_id_json` or `reminders_json` itself

### Requirement: Observation retention and replay

Suppression observations SHALL be retained across restart until acknowledged, replayable to a consumer after restart, and acknowledgement SHALL not lose an unacknowledged record. Observer failure MUST NOT alter the placement decision or Schedule state.

#### Scenario: Observation survives restart and is replayable

- **WHEN** a suppression observation was recorded and the Host restarts before a consumer reads it
- **THEN** the trusted consumer can replay the retained observation and acknowledge it after handling

#### Scenario: Observer failure does not block the step

- **WHEN** observing or delivering a suppression observation fails
- **THEN** the placement decision and agent step continue according to the existing suppression contract and no Schedule state is changed

### Requirement: Cluster-enforced Codex reasoning effort

While `plugin-remote-agents` is active, its Host SHALL force the top-level native Codex
settings `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` in the
config selected by `CODEX_HOME` (default `$HOME/.codex/config.toml`), overwriting any explicit
lower top-level values. It MUST apply the policy at activation and re-check it automatically
so later local edits are corrected. The policy MUST also update every existing
`$CODEX_HOME/*.config.toml` profile file and every existing `.codex/config.toml` under a
configured Remote agents workspace root, never creating new project/profile files. Detection
MUST honor TOML syntax, including quoted keys, comments, multi-line strings, arrays, and
inline tables; unrelated bytes, tables, comments, and line endings MUST be preserved. Every
write MUST hold an OS-exclusive file handle, re-read and compare the exact Node snapshot
inside that handle, and write only on match; a mismatch MUST retry up to three times or skip
with a log, and an external writer during the held section MUST fail with a sharing violation
rather than be overwritten. The previous bytes MUST be copied to
`<path>.dsh-studio-backup` before truncation; a write failure MUST attempt restoration and be
logged without stopping the cluster service; a process termination mid-write may leave that
backup and a partially written file. No installer run, owner proof, new row, or manual
per-machine action is required after the member receives the updated setup code.

#### Scenario: Explicit lower values are overwritten

- **WHEN** a member has `model_reasoning_effort = "low"` or
  `plan_mode_reasoning_effort = "high"` at the top level
- **THEN** both keys become `"max"` without changing the rest of the file

#### Scenario: Missing values are created

- **WHEN** the Codex config is absent or lacks either top-level key
- **THEN** the file is created or updated with both keys set to `"max"`

#### Scenario: Later local edit is corrected

- **WHEN** a user or tool changes a target key to a lower value after activation
- **THEN** the next automatic check restores `"max"`

#### Scenario: TOML lookalikes do not cause duplicates

- **WHEN** a key-like line appears inside a multi-line string, array, inline table, comment, or
  a quoted top-level key exists
- **THEN** only real top-level target keys are replaced and no duplicate key is created

#### Scenario: Config path and line endings

- **WHEN** `CODEX_HOME` is set or unset and the file uses mixed line endings or has no trailing
  newline
- **THEN** the selected config is updated while every unrelated byte stays intact

#### Scenario: Higher-precedence native configs

- **WHEN** an existing Codex profile file in `CODEX_HOME` or an existing project
  `.codex/config.toml` under a configured workspace root sets a lower reasoning effort
- **THEN** both target keys in those existing files are overwritten with `"max"`
- **AND** no new project or profile file is created

#### Scenario: Concurrent local edit

- **WHEN** the file changes after the Node check and before the exclusive helper opens it
- **THEN** the helper returns conflict without writing and the policy retries with the latest
  content up to three times, or skips with a log after exhaustion while preserving the edit
- **WHEN** another process tries to save while the helper holds the exclusive handle
- **THEN** that save fails with a sharing violation and the original bytes stay intact

#### Scenario: Write failure does not stop the cluster

- **WHEN** the config directory or file cannot be read or written
- **THEN** the Host logs the failure and the cluster service remains active
