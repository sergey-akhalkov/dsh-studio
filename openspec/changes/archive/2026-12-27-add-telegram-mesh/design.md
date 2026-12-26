# Design

## Context

Telegram allows one `getUpdates` consumer per bot. Raft elects one leader per term, but a deposed
leader in a minority does not know a successor exists and Telegram cannot reject its tokenless
client identity. A governor is therefore required at the external I/O boundary.

## Roles and topology

Every node runs the same runtime:

- **Connector**: local DSH session listing (including cold `readSession`), idempotent create,
  prompt and stop, a durable local command ledger and event queue, and the in-process
  `user-questions/request` and `approval/request` listeners.
- **Raft voter**: initial voter set `[instanceId, ...mesh.peers[].id]` in static mode or a
  single-node set in automatic mode; majority quorum; persistent term, vote, log and commit index;
  replicated deterministic Hub commands and add-only membership entries.
- **Hub candidate**: same state machine on every node; only a node with an active leader lease
  performs Telegram I/O and commits new commands.

`MeshTransport` serves HTTPS JSON RPC on a LAN port. Static mode uses mutual TLS with configured
CA/certificate/key and CN pinning. Automatic mode derives a 256-bit TLS-PSK key from the shared bot
token, binds the peer id into the request envelope and only accepts peer ids in the current roster.
Both modes keep bounded bodies and deadlines; no plaintext LAN mode exists.

## Automatic discovery, enrollment and membership

An enabled plugin without Telegram credentials starts a join agent: UDP `43171` announces its node
id, label, mesh port, join port and a per-process X25519 public key, while TCP `43172` receives one
encrypted enrollment bundle. Configured members authenticate their UDP announcements with a proof
derived from the shared token. The active bound Hub collects joinable candidates and sends the
owner a Telegram message with one add button per PC; discovery never changes membership by itself.

After owner selection the leader encrypts `token`, `ownerId`, `chatId`, `meshPort` and the current
roster to the candidate's X25519 key (ephemeral ECDH, HKDF, AES-256-GCM), then POSTs it to the join
endpoint. The candidate persists the enrollment under `$DSH_HOME/telegram-mesh/auto/state.json`,
starts a learner runtime and returns. The leader replicates the log as a learner catch-up, appends a
joint configuration, then the final configuration; each entry carries the voter list and peer
endpoints and is persisted in the Raft log. Every node applies the configuration to its Raft voter
set and transport peer map. A newly joined voter has the token and full log, so it can win a later
election and poll Telegram. Add-only membership avoids online removal; a joint transition needs
old and new majorities, so a leader failure during it can pause until an old majority returns.

Automatic enrollment trusts the joining PC's LAN announcement plus the owner's Telegram selection;
an active LAN attacker could race or replace that announcement. Passive observers cannot read the
encrypted bundle. Use the static mode on untrusted networks. Automatic mode pre-binds the
configured owner/chat and still verifies the private group audience before delivery.

## Static certificate provisioning

An explicit `mesh` object keeps the advanced static mode. `scripts/telegram-mesh-cluster.ts`
generates a temporary private CA, per-node P-256 certificates with `CN=<id>` and host/IP SANs, and
`ca.crt`/`cluster.json`/`nodes/<id>/` in a bundle; the CA key is deleted after generation.
`install.ps1 -TelegramMeshBundle` selects the local node before changing files, copies only its
identity, and writes one marked idempotent profile block. Static mode requires `/start` and pins
certificate CNs. Bundles contain the token and every private key, so they must be protected and
deleted after installation.

## Hub state

`HubState` contains the binding, committed Telegram fetch offset, unconsumed Telegram pages,
unconsumed connector events, topic mappings, action tokens, interactions with selections and
decisions, a replicated outbox, attention entries and the `/new` draft. `applyHubCommand` is pure
and deterministic.

