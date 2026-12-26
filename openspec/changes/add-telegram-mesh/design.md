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
- **Raft voter**: fixed voter set `[instanceId, ...mesh.peers[].id]`; majority quorum; persistent
  term, vote, log and commit index; replicated deterministic Hub commands.
- **Hub candidate**: same state machine on every node; only a node with an active leader lease
  performs Telegram I/O and commits new commands.

Peers come only from explicit machine-local configuration. `MeshTransport` serves HTTPS JSON RPC
on a LAN port with mutual TLS. Server verification checks the chain and the certificate CN against
the configured peer id; clients pin the server CN to that peer id. No discovery or plaintext mode
is included.

## Automatic cluster provisioning

TLS identities are generated offline once per cluster by `scripts/telegram-mesh-cluster.ts`. The
generator creates a temporary private CA, one P-256 key and certificate per node with `CN=<id>`
and SANs for the configured host/IP, and writes `ca.crt`, `cluster.json` and `nodes/<id>/` to a
bundle directory. The CA key is deleted with the temporary workspace, so adding a machine requires
regenerating the bundle and reinstalling the nodes; that shortcut fits a small fixed cluster.

`install.ps1 -TelegramMeshBundle <dir>` resolves the local node by explicit `-TelegramMeshNode` or
by matching `COMPUTERNAME` against the template's `computerName` (or node id) before changing any
file. It copies only that node's certificate, key and the CA into the Harness home, creates the
state directory and writes one marked block into the profile's `cordis.patch.yml`. Re-runs replace
the block in place; a manual `dsh-studio-telegram` row without the markers is refused instead of
being merged or overwritten. All bundle files contain secrets (the bot token and every node's
private key), so the bundle must stay on trusted storage and be deleted after installation.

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
- No dynamic membership, runtime LAN discovery, tokenless connector-only voter, online certificate
  renewal, or migration of live sessions between machines.
- Mesh is text-first. It does not support attachments, voice, model switching, queue editing,
  unarchive, fork/rename or the local bridge's rich HTML formatting and audience/channel echo
  details.
- Timed self-fencing assumes bounded process pauses and clock drift. An arbitrary infinite freeze
  or network delay is outside the timer model.
