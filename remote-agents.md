# Remote agents

`@dsh-studio/plugin-remote-agents` (row `dsh-studio-remote-agents`) builds a cluster of paired
DeepSeek Harness PCs: a quorum elects one active leader, one durable lead session orchestrates work,
and other PCs run tasks in durable helper sessions. The plugin is the Host and Client bundle; the
shared transport, Raft, discovery, adapter, event queue and owner-authority primitives live in the
internal library [`@dsh-studio/mesh-core`](packages/mesh-core).

Remote helpers are durable sessions on their own PCs. They are not local DSH subagents, are not
local child sessions, and never enter the local `Subagents` catalog. The author of this repository
decides placement and integration explicitly; the lead never edits worker files directly.

## Prerequisites and supported hosts

- DeepSeek Harness `0.4.0-rc.2` or newer. No DSH source change or rebuild is required: the plugin
  bridges the stock `sessions`, `workspaces` and `remote.*` services through existing plugin APIs,
  keeps the native Workspaces/Conversation UI as the primary surface, and registers two
  `sessionPanelActivities` sources for lead/helper relations.
- A paired LAN or VPN path between PCs. There is no internet relay, NAT traversal or hosted control
  plane.
- For owner authority, an interactive owner UI host with a system browser and a compatible platform
  authenticator or hardware security key supporting user verification. The plugin serves its own
  loopback owner page (default `http://localhost:47823`, RP ID `localhost`); no DSH page origin is
  used. Unsupported or headless hosts show the unsupported state and cannot enroll owner authority.
- Telegram credentials are not required. Discovery and pairing are independent of Telegram, and a
  credential derived from a Telegram bot token never authenticates a remote-agents node.

## Activation states

The setup ships the row disabled by default:

- **disabled** — no network listener, discovery, pairing, native remote workspace/session bridge or
  session relation sections. The bundle is off.
- **enabled/unconfigured** — the bundle is enabled but cluster setup has not been started. The
  **Settings → Remote agents** administration page is reachable; no cluster listener, discovery,
  native remote workspace/session bridge or relation sections run. Choosing **Connect this PC**
  is an explicit opt-in that opens only a scan-only discovery socket and grants no trust.
- **configured** — the PC has an identity and cluster setup is enabled. The cluster service starts
  (including its authenticated mesh listener, LAN join target and plugin-owned join listener) and
  the native bridge exposes remote sessions in stock Workspaces/Conversation and the two Session
  panel activity sources run.

Enable the row in **Plugins → dsh-studio → Components → Remote agents**, or in a profile patch:

```yaml
- id: dsh-studio-remote-agents
  disabled: false
```

Open **Settings → Remote agents**. On the first PC choose **Create a new network** and then
**Create network with confirmation key** to create the identity and start the configured service;
the browser opens the loopback owner page for WebAuthn confirmation. On another LAN PC open the same
page, choose **Connect this PC** under **Join a network**, pick the discovered trusted PC and confirm
the matching code shown on both PCs. On the trusted PC, choose **Connect PC** and follow the
four-step wizard (new PC, code, owner confirmation, done); the same pending request is also listed
in **Computers** with **Approve PC** and **Deny**. After the trusted owner approves the PC with owner
verification, the joiner receives the cluster id, generated network PSK, peer endpoints and roster
over the encrypted pairing channel and syncs replicated membership and owner trust automatically.
No console, script, pasted JSON, manual IP, PSK entry or config edit is needed. Disabling cluster
setup stops the service, removes the remote rows from the native Workspaces bridge and removes the
relation sections. Local Workspaces remain untouched throughout.

### Host configuration

The rendered `dsh-studio-remote-agents` row accepts these optional fields in a profile patch; all
defaults are inert or conservative:

