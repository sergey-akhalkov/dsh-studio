# Spec Delta

## Purpose

Provides the shared secure LAN peer mesh, quorum leadership and DSH node adapter that let trusted cluster plugins elect one leader and operate durable sessions on other PCs without duplicating mesh code.

## ADDED Requirements

### Requirement: Authenticated peer transport

Every peer RPC SHALL use authenticated encrypted transport and bind the authenticated peer identity to the request envelope. Unpaired, revoked or identity-mismatched peers MUST be rejected before a handler runs, and no plaintext LAN mode is allowed.

#### Scenario: Unknown peer calls a method

- **WHEN** a peer without valid credentials calls any mesh RPC
- **THEN** the request is rejected before any handler or DSH operation runs

#### Scenario: Sender identity does not match transport identity

- **WHEN** an authenticated peer sends an envelope whose sender differs from its bound identity
- **THEN** the request is rejected and no state or session changes

#### Scenario: Paired peer calls an allowed method

- **WHEN** a paired, authorized peer calls an allowed method over the encrypted transport
- **THEN** the handler runs with the authenticated peer identity available for authorization

### Requirement: Independent per-PC pairing and revocation

Pairing SHALL establish a distinct identity for each participating PC independent of any Telegram bot token. Joining MUST require human confirmation on the joining PC and on an already-trusted PC; each node MUST be revocable, and a revoked node MUST lose RPC and membership access.

#### Scenario: Discovery does not enroll a PC

- **WHEN** an unpaired PC announces itself on the LAN
- **THEN** it is only offered as a candidate and gains no trust, membership or RPC access

#### Scenario: Human confirms both sides

- **WHEN** a person confirms a joining PC locally and on an already-trusted PC
- **THEN** the joining PC receives its own node identity and can authenticate to the cluster

#### Scenario: A node is revoked

- **WHEN** an authorized person revokes a node
- **THEN** its subsequent RPC calls are rejected and it receives no new work or membership updates

#### Scenario: Pairing needs no Telegram token

- **WHEN** a cluster contains no Telegram configuration
- **THEN** PCs can still pair, authenticate and exchange mesh RPCs

### Requirement: Discovery is only a hint

LAN discovery SHALL only advertise a PC as a join candidate. Discovery packets MUST NOT add membership, grant trust or change the active leader; all membership changes MUST be committed through the replicated cluster state.

#### Scenario: Forged or stale announcement

- **WHEN** a discovery packet names an unknown PC or claims a role
- **THEN** the packet changes no membership and no leader state

### Requirement: Quorum leader election and lease fencing

Only a majority of voters SHALL elect an active leader, and every active leader SHALL hold a monotonic lease carrying term and epoch. State mutations, task dispatch and remote session side effects MUST pass a lease fence before and after each external call, and a leader without a current majority lease MUST stop new work. Without quorum there MUST be no active leader.

#### Scenario: Leader loses quorum

- **WHEN** an active leader stops receiving current-term majority contact for the lease duration
- **THEN** its fence rejects new mutations and dispatches and invalidates in-flight calls when they return

#### Scenario: No quorum

- **WHEN** fewer than a majority of voters are reachable
- **THEN** no candidate becomes active and orchestration stays paused

#### Scenario: Stale result returns after failover

- **WHEN** a result or acknowledgement from an earlier term or epoch arrives at the new leader
- **THEN** it is rejected or recorded as stale and cannot change the current attempt

#### Scenario: Single voter

- **WHEN** the cluster has one voter and it is running
- **THEN** it elects itself and can hold an active lease

### Requirement: Membership roles and removal

Every cluster node SHALL have a replicated role: voter, worker, or both. Voter membership MUST change through safe catch-up and quorum transitions; worker membership MUST be addable and removable without changing quorum. A removed node MUST NOT vote or accept new work.

#### Scenario: Add a worker

- **WHEN** an authorized membership change adds a worker-only node
- **THEN** the worker appears in the roster and accepts tasks while the voter set and quorum stay unchanged

#### Scenario: Remove a voter

- **WHEN** an authorized membership change removes a voter
- **THEN** the committed voter set and quorum threshold are updated and the removed node can no longer vote

