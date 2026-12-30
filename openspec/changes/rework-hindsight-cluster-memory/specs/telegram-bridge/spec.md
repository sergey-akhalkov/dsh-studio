# Spec Delta

## MODIFIED Requirements

### Requirement: Reload scope

Handled-identity suppression SHALL be scoped to one observer lifetime. After a mid-turn reload, a turn-end completion MAY resend the final assistant text once. Inbound journal entries and topic mappings are durable. Normal outbound queues and handled identities are memory only; an emergency Hub MUST durably journal outbound items and unknown outcomes for reconciliation without blind resends.

#### Scenario: Refused and uncertain text may repeat once after reload

- **WHEN** the observer is replaced mid-turn and the turn then ends
- **THEN** the completion may carry the final text once, including a pre-reload refused or uncertain message

#### Scenario: Emergency Hub retains outbound work across reload

- **WHEN** an emergency Hub reloads after staging an outbound message whose external outcome is not confirmed
- **THEN** the durable journal restores the item as uncertain and does not resend it blindly

## ADDED Requirements

### Requirement: Two-voter emergency Hub

The Telegram bridge SHALL follow the cluster capability ownership rule: one voter runs the Hub directly, three voters use the Raft majority, and a two-voter cluster MAY activate the remaining voter as an emergency Hub after the configured owner-absence timeout. An emergency Hub SHALL remain outbound-only and MUST NOT advertise an inbound listener or public URL.

#### Scenario: One of two voters remains online

- **WHEN** a two-voter bridge loses authenticated Hub responses for longer than the configured timeout
- **THEN** the remaining voter prepares an emergency Hub instead of leaving Telegram delivery permanently stopped

#### Scenario: Emergency Hub polls Telegram

- **WHEN** the emergency Hub has completed its durability and ownership checks
- **THEN** it polls Telegram using a durable offset and accepts Connector events locally

#### Scenario: Three-voter cluster lacks majority

- **WHEN** a three-voter bridge has no Raft majority
- **THEN** it does not activate an emergency Hub

### Requirement: Emergency Hub capability limits

An emergency Hub SHALL keep text delivery, topics, questions, approvals, and commands available under its durable journal. It MUST refuse `telegram_send_file` with a clear unavailable error while no normal leader lease exists, because file transfers require the active leader lease and are not buffered as durable emergency work.

#### Scenario: File sharing during emergency ownership

- **WHEN** a root session calls `telegram_send_file` while only an emergency Hub is active
- **THEN** the tool returns an explicit unavailable error and sends no file or message

#### Scenario: Text delivery during emergency ownership

- **WHEN** an emergency Hub is active and receives a normal prompt or completion
- **THEN** text delivery and durable topic state continue through the emergency journal

#### Scenario: File sharing under normal leadership

- **WHEN** a normal Hub with an active leader lease owns the bridge
- **THEN** existing `telegram_send_file` behavior remains unchanged

### Requirement: Emergency Hub durable local state

Before polling the next page or exposing a side effect, an emergency Hub SHALL durably store received updates, the confirmed offset, accepted Connector events, outbound items, send outcomes, topic bindings, and interaction state in a local journal. It MUST persist received updates before advancing the Telegram offset, use stable event and action identifiers, and reconcile the journal with the chosen Hub before normal quorum-backed ownership resumes.

#### Scenario: Crash after receiving updates

- **WHEN** the emergency Hub stores updates and crashes before advancing the offset
- **THEN** restart resumes from the stored offset without losing the stored updates

#### Scenario: Crash after an uncertain send

- **WHEN** an emergency Hub records an outbound send with an unknown result and then restarts
- **THEN** the item is restored as uncertain and is not sent again blindly

#### Scenario: Quorum returns after local work

- **WHEN** the cluster regains a Raft majority after emergency Hub activity
- **THEN** the emergency journal is reconciled with the selected Hub before either side resumes polling or sending new external actions

#### Scenario: Offset is never advanced before durable storage

- **WHEN** the emergency Hub has not durably stored an update batch
- **THEN** it does not request a higher offset from Telegram

### Requirement: Returning Hub checks before polling

A Telegram node returning after an absence longer than the configured timeout SHALL NOT start `getUpdates` or send outbound actions until it has checked its known peers and the current Hub state. If a newer Hub exists, the returning node MUST become a follower, synchronize its durable state, and remain unable to poll or send until normal ownership rules select it again.

#### Scenario: Old Hub returns to a newer Hub

- **WHEN** a former Hub returns after a long absence and finds a newer active Hub
- **THEN** it does not poll Telegram, becomes a follower, and synchronizes

#### Scenario: Returning Hub cannot poll during check

- **WHEN** a returning Hub has not completed its ownership check
- **THEN** it does not call `getUpdates` or send messages

#### Scenario: Returning Hub with no new Hub

- **WHEN** a returning node finds no newer Hub after its absence check
- **THEN** normal or configured emergency ownership rules decide whether it may act

### Requirement: Emergency Hub partition disclosure

The bridge SHALL expose when an emergency Hub is active and MUST document that a network partition between two working PCs can produce two Hubs polling the same bot token. In that case Telegram delivery can duplicate, lose availability of some updates, or conflict on `getUpdates`; the bridge MUST NOT claim automatic exclusion or a strict single gateway.

#### Scenario: Two emergency Hubs after partition

- **WHEN** two voters cannot reach each other and both activate emergency Hub ownership
- **THEN** both report the emergency state and the documented `getUpdates` and duplicate-delivery risk applies

#### Scenario: Telegram reports another consumer

- **WHEN** an emergency or returning Hub receives a `409 Conflict` from Telegram
- **THEN** it backs off, consumes no updates, and exposes the conflict state

#### Scenario: Strict single gateway requested later

- **WHEN** the owner requires exactly one Telegram consumer under every network partition
- **THEN** that requirement needs a separate external arbiter or single gateway and is not claimed by this capability
