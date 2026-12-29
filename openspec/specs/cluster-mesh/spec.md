# cluster-mesh Specification

## Purpose

Provides the shared secure LAN peer mesh, quorum leadership and DSH node adapter that let trusted cluster plugins elect one leader and operate durable sessions on other PCs without duplicating mesh code.

## Requirements

### Requirement: Authenticated peer transport

Every peer RPC SHALL use authenticated encrypted transport and bind the authenticated node identity to the request envelope. Unpaired, revoked or identity-mismatched peers MUST be rejected before a handler runs, and no plaintext LAN mode is allowed.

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

Pairing SHALL establish a distinct per-PC identity independent of any Telegram bot token and use expiring one-time invitations confirmed by a person on both PCs with matching fingerprints. Revocation MUST remove RPC and membership access, and Telegram-derived credentials MUST NOT enroll or authenticate a remote-agents node.

#### Scenario: Discovery does not enroll a PC

- **WHEN** an unpaired PC announces itself on the LAN
- **THEN** it is only offered as a candidate in the admin surface and gains no trust, membership or RPC access

#### Scenario: Human confirms both sides

- **WHEN** a person confirms a joining PC locally and on an already-trusted PC using matching fingerprints
- **THEN** the joining PC receives its own node identity and can authenticate to the cluster

#### Scenario: Invitation is expired, reused or mismatched

- **WHEN** an invitation has expired, was already used, or the two fingerprints do not match
- **THEN** enrollment is refused and no node credential or roster change is committed

#### Scenario: Join fails after partial exchange

- **WHEN** pairing fails before both sides confirm and before owner approval commits admission
- **THEN** no partial trust or membership is written and a fresh invitation can be retried safely

#### Scenario: Uncertain admission outcome is reconciled

- **WHEN** the trusted process restarts or loses the response after proposing the membership admission but before finalizing the approved join record, including while quorum is unavailable or the commit is delayed
- **THEN** it preserves an unresolved admission correlated to that operation, defers pairing-trust rollback and re-enrollment for that node until Raft confirms the operation committed or conclusively cannot commit, finalizes a recoverable admission when it commits, and never creates duplicate membership

#### Scenario: A node is revoked and tries to rejoin

- **WHEN** an authorized person revokes a node
- **THEN** its subsequent RPC calls are rejected, it receives no new work or membership updates, and rejoining needs fresh human-confirmed pairing

#### Scenario: Telegram credential is presented

- **WHEN** a credential derived from a Telegram bot token is presented to remote agents
- **THEN** it grants no trust and is not written to remote-agents state or logs

#### Scenario: Pairing needs no Telegram token

- **WHEN** a cluster contains no Telegram configuration
- **THEN** PCs can still pair, authenticate and exchange mesh RPCs

### Requirement: Discovery is only a hint

LAN discovery SHALL only offer a PC as a join candidate in the admin surface. Discovery packets MUST NOT add membership, grant trust or change the active leader; all membership changes MUST be committed through the replicated cluster state.

#### Scenario: Forged or stale announcement

- **WHEN** a discovery packet names an unknown PC or claims a role
- **THEN** the packet changes no membership and no leader state

### Requirement: Console-free LAN join channel

A configured trusted PC SHALL publish a join target and run the inbound join listener; a fresh PC's opt-in SHALL open only scan discovery and outbound requests. Discovery carries public metadata only and grants no trust. Both PCs confirm the same code; owner approval SHALL persist a resumable admission and provision the joiner over an encrypted channel with cluster id, PSK, endpoints, roster and credential. Retries are idempotent; pending deny, expiry and mismatch commit nothing.

#### Scenario: Trusted PC publishes a join target

- **WHEN** a configured PC with an owner UI is running its cluster service
- **THEN** it advertises only its node id, label, mesh port, join port, public key and timestamp as a join target, and accepts signed join requests on its plugin-owned join listener

#### Scenario: Fresh PC discovers without trust

- **WHEN** an unconfigured PC explicitly opts in to LAN discovery
- **THEN** the trusted PC appears only as a join target in its admin surface, no trust, identity credential, membership or cluster configuration is created, and no PSK or owner data is disclosed

#### Scenario: Request creates no trust

- **WHEN** a fresh PC sends a signed join request to a trusted join target
- **THEN** the trusted PC lists a pending request with the matching short code shown on both PCs, while neither PC has committed trust or roster membership yet

#### Scenario: Code-confirmed approval provisions the joiner

- **WHEN** the joining PC confirms the matching code and the trusted owner confirms the code and approves with owner verification
- **THEN** the trusted PC admits the joiner to the replicated roster, and the joiner atomically receives the same cluster id, network PSK, peer endpoints and roster over the encrypted authenticated channel and replicates owner trust and roles through the existing Raft log

#### Scenario: Deny, expiry or mismatch commits nothing

- **WHEN** a pending join request is denied, expires, or is confirmed with a mismatched code on either PC before approval
- **THEN** the request closes with a named outcome and neither trust, membership nor joiner cluster configuration is committed

#### Scenario: Retry after a lost response is idempotent

- **WHEN** a confirmation, approval or provisioning response is lost and the same request is retried, including after the trusted PC restarts or the original invitation expiry passes
- **THEN** the approved persisted admission is resumed, the outcome is the same, the roster keeps a single entry for the joiner and no second credential or membership is created

#### Scenario: Approved admission survives expiry and restart

- **WHEN** the trusted owner has approved a join request and the joining PC has not yet fetched or acknowledged the encrypted provisioning payload
- **THEN** the admission remains recorded and fetchable after the original invitation expiry and trusted restart, and only owner revocation or joiner acknowledgement closes it

#### Scenario: No secrets in discovery, status or logs

