## ADDED Requirements

### Requirement: Symmetric Connector and Hub candidates

Every node configured with `mesh` SHALL run a Connector and a Hub candidate. The Hub candidate SHALL NOT perform Telegram polling, sends, edits or callback answers unless it is the active Raft leader with a valid quorum lease. A single-node cluster SHALL elect itself; a two-node cluster SHALL require both voters; a cluster of N voters SHALL require a strict majority.

#### Scenario: Follower never polls

- **WHEN** a node is a Raft follower or candidate
- **THEN** it serves only local connector RPCs and does not call Telegram

#### Scenario: Single node

- **WHEN** the voter set contains only the local node
- **THEN** it elects itself and becomes active without a handoff delay

#### Scenario: No quorum

- **WHEN** fewer than a majority of voters are reachable
- **THEN** no candidate becomes an active Hub and the phone receives no control-plane replies until quorum returns

### Requirement: Quorum lease and Telegram fencing

The active Hub SHALL hold a monotonic leader lease with term and epoch granted by a majority. Every Telegram call SHALL pass through one gate that captures the lease token before the call and requires the same term and epoch after it. Loss of lease, term or epoch SHALL abort the in-flight long poll and prevent new sends, edits and callback answers. A handoff delay SHALL cover the bounded old Telegram poll before a new leader becomes active. A `409 Conflict` SHALL NOT be treated as leadership.

#### Scenario: Old leader loses quorum

- **WHEN** a leader stops receiving current-term quorum contact for the lease duration
- **THEN** the gate rejects further calls and aborts its in-flight poll without knowing the new leader

#### Scenario: Same node loses and regains leadership during I/O

- **WHEN** a leadership epoch changes while a Telegram call is in flight
- **THEN** the post-call token differs and the response is discarded as fenced

#### Scenario: Another consumer polls the bot

- **WHEN** Telegram returns 409 to the active Hub
- **THEN** the Hub backs off and does not process or claim any update from that response

### Requirement: Durable replicated Hub state

Binding, fetched Telegram pages, pending Telegram updates, connector events, topic mappings, interactions, drafts and outbox intents SHALL be replicated through the Raft log in deterministic command form. The Hub SHALL commit a fetched page with its next fetch offset before using that higher offset for another poll. Connector event ingestion and command admission SHALL be idempotent by stable identity. The Raft term, vote, log and commit index SHALL be persisted before use.

#### Scenario: Leader dies before committing the fetched page

- **WHEN** a leader receives a Telegram page and stops before the `tg.receive` entry commits
- **THEN** the next leader polls from the previous committed offset and can fetch the page again

#### Scenario: A command is replayed

- **WHEN** a Connector receives the same `requestId` again after a crash or failover
- **THEN** create returns the recorded deterministic session, prompt relies on DSH request-id deduplication and flush, and stop returns its recorded outcome without a second side effect

#### Scenario: Raft log is unbounded

- **WHEN** the mesh runs for a long time
- **THEN** its log grows because snapshots and compaction are not implemented; this is a documented shortcut, not a bounded-storage guarantee

### Requirement: Durable Telegram and connector event queues

The Hub SHALL commit each Telegram page before removing it from pending state and each connector event before acknowledging it. Outbox items SHALL be claimed in replicated state before a send. An item in `sending` claimed by another term or lease epoch SHALL be marked unknown on recovery and SHALL NOT be resent automatically. Unknown or failed deliveries SHALL appear in `/inbox`.

#### Scenario: Telegram send response is lost

- **WHEN** Telegram may have accepted a message but the call returns a network failure
- **THEN** the item settles as unknown and appears in `/inbox`, and no later leader automatically posts it again

#### Scenario: Connector is offline

- **WHEN** a Connector cannot reach an active Hub
- **THEN** its locally persisted events and interaction updates retry on later ticks and remain ordered in the local queue

### Requirement: Authenticated LAN transport

