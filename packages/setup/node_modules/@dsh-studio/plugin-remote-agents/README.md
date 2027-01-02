# @dsh-studio/plugin-remote-agents

Remote DSH agents cluster plugin (Host and Client), shipped disabled by default. When enabled it
exposes **Settings → Remote agents**; when cluster setup is configured it starts the cluster service
and exposes paired PCs and their real workspaces and sessions inside stock Workspaces and
Conversation through the minimum-version native service bridge (immediate native fallback on an
incompatible DSH). Native New Session routes to the owning PC workspace, and remote sessions
support attachments, fork, archive/pin/reorder, cross-PC search, models/presets, commands and
queue/steer; native and remote lead/helper sessions add **Remote subordinary agents** / **Lead
agent** Session panel sections.

The plugin delegates shared transport, Raft/snapshots, pairing, owner-device proof primitives, node
adaptation and event/approval authority to [`@dsh-studio/mesh-core`](../mesh-core). It adds the
replicated task board, explicit placement and worker supervision, durable helper sessions,
owner-device administration, lead binding, the Host remote read model, the plugin-owned loopback
WebAuthn owner page, pending interruption bridge and the Workspaces-first Client.

## Automation placement

While its row is active, the Host publishes the `automationPlacement` Cordis service. A consumer
plugin injects `schedule` and `automationPlacement`, then uses:

- `createLeaderTask(request)` to create a Schedule task with a `new_once` or `new` target (default
  `new_once`) and register it as leader-only;
- `setLeaderOnly(taskId)` / `clear(taskId)` for an existing local task;
- `isLeaderOnly(taskId)` / `list()` to read local marks;
- `leadershipSnapshot()` for the current `{activeLeader, quorum?, leaderNodeId?, term?, epoch?}`
  snapshot, and `suppressionObservations()` / `acknowledgeSuppressions(ids)` for retained
  structured suppression observations.

Marks live in `<stateDir>/automation-placement.json` on that PC and survive restarts; deploy a
marked copy on each PC that should be able to run the task. Service errors carry a stable
`AutomationPlacementError.code`: `schedule-unavailable`, `task-not-found`,
`session-target-unsupported`, `invalid-request`, or `registry-failed`. A corrupted registry makes
the service unavailable instead of resetting the marks.

The `agent/pre-step` waterfall removes leader-only Schedule reminders before the model step on a
PC without the active quorum-backed leader lease; it keeps ordinary tasks, user Messages, mixed
batches, and other pre-step listeners. A fully suppressed step has no model request, and an
`agent/status` idle wake continues queued ordinary input without a new external wake. The schedule
itself is unchanged: delivery receipts, target Sessions, and the next occurrence still update on
every PC. The gate is best-effort while this plugin is active: disabling or unloading it makes
pending reminders proceed as ordinary deliveries. It claims no exactly-once execution across
leader changes or control of overlapping occurrences. Unrecognized Schedule-format Messages are
left unchanged with a warning. Reminder parsing targets the DSH `0.4.0-rc.2` baseline.

Each suppressed leader-only reminder records one observation in
`<stateDir>/placement-observations.json` with `id`, local `taskId`, Schedule `messageId` /
`occurrenceAt` when parsed, the leadership snapshot, `recordedAt`, and a `cause` of
`non-leader-active-leader`, `no-active-leader`, `no-quorum`, or `unknown`. Observations survive
restart, replay until acknowledged, and acknowledgement persists the remaining records; an
unacknowledged record is never dropped on write failure. A failing snapshot getter, observation
read, or observation write warns and leaves the suppression decision and Schedule state unchanged.
A temporary journal read failure keeps new observations pending without overwriting the file and
merges them with the retained records once the file is readable again.

## Cluster setup status