- **WHEN** discovery packets, admin status and diagnostics are inspected during onboarding
- **THEN** they contain no network PSK, private key, owner data or invitation JSON, and the PSK exists only in an owner-protected file and the encrypted join payload

### Requirement: Pluggable authorization policy

The shared mesh SHALL authorize plugin cluster actions through a policy supplied by each plugin and MUST NOT impose remote-agents owner-authenticator proofs on Telegram. A replicated command SHALL carry the authorization context its policy requires so every applying node verifies the same command; the library provides replicated owner-trust and nonce primitives for policies that use them.

#### Scenario: Telegram enrollment policy is preserved

- **WHEN** Telegram automatic or static enrollment runs through the shared core without an owner-device proof
- **THEN** its existing Telegram owner and policy authorization is accepted unchanged

#### Scenario: Remote-agents policy rejects an unproven command

- **WHEN** a remote-agents admin command lacks the owner-authenticator proof required by its policy
- **THEN** every voter or applying node rejects it and no replicated state changes

#### Scenario: Replicated proof cannot be replayed

- **WHEN** a proof-carrying replicated command is replayed after leader failover or restart
- **THEN** replicated consumed-proof state prevents a second application

### Requirement: Quorum leader election and lease fencing

Only a majority of voters SHALL elect an active leader, and every active leader SHALL hold a monotonic lease carrying term and epoch. Replicated state mutations, task dispatch and leader-authorised helper-session side effects MUST pass a lease fence before and after each external call; a leader without a current majority lease MUST stop new work. Without quorum there MUST be no active leader.

#### Scenario: Leader loses quorum

- **WHEN** an active leader stops receiving current-term majority contact for the lease duration
- **THEN** its fence rejects new mutations and dispatches and invalidates in-flight calls when they return

#### Scenario: No quorum

- **WHEN** fewer than a majority of voters are reachable
- **THEN** no candidate becomes active and orchestration stays paused

#### Scenario: Ordinary remote session without quorum

- **WHEN** two paired PCs can reach each other but no voter majority exists
- **THEN** ordinary sessions between those reachable PCs can still be created, opened and prompted, while leader-bound orchestration stays paused and owner-proof decisions still require current confirmed owner trust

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

#### Scenario: Worker reaches its task capacity

- **WHEN** a worker-only node is saturated with its concurrency limit
- **THEN** it accepts no further tasks while the voter set and quorum remain unchanged

### Requirement: Durable replicated state with snapshot compaction

Replicated mesh state SHALL persist term, vote, log and snapshots, restore from snapshot plus later entries, and provide verified backup restore from the installed package. Snapshots MUST contain the complete opaque reduced state of every participating reducer, including Telegram Hub routing/outbox payloads, interactions and journals, and MUST NOT contain full session or helper transcripts, private keys or credentials.

#### Scenario: Restart from snapshot and tail

- **WHEN** a node restarts after entries were compacted
- **THEN** it restores the snapshot and reapplies only the remaining log entries before serving

#### Scenario: Compaction preserves Telegram Hub state

- **WHEN** a Telegram mesh state containing topics, outbox items, interactions, actions and drafts is compacted and restored
- **THEN** the complete Hub state is preserved, not reconstructed from missing log entries

#### Scenario: Snapshot excludes full transcripts and secrets

- **WHEN** a snapshot is written for any reducer
- **THEN** it contains the reduced state and allowed bounded Hub routing/outbox payloads but no full session or helper transcript, private key or credential

#### Scenario: Legacy Telegram state is upgraded with backup

- **WHEN** a node with a legacy Telegram Raft state file first compacts under the shared core
- **THEN** it writes and verifies a backup before atomically replacing the state and preserves the prior committed Hub state

#### Scenario: Older binary refuses compacted state

- **WHEN** an older binary opens a versioned compacted state it does not understand
- **THEN** it refuses fail-closed without rewriting it and the operator restores the verified backup before running the older release

#### Scenario: Installed restore entry point

- **WHEN** an operator rolls back from an installed setup without a source checkout
- **THEN** the installed package verifies and restores the pre-compaction backup atomically before an older binary runs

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

### Requirement: Durable node event queue and backpressure

The node adapter SHALL keep a bounded durable event queue. Events MUST be removed only after acknowledgement. The admission bound MUST reserve one attention and one terminal record of headroom per in-flight task, and a task MUST have at most one unacknowledged attention record; further attention for that task waits until the leader acknowledges it.

#### Scenario: Event acknowledgement is lost

- **WHEN** the leader does not acknowledge a helper event
- **THEN** the event stays queued and is replayed after reconnecting without duplication by event id

#### Scenario: Backlog reaches its bound

- **WHEN** unacknowledged events reach the configured entry or byte limit
- **THEN** the worker stops admitting new remote task work while existing runs may continue, reserved headroom retains one attention and one terminal record per in-flight task within the hard cap, and admissions resume after acknowledgements free space

#### Scenario: All in-flight tasks finish while the leader is offline

- **WHEN** every admitted task requests its allowed approval and then finishes before the leader acknowledges any event
- **THEN** the queue stays within its configured hard cap, keeps every terminal record and each task's one attention record, and admits no new tasks until acknowledgements arrive

#### Scenario: Multiple sequential attention requests while the leader is offline

- **WHEN** a task with an unacknowledged attention record requests another approval before the leader acknowledges that record
- **THEN** the second request waits, no second attention record is enqueued until the first is acknowledged, and after acknowledgement it may proceed while local completion stays within reserved headroom and the hard cap

### Requirement: Node question and approval authority

The node adapter SHALL remain the authority for questions and approvals. The first valid answer from local owner UI or a proven remote channel MUST win once, and expiry MUST fail closed.

#### Scenario: Two answers arrive

- **WHEN** a local person and a proven remote owner channel answer the same question concurrently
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