Every peer RPC SHALL use TLS and bind the peer id to the request envelope. Static mesh SHALL require a configured CA, certificate and key; the server SHALL require a trusted client certificate whose CN equals the peer id, and the client SHALL verify the chain and pin the server CN. Automatic mesh SHALL use a 256-bit PSK derived from the shared bot token and accept only configured peer ids. Requests and responses SHALL have bounded size and timeouts; no plaintext LAN mode SHALL exist.

#### Scenario: Untrusted or mismatched peer

- **WHEN** a client lacks a trusted certificate or presents a certificate for another node id
- **THEN** the transport rejects the request before invoking a handler

#### Scenario: Wrong automatic mesh token

- **WHEN** a client uses a PSK derived from a different bot token or claims a peer id absent from the configured roster
- **THEN** the TLS handshake fails or the request is rejected before any handler runs

#### Scenario: Oversized or timed-out request

- **WHEN** a request exceeds the body bound or its deadline
- **THEN** the transport rejects or times out without invoking the wrong peer or leaking secrets in the error

### Requirement: Automatic mesh as the default mode

With Telegram credentials and no explicit `mesh` object, the plugin SHALL run automatic mesh and
start as a one-node cluster; `instanceId` SHALL default to the computer name. The setup SHALL enable
the Telegram row by default. An enabled plugin without Telegram credentials SHALL start a join agent
and make no Telegram request. `mesh: false` SHALL keep the local single-Host bridge; an explicit
`mesh` object SHALL select the static certificate mode.

#### Scenario: One configured PC

- **WHEN** one PC has a token, owner id and chat id and no mesh block
- **THEN** it elects itself, verifies the configured group audience and polls Telegram without manual certificate or bundle steps

#### Scenario: Unconfigured enabled PC

- **WHEN** the plugin is enabled on another PC without Telegram credentials
- **THEN** it advertises itself on the LAN and sends no Telegram request until enrolled

### Requirement: LAN discovery and owner selection

Automatic mesh members SHALL announce themselves on UDP with a proof derived from the shared bot
token, and SHALL treat announcements only as address hints. An enabled unconfigured PC SHALL
announce its node id, label, mesh port, join port and X25519 enrollment key. The active Hub SHALL
offer discovered PCs to the owner in Telegram with one action per PC, and SHALL add no node without
the owner's selection. A permanently dead or unbound Hub SHALL not add nodes.

#### Scenario: Discovered PC is offered

- **WHEN** an enabled unconfigured PC announces itself on the same LAN as the active bound Hub
- **THEN** the owner receives a Telegram message with an add button for that PC

#### Scenario: Spoofed member announcement

- **WHEN** an announcement carries a wrong token proof or a foreign cluster id
- **THEN** members ignore it and change no address or membership state

### Requirement: Encrypted credential enrollment

After owner selection, the Hub SHALL send the bot token, owner id, chat id, mesh port and current
cluster roster to the selected PC encrypted to its announced X25519 key. The PC SHALL persist the
received credentials under the Harness home, start its member runtime and join the cluster without
any profile edit or token entry on that PC. Stored enrollment state SHALL use owner-only permissions
where supported. Enrollment SHALL rely on a trusted LAN and owner selection.

#### Scenario: Selected PC receives settings

- **WHEN** the owner taps the add button for a discovered PC
- **THEN** that PC stores the shared token, owner id and chat id, starts as a learner and replays the replicated log

#### Scenario: Restart after enrollment

- **WHEN** an enrolled PC restarts after its credentials and Raft state were persisted
- **THEN** it resumes as a cluster member without another enrollment or profile change

### Requirement: Dynamic Raft membership

Only an active leader SHALL add a voter, after a learner catch-up phase and a joint-consensus
transition. Configuration entries SHALL carry the voter list and peer endpoints and SHALL replicate
through the Raft log. Every node SHALL apply the received voter list and addresses; a new voter
SHALL become a Hub candidate and SHALL be able to win a later election. Membership SHALL be
add-only; a joint transition SHALL require majorities of both voter sets.

#### Scenario: Add three PCs and fail over

- **WHEN** a one-node Hub adds two selected PCs and then stops
- **THEN** all three nodes hold the same roster and one surviving joined node is elected Hub and polls Telegram