The cluster service maintains the durable profile-level setup record from `@dsh-studio/mesh-core` at
`<stateDir>/placement-setup.json` (schema 1: `status` `configured`/`unconfigured`,
`previouslyConfigured`, optional `clusterId`/`removalId`, `updatedAt`). Configure and managed join
write `configured`; disable and local reset write `unconfigured` with prior-configuration evidence
and a new `removalId`, and reset keeps the record file. Restart/start does not rewrite an existing
record. Consumers read it through `readClusterSetupStatus(stateDir)` without activating this plugin;
valid `cluster.json`/`identity.json` state derives `configured` when the record is absent, and
corrupt or inconsistent state reads `unknown`. Cluster files are validated with the runtime's
required fields and matching identity key pair; contradictory records and writes fail closed.

`runtime.leadershipSnapshot()` and the lead service expose observed leadership from replication
state: an active local leader reports `activeLeader: true`, `quorum: true` and its own node id; a
follower observing an active leader reports `activeLeader: false`, `quorum: true` and the leader id;
a follower/worker whose `leaderId` lacks a recent confirmed active-leader contact
(`quorumConfirmedAt`) fails closed with `quorum: false` and no leader id; lost quorum reports
`quorum: false`, and an unavailable/stopped runtime reports no quorum observation.

For live acceptance only, `@dsh-studio/plugin-remote-agents/canary` exports a Host entry that
creates `canary-leader` and `canary-all` tasks with `new_once` and 60-second-or-longer `every`
timing. Mount it in a throwaway test profile with optional `stateDir` and `intervalSeconds`
configuration; it is not part of the shipped setup and leaves task cleanup to the operator.

Activation states, pairing, owner-device authority, approvals, backup/restore and first-version
limits are documented in [`remote-agents.md`](../../remote-agents.md).

## Root-session tools transport

