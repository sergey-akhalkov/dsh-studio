# Spec Delta

## MODIFIED Requirements

### Requirement: Reload scope

Handled-identity suppression SHALL be scoped to one observer lifetime. After a mid-turn reload, a turn-end completion MAY resend the final assistant text once. Inbound journal entries and topic mappings are durable. Normal outbound queues and handled identities are memory only; an emergency Hub MUST durably journal outbound items and outcomes for reconciliation, retry notifications with unknown outcomes, and never resend commands blindly.

#### Scenario: Refused and uncertain text may repeat once after reload

- **WHEN** the observer is replaced mid-turn and the turn then ends
- **THEN** the completion may carry the final text once, including a pre-reload refused or uncertain message

#### Scenario: Emergency Hub retains outbound work across reload

- **WHEN** an emergency Hub reloads after staging a notification whose external outcome is not confirmed
- **THEN** the durable journal restores the notification and retries it with a possible duplicate

#### Scenario: Emergency Hub does not replay commands blindly

- **WHEN** an emergency Hub reloads after staging a command whose external outcome is not confirmed
- **THEN** the command is not re-executed; its target executor returns the recorded outcome or keeps the command pending

### Requirement: Agent artifact sharing to Telegram

The bridge SHALL register `telegram_send_file` for live root sessions. It SHALL accept local `file_path` and optional caption, send GIFs as animations and other files as documents to the session topic, creating it when missing, and refuse source or credential files, files over 50 MiB, subagent sessions, and a bridge without an active runtime. File bytes SHALL travel in bounded chunks to the active Hub and be sent only under an active ownership lease, never in Raft state or the outbox. The tool SHALL return the message id or a clear error without automatic retry.

#### Scenario: Agent shares a GIF

- **WHEN** a root session calls `telegram_send_file` with a local GIF path
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's topic, and the tool returns its message id

#### Scenario: HTML artifact is shared

- **WHEN** a root session calls `telegram_send_file` with an HTML file
- **THEN** the file is uploaded as a document and the source-code filter does not block it

#### Scenario: Source code is refused

- **WHEN** the tool is called with a `.ts`, `.js`, `.py`, or similar source-code path
- **THEN** the tool rejects it before any upload RPC and no Telegram message is sent

#### Scenario: Emergency Hub shares a file

- **WHEN** a root session calls `telegram_send_file` while an emergency Hub holds the active ownership lease
- **THEN** the file is delivered to the session's topic and the tool returns its message id

#### Scenario: Leader changes during a transfer

- **WHEN** the Hub loses its ownership lease after receiving only part of the chunks
- **THEN** the transfer does not complete, no partial file is sent, and the tool reports failure

### Requirement: One topic per root session

While one Hub owner is authoritative, the bridge SHALL own exactly one authoritative forum topic per root session, persisted as `creating` before creation and `active` with the thread id after it. A topic SHALL be created lazily at the first root turn, immediately before first content send, or when the owner selects the session in `/sessions`; session start, title, or `step/start` MUST NOT create one. Live mappings MUST NOT be evicted, and a subagent or fork session MUST get no topic.

#### Scenario: A lost creation response leaves the stored thread authoritative

- **WHEN** the first creation created a topic but its response was lost and the recorded retry succeeds
- **THEN** the stored thread stays the only routing destination and the duplicate is never used

#### Scenario: A root session gets one topic on its first message

- **WHEN** a root session without a live topic delivers its first assistant message
- **THEN** exactly one topic is created immediately before that send and its thread id is stored

#### Scenario: A turn start creates the working topic

- **WHEN** a root session starts a turn before any assistant message
- **THEN** exactly one topic is created with the working marker and no empty message is sent

#### Scenario: Session start and step start create no topic

- **WHEN** a root session emits a title or `step/start` before any turn start or assistant message
- **THEN** no topic is created and no empty topic is left in the group

#### Scenario: An existing topic is reused

- **WHEN** a root session with an active topic delivers a message
- **THEN** that topic receives the message and no second topic is created

#### Scenario: Live mapping is never evicted

- **WHEN** the state cap is reached while sessions still route
- **THEN** live mappings are kept

#### Scenario: Subagent stays silent

- **WHEN** a subagent session completes a turn
- **THEN** no topic is created and no message is sent

## ADDED Requirements

### Requirement: Emergency Hub capability ownership

The bridge SHALL follow capability ownership: with quorum the active Raft leader owns the Hub; one voter runs directly; emergency ownership is enabled at every voter count after the configured timeout (default five minutes) without an active quorum leader. Reachable voters select one emergency owner per connected component by fixed roster priority; a single available voter selects itself. Without an owner, work waits. Emergency Hub opens no public inbound listener or webhook.

#### Scenario: One of two voters remains online

- **WHEN** a two-voter bridge has no active quorum leader for longer than the configured timeout and only one voter is available
- **THEN** the remaining voter activates an emergency Hub instead of leaving Telegram delivery permanently stopped