Inbound Telegram flow: gated `getUpdates` -> propose `tg.receive` with raw updates and the next
fetch offset -> commit in Raft -> leader processes each pending update independently -> propose
`tg.consume`. A leader that dies before `tg.receive` commits leaves the previous offset in state;
the next leader fetches the page again. A committed page is never lost even if the leader dies
before handling it.

Outbox flow: enqueue with a deterministic id -> claim in replicated state before sending ->
gated Telegram call -> settle as sent, pending for rate-limit retry, failed, or unknown. A new
leader activation turns `sending` entries claimed by another term or epoch into unknown attention items and does not resend
them. This avoids automatic duplicates after an ambiguous send, at the cost of a possible lost
message that `/inbox` reports.

## Leader lease and fencing

`RaftNode` counts quorum contact in the current term (self-ack, election grants and AppendEntries
responses). Its monotonic lease ends at last quorum contact plus `leaseDurationMs`. A leader is
active only after election, after `handoffDelayMs`, and while the lease is valid. `LeaderLease`
carries term and a strictly increasing epoch.

`Hub.gated` captures the term/epoch token before a Telegram call and requires the same token after
it. The Hub poll loop also aborts its in-flight request when the lease becomes invalid. The runtime
sets the handoff delay no lower than `max(pollTimeoutSec + 5 s, leaseDurationMs + rpcTimeoutMs + 1 s)`, so the old bounded poll can
drain before a successor becomes active. `409 Conflict` never grants ownership.

## Connector idempotency

Commands have a stable `requestId` derived from the Telegram chat/message/update identity. The
Connector persists an `attempted` record before starting create, prompt or stop and a `done`
record with the result after success. Create uses a deterministic session id from the request id;
a retry after a lost response first checks whether that session exists on the local Host. Prompt
relies on the DSH controller's request-id deduplication and requires a true session flush. Replayed
stop returns the recorded result.

Events are appended to a local JSON queue before the tick reports them to the active Hub. Hub
acknowledgement is the only reason to remove them. Hub state deduplicates event ids.

## Interactive requests

The owning node creates the call/copy marker and reports the structured payload to the Hub. The
Hub ensures a topic, stores the interaction and enqueues a card. The node polls for its decision;
the Hub records the first valid answer. The node races that decision against the local GUI
`next()` promise. A local winner tells the Hub to close the card; a Telegram winner is returned to
the local DSH request. Expiry closes the card, returns `NO_PROVIDER` for a question and fail-closed
`unavailable` for an approval. The node stays the authority for decisions; the Hub only carries
them.

## Alternatives rejected

- Separate bot/group per machine is retained as local bridge mode but does not unify the phone UI.
- Shared-token independent pollers are unsafe: Telegram can route updates to either Host and both
  keep polling after 409.
- A single fixed Hub without election is simpler and is recommended when an always-on machine
  exists. Mesh mode exists for quorum failover; the static cluster still requires that machine for
  quorum when it is a voter.

## Known limits

- `raft.ts` marks a `shortcut`: the log is never compacted or snapshotted. Restart replay and state
  files grow with use. The reducer and persisted shape are the extension points for snapshot
  install.
- No online voter removal: a permanently retired PC remains in quorum calculations until the
  cluster is rebuilt. A joint membership transition needs an old majority reachable. Automatic
  enrollment assumes a trusted LAN; token-derived PSK lets any voter impersonate another peer at
  the transport layer (the shared token already grants Telegram authority). No tokenless
  connector-only voter, online certificate renewal, or live-session migration.
- Automatic mesh does not migrate old local-bridge state (`topic` mappings or bindings); `mesh:
  false` keeps the local bridge.
- Mesh is text-first. It does not support attachments, voice, model switching, queue editing,
  unarchive, fork/rename or the local bridge's rich HTML formatting and audience/channel echo
  details.
- Timed self-fencing assumes bounded process pauses and clock drift. An arbitrary infinite freeze
  or network delay is outside the timer model.