#### Scenario: Worker-only node attempts leadership

- **WHEN** a worker-only node starts an election or claims leadership
- **THEN** voters reject the claim and it cannot mutate cluster state

### Requirement: Durable replicated state with snapshot compaction

Replicated mesh state SHALL persist term, vote, log and snapshot data and MUST restore from a snapshot plus later log entries. The log MUST be compactable so long-running clusters keep bounded storage and restart cost; snapshots MUST NOT contain session transcripts.

#### Scenario: Restart from snapshot and tail

- **WHEN** a node restarts after entries were compacted
- **THEN** it restores the snapshot and reapplies only the remaining log entries before serving

#### Scenario: Log compaction runs

- **WHEN** committed entries are covered by a snapshot
- **THEN** storage and restart replay no longer grow with those old entries while the state remains identical

#### Scenario: Snapshot excludes transcripts

- **WHEN** a snapshot is written for orchestration state
- **THEN** it contains decisions, task and membership data but no helper session transcript text

### Requirement: Idempotent node session operations

The shared node adapter SHALL expose narrow versioned operations on the local DSH host: capability and capacity status, workspace listing, session create, list and event reads, prompt, follow-up and stop. Create and prompt MUST be idempotent by request id and survive retries; stop MUST affect only the run it named.

#### Scenario: Retried create

- **WHEN** the same create request id arrives twice after a lost response
- **THEN** the adapter returns the same session id without creating another session

#### Scenario: Retried prompt

- **WHEN** the same prompt request id is retried
- **THEN** the prompt is delivered at most once and the duplicate receives the recorded outcome

#### Scenario: Late stop retry

- **WHEN** a stop retry arrives after the named run ended and a later run started
- **THEN** the adapter does not stop the later run and reports the recorded outcome

### Requirement: Durable node event queue and interaction authority

The node adapter SHALL keep a durable event queue and remain the authority for questions and approvals. Events MUST be removed only after acknowledgement; the first valid answer from local UI or a relayed channel MUST win once; an unanswered approval MUST expire fail-closed.

#### Scenario: Event acknowledgement is lost

- **WHEN** the leader does not acknowledge a helper event
- **THEN** the event stays queued and is replayed after reconnecting without duplication by event id

#### Scenario: Two answers arrive

- **WHEN** a local person and a relayed channel answer the same question concurrently
- **THEN** the first valid answer is applied once and the other is ignored

#### Scenario: Approval expires

- **WHEN** an approval is not answered before its expiry
- **THEN** the requested action is not allowed and the caller receives a closed or unavailable outcome

### Requirement: Node RPC authorization and capability advertisement

Every node RPC MUST authorize the authenticated caller for the requested operation and scope. Nodes MUST advertise only supported operations, configured workspaces, capacity and resource slots; a peer MUST NOT bypass configured workspace roots or act on sessions outside its authority.

#### Scenario: Unauthorized workspace request

- **WHEN** a peer requests a workspace or session outside the worker's configured roots or caller scope
- **THEN** the node adapter refuses the request without resolving or mutating that resource

#### Scenario: Capabilities reflect configuration

- **WHEN** a worker reports status
- **THEN** it lists only supported operations and currently configured workspaces, capacity and resource slots

#### Scenario: Non-leader orchestration RPC

- **WHEN** a node without an active leader lease attempts a leader-only mutation through the cluster service
- **THEN** the mutation is refused and no task or membership state changes

### Requirement: Telegram bridge compatibility through shared core

The Telegram bridge SHALL use the shared mesh transport, leadership and node adapter while retaining its Hub state machine, topics, outbox and Telegram enrollment policy. Its existing mesh behavior MUST remain unchanged, and the shared core MUST NOT require Telegram credentials.

#### Scenario: Existing Telegram mesh behavior

- **WHEN** the Telegram bridge runs on the shared core with its existing configuration
- **THEN** its single bot consumer, topics, approvals, failover and automatic or static enrollment behave as before

#### Scenario: Shared core without Telegram

- **WHEN** the shared mesh core is used by remote agents on a cluster with no Telegram plugin
- **THEN** transport, leadership and node adapter operations work without any Telegram token or Telegram state
