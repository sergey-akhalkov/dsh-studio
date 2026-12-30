# Spec Delta

## Purpose

Defines how selected cluster capabilities, initially the Hindsight memory writer and the Telegram bridge Hub, remain available or yield authority across arbitrary voter counts without weakening Raft control-plane quorum.

## ADDED Requirements

### Requirement: Capability ownership policy

While a Raft majority exists, a capability owner SHALL follow the active Raft leader. A one-voter cluster SHALL operate directly. Each capability SHALL declare whether timeout-based emergency ownership is enabled and for which voter counts: Telegram Hub enables it for every count; Hindsight memory keeps direct one-voter operation, two-voter emergency, and strict Raft majority for three or more voters. Worker-only nodes MUST NOT own voter-authority capabilities.

#### Scenario: Single voter operates alone

- **WHEN** the cluster has one voter and that PC is running
- **THEN** it may own the memory writer and Telegram Hub capabilities without waiting for a peer

#### Scenario: Three voters use Raft majority

- **WHEN** a three-voter cluster has two reachable voters
- **THEN** the Raft majority continues control-plane leadership and capability ownership follows the active Raft leader

#### Scenario: Three-voter Telegram Hub uses emergency ownership

- **WHEN** a three-or-more-voter Telegram bridge loses quorum and authenticated leader contact for longer than the configured timeout
- **THEN** the available voter permitted by the Telegram Hub policy may activate emergency Hub ownership

#### Scenario: Three-voter Hindsight memory keeps strict majority

- **WHEN** a three-voter cluster has no Raft majority
- **THEN** Hindsight memory does not activate emergency ownership without opt-in and waits for a Raft majority

#### Scenario: Worker-only node cannot own a capability

- **WHEN** a worker-only node is online without a voter capability owner
- **THEN** it does not claim memory-writer or Telegram-Hub ownership

### Requirement: Timeout-based emergency activation

Each multi-voter voter SHALL start a quorum-absence timer when no active quorum leader is observed, or at startup before one exists. Only authenticated contact with an active quorum leader cancels it; peer contact only informs candidate selection and MUST NOT reset it. After the timeout (default five minutes) a permitted voter MAY activate emergency ownership; a Raft owner losing quorum stops control-plane authority immediately and waits the timeout. The timeout MUST NOT weaken Raft quorum.

#### Scenario: Absence timeout starts emergency activation

- **WHEN** a permitted multi-voter cluster has no active quorum leader for longer than the timeout
- **THEN** the available voter starts emergency capability preparation

#### Scenario: Connected minority keeps the timer running

- **WHEN** two voters of a five-voter cluster reach each other but cannot form a majority and no active quorum leader appears for longer than the timeout
- **THEN** both keep the quorum-absence timer and select one emergency owner by priority, and the lower-priority voter yields

#### Scenario: Peer contact does not reset the timer

- **WHEN** permitted voters exchange authenticated emergency candidates while no active quorum leader exists
- **THEN** the quorum-absence timer continues and emergency activation is not postponed indefinitely by peer contact

#### Scenario: Follower goes offline while the owner stays up

- **WHEN** a follower is unavailable and the current owner has no active quorum leader for longer than the timeout
- **THEN** control-plane authority stops immediately and the owner may activate emergency capability ownership only after the timeout

#### Scenario: Cold start with one voter

- **WHEN** one voter of a permitted multi-voter cluster starts with no authenticated active quorum leader
- **THEN** it waits the full timeout from startup before activating emergency capability ownership

#### Scenario: Short outage stays normal

- **WHEN** an active quorum leader responds again before the timeout expires
- **THEN** no emergency ownership is activated

#### Scenario: Emergency owner still restores before serving

- **WHEN** emergency memory ownership is activated
- **THEN** the node completes the required pull, restore, and readiness checks before opening memory service

#### Scenario: Emergency activation is capability-scoped

- **WHEN** a node activates emergency memory or Telegram Hub ownership
- **THEN** it gains no authority to change membership, trust, owner devices, orchestration tasks, or lead sessions

#### Scenario: Reachable voters select one emergency owner

- **WHEN** several permitted voters in one connected reachable set have no Raft majority or owner contact after the timeout
- **THEN** they select one emergency owner by deterministic fixed priority from the cluster roster with node-id tie-break, and lower-priority reachable voters yield before serving

#### Scenario: Single available voter selects itself

- **WHEN** only one permitted voter is available after the timeout
- **THEN** it selects itself as emergency owner without waiting for an unreachable voter

### Requirement: Returning node checks for a newer owner