#### Scenario: Leader dies during a joint transition

- **WHEN** the leader stops after appending an uncommitted joint configuration entry
- **THEN** a new leader is elected only with both joint majorities and finishes the final configuration when that majority is reachable

### Requirement: Static certificate mesh

An explicit `mesh` object SHALL keep the static membership mode with per-node mutual-TLS
identities. Static mode SHALL require `/start` to bind its group. The offline generator, its bundle
verification and the installer provisioning below SHALL be available for this advanced mode and
SHALL NOT be required by automatic mesh.

#### Scenario: Static cluster without automatic enrollment

- **WHEN** every node has a static `mesh` block with CA, certificate, key and explicit peers
- **THEN** the nodes form the fixed voter set without LAN discovery or credential enrollment

### Requirement: Automatic cluster PKI generation

For static mode, the repository SHALL provide an offline command that reads a machine-local cluster template and writes a self-contained bundle with one private CA, one key and certificate per node, and `cluster.json`. Each node certificate SHALL carry `CN=<node id>` and SANs for its configured host and optional IP, and SHALL be valid for server and client authentication. The CA private key SHALL NOT be retained in the bundle.

#### Scenario: Generate a three-node bundle

- **WHEN** an administrator runs `init` with a valid template naming three machines
- **THEN** the bundle contains `ca.crt`, `cluster.json`, and `nodes/<id>/node.crt` and `node.key` for every node, with CN equal to the node id

#### Scenario: Refuse to overwrite

- **WHEN** the output directory already contains files
- **THEN** `init` fails without modifying the existing bundle

### Requirement: Cluster bundle verification

The offline command SHALL verify a bundle without contacting any machine. Verification SHALL check each certificate's CN against its node id, its chain and signature against the bundled CA, the match between its private key and certificate, and the SAN entries for the configured host and IP. An unmodified generated bundle SHALL verify successfully.

#### Scenario: Tampered identity

- **WHEN** a node's private key or certificate does not match the rest of the bundle
- **THEN** verification fails with a non-zero exit and names the problem without printing key material

### Requirement: Automatic node provisioning by the installer

The Windows installer SHALL accept an optional Telegram mesh bundle path. With it, the installer SHALL resolve the local node by explicit node id or by matching the computer name against the bundle before changing any file. It SHALL copy only that node's CA, certificate and key into the Harness home, create its state directory, and write a managed block into the profile's `cordis.patch.yml`.

#### Scenario: Unattended node installation

- **WHEN** an administrator runs the installer with the same bundle on each computer and no node id
- **THEN** each computer selects its own node by computer name and its profile configures its unique instance id, identity paths and the remaining peers

#### Scenario: Ambiguous or missing node

- **WHEN** the computer name matches no node or several nodes and no explicit node id was passed
- **THEN** the installer fails before changing any identity or profile file

### Requirement: Idempotent managed mesh profile block

The installer-managed Telegram mesh block SHALL be delimited by explicit begin and end markers. Re-running the installer with the same bundle SHALL replace that block in place, leaving one block with identical content and preserving unrelated profile patch content. A manual `dsh-studio-telegram` row without the managed markers SHALL be refused without changing the profile patch.

#### Scenario: Repeated installation

- **WHEN** the installer runs twice with the same bundle on one computer
- **THEN** the managed profile block appears once with the same content and the profile patch hash reflects only that block

#### Scenario: Manual row is present

- **WHEN** the profile already contains a `dsh-studio-telegram` row without the managed markers
- **THEN** installation stops with an error and leaves the profile patch unchanged

### Requirement: Unified machine and session discovery

The active Hub SHALL expose `/machines` with live Connector status and `/sessions` grouped by machine, including live and cold root sessions. Cold session reads SHALL use the installed DSH `sessionQuery.readSession` API. Archived rows SHALL be visible but read-only. Unreachable machines SHALL remain visible as offline without blocking other machines' panels.

#### Scenario: One machine is offline

- **WHEN** one peer's status or session query times out
- **THEN** its row says offline while other peers' sessions are still listed

