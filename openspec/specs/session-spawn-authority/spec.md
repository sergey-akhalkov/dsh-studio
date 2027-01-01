# session-spawn-authority Specification

## Purpose

Defines owner-issued, bounded authority for an authorized session to spawn ordinary root sessions across local and paired-PC workspaces, including default non-inheritance, quotas, lifecycle tools, and owner-approved Automation policies.

## Requirements

### Requirement: Owner-issued spawn grants

Only owner-authorized Host control SHALL issue, scope, or revoke a root-session spawn grant. A grant MUST bind to one exact session identity, name allowed target PCs, workspaces, and operations, carry finite active, total, rate, and expiry limits, and remain outside prompts and tool arguments. Missing, expired, revoked, or unknown grants MUST refuse spawning. Grants MUST live in Host memory and fail closed after restart; models and spawned sessions MUST NOT mint or widen them.

#### Scenario: Owner grants a session

- **WHEN** the owner grants a session permission to spawn root sessions within named targets and limits
- **THEN** that session can spawn only within that scope and only while the grant remains valid

#### Scenario: Session has no grant

- **WHEN** an ungranted session or a spawned child without a grant requests a root-session spawn
- **THEN** the Host refuses the call and creates no session

#### Scenario: Grant is revoked or expires

- **WHEN** the owner revokes a grant or its expiry or limits are exhausted
- **THEN** new spawn calls are refused while existing sessions continue until a separate stop action

#### Scenario: Host restarts

- **WHEN** the Host restarts
- **THEN** prior in-memory grants are gone and spawn calls fail closed until the owner grants them again

#### Scenario: Model supplies authority in arguments

- **WHEN** a model passes a claimed grant, role, or limit in tool arguments
- **THEN** the Host ignores that claim and authorizes only from owner-issued Host state

### Requirement: Authorized local and remote root spawn

An orchestrator with a valid grant SHALL spawn an ordinary root session in an existing registered workspace on the local Host or a paired PC through the owning Host session controller. The operation MUST reject arbitrary `cwd` and workspace registry mutation and MUST NOT attach DSH subagent parentage or origin. The Host SHALL store spawner, campaign, and task lineage separately from native root session fields.

#### Scenario: Spawn in a local workspace

- **WHEN** a granted session spawns in a registered local workspace
- **THEN** the local Host creates a real ordinary root session visible in the normal session catalog and not in Subagents

#### Scenario: Spawn on a paired PC

- **WHEN** a granted session targets a trusted paired PC and one of its registered workspaces
- **THEN** the owning Host verifies peer trust, revocation, address, and workspace before creating the root session

#### Scenario: Workspace is unavailable or mutation is requested

- **WHEN** a caller names an unknown workspace, an arbitrary `cwd`, or a workspace add, rename, or delete action
- **THEN** the Host refuses with a named error and changes no workspace or session state

#### Scenario: Spawn lineage is recorded

- **WHEN** a root session is spawned and later listed or viewed
- **THEN** its spawner, campaign, and task lineage are available while its native root identity remains unchanged

### Requirement: Non-inheritance and bounded delegation

Spawned sessions MUST NOT inherit spawn grants; fork, rewind, and subagent creation MUST NOT inherit them. Every grant MUST carry a finite owner-set remaining depth. A child MAY receive a bounded grant only through an owner-configured child policy, with depth at most parent depth minus one, expiry no later than parent, target scope no wider than parent, and no grant when parent depth is zero. Caller models MUST NOT choose, widen, or transfer authority.

#### Scenario: Spawned child starts without authority

- **WHEN** a granted session spawns a child without an owner-configured child grant policy
- **THEN** the child is an ordinary root session that cannot spawn further root sessions

#### Scenario: Owner child policy grants bounded authority

- **WHEN** an owner-configured child policy attaches a bounded grant to the child
- **THEN** the child can spawn only within that policy, and its depth, expiry, and scope are reduced from the parent's remaining grant

#### Scenario: Delegation depth is exhausted