A node returning after an absence longer than the timeout MUST NOT serve its capability before checking known peers and the current owner state. If a newer leader or capability owner exists, the returning node MUST become a follower and synchronize before it can own the capability again; absence duration MUST be based on persisted time so a reboot does not reset it.

#### Scenario: Returning former owner yields

- **WHEN** a PC returns after being absent longer than the timeout and finds a newer memory writer or Telegram Hub
- **THEN** it does not serve the capability and synchronizes as a follower

#### Scenario: Returning node does not poll or write before check

- **WHEN** a returning PC has not completed its owner check
- **THEN** it does not write memory or poll Telegram

#### Scenario: Short absence rejoins normally

- **WHEN** a PC returns after an absence no longer than the timeout
- **THEN** normal Raft rejoin rules decide leadership without forcing a capability handoff

### Requirement: Emergency ownership does not restore Raft authority

Emergency capability ownership SHALL remain separate from Raft active leadership. Replicated membership changes, trust updates, owner approval, orchestration board mutations, and task dispatch MUST continue to require an active majority lease and MUST NOT be authorized by emergency ownership.

#### Scenario: No quorum still blocks control-plane mutation

- **WHEN** a cluster has an emergency capability owner but no voter majority
- **THEN** membership, trust, owner-proof, and orchestration mutations remain refused

#### Scenario: Quorum returns

- **WHEN** voters communicate again and Raft establishes an active leader
- **THEN** control-plane authority returns to that leader and capability ownership follows the current owner rules

### Requirement: Partition divergence is explicit

Working voters that cannot communicate across partitions MAY each elect one emergency owner per connected component after the timeout. The system MUST expose this state, document concurrent owners, and MUST NOT claim single-owner safety. Returning yield resolves authority only after reconnection and does not prevent or undo operations during partition.

#### Scenario: Symmetric partition

- **WHEN** working voters are online but cannot reach each other for longer than the timeout
- **THEN** each isolated component may report one emergency owner and the state is observable

#### Scenario: Reconnection resolves capability conflict

- **WHEN** partitioned components reconnect after emergency ownership on each side
- **THEN** memory follows the snapshot conflict rule and Telegram follows its durable journal reconciliation rule before one side yields

#### Scenario: Returning yield does not undo concurrent effects

- **WHEN** a former owner yields after reconnecting following a partition
- **THEN** notifications or commands already executed during the partition remain external effects; duplicate notifications and conflicting state are reconciled by the capability rules and cannot be silently erased

### Requirement: Durable capability state before serving

A capability using emergency ownership MUST durably record its local operations before exposing their effects, and MUST reconcile that record before yielding or resuming normal ownership. An operation with an unknown external outcome MUST NOT be repeated blindly during reconciliation unless the capability contract explicitly permits duplicates; target-owned commands MUST execute once and return their recorded outcome on replay.

#### Scenario: Emergency owner crashes before reconciliation

- **WHEN** an emergency owner stops after durably recording an operation but before quorum returns
- **THEN** a later owner can read that record and reconcile without blind duplicate external effects

#### Scenario: Capability lacks durable state

- **WHEN** a capability cannot durably stage its operations before serving
- **THEN** it does not activate emergency ownership

#### Scenario: Allowed notification retry

- **WHEN** a Telegram notification has an unknown delivery outcome
- **THEN** its stable journal item may be retried with a possible duplicate

#### Scenario: Command replay returns recorded outcome

- **WHEN** a target-owned command is delivered again after a leader change
- **THEN** its executor returns the recorded outcome without executing the command a second time

### Requirement: Membership changes and voter count

Voter membership changes MUST use the existing joint-consensus rules and MUST NOT be inferred from temporary absence or sleep. Adding, removing, or replacing voters MUST be coordinated while the required old and new majorities are reachable; the committed configuration and each capability's declared voter policy determine which ownership mode applies after the change commits.

#### Scenario: One voter grows to two

- **WHEN** a one-voter cluster adds a second voter
- **THEN** the change requires the existing voter and the new voter, and the resulting two-voter cluster uses the timeout rule where the capability enables it

#### Scenario: Two voters grow to three

- **WHEN** a two-voter cluster adds a third voter
- **THEN** both existing voters must participate, and after commit each capability uses its declared three-voter policy

#### Scenario: Three voters shrink to two

- **WHEN** a three-voter cluster removes an unavailable third voter
- **THEN** both remaining voters must participate, and the resulting two-voter cluster uses the timeout rule where the capability enables it

#### Scenario: Sleeping PC does not remove a voter

- **WHEN** a voter is temporarily offline or asleep
- **THEN** its voter membership is not automatically removed

#### Scenario: Worker-only node cannot activate emergency ownership

- **WHEN** a worker-only node is isolated from all voters
- **THEN** it does not activate emergency capability ownership