#### Scenario: Cold session is listed

- **WHEN** a root session exists only in durable storage
- **THEN** the Connector reads it through `readSession` and the Hub can select it and route its prompts

### Requirement: Cross-machine session creation picker

Bare `/new` SHALL start a durable three-step picker for machine, workspace or host default directory, and agent preset or host default; the next plain text message SHALL be the idea. `/new @machine <idea>` and `/new <idea>` SHALL create immediately with host defaults, with `/new <idea>` targeting the Hub's own machine. The Hub SHALL call `connector.create` on the selected machine with an idempotent request id and SHALL create one topic for the resulting session.

#### Scenario: Chosen machine and preset

- **WHEN** the owner selects machine B, a workspace and a preset, then sends an idea
- **THEN** machine B receives the create request with those selections and the idea is admitted to its returned session once

#### Scenario: Retry after failover during creation

- **WHEN** the leader changes before creation or prompt admission is recorded
- **THEN** the next leader repeats the same request id and machine B returns the same session and does not admit the idea twice

### Requirement: Topic-routed prompts and stop

The Hub SHALL map one forum topic to `(machineId, sessionId)` and SHALL admit topic text only through that machine's Connector with a stable request id. `/stop` SHALL send an idempotent cancel request to that same machine and SHALL NOT claim to clear the DSH queued inbox. An archived session SHALL reject new prompts.

#### Scenario: Same session id on two machines

- **WHEN** two machines have equal local session ids
- **THEN** topic routing uses the composite machine and session identity and never sends a prompt to the other machine

#### Scenario: Archived session

- **WHEN** the owner sends text to a topic for an archived session
- **THEN** the Connector rejects the prompt and the Hub shows a notice

### Requirement: Node-authoritative interactive requests

Interactive requests SHALL remain live on their owning node. The node SHALL report structured data to the Hub and poll for a decision. The Hub SHALL present buttons and a quoted free-text reply where allowed, enforce expiry and current-copy checks, and return the first valid decision. GUI and Telegram SHALL race on the node; the first substantive answer wins.

#### Scenario: GUI answers first

- **WHEN** the local GUI resolves the question or approval before Telegram
- **THEN** the node returns the GUI result and closes the Hub card with that outcome

#### Scenario: Telegram answers first

- **WHEN** the owner presses a valid current button before the GUI and before expiry
- **THEN** the node returns that answer to DSH and a later GUI or button press cannot change it

### Requirement: Interactive answer restrictions and expiry

Approval-intent questions and approval cards SHALL refuse free text. An expired question with no GUI answer SHALL return `NO_PROVIDER`; an expired or closed approval SHALL fail closed as `unavailable`.

#### Scenario: No answer before expiry

- **WHEN** neither the GUI nor Telegram supplies a valid answer before the request TTL
- **THEN** the Hub closes the card and the node returns `NO_PROVIDER` for a question or `unavailable` for an approval

#### Scenario: Node dies

- **WHEN** the owning node exits while its approval card is open
- **THEN** the card cannot grant through that dead node, expires, and is shown as failed closed rather than granting automatically

#### Scenario: Hub leader changes but node lives

- **WHEN** the active Hub is replaced while a node still waits for a decision
- **THEN** the node retries against the new leader, which continues the replicated card and decision state

### Requirement: Deliberate coverage limits

Mesh mode SHALL document that it is text-first, stores the shared bot token on every voter, and
supports online voter addition only. Automatic mode uses LAN discovery and owner-approved
enrollment; static mode uses explicit peers and a certificate bundle. It SHALL NOT claim online
member removal, attachments, voice, tool-call or reasoning display, model switching, queue editing,
unarchive, fork, rename or automatic live-session migration.

#### Scenario: Unsupported content

- **WHEN** the owner sends a non-text attachment to the Hub
- **THEN** the Hub acknowledges that only text and buttons are supported and admits nothing to a session

#### Scenario: Retired PC cannot be removed online

- **WHEN** a voter is permanently retired
- **THEN** it remains in the replicated voter set and quorum calculations until the cluster is rebuilt