- **WHEN** a parent grant with depth one grants a child depth zero and that child attempts to attach a grant to a grandchild, including across two PCs
- **THEN** the Host refuses the child grant, and an inflated depth or wider scope forwarded to another Host is refused

### Requirement: Quota reservation and idempotence

Each grant MUST carry finite active, total, rate, and expiry limits checked by the Host. Each spawn SHALL reserve quota before dispatch and bind creation to a request id; an unknown outcome MUST keep the reservation and MUST NOT automatically retry or create a duplicate. Multiple orchestrators MUST have independent grants; no session may spend or widen another grant's budget.

#### Scenario: Unknown remote delivery

- **WHEN** a remote spawn cannot be confirmed after dispatch
- **THEN** its quota remains reserved, the outcome is reported as unknown with its request id, and a retry creates no duplicate session

#### Scenario: Several orchestrators run at once

- **WHEN** multiple sessions hold separate grants and spawn concurrently
- **THEN** each call is checked against its own scope and limits without granting authority to another session

#### Scenario: Quota is exhausted

- **WHEN** a grant reaches its active, total, or rate limit
- **THEN** further spawn calls are refused and no reservation or session is created beyond the limit

### Requirement: Root-session lifecycle tools

Model-facing tools SHALL list permitted local and remote targets and sessions, spawn root sessions, prompt them, wait for and read bounded output or events, and stop runs only for sessions the caller is authorized to control. Results MUST distinguish accepted, queued, running, completed, refused, unknown, input-required, and timeout. Arbitrary existing-session access MUST require owner authorization.

#### Scenario: Prompt and wait for an answer

- **WHEN** a granted session spawns an orchestrator-owned root session, sends a prompt, and waits with its request id
- **THEN** the tool returns the accepted outcome, bounded answer or events, pending interactions, and the next cursor without requiring a lead binding

#### Scenario: Existing session is outside the caller's scope

- **WHEN** a session tries to prompt, wait on, or stop an existing session it did not spawn and has no owner authorization to control
- **THEN** the Host refuses the call without side effects

### Requirement: Wait completion evidence

Wait MUST NOT treat accepted, queued, or inbox `rpcId` delivery as completion. It SHALL report completed only after the prompt appears as a committed user message with matching `source.rpcId`, its associated turn reaches a terminal `turn/end`, and no pending instance remains. A cancelled previous turn with the prompt still queued MUST NOT satisfy completion. Timeout MUST return state and cursor without stopping; unconfirmed delivery MUST report unknown.

#### Scenario: Prompt completion requires transcript and turn end

- **WHEN** the target session commits the matching user message and completes its associated turn
- **THEN** the wait returns completed with bounded answer/events and the next cursor

#### Scenario: Cancelled turn leaves the prompt queued

- **WHEN** an active turn is cancelled while the submitted prompt remains queued and unconsumed
- **THEN** the wait reports queued or timeout with current state and cursor, never completed or the previous turn's answer

#### Scenario: Wait times out

- **WHEN** the wait deadline expires before completion
- **THEN** the result reports timeout with the current state and cursor, the session keeps running, and no stop is sent

#### Scenario: Prompt delivery is unknown

- **WHEN** prompt delivery cannot be confirmed after dispatch
- **THEN** the result reports unknown with the request id and does not claim success

### Requirement: Wait human input

Wait SHALL report a pending question or approval as input-required with the pending interaction and MUST NOT answer or approve it. Human input MUST take precedence over reporting completion while the input remains pending.

#### Scenario: Human input is required

- **WHEN** the target session has a pending question or approval during a wait
- **THEN** the result reports input-required with the pending interaction and does not answer or approve it

### Requirement: Local operation without Remote agents

While the session-tools plugin is active, local root-session listing, spawning, prompting, waiting, and stopping SHALL work without Remote agents, its cluster, or a leader. Local operations MUST use the local Host session controller, registered local workspaces, and the same grant checks. Remote targets MUST fail with an explicit unavailable state when Remote agents is absent, disabled, or unconfigured, without silently substituting a local session.