#### Scenario: One of three or more voters remains online

- **WHEN** a three-or-more-voter bridge has no active quorum leader for longer than the configured timeout and only one voter is available
- **THEN** the remaining voter activates an emergency Hub

#### Scenario: Reachable voters select one priority owner

- **WHEN** several voters are reachable without a Raft majority after the timeout
- **THEN** they select one emergency Hub owner by fixed roster priority with node-id tie-break and the others route RPC to it

#### Scenario: Connected minority without majority starts emergency Hub

- **WHEN** two voters of a five-voter bridge reach each other but cannot form a majority and no active quorum leader appears for longer than the timeout
- **THEN** both keep the quorum-absence timer and select one emergency Hub owner by priority, and the lower-priority voter yields

#### Scenario: No owner yet waits

- **WHEN** no Raft leader or emergency Hub owner exists
- **THEN** notifications and commands wait and are not sent to the General topic as a fallback

#### Scenario: Emergency Hub polls Telegram

- **WHEN** the emergency Hub has completed its durability and ownership checks
- **THEN** it polls Telegram using a durable offset and accepts Connector events

#### Scenario: Emergency Hub has no inbound listener

- **WHEN** an emergency Hub is active
- **THEN** it opens no inbound Telegram webhook or public HTTP listener

### Requirement: Full Bridge under emergency ownership

An emergency Hub SHALL provide full Telegram Bridge behavior through capability-aware leadership, proposer, and state adapters plus its durable journal. It MUST use saved topic bindings, create missing topics without blind retry of unknown creation, and MUST NOT fall back to the General topic. One owner keeps one authoritative topic per session; reconciliation selects one binding and suppresses the rest. Commands execute once at the session-owning PC; questions and approvals resolve once.

#### Scenario: Full feature set remains available

- **WHEN** an emergency Hub holds the active ownership lease
- **THEN** polling, commands, notifications, verbose streaming, owner echoes, topics, history, questions, approvals, rate-limited delivery, audience checks, and file sharing behave through the emergency journal

#### Scenario: Text delivery during emergency ownership

- **WHEN** an emergency Hub is active and receives a normal prompt or completion
- **THEN** text delivery and durable topic state continue through the emergency journal

#### Scenario: Commands work during emergency ownership

- **WHEN** the owner sends `/new`, `/sessions`, `/stop`, `/inbox`, `/verbose`, or `/quiet` to an active emergency Hub
- **THEN** the command is served with normal behavior and persisted in the emergency journal

#### Scenario: Questions and approvals work during emergency ownership

- **WHEN** a session opens a question or approval while an emergency Hub is active
- **THEN** the card is sent, the owner's answer or decision is accepted once, and the result reaches the owning session

#### Scenario: File sharing under emergency leadership

- **WHEN** a root session calls `telegram_send_file` while an emergency Hub holds the active ownership lease
- **THEN** the tool sends the file to the session's Telegram topic

#### Scenario: Notification retry may duplicate

- **WHEN** a notification send outcome is unknown and the emergency Hub retries it
- **THEN** the notification may be delivered more than once

#### Scenario: Command replay is not re-executed

- **WHEN** the same command is delivered again after a leader change
- **THEN** the owning executor returns the recorded outcome and does not execute it again

#### Scenario: Question answer is single-winner

- **WHEN** the GUI and Telegram both provide an answer to the same open question
- **THEN** the owning session accepts the first valid answer once and rejects or ignores the second

#### Scenario: Topic creation is not blindly retried

- **WHEN** an emergency Hub needs a topic for a session with no saved binding
- **THEN** it creates the topic and saves the binding; an unknown creation outcome is not blindly retried

### Requirement: Emergency Hub durable local state and reconciliation

Before polling the next page or exposing a side effect, an emergency Hub SHALL durably journal received updates, confirmed offset, accepted events, outbound items, outcomes, topics, interactions, actions, drafts, attention, and all Hub commands. It MUST persist updates before advancing the offset, restore after failure, apply commands over locally applied Raft state, and replay them into Raft in deterministic order before normal ownership resumes without overwriting unconfirmed work.

#### Scenario: Crash after receiving updates

- **WHEN** the emergency Hub stores updates and crashes before advancing the offset
- **THEN** restart resumes from the stored offset without losing the stored updates

#### Scenario: Crash after an uncertain send

- **WHEN** an emergency Hub records an outbound notification with an unknown result and then restarts
- **THEN** the item is restored and retried with a possible duplicate, while a staged command is not re-executed

#### Scenario: Quorum returns after local work

- **WHEN** the cluster regains a Raft majority after emergency Hub activity
- **THEN** the emergency journal is replayed and reconciled with the selected Hub before either side resumes polling or sending new external actions

#### Scenario: Offset is never advanced before durable storage

