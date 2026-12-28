# Remote agents

`@dsh-studio/plugin-remote-agents` (row `dsh-studio-remote-agents`) builds a cluster of paired
DeepSeek Harness PCs: a quorum elects one active leader, one durable lead session orchestrates work,
and other PCs run tasks in durable helper sessions. The plugin is the Host and Client bundle; the
shared transport, Raft, discovery, adapter, event queue and owner-authority primitives live in the
internal library [`@dsh-studio/mesh-core`](../packages/mesh-core).

Remote helpers are durable sessions on their own PCs. They are not local DSH subagents, are not
local child sessions, and never enter the local `Subagents` catalog. The author of this repository
decides placement and integration explicitly; the lead never edits worker files directly.

## Prerequisites and supported hosts

- A DeepSeek Harness release that provides the four platform seams planned for this feature: a
  sidebar section seat beside Workspaces, a sessionless target-aware remote New Session draft,
  plugin-owned remote-session navigation, and one stable profile-level WebAuthn relying-party ID and
  origin shared by Desktop, web development and installed hosts. Without these seams the main-shell
  UI and owner-device flows stay inactive; no local proxy session or DOM patching is used.
- A paired LAN or VPN path between PCs. There is no internet relay, NAT traversal or hosted control
  plane.
- For owner authority, an interactive owner UI host with a compatible platform authenticator or
  hardware security key supporting user verification. Unsupported or headless hosts show the
  unsupported state and cannot enroll owner authority.
- Telegram credentials are not required. Discovery and pairing are independent of Telegram, and a
  credential derived from a Telegram bot token never authenticates a remote-agents node.

## Activation states

The setup ships the row disabled by default:

- **disabled** — no network listener, discovery, pairing, main-shell selector, Cluster block or
  Remote agents section. The bundle is off.
- **enabled/unconfigured** — the bundle is enabled but cluster setup has not been started. The
  Remote agents admin/setup page is reachable; no cluster listener, discovery or main-shell cluster
  UI runs.
- **configured** — the PC has an identity and cluster setup is enabled. The cluster service starts
  and the three main-shell components appear with loading, empty, offline and error states.

Enable the row in **Plugins → dsh-studio → Components → Remote agents**, or in a profile patch:

```yaml
- id: dsh-studio-remote-agents
  disabled: false
```

Open the Remote agents settings page and enable cluster setup to create the PC identity and start
the configured service. Disabling cluster setup stops the service and removes the three main-shell
components.

### Host configuration

The rendered `dsh-studio-remote-agents` row accepts these optional fields in a profile patch; all
defaults are inert or conservative:

| Field                                      | Default                   | Meaning                                                                                                                                                                                                            |
| ------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stateDir`                                 | `$DSH_HOME/remote-agents` | Owner-protected identity, roster and Raft/board state directory                                                                                                                                                    |
| `rpId`, `origin`                           | none                      | Stable profile WebAuthn relying-party ID and origin; the Host stays inert until both are configured                                                                                                                |
| `hasOwnerUi`                               | `true`                    | Whether this PC has a local owner UI; headless, unattended or helper-only PCs set `false`                                                                                                                          |
| `role`                                     | `voter`                   | Initial cluster role: `voter`, `worker` or `both`; the saved setup wins after configuration                                                                                                                        |
| `nodeId`, `label`, `clusterId`             | derived                   | Initial identity overrides; identity and cluster id are persisted after setup                                                                                                                                      |
| `allowedWorkspaceRoots`, `workspaces`      | empty                     | Worker workspace allowlist and configured workspace ids/paths                                                                                                                                                      |
| `maxConcurrentRuns`                        | `4`                       | Worker local concurrency limit                                                                                                                                                                                     |
| `defaultTimeBudgetMs`, `defaultCostBudget` | `900000`, `1000000`       | Worker-enforced per-task budgets                                                                                                                                                                                   |
| `maxTimeBudgetMs`, `maxCostBudget`         | none                      | Optional worker budget ceilings                                                                                                                                                                                    |
| `resourceSlots`, `labels`                  | none, empty               | Advertised exclusive resource slots and placement labels                                                                                                                                                           |
| `network`                                  | loopback-only listener    | Authenticated peer listener and discovery: `host`, `port`, exactly one of `tls` (CA/cert/key paths) or `psk` (key path), explicit `peers` (`id`, `host`, `port`), optional `discovery` (`port`, targets, interval) |
| `voters`, `workers`                        | node itself               | Initial static voter and worker roster for multi-PC bootstrap; membership changes then replicate through Raft                                                                                                      |
| `ownerTrustStalenessMs`                    | `30000`                   | Maximum age of the quorum confirmation a worker accepts for a relayed owner decision                                                                                                                               |
| `peerCheckIntervalMs`                      | `1000`                    | How often a follower confirms continued trust with the leader; a terminal revocation stops its worker                                                                                                              |
| `budgetSweepIntervalMs`                    | `1000`                    | Worker-side timer that enforces time and cost budgets without the lead                                                                                                                                             |
| `costPerToken`                             | `1`                       | Multiplier converting recorded DSH assistant usage tokens into worker cost-budget units                                                                                                                            |

Until the profile-level owner-authority origin seam is available in a released DSH version, supply
`rpId` and `origin` explicitly in the profile patch; a mismatch with the installed origin still
fails closed. Owner-device proof verification is also fail-closed unless the Host has a compatible
enrolled-device verifier, so owner-authorized bindings and administration remain unavailable until
the authenticator acceptance work lands. Local status, pairing and the cluster service still start
with a configured origin.

With `network` omitted, the Host binds a loopback-only listener with an ephemeral in-memory PSK and
no peers, so a single PC starts the cluster without exposing a LAN port. For a multi-PC cluster,
give every PC the same `rpId`/`origin`/`clusterId`, a fixed listener port, the same TLS or PSK
transport material, explicit `peers`, and the initial `voters`/`workers` roster. The Host tests
cover real loopback listener start/stop, discovery, two-node election and replication, network
pairing and confirmation, remote lead `open`/`stream`/`prompt`, remote worker dispatch and
revocation over the authenticated peer transport.

## Pairing, roles and administration

Every PC creates its own persistent node identity. Pairing uses an expiring single-use invitation
and a short fingerprint/code shown on both PCs; a person confirms the matching code locally on the
joining PC and on an already-trusted PC. Discovery only offers a candidate in the admin surface and
never grants trust or membership. Failed, mismatched, expired or reused invitations write no
credential or roster change.

Each trusted node has a replicated role:

- **voter** — participates in Raft elections, quorum and leadership.
- **worker** — receives orchestration tasks and runs helper sessions.
- **both** — both roles.

Worker changes never change the voter set or quorum. Voter removal uses catch-up and joint
consensus. Keep the voter set small and lightly loaded; a saturated worker-only node cannot change
the voter set or quorum. A revoked node is removed from trust, receives no further roster updates or
work, and gets only a terminal rejection on its next contact. Rejoining requires fresh
human-confirmed pairing.

The admin surface shows this PC's node id and fingerprint, discovered candidates, pending
confirmations, trusted nodes and their roles, trusted owner devices, cluster enable/disable,
revocation with confirmation, and expired, failed and unreachable states. It refuses
non-owner peers, model sessions and helpers.

## Owner-device authority

Owner authority is separate from node pairing and from node role. Any paired PC with an owner UI,
voter or worker, may opt in to owner authority with a non-exportable platform authenticator or
hardware security key. Each enrollment and each proof requires human user verification. Headless,
unattended and helper-only nodes hold no owner signing authority.

The authenticator holds the owner private key outside the Harness home, Host process and
model-accessible filesystem. The Host stores and replicates only the owner public key and credential
metadata. There is no owner private key or silently callable signer in the DSH home or Host, and a
lead model, helper or relay node cannot produce a valid proof.

Enrollment is bound to the profile's stable WebAuthn relying-party ID and origin. An assertion or
registration from another origin or host spelling is refused rather than registering a second
credential.

### Bootstrap and later changes

- The **first** owner-device public key can be established only by explicit local confirmation on
  an unconfigured PC during initial cluster setup. It becomes the initial replicated owner trust.
  There is no remote bootstrap.
- Adding or removing a later owner device is a replicated command carrying proof from an
  already-trusted owner device. Every voter verifies the same command against the owner-trust state
  at that log position. Pairing, node role or a local admin UI alone cannot self-enroll or change
  owner trust.
- A revoked owner key is refused for later proofs. Only consumed proof ids and public owner keys
  live in replicated state. Replay is rejected across failover and restart.

### Loss of all owner devices

First-version limit: losing every trusted owner device leaves no remote recovery path. Normal
enrollment and administration cannot proceed until each voter is reset locally and the cluster is
rebootstrapped from an unconfigured state, or a verified pre-loss state backup is restored.

## Approval and proof model

A dangerous helper action needs either a local owner-UI decision on the worker, a valid
owner-device signature, or an explicit worker policy that pre-authorizes it. The worker remains the
authority. The lead model and helper cannot approve or reject on the owner's behalf, and pending
requests are visible.

- A **local worker owner UI** decision is accepted by local OS/user authority without a remote
  proof.
- A **remotely relayed** decision carries an enrolled owner-device proof. The worker checks
  freshness and owner trust once at ingress, consumes the proof id durably, and never accepts a
  replayed, altered, expired-at-ingress or wrong-target proof.
- A worker accepts relayed decisions only while its owner-trust revision is confirmed current by
  the active quorum within the configured maximum staleness. If it is partitioned, behind or cannot
  confirm trust, it fails closed for remote decisions; its local owner UI remains available.
- The first valid answer wins once. Unanswered requests expire fail-closed.

The proposing leader checks proof freshness and the trusted owner key at ingress. Every voter then
verifies the replicated command deterministically at apply time — signature, action, target,
payload hash, owner trust at that log position and unconsumed proof id — without rejecting a
committed command for wall-clock expiry. This keeps failover, restart and clock skew consistent.

Authorization is pluggable. Remote agents uses the owner-authority policy above; Telegram keeps its
existing automatic and static enrollment policy without an owner-device proof. The mesh core does
not impose one proof model on both plugins.

## Leadership, lead binding and remote owner access

Only a majority of voters elect an active leader, and the active leader holds a monotonic lease with
term and epoch. State mutations, task dispatch and remote session side effects pass a lease fence
before and after external calls. Without quorum there is no active leader and orchestration pauses.

At most one lead session is bound to the active leader lease per term and epoch. Only that bound
session may mutate the board or dispatch work; other local sessions and all helper sessions are
refused. Leadership does not start a model conversation.

Any paired PC with an owner UI can see the current leader, open its lead session, and send to it.
With an enrolled owner device, an owner can create or bind a lead session on the current leader.
Replacing an existing binding requires explicit confirmation naming the current leader and session.
The signed binding command is replicated and verified by voters; an old term's binding stops
authorizing orchestration.

After a leader change, the new lead session is seeded from the replicated board with a board summary
and unresolved attention items, not the previous lead's transcript. A viewer on a former leader
keeps its typed draft while disconnected and follows the new leader after reconnect.

## Main-shell UI components

1. **Target-PC selector** after Creator mode in the New Session row. It lists the local and paired
   PCs with availability, leader role and free capacity. Selecting another PC uses target-aware
   workspace, branch and worktree controls and routes creation and the first prompt to a new
   ordinary session there. Offline PCs are unavailable, and the new session never gains lead
   authority. Errors preserve the draft.
2. **Cluster block** beside Workspaces in the left sidebar. It shows the leader PC with its pinned
   lead session, other PCs with active and recent sessions and status, and lets the owner collapse
   groups, open sessions or preselect a PC for New Session. Local Workspaces remain usable.
3. **Remote agents** section in the lead session's Session panel on the leader PC and in the
   plugin-owned remote lead-session view. It lists helpers with PC, task, status, time and pending
   attention. A row opens the helper's full durable remote session like a subagent drill-in: live
   history, composer, inline approvals, and breadcrumbs back to the lead. The same helper opens from
   Cluster as the same session, not a copy.

Remote lead and helper views are plugin-owned remote-session views, not local DSH sessions and not
entries in the local Subagents catalog. They show loading, missing-target, offline and no-quorum
states and preserve typed drafts across reconnects.

## Orchestration, placement and worker limits

The replicated board stores tasks, dependency edges, assignments, attempts, resource reservations,
result references and the lead binding. Helper transcripts are never replicated; only summaries,
status, result references and attention data are.

Dependency edges form a directed acyclic graph. Self, unknown and cyclic edges are rejected, as is
adding a dependency to a running or done task. A task with an unfinished prerequisite stays blocked
and cannot be assigned or started. A stopped or unknown prerequisite keeps dependents blocked until
reconciled or the edge is removed. When all prerequisites are done, the task becomes ready; it is
never started automatically.

Placement is explicit: a chosen worker or constraints over advertised capabilities such as OS,
workspace, resource labels and free slots. Workers enforce their local concurrency limit and
exclusive resource reservations. A saturated, offline or revoked worker receives no new work.

Repository tasks use an isolated checkout or worktree at a pinned commit inside an allowed
workspace on the worker. Workers return commits, branches, patches or artifact references; no
working tree is shared between PCs. Each task has worker-enforced time and cost budgets even when
the lead is offline. Attempts are immutable once started; stale results carrying an old attempt,
term or epoch are rejected, and an unknown outcome is not automatically retried elsewhere.

### Event queue and backpressure

The worker keeps a bounded durable event queue. Events leave only after leader acknowledgement, and
duplicate delivery is deduplicated by event id. Routine progress events are coalesced; terminal and
attention records are never dropped.

Each task may have at most one unacknowledged attention record; further attention for that task
waits until the leader acknowledges the current record. The admission bound reserves one attention
record and one terminal record of headroom per in-flight task, and a serialized record is bounded
by that reserve. At the hard cap the worker stops admitting new remote task work while existing
runs continue, and resumes after acknowledgements free space. The local human can still inspect
local sessions and answer approvals while the leader is absent.

## State, backup and rollback

Remote-agents node identity, roster and Raft/board state live under `$DSH_HOME/remote-agents/` in
owner-protected files. Telegram mesh state remains in its existing location. Node identity private
keys stay machine-local; owner private keys stay in non-exportable authenticators. Snapshots contain
the complete reduced state of each reducer, including allowed bounded Telegram Hub routing/outbox
payloads, and must not contain full session or helper transcripts, attachments, private keys or
credentials.

Existing Telegram Raft state files are read compatibly. Before the first compaction or rewrite the
shared core writes and verifies a backup and then atomically installs the versioned snapshot/log
format. An older binary that encounters versioned compacted state fails closed without rewriting it.

Restore the verified pre-compaction backup before running an older release, using the installed
entry point:

```sh
dsh-mesh-restore --state "<path to raft-<node>.json>" [--backup "<path to backup>"]
```

`dsh-mesh-restore` ships with `@dsh-studio/mesh-core` in the installed setup and requires no source
checkout. In a development workspace, the wrapper
`node scripts/restore-mesh-state.ts --state "<path>"` runs the same installed entry point. The
backup defaults to `<statePath>.pre-compaction-backup.json`. The tool verifies its format, version
and SHA-256 checksum, refuses missing, corrupt or mismatched backups, and restores the legacy state
atomically.

## First-version limits

- One cluster per DSH host; LAN/VPN only, with no NAT traversal or hosted relay.
- No live migration of a DSH session or lead conversation between PCs; only the replicated board
  and remote helper sessions survive failover.
- No shared filesystem or implicit directory synchronization between PCs.
- Explicit placement only; no hidden automatic load-based placement and no automatic workspace
  creation.
- Remote helpers are not local subagents and never enter the local Subagents catalog.
- `@dsh-studio/mesh-core` is a direct-import library, not a DSH bundle row, profile bundle selection
  or Cordis service.
- Losing all trusted owner devices requires local trust reset and re-bootstrap on every voter.
- Unsupported authenticator hosts gate owner authority; they do not fall back to local keys or
  mocks.