#### Scenario: Remote agents is disabled

- **WHEN** Remote agents is fully disabled and a locally granted session operates on local workspaces
- **THEN** local root-session tools work and no Remote agents cluster or board is required

#### Scenario: No cluster or leader exists

- **WHEN** no cluster, quorum, or leader exists and a local session has a valid owner grant
- **THEN** local spawning is governed only by that grant and local workspace checks

#### Scenario: Remote target is unavailable

- **WHEN** a caller targets a paired PC while Remote agents is absent, disabled, or unconfigured
- **THEN** the call is refused explicitly and no local fallback session is created

### Requirement: Automation spawn policy binding

An owner-approved Automation policy SHALL bind a per-occurrence grant to the actual Schedule target session through the `agent/pre-step` listener before the first model step, only after delivery and owner recipient validation for that occurrence. Schedule text, Issue, and PR content MUST NOT create or widen a grant. Plugin unload, missing metadata, validation failure, or policy suspension MUST fail closed without changing unrelated messages, other listeners, or board behavior.

#### Scenario: Schedule creates a fresh triage session

- **WHEN** an owner-configured Schedule `new` occurrence reaches a fresh session
- **THEN** the listener binds the bounded per-occurrence grant before the model step, and the triage session can spawn workers that themselves receive no grant

#### Scenario: Reused Schedule session

- **WHEN** a Schedule `new_once` occurrence reaches a reused session
- **THEN** the Host grants only the policy's bounded authority for that occurrence and does not accumulate unlimited budget across occurrences

#### Scenario: Untrusted text imitates a Schedule message

- **WHEN** a user, Issue, or PR message contains text resembling a Schedule reminder
- **THEN** no grant is created or widened

#### Scenario: Plugin unloads or validation fails

- **WHEN** the session-tools plugin is unloaded or Schedule validation fails
- **THEN** no grant is active, no privileged call is admitted, and unrelated reminders, messages, and pre-step listeners remain intact

#### Scenario: Full-lifecycle multi-session load

- **WHEN** owner-configured Automation, granted orchestrators, ungranted workers, an existing unrelated session, queued input, pending tool work, a hidden retarget-and-restore of an approved task, a depth-limited chain, unknown remote delivery, revocation, unload, reload, and restart overlap
- **THEN** only valid grants spawn, quotas and depth bounds hold, queued prompts never report false completion, no duplicate follows an unknown response, workers stay refused, and existing board and Schedule behavior remains unchanged

### Requirement: Owner-approved Schedule recipient pin

Owner-approved Automation policies SHALL apply only to Schedule `new` or `new_once` tasks and MUST pin the task id to approved target kind, creation parameters, workspace, preset, or reserved `new_once` session id. Before granting, the Host MUST verify the current task target, actual session/workspace/preset, and the permitted `new_once` transition to `session` with that reserved id.

#### Scenario: Legitimate new_once transition

- **WHEN** an approved `new_once` task transitions to a `session` target for its reserved session id
- **THEN** later occurrences remain eligible for the bounded grant, while a session target with a different session id does not

#### Scenario: Existing-session target cannot carry an Automation policy

- **WHEN** an owner Automation policy names a `session` or `this_session` target
- **THEN** policy creation is refused and no Automation grant can be issued for that target

### Requirement: Schedule delivery freshness binding

Before granting, the Host MUST verify the Schedule delivery receipt for the pre-step message belongs to the task and session: receipt `messageId` matches the claimed Schedule message, `targetSessionId` matches the actual session, and `deliveredAt` is strictly later than the latest owner approval. Missing, mismatched, or older receipts MUST refuse the grant.

#### Scenario: Old queued new_once delivery after reapproval

- **WHEN** a `new_once` delivery is queued before plugin unload/reload and owner reapproval, then processed after reapproval in the same pinned session
- **THEN** the old receipt's earlier `deliveredAt` refuses the grant, while a later fresh delivery in that same session is eligible

#### Scenario: Receipt is missing or belongs elsewhere