While this plugin is active, its Host publishes the optional `remoteRootSessionTransport` service
consumed by `@dsh-studio/plugin-session-tools`; when the plugin is disabled or absent, remote
root-session calls fail explicitly as unavailable and never create a local fallback session. The
Host registers authenticated mesh RPCs `remote-agents.root-session.catalog`, `.spawn`, `.prompt`,
`.wait`, `.stop`, and `.ownerCommand`. Ordinary root-session operations require peer trust,
non-revocation, matching node/cluster/profile/instance address, a registered target workspace
(within this plugin's configured workspace access), and a valid forwarded caller grant. They do not
require a leader lease, quorum, or bound lead session; existing lead-bound board tools keep their
own authority. Forwarded caller grants and child policies must carry finite remaining depth,
expiry, quota, and target/workspace scope, with child depth reduced by one and expiry/scope inside
the parent; malformed, inflated, expired, or out-of-scope assertions are refused before any
session or grant change. The target Host records the reduced child grant in memory and returns the
real session identity; caller lineage remains owner/plugin metadata, not native subagent parentage.

Owner grant, revocation, and Automation-policy commands use the Host POST route
`/api/plugins/dsh-studio-remote-agents/session-tools` (and the matching `sessionTools.command`
verification action on `/admin/begin`). The owning Host verifies current
owner-device proof bound to `session-tools.owner-command`, the owning node, cluster, and command
payload against fresh quorum-confirmed owner trust, rejects replayed, altered, expired, untrusted,
or revoked proof, and calls only its own `sessionSpawnAuthority` after verification; model tools
never expose grant or policy mutation. Native Workspaces/UI read-model routes, board lifecycle,
helper sessions, and lead binding are unchanged by this transport. Root-session service errors use
the `session-spawn-authority` codes plus `invalid-delegation`, `owner-proof-required`,
`invalid-proof`, `proof-replayed`, `trust-unconfirmed`, `unconfigured`, and mesh
`not-trusted`/`node-revoked`/`address-mismatch` failures.

## Cluster plugin service

While its row is active, the Host publishes the `remoteAgentsCluster` Cordis service for other
plugins. Consumers read `status()` or `subscribe(listener)` for cluster identity, configured/running
state, Raft leader/term/commit index, quorum, voters/workers, active lease and current capability
owners. `currentWriter(capability?)` resolves an explicit capability owner or the current Raft
leader; `callCurrentWriter(capability, method, params, { timeoutMs? }?)` calls that owner locally or
through the authenticated peer mesh.

Peer handlers are allowlisted by explicit registration with `registerPeerRpc(method, handler)`.
Methods must match `plugin.<pluginId>.<method>` (at least three dot-separated segments, up to 128
characters), handlers must be functions, and duplicate registrations are rejected. Disposing the
returned function removes the handler. Inbound calls are accepted only when the mesh already
authenticated the sender as its own node id, that node is trusted and not revoked, and the receiving
cluster is configured; otherwise the handler never runs. Errors use `ClusterError` codes such as
`leader-unavailable`, `invalid-request`, `not-configured`, `unknown-node`, `node-revoked`, and
`forbidden`.

### Replicated plugin settings

`getPluginSettings(namespace)` returns the current versioned entry (`namespace`, `schemaVersion`,
`value`, `revision`, `updatedAt`, `updatedBy`, `proofId`) or undefined. `setPluginSettings({ namespace,
schemaVersion, value, expectedRevision, proof })` requires the active leader Host, a complete JSON
object value, and an owner-device proof bound with `pluginSettingsProofBinding` (`action:
`hindsight.settings.update`, target node = acting node, payload hash over cluster, namespace, schema
version, complete value, expected revision and acting node). The Host verifies the proof at ingress
including issue/expiry time and signature, then replicates the update through the shared Raft log;
every node validates it again, consumes the proof id once, increments the namespace revision, and a
later-joined node receives the current entry from replicated state. Stale revisions and a losing
concurrent proposal fail with `conflict`; a proof or command rejected by the reducer fails with
`proposal-rejected`. Settings
must not carry credential fields or credential-shaped values, machine-local paths/ports/roots, or
non-JSON data; validation errors name the field path without echoing the rejected value.

### Protected secret delivery

While its row is active, the Host also publishes `remoteAgentsSecrets` backed by the authenticated
peer mesh and local DSH credential records. `publishSecret({ secretId, value, required?,
exportable? })` stores the value only in the local DSH credentials record (under the plugin's
`dsh-studio-remote-agents/secret-…` record key) and publishes a value-free descriptor with revision
and digest; `listSecrets()` and `getSecretDescriptor()` never return values. `syncSecrets(peers?)`
fetches descriptors and missing exportable values from trusted peers, verifies the digest before
writing locally, and sends an acknowledgement containing only secret id, revision and digest.
Offline or revoked peers are skipped and retried later; no placeholder is written.
`secretReadiness([{ secretId, required }])` reports `ready`, `missing`, or `non-exportable` entries
and separates `coreReady` required readiness from `degraded` optional webhook-sidecar availability.
Descriptors persisted under `<stateDir>/plugin-secrets.json` contain no values. The manifest,
fetch and acknowledgement RPC methods are `plugin.remote-agents.secret.*` and are filtered by the
same trusted-non-revoked peer authorization as every other plugin RPC.

### Cluster Codex reasoning effort

While this plugin is active on a cluster member, the Host forces the top-level native Codex
settings `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` in
`$CODEX_HOME/config.toml` (default `$HOME/.codex/config.toml`), any existing
`$CODEX_HOME/*.config.toml` profile file, and any existing `.codex/config.toml` under a
configured workspace root. Explicit lower top-level values are overwritten; other bytes,
comments, tables, and line endings are preserved. The check runs on activation and then every
second, so later local edits are corrected automatically. Writes use an OS-exclusive
compare-and-write helper with a previous-bytes `.dsh-studio-backup` and three conflict
attempts; failures are logged without stopping the cluster service. No installer run, owner
proof, new row, or manual per-machine config edit is needed once the member receives this
updated setup code. Each member must update its setup/plugin bundle once; running Codex
threads keep the effort they started with.

### Owner approval broker

The Host publishes `remoteAgentsOwnerApprovals` over the existing enrolled owner-device WebAuthn
ceremony and system-browser page. `beginApproval(input)` accepts only allowlisted actions
(`hindsight.initialize`, `hindsight.settings.update`, `hindsight.credential.write` by default),
requires the target node and either a canonical payload hash plus revision/nonce or, for credential
actions, only credential kind, `set`/`replace` mode, revision and nonce (never a secret or
secret-derived hash), and returns only the handle, verification URL, expiry, label, action and
target. `getApproval` reports pending/approved/denied/cancelled/expired/failed status without a
proof; `cancelApproval` and `browserUnavailable` fail closed. `authorize(requestId, expectedInput,
operation)` and `authorizeProof(proof, expectedInput, operation)` verify the owner-device signature,
binding and expiry, atomically record the single-use proof id in durable
`<stateDir>/owner-approvals.json` before running the operation, and never allow replay after a
restart. Missing owner enrollment, unavailable verification service and browser failures return
explicit `ClusterError` causes without running the operation.

Settings approval uses action `hindsight.settings.update`, passes the `pluginSettingsProofBinding`
hash and commits through `setPluginSettings`; the Raft reducer consumes that proof together with
the settings revision, while the broker records the same proof locally and rejects replay through
either path. Approval is invalidated when the current cluster identity changes, and cancelling an
approved request durably revokes its proof id. `authorizeProof` rejects settings approvals so they
cannot bypass replicated consumption.

The Host wires `setSettingsProofLifecycle` to the broker, so both `authorize` and direct
`setPluginSettings` calls share one in-flight set; the broker links the proof to its originating
approval from the verification service without relying on prior status polling. `cancelApproval` refuses with
`owner-approval-pending` while a proposal awaits Raft commit, and reports `proof-replayed` after
commit updates the durable consumed log and approval status. A proposal that rejects after Raft may
have appended it still burns the proof, so cancellation never claims success for an uncertain
command.

### Capability ownership policy

`@dsh-studio/mesh-core` exports `CapabilityFailoverController` for the shared memory-writer and
Telegram-Hub failover rules. Defaults keep Hindsight memory direct for one voter, timeout-enabled
only for two voters, and strict Raft majority for three or more; Telegram Hub enables timeout-based
emergency ownership at every voter count with a five-minute default timeout. A multi-voter voter
starts its quorum-absence timer at startup or when an active quorum leader disappears; only
authenticated active-leader contact resets it, while peer reachability updates only the candidate
set. Emergency selection uses the fixed voter roster order with node-id tie-break, lets the highest
priority reachable voter serve and yields lower-priority reachable voters. Returning nodes with
persisted absence longer than the timeout must complete the peer/owner check before serving or
yielding to a newer owner. Worker-only nodes never claim voter-authority capabilities.

The plugin service exposes `createCapabilityFailover(options)` using the current node id, voter
roster and role, and `applyCapabilityFailover(snapshot)` to publish capability owners and modes for
other plugins. Pass `timeoutMs` (default `300000`), optional `definitions`, clocks, `startupMono`,
`startupWall` and `lastSeenWall`; durable state is required before emergency serving and is supplied
with `setDurableReady(capability, true)`. The policy never weakens Raft control-plane authority and
exposes partition state so concurrent emergency owners are observable.

The running Host enables live failover wiring: `startLiveCapabilityFailover` periodically reads the
Raft leader observation (including follower leader-contact evidence), voters plus joint-consensus
members, authenticated peer exchange reachability, and persisted last-seen wall time under
`<stateDir>/capability-state.json`. It publishes ownership automatically and accepts durable
readiness through `setCapabilityDurableReady(capability, ready)`. A returning node yields only until
a confirmed leader, reconciliation, or membership change supersedes that temporary owner.