- **WHEN** the emergency Hub has not durably stored an update batch
- **THEN** it does not request a higher offset from Telegram

#### Scenario: Hub state commands survive reload

- **WHEN** an emergency Hub reloads after applying topic, interaction, outbox, or offset commands locally
- **THEN** the restored overlay reproduces the same Hub state and pending work without losing or duplicating commands

#### Scenario: Journal replay keeps unconfirmed branch

- **WHEN** the emergency journal is replayed into Raft after quorum returns
- **THEN** unconfirmed local commands are proposed before normal ownership resumes and are not overwritten by the base Raft state

### Requirement: Event and delivery receipt recovery

A Connector SHALL persist an event until delivery is confirmed or terminally resolved. Events and receipts SHALL be copied asynchronously over authenticated mesh to trusted peers using stable identifiers and merge by identifier. A replacement owner SHALL deliver only events whose durable copy reached an available peer. Commands MUST remain owned by the target-session PC and MUST NOT migrate. Queue bounds and write failures MUST be explicit.

#### Scenario: Already copied event survives source PC loss

- **WHEN** the PC that originated a saved event becomes unavailable and another trusted peer holds a durable copy
- **THEN** the current owner can deliver that notification after it is selected

#### Scenario: Uncopied last event may be lost

- **WHEN** a PC fails before its latest event is copied to a trusted peer
- **THEN** other PCs do not promise delivery of that uncopied event

#### Scenario: Receipt suppresses a duplicate retry

- **WHEN** a trusted peer holds a delivery receipt for a notification after its outcome was confirmed
- **THEN** a later owner does not send that notification again

#### Scenario: Event copies merge by identifier

- **WHEN** two peers hold overlapping event copies and receipts after reconnection
- **THEN** they merge by stable identifiers without duplicating or losing acknowledged work

#### Scenario: Command does not migrate to another executor

- **WHEN** a command targets a session on an unavailable PC
- **THEN** another Hub does not execute it for that PC; it remains pending or returns unavailable

#### Scenario: Bounded queue overflow is explicit

- **WHEN** the local event queue reaches its bound or a durable write fails
- **THEN** the bridge reports the condition and applies the declared overflow policy instead of silently claiming durable storage

### Requirement: Partition topic reconciliation

The bridge SHALL NOT claim exactly one Telegram topic exists for a root session across a network partition: concurrent emergency Hubs MAY create duplicate topics. When ownership reconciles, the Hub SHALL select one authoritative topic binding deterministically, preferring an existing committed binding and otherwise journal replay priority with node-id tie-break, mark others superseded, route no future messages to them, and reject inbound text in a superseded topic with a notice.

#### Scenario: Concurrent partition topics choose one binding

- **WHEN** two isolated emergency Hubs create separate topics for the same root session and later reconcile
- **THEN** reconciliation selects one deterministic authoritative binding, marks the other superseded, and future messages go only to the selected topic

#### Scenario: Existing committed binding wins

- **WHEN** a committed topic binding existed before the partition and an emergency Hub creates another topic for that session
- **THEN** the existing committed binding stays authoritative and the duplicate receives no new messages

#### Scenario: Inbound text in a superseded topic is rejected

- **WHEN** the owner writes in a superseded topic after reconciliation
- **THEN** the bridge does not admit a prompt to the session and returns a notice directing the owner to the authoritative topic

#### Scenario: Duplicate topics remain visible as records

- **WHEN** a duplicate topic is superseded after reconciliation
- **THEN** its binding is retained as a non-authoritative recovery record and is never used for new sends

### Requirement: Returning Hub checks before polling

A Telegram node returning after an absence longer than the configured timeout SHALL NOT start `getUpdates` or send outbound actions until it has checked its known peers and the current Hub state. If a newer or current Hub owner exists, the returning node MUST become a follower, synchronize its durable state, and remain unable to poll or send until normal ownership rules select it again.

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

The bridge SHALL expose active emergency ownership and document that a partition can produce one Hub per isolated connected component, including two Hubs polling one bot. Duplicate notifications, lost updates, `getUpdates` conflicts, duplicate topics, and divergent interactions can occur; reconciliation selects one authoritative topic binding. Returning yield resolves authority only after reconnection and cannot undo partition actions; strict single-owner safety is not claimed.

#### Scenario: Two emergency Hubs after partition

- **WHEN** two working voters or voter groups cannot reach each other and each activates an emergency Hub after the timeout
- **THEN** each reports emergency ownership and the documented `getUpdates`, duplicate-notification, and state-divergence risks apply

#### Scenario: Telegram reports another consumer

- **WHEN** an emergency or returning Hub receives a `409 Conflict` from Telegram
- **THEN** it backs off, consumes no updates, and exposes the conflict state

#### Scenario: Strict single gateway requested later

- **WHEN** the owner requires exactly one Telegram consumer under every network partition
- **THEN** that requirement needs a separate external arbiter or single gateway and is not claimed by this capability