| Field                                      | Default                               | Meaning                                                                                                                                                                                                                                                                                            |
| ------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stateDir`                                 | `$DSH_HOME/remote-agents`             | Owner-protected identity, roster and Raft/board state directory                                                                                                                                                                                                                                    |
| `rpId`, `origin`                           | `localhost`, `http://localhost:47823` | Fixed loopback WebAuthn RP ID and origin served by the plugin; configurable only before enrollment; changing it after enrollment requires fresh enrollment                                                                                                                                         |
| `hasOwnerUi`                               | `true`                                | Whether this PC has a local owner UI; headless, unattended or helper-only PCs set `false`                                                                                                                                                                                                          |
| `profileId`, `instanceId`                  | `default`                             | Composite remote-session identity fields for this DSH profile/instance; displayed with node, workspace and session ids                                                                                                                                                                             |
| `role`                                     | `voter`                               | Initial cluster role: `voter`, `worker` or `both`; the saved setup wins after configuration                                                                                                                                                                                                        |
| `nodeId`, `label`, `clusterId`             | derived                               | Initial identity overrides; identity and cluster id are persisted after setup                                                                                                                                                                                                                      |
| `allowedWorkspaceRoots`, `workspaces`      | empty                                 | Workspace allowlist for worker tasks and the remotely reachable read model; configured workspace ids and paths                                                                                                                                                                                     |
| `maxConcurrentRuns`                        | `4`                                   | Worker local concurrency limit                                                                                                                                                                                                                                                                     |
| `defaultTimeBudgetMs`, `defaultCostBudget` | `900000`, `1000000`                   | Worker-enforced per-task budgets                                                                                                                                                                                                                                                                   |
| `maxTimeBudgetMs`, `maxCostBudget`         | none                                  | Optional worker budget ceilings                                                                                                                                                                                                                                                                    |
| `resourceSlots`, `labels`                  | none, empty                           | Advertised exclusive resource slots and placement labels                                                                                                                                                                                                                                           |
| `network`                                  | plugin-managed LAN onboarding         | Optional explicit static transport override: `host`, `port`, exactly one of `tls` (CA/cert/key paths) or `psk` (key path), explicit `peers` (`id`, `host`, `port`), optional `discovery` (`port`, targets, interval). Omitted enables plugin-generated network material, join target and discovery |
| `discovery`                                | LAN broadcast on UDP `47824`          | Optional discovery port/targets/interval override for the plugin-managed network and join flow                                                                                                                                                                                                     |
| `voters`, `workers`                        | node itself                           | Initial static voter and worker roster for multi-PC bootstrap; membership changes then replicate through Raft                                                                                                                                                                                      |
| `ownerTrustStalenessMs`                    | `30000`                               | Maximum age of the quorum confirmation a worker accepts for a relayed owner decision                                                                                                                                                                                                               |
| `peerCheckIntervalMs`                      | `1000`                                | How often a follower confirms continued trust with the leader; a terminal revocation stops its worker                                                                                                                                                                                              |
| `budgetSweepIntervalMs`                    | `1000`                                | Worker-side timer that enforces time and cost budgets without the lead                                                                                                                                                                                                                             |
| `costPerToken`                             | `1`                                   | Multiplier converting recorded DSH assistant usage tokens into worker cost-budget units                                                                                                                                                                                                            |

With `network` omitted, the plugin generates owner-protected network material under the Harness home,
binds the authenticated mesh listener and join listener, and publishes a public LAN join target
(node id, label, mesh port, join port, public key and timestamp only). A generated random network PSK
stays in `network.json` and is delivered to a joiner only inside the authenticated, X25519-encrypted
provisioning payload after both code confirmations and owner-approved membership admission. Explicit
`network` configurations keep the static TLS/PSK/peer bootstrap path for existing deployments and
advanced tests. The Host tests cover real loopback listener start/stop, discovery, two-peer
election and replication, network pairing and confirmation, remote lead `open`/`stream`/`prompt`,
remote worker dispatch and revocation over the authenticated peer transport, plus console-free
two-PC LAN onboarding with deny, expiry, mismatch, retry, restart and reconciliation cases.

## Pairing, roles and administration

