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
