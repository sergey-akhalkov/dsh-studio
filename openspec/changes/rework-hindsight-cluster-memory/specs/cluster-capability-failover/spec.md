# Spec Delta

## Purpose

Defines how selected cluster capabilities, initially the Hindsight memory writer and the Telegram bridge Hub, remain available or yield authority across one-, two-, and three-voter clusters without changing Raft control-plane quorum.

## ADDED Requirements

### Requirement: Voter-count capability ownership

The cluster SHALL select capability ownership according to the configured voter count: a one-voter cluster operates on its single voter, a three-voter cluster requires a Raft majority, and a two-voter cluster may use timeout-based emergency ownership when its peer is absent. Worker-only nodes MUST NOT own a capability that requires voter authority.

#### Scenario: Single voter operates alone

- **WHEN** the cluster has one voter and that PC is running
- **THEN** it may own the memory writer and Telegram Hub capabilities without waiting for a peer

#### Scenario: Three voters use Raft majority

- **WHEN** a three-voter cluster has two reachable voters
- **THEN** the Raft majority continues control-plane leadership and capability ownership follows the active Raft leader

#### Scenario: Two-voter emergency ownership

- **WHEN** a two-voter cluster loses authenticated responses from the capability owner for longer than the configured timeout
- **THEN** the remaining voter may activate the affected capability as an emergency owner

#### Scenario: Worker-only node cannot own a capability

- **WHEN** a worker-only node is online without a voter capability owner
- **THEN** it does not claim memory-writer or Telegram-Hub ownership

### Requirement: Timeout-based emergency activation

In a two-voter cluster each voter SHALL measure authenticated contact with the other voter: a non-owner counts the owner's responses, the owner counts the other voter's responses; without any contact since startup the timeout starts at startup. After the configurable timeout (default five minutes) without contact, the surviving voter MAY activate emergency capability ownership. The timeout MUST NOT weaken Raft quorum, extend an active lease, or grant unrelated capabilities.

#### Scenario: Absence timeout starts emergency activation

- **WHEN** a two-voter cluster has no successful authenticated contact between its voters for longer than the timeout
- **THEN** the remaining voter starts emergency capability preparation

#### Scenario: Follower goes offline while the owner stays up

- **WHEN** the follower of a two-voter cluster is unavailable and the current owner loses its Raft lease for longer than the timeout
- **THEN** control-plane authority stops immediately and the surviving owner may activate emergency capability ownership only after the timeout

#### Scenario: Cold start with one voter

- **WHEN** one voter of a two-voter cluster starts with no authenticated peer contact
- **THEN** it waits the full timeout from startup before activating emergency capability ownership

#### Scenario: Short outage stays normal

- **WHEN** the owner responds again before the timeout expires
- **THEN** no emergency ownership is activated

#### Scenario: Emergency owner still restores before serving

- **WHEN** emergency memory ownership is activated
- **THEN** the node completes the required pull, restore, and readiness checks before opening memory service

#### Scenario: Emergency activation is capability-scoped

- **WHEN** a node activates emergency memory ownership
- **THEN** it gains no authority to change membership, trust, owner devices, orchestration tasks, or lead sessions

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

- **WHEN** a two-voter cluster has an emergency memory writer but no voter majority
- **THEN** membership, trust, owner-proof, and orchestration mutations remain refused

#### Scenario: Quorum returns

- **WHEN** both voters communicate again and Raft establishes an active leader
- **THEN** control-plane authority returns to that leader and capability ownership follows the current owner rules

### Requirement: Partition divergence is explicit

When two working voters cannot communicate, both MAY activate emergency ownership after the timeout because absence is indistinguishable from failure. The system MUST expose this state, MUST document the possibility of two memory writers or two Telegram Hubs, and MUST NOT claim single-owner safety for that case.

#### Scenario: Symmetric partition

- **WHEN** two voters are online but cannot reach each other for longer than the timeout
- **THEN** both may report emergency ownership and the state is observable

#### Scenario: Reconnection resolves capability conflict

- **WHEN** the two voters reconnect after emergency ownership on both sides
- **THEN** memory follows the snapshot conflict rule and Telegram follows its durable journal reconciliation rule before one side yields

### Requirement: Durable capability state before serving

A capability using emergency ownership MUST durably record its local operations before exposing their effects, and MUST reconcile that record before yielding or resuming normal ownership. An operation with an unknown external outcome MUST NOT be repeated blindly during reconciliation.

#### Scenario: Emergency owner crashes before reconciliation

- **WHEN** an emergency owner stops after durably recording an operation but before quorum returns
- **THEN** a later owner can read that record and reconcile without blind duplicate external effects

#### Scenario: Capability lacks durable state

- **WHEN** a capability cannot durably stage its operations before serving
- **THEN** it does not activate emergency ownership

### Requirement: Membership changes and voter count

Voter membership changes MUST use the existing joint-consensus rules and MUST NOT be inferred from temporary absence or sleep. Adding, removing, or replacing voters MUST be coordinated while the required old and new majorities are reachable; the active voter count determines which ownership mode applies after the change commits.

#### Scenario: One voter grows to two

- **WHEN** a one-voter cluster adds a second voter
- **THEN** the change requires the existing voter and the new voter, and the resulting two-voter cluster uses the two-voter timeout rule

#### Scenario: Two voters grow to three

- **WHEN** a two-voter cluster adds a third voter
- **THEN** both existing voters must participate, and the resulting three-voter cluster uses strict majority ownership

#### Scenario: Three voters shrink to two

- **WHEN** a three-voter cluster removes an unavailable third voter
- **THEN** both remaining voters must participate, and the resulting two-voter cluster uses the timeout rule

#### Scenario: Sleeping PC does not remove a voter

- **WHEN** a voter is temporarily offline or asleep
- **THEN** its voter membership is not automatically removed

#### Scenario: Disabling emergency mode for three voters

- **WHEN** the cluster has three voters
- **THEN** a node without a voter majority does not activate emergency capability ownership