Every PC creates its own persistent node identity. In the primary LAN flow the trusted configured PC
publishes a join target and accepts a signed join request on its plugin-owned join listener; a fresh
PC explicitly opts in to scan-only discovery, requests to join and sees the same short code as the
trusted PC. Both sides confirm the code; the trusted owner approves membership with owner
verification. Discovery and join requests alone never grant trust or membership. Pending denial,
expiry or a mismatched code commits no credential, trust or roster change. An approved admission is
persisted and resumable across lost responses, invitation expiry and trusted restart without
duplicate enrollment; the joiner reports success only after provisioning and replicated membership
and owner trust are observed. Pending authentication explicitly rejects unresolved admissions until
the correlated membership operation conclusively commits or cannot commit. Manual invitation JSON
remains only as an advanced fallback for explicit static-network deployments.

Each trusted node has a replicated role:

- **voter** — participates in Raft elections, quorum and leadership.
- **worker** — receives orchestration tasks and runs helper sessions.
- **both** — both roles.

Worker changes never change the voter set or quorum. Voter removal uses catch-up and joint
consensus. Keep the voter set small and lightly loaded; a saturated worker-only node cannot change
the voter set or quorum. A revoked node is removed from trust, receives no further roster updates or
work, and gets only a terminal rejection on its next contact. Rejoining requires fresh
human-confirmed pairing.

The administration surface lives in **Settings → Remote agents** and is organised into four
sections: **Overview** (setup checklist, network status, Workspaces toggle and action-confirmation
summary), **Computers** (this PC, trusted PCs with friendly names, statuses and roles, pending join
requests with approve/deny, role changes and revocation with confirmation), **Keys and access**
(trusted owner devices, primary-key selection, enrollment, removal with confirmation and the
last-key loss warning), and **Advanced** (this PC's node id, cluster id, fingerprint, loopback
owner service status and fixed origin, manual pairing invitation, discovered candidates, cluster
setup disable and local trust reset). It shows expired, failed, unreachable, busy-port,
missing-browser and authenticator-unavailable/unsupported/cancelled/timed-out states. It refuses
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

Enrollment is bound to the PC's fixed plugin loopback origin (default `http://localhost:47823`, RP ID
`localhost`). The Host verifies the WebAuthn challenge, origin, RP ID hash, user-presence and
user-verification flags, COSE public key and signature itself. An assertion or registration from
another origin or host spelling is refused rather than registering a second credential; changing the
origin after enrollment requires fresh enrollment. The owner page shows the target action and PC
before verification. Browser cancellation, unsupported authenticators, a missing browser, a busy
port or a timeout produce an explicit failed/unavailable state with no trust or action change.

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

Any paired PC can see each paired PC's real workspaces and sessions in the native Workspaces tree,
open the current leader's session in the stock Conversation, and send to it. With an enrolled owner
device, an owner can bind an existing session on the current leader as the lead session. Ordinary
remote sessions are created through native New Session in a registered workspace on the owning PC;
manual remote workspace add/rename/delete remains forbidden. Replacing an existing binding requires explicit confirmation naming the
current leader and session. The signed binding command is replicated and verified by voters; an old
term's binding stops authorizing orchestration.

After a leader change, the new lead session is seeded from the replicated board with a board summary
and unresolved attention items, not the previous lead's transcript. A viewer on a former leader
keeps its typed draft while disconnected and follows the new leader after reconnect.

## Native Workspaces and Conversation

- **Minimum-version native adapter.** The client bridge supports DSH `>=0.4.0-rc.2` service contracts:
  `sessions`, `workspaces`, and the `remote.session`, `remote.workspace`, `remote.agentPresets`,
  `remote.models`, `remote.forgePanel`, `remote.worktreeUi` and `remote.userQuestions` namespaces.
  It validates the native sessions service shape on install; an incompatible DSH leaves the local
  UI untouched, returns the legacy fallback and logs one explicit unavailable warning. Disabling or
  unloading the plugin restores every patched method and source.
- **Remote PCs and workspaces.** Paired PCs' real workspaces, environments, blank and ordinary
  sessions are merged into the native Workspaces sources under encoded remote ids. Remote
  workspace rows carry a cloud cue and PC label in their native title; local rows, ordering, menus,
  New Session, search, pin/unpin and archive/unarchive remain stock. Remote workspace
  add/rename/delete/folder-edit is refused locally without calling the owning Host.