- **WHEN** the Schedule receipt is missing, names another message, or targets another session
- **THEN** no grant issues for the pre-step message

### Requirement: Bounded receipt confirmation before grant

Because Schedule queues a message before committing its delivery receipt, the pre-step path MUST wait within a finite deadline for the specific matching receipt before issuing any grant. After confirmation it MUST validate the receipt and freshness before the model step. On timeout, cancellation, unload, or an unconfirmed/mismatched receipt it MUST return the step without that grant while leaving messages and other listeners unchanged.

#### Scenario: Receipt commit is delayed

- **WHEN** a fresh occurrence is queued and its Schedule flush/receipt commit is still delayed while the session reaches pre-step
- **THEN** pre-step waits for the matching receipt, then binds the bounded grant before the model step

#### Scenario: Receipt never confirms

- **WHEN** the receipt deadline expires, the plugin unloads, or the wait is cancelled before a matching receipt commits
- **THEN** the step continues without a grant, the message and other listeners remain unchanged, and no retry grants later without a fresh confirmed delivery

### Requirement: Schedule target freshness

For a `new` target, the receiving session's immutable `createdAt` MUST be strictly later than the latest owner approval. A `new_once` target uses its owner-pinned reserved session id without a session-creation-age requirement, so a fresh delivery in that same session after reapproval remains eligible.

#### Scenario: Dynamic new binds a fresh session

- **WHEN** an approved `new` task delivers a receipt after its latest owner approval to a session created after that approval
- **THEN** that fresh session receives the bounded occurrence grant, while a session created earlier receives none

#### Scenario: New_once pinned session stays eligible

- **WHEN** a fresh `new_once` delivery in the owner-pinned session has a receipt newer than the latest owner approval
- **THEN** that delivery receives the bounded occurrence grant without requiring the pinned session to be recreated

### Requirement: Schedule retarget suspension latch

The Host MUST guard the local Schedule edit and delete entry point synchronously before mutation and durably suspend every affected owner policy when a target is replaced or the task is deleted. Suspension MUST survive target restoration, queued delivery, pre-step, and restart until explicit owner reapproval. If the guard or suspension persistence is unavailable, the edit MUST fail closed and no grant may issue; reapproval records a new approval time.

#### Scenario: Hidden retarget restored before pre-step

- **WHEN** a model uses the real `schedule_edit` path to retarget an approved `new` task to an existing session, the occurrence is queued there, and the model restores the original target before pre-step
- **THEN** the policy was already suspended before the edit, no grant issues, and even after owner reapproval that queued older session gets no grant; the next fresh occurrence after reapproval is eligible

#### Scenario: Suspension cannot be recorded

- **WHEN** the Schedule guard or durable suspension write is unavailable
- **THEN** the edit is refused, no grant issues, and the policy remains inactive

### Requirement: Automation guard coverage fail-closed

Every persisted Automation policy MUST be durably suspended when the plugin starts or reloads, when Schedule guard installation fails, or when guard coverage is otherwise lost. It MUST remain unable to grant until the owner reapproves it while the guard is continuously installed; reapproval records a new approval time and queued deliveries from before it remain ineligible. Plugin unload MUST leave no active grant path.

#### Scenario: Retarget while guard is unloaded

- **WHEN** the plugin unloads, a model uses the real `schedule_edit` path to retarget an approved `new` task to an existing session created after the original approval, queues its occurrence, restores the target, and reloads the plugin
- **THEN** the persisted policy is suspended on reload, the queued session receives no grant, and after owner reapproval that old delivery remains refused while the next fresh occurrence is eligible

#### Scenario: Startup with active persisted policy

- **WHEN** the Host starts with a policy stored as active
- **THEN** startup first marks it suspended and no grant can issue until owner reapproval in the current guard interval

#### Scenario: Guard installation fails

- **WHEN** the Schedule service is unavailable or the edit/delete guard cannot be installed
- **THEN** policy activation and reapproval are refused and no Automation grant issues
