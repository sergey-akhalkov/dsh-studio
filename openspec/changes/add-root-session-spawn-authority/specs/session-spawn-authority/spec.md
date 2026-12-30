# Spec Delta

## Purpose

Defines owner-issued, bounded authority for an authorized session to spawn ordinary root sessions across local and paired-PC workspaces, including default non-inheritance, quotas, lifecycle tools, and owner-approved Automation policies.

## ADDED Requirements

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

### Requirement: Non-inheritance, delegation, and quotas

Spawned sessions MUST NOT inherit spawn grants; fork, rewind, and subagent creation MUST NOT inherit them. A child MAY receive a bounded grant only through an owner-configured child policy, and no caller model may choose, widen, or transfer grant authority. Each spawn SHALL reserve its quota before dispatch and bind the creation to a request id; an unknown outcome MUST keep the reservation and MUST NOT automatically retry or create a duplicate.

#### Scenario: Spawned child starts without authority

- **WHEN** a granted session spawns a child without an owner-configured child grant policy
- **THEN** the child is an ordinary root session that cannot spawn further root sessions

#### Scenario: Owner child policy grants bounded authority

- **WHEN** an owner-configured child policy attaches a bounded grant to the child
- **THEN** the child can spawn only within that policy and a request beyond its limits is refused

#### Scenario: Unknown remote delivery

- **WHEN** a remote spawn cannot be confirmed after dispatch
- **THEN** its quota remains reserved, the outcome is reported as unknown with its request id, and a retry creates no duplicate session

#### Scenario: Several orchestrators run at once

- **WHEN** multiple sessions hold separate grants and spawn concurrently
- **THEN** each call is checked against its own scope and limits without granting authority to another session

### Requirement: Root-session lifecycle tools

Model-facing tools SHALL list permitted local and remote targets and sessions, spawn root sessions, prompt them, wait for and read bounded output or events, and stop runs only for sessions the caller is authorized to control. Results MUST distinguish accepted, refused, unknown, completed, input-required, and timeout. Arbitrary existing-session access MUST require owner authorization.

#### Scenario: Prompt and wait for an answer

- **WHEN** a granted session spawns an orchestrator-owned root session, sends a prompt, and waits with its request id
- **THEN** the tool returns the accepted outcome, bounded answer or events, pending interactions, and the next cursor without requiring a lead binding

#### Scenario: Existing session is outside the caller's scope

- **WHEN** a session tries to prompt, wait on, or stop an existing session it did not spawn and has no owner authorization to control
- **THEN** the Host refuses the call without side effects

### Requirement: Wait correlation, human input, and timeout

Wait SHALL correlate the prompt request id. It MUST report a pending question or approval as input-required with the pending interaction and MUST NOT answer or approve it. A wait timeout MUST return current state and cursor without stopping the session, and an unconfirmed prompt delivery MUST report unknown with its request id without claiming success.

#### Scenario: Human input is required

- **WHEN** the target session has a pending question or approval during a wait
- **THEN** the result reports input-required with the pending interaction and does not answer or approve it

#### Scenario: Wait times out

- **WHEN** the wait deadline expires before completion
- **THEN** the result reports timeout with the current state and cursor, the session keeps running, and no stop is sent

#### Scenario: Prompt delivery is unknown

- **WHEN** prompt delivery cannot be confirmed after dispatch
- **THEN** the result reports unknown with the request id and does not claim success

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

An owner-approved Automation policy SHALL bind a per-occurrence grant to the actual Schedule target session through the `agent/pre-step` listener before the first model step, only for a Schedule-sourced message whose task id is registered by the owner. Schedule text, Issue, and PR content MUST NOT create or widen a grant. Plugin unload, missing metadata, or failed validation MUST fail closed without changing unrelated messages, other listeners, or existing board behavior.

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

- **WHEN** owner-configured Automation, granted orchestrators, ungranted workers, an existing unrelated session, queued input, pending tool work, unknown remote delivery, revocation, unload, reload, and restart overlap
- **THEN** only valid grants spawn, quotas and reservations hold, no duplicate follows an unknown response, workers stay refused, and existing board and Schedule behavior remains unchanged