- **Native New Session and Conversation.** Native `sessions.create` routes to the owning PC for a
  remote workspace, preserves a named blank candidate for reuse, keeps the first-prompt transition
  and keeps drafts in the native composer. A remote session opens in the stock Conversation with
  validated native event envelopes, Host projections, paged/deferred history, submission echoes
  and transient settlement. Prompt (text, images and file receipts), queue/steer, stop, rename,
  slash commands, attachments, fork, archive/unarchive, pin/unpin, within-workspace reorder,
  cross-PC search, model selection and agent-preset selection are routed to the owning Host with
  request-id idempotence. Remote ids never reach local-only Host services.
- **Relations and status.** After `Subagents`, a lead session shows **Remote subordinary agents**
  (order 210) and a helper session shows **Lead agent** (order 211). Rows carry PC, task or
  session, status, time and attention; activating one opens the related real session in native
  Conversation (or locally). Native local lead/helper sessions and remote sessions get the
  sections through two `sessionPanelActivities` sources; a remote helper is never inserted into
  the local Subagents catalog. Environment, Forge/worktree and Subagents projections use the
  owning Host and its registered keys.
- **Session panel relation sections.** After `Subagents`, a lead session shows **Remote subordinary
  agents** (default order 210) and a helper session shows **Lead agent** (default order 211). Rows
  carry PC, task or session, status, time and attention; activating one opens the related real
  session. Native local lead/helper sessions get the sections through two `sessionPanelActivities`
  sources; empty sections hide, ordinary sessions show neither, and the user can reorder sections.
- **Approvals and owner verification.** A shown approval card is bound to the owning PC, session and
  original waiting request; the first valid answer wins and the waiting Host must confirm the
  decision before the UI reports success. Denial rejects only that request and does not stop the
  helper session. A local owner-UI decision on the worker keeps local OS/user authority. A remote
  decision opens the current PC's loopback owner page in the system browser as an additional
  verification step while the Workspaces/session layout stays unchanged; unavailable verification
  fails closed.

Remote workspaces remain read-only on the viewing PC. PC-group presentation ordering across local
workspaces is persisted per Desktop profile (`dsh.remoteAgents.workspacePcOrder.v1`) as anchors in
gaps between stable local workspace ids, with surviving-side and start-gap fallback when local
anchors are deleted or reordered. PC-group and cross-boundary workspace drags update only this
presentation overlay: they never call a Host workspace reorder or move a workspace between PCs.
Remote sessions reorder within their owning Host Workspace through the owning Host.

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

Stop every DSH process that may write this state before restoring. Restore atomically replaces the
state file with the selected pre-compaction backup; it does not merge newer committed entries, so
every change committed after that backup is discarded. Use it only for the downgrade or rollback
procedure, then restart the cluster and verify the recovered state. The older binary must not start
until the verified restore has completed.

## First-version limits

- One cluster per DSH host; LAN/VPN only, with no NAT traversal or hosted relay.
- No live migration of a DSH session or lead conversation between PCs; only the replicated board
  and remote helper sessions survive failover.
- No shared filesystem or implicit directory synchronization between PCs.
- Explicit placement only; no hidden automatic load-based placement and no automatic workspace
  creation.
- Remote helpers are not local subagents and never enter the local Subagents catalog.
- Remote workspace registration, rename, folder changes and deletion stay local-Host only; a
  viewing PC can create sessions and work inside existing remote workspaces, not mutate the
  remote workspace registry.
- PC-group and cross-boundary workspace drags persist only as per-Desktop presentation anchors and
  never reach a Host workspace reorder or move a workspace between PCs; only within-workspace
  remote session reorder reaches the owning Host.
- Remote approvals add a loopback owner-page step in the system browser; real Windows Hello and
  hardware-key acceptance remains an explicit test gate.
- `@dsh-studio/mesh-core` is a direct-import library, not a DSH bundle row, profile bundle selection
  or Cordis service.
- Losing all trusted owner devices requires local trust reset and re-bootstrap on every voter.
- Unsupported authenticator hosts gate owner authority; they do not fall back to local keys or
  mocks.
