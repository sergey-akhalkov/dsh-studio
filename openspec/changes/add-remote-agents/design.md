# Design

## Context

See `proposal.md` for motivation. The current Telegram mesh in `packages/plugin-telegram/src/host/mesh` combines authenticated peer transport, Raft and membership, LAN discovery/enrollment, and a DSH `Connector` for session operations, events, questions and approvals. Telegram Hub state, topics, outbox and routing live beside them. Automatic enrollment trusts a key derived from the Telegram bot token, every voter is also a Hub candidate, membership is add-only, and the Raft log has no snapshots or compaction. The Connector prompt limit is 4096 characters, and connector RPC dispatch does not authorize the caller by its authenticated peer id.

DSH `0.4.0-rc.1` exposes `sessionController`, `workspaceRegistry`, `workspaceController` and `sessionQuery` for local operations. On the installed client, `conversation.hero.options` is a session-scoped list rendered only when a local session exists, and the workspace/branch/worktree controls operate on local state. `sessionPanelActivities` renders the shipped Subagents section and plugin-owned activities keyed by local session id. `sidebar.workspaces` is a single region owned by `ui-workspace`; it has row decoration and action seats but no seat for a second PC/session tree. `/connect` on the Remote API uses the process launch token and creates an owner principal, so it is useful for people but is not a machine orchestration channel.

Subagents are local child sessions in a local catalog. The native external `SubagentProvider` is one-shot and has no follow-up. Remote helpers therefore remain durable remote sessions in their own plugin-owned views rather than local subagents.

## Goals / Non-Goals

**Goals:**

- Reuse one mesh core and one node adapter in Telegram and remote agents; no second transport, Raft implementation or session adapter.
- Keep one active leader and at most one bound lead session, with human access and administration from any paired PC after failover.
- Make remote helpers durable DSH sessions on workers and make task placement, dependency graphs, capacity and resource ownership explicit.
- Preserve Telegram's current user-visible behavior while moving it onto the shared core.
- Make the three agreed main-shell UI components and the required pairing/administration surface native to DSH, including loading, empty, offline, error and recovery states.
- Keep the trust root independent of Telegram, keep human-only authority verifiable at the target node, and keep secrets and model credentials on their PCs.

**Non-Goals:**

- Internet relay, NAT traversal or a hosted control plane.
- Live migration of a DSH session or lead conversation between PCs; only the board and remote sessions survive failover.
- A shared filesystem or implicit directory synchronization between PCs.
- Adding remote helpers to the local `Subagents` catalog or turning them into local child sessions.
- One-shot remote execution as the primary helper model.
- Automatic load-based placement, automatic workspace creation, or multi-tenant administration.
- Replacing `sidebar.workspaces`, creating local proxy sessions, or using the DSH owner launch token for machine calls.

## Decisions

### Shared library and package boundaries

Create `packages/mesh-core` as an internal **library** package (`@dsh-studio/mesh-core`), not a mounted plugin row or Cordis service. Both `packages/plugin-telegram` and `packages/plugin-remote-agents` depend on it as a package and import its components directly; each plugin owns its own Cordis service instances. There is no activation dependency on a separate bundle selection, no `mesh-core` row, and no standalone `mesh-core` entry in `bundleDependencies`.

Adding a library package touches the repository's plugin-shape assumptions. The change adds `packages/mesh-core` to the pnpm workspace and root TypeScript references, makes release versioning keep it at the same version as the plugins, and extends the setup generator/validator so that:

- `@dsh-studio/mesh-core` is an exact-version setup dependency and its declared publishable files are vendored once under the setup's node_modules;
- it is skipped as a runtime dependency to hoist or recursively vendor, because it is already a first-class bundled library;
- setup validation rejects missing, duplicated or version-mismatched vendored copies; and
- standalone installs of either plugin resolve the library as a normal exact-version package dependency without installing any extra plugin bundle or row.

`plugin-telegram` keeps `Hub`, Telegram routing, Telegram state-machine commands, outbox, topics and Telegram-specific enrollment policy; only its storage/transport/Raft/adapter internals move to the shared library. The new `plugin-remote-agents` owns the remote-agents protocol, the Raft task-board reducer, human-origin command verification, orchestration tools and both Host and Client UI code. Split wire types so node commands, cluster membership and Telegram Hub state do not share one file or module.

The generalized node adapter owns idempotent DSH operations, command records, event backlogs and question/approval authority. Telegram wording, 4096-character prompt limits and Hub outbox fields stay in Telegram; the shared adapter validates caller scope and has a configured request-size policy.

### Trust, identity, pairing and administration

Cluster enrollment is independent of Telegram. Each node creates a persistent node identity key pair under `$DSH_HOME/remote-agents/identity/` with owner-only permissions. Each paired PC also has an **owner-device signing key** created during pairing and held on that owner UI PC under owner-protected local storage. The private owner key is used only by the local Host plugin on behalf of the local authenticated owner UI connection; it is never sent over the mesh, included in prompts or tool results, or exposed to model sessions or helpers. The owner public keys are enrolled in the replicated cluster owner-trust set; revoking a PC removes its node identity and owner key from trust.

Pairing uses an expiring, single-use invitation and a short fingerprint/code shown on both PCs. A person confirms on the joining PC and on an already-trusted PC; the trusted side signs/encrypts the enrollment bundle to the joining node's state key. Discovery packets only populate the admin surface's candidates; they never enroll. Failed, mismatched, expired or reused invitations commit no credential and no roster change. Re-pairing a revoked node needs fresh human confirmation. A static certificate configuration can bootstrap an offline cluster, but no Telegram-derived credential or token-derived key may authenticate a remote-agents node or be written to its state or logs.

The admin surface (in the Remote agents plugin settings/page, reachable after the bundle is enabled) shows this PC's node id and fingerprint, cluster enable/disable, discovered join candidates and pending confirmations, trusted nodes with voter/worker/both roles, role changes, and revoke with confirmation. It handles expired, failed and unreachable states. Only the local owner UI connection may call these Host admin methods; they are not agent tools and non-owner peers are refused.

Telegram's automatic enrollment remains a Telegram policy, built on generic discovery, handshake and trusted-roster primitives. Its static certificate mode keeps working. The shared library does not require Telegram or a bot token.

### Human-origin command authority

Node-to-node transport authenticates nodes, so a human-only action needs an authority that survives relay without becoming forgeable by the leader node or its model. Approvals, answers that release tools, lead-session binding/replacement, and membership/role/revocation changes carry a single-use **owner-UI proof** signed by an enrolled owner-device key. The envelope names the action, target node, request id, relevant task/session/tool-call identities, the leader term/epoch when applicable, a nonce, issue/expiry times and a hash of the payload. It is opaque to relays.

The node that applies the command verifies the owner signature against the trusted owner-key set, the target and payload binding, expiry and unused nonce, then consumes the nonce. Only that target node applies the action, once. A leader node may relay a signed envelope but cannot mint or replay one; a model, helper or paired node without an owner proof is refused. The local DSH owner UI connection on an owner PC invokes the local plugin's admin methods, which create this proof; those methods are not exposed on `ctx.tools`, not described to models and not accessible to subagents. Owner launch tokens, cookies, signing-key handles and admin RPC handles must never appear in prompts, tool results, helper environments or network responses. Negative tests cover lead/helper/paired-node attempts to bind, replace, approve, answer or change membership, plus replay, expiry, wrong action/target and revoked owner keys.

### Raft, leases, membership and complete snapshots

Extract the generic Raft core parameterized by state machine and command type. It persists term, vote, log, commit index and snapshot metadata before use and applies only committed deterministic commands. Snapshots contain the **complete opaque reduced state of every participating reducer**, including the full Telegram Hub state (binding, offsets, pending updates and events, topics, interactions, drafts, actions, outbox, attention and journals) and the remote-agents board/binding/membership state. They must not contain helper or session transcripts, private keys or credentials. Session logs remain on their hosts and are not reducers.

Add snapshot installation and log compaction with a versioned state format. Existing Telegram Raft state files are readable by the shared core. Before the first compaction or rewrite, the core writes and verifies a backup of the legacy state, then atomically installs the versioned snapshot/log representation. A downgrade or rollback restores that backup before an older release runs; an older binary is not allowed to resume compacted state. Tests cover snapshot-plus-tail restore, Telegram Hub state preservation across compaction (topics, outbox, interactions, drafts, actions, journals), exclusion of transcripts/keys/credentials, backup creation and rollback.

The active leader holds a majority-backed monotonic lease with term and epoch. State mutations, task dispatch and remote-session side effects pass a fence before and after external calls. On quorum loss the leader stops new dispatches and rejects late acknowledgements; a new leader uses a new term/epoch and rejects stale attempts. Tests cover single-voter election, odd/even quorum, no-quorum pause, partitions, delayed responses and old-leader fencing.

Membership is replicated with two independent authorities: **voter** (can elect and lead) and **worker** (can receive orchestration tasks). Voter changes use catch-up and safe quorum transitions (joint consensus as in the current Raft code); worker changes do not alter quorum. A node can be both. A removed or revoked node is rejected and receives no new work. Keep the voter set small and lightly loaded so worker saturation does not cause election churn; a saturated worker-only node must not change the voter set or quorum.

### Lead-session binding, human access and the remote lead view

The remote-agents Raft state contains an optional `leadBinding` for the current term/epoch: node id, DSH session id, state and binding time. Leadership does not auto-start a model conversation. An owner uses the local owner UI to create/select a session on the active leader and sign a bind request; replacing an existing binding requires an explicit confirmation naming the current leader and session, and a cancel changes nothing. The leader verifies the owner proof and records the binding. Only the bound session plus a valid active lease can call orchestration tools; other sessions on the leader PC, helper sessions and sessions elsewhere are refused.

Any paired PC's owner UI can read the replicated cluster status and current binding, request creation of a session on the leader, and open the current leader. Opening it shows a plugin-owned **remote lead-session view** with live history, composer, pending questions/approvals, task-board summary/attention, a Remote agents section and return navigation. This view is keyed by the leader node and session id and streams the remote session through the node adapter; it is not a local DSH session and does not use the local `sessionPanelActivities` registry. On the leader PC itself, the same lead session uses the native Session panel with a registered `remote-agents` activity. Both views show the same session identity and helper data.

When leadership changes, access follows the new leader. The old lead session remains in history with a non-leading marker and loses orchestration tools. A new lead session is seeded from replicated board state: a board summary and unresolved attention items, not the previous lead's transcript. A viewer on a former leader PC sees the disconnect/no-leader state, keeps its typed draft, and follows the new leader after reconnect. No local proxy session or local leader is created.

### Orchestration state, task graphs, placement and scheduling

The remote-agents Host plugin owns a deterministic reducer over replicated commands. State includes the lead binding, tasks, dependency edges, assignments, attempts, resource reservations, result references, worker capacity data and attention items. Task states are `blocked`, `accepted`, `assigned`, `running`, `waiting-human`, `done`, `stopped` and `unknown`. Commands have stable ids; worker events are ingested idempotently by event id. Helper transcripts are never replicated; only summaries, status, result references and attention data are.

Dependency edges form a directed acyclic graph. Adding an edge validates both tasks exist, rejects self-edges and cycles, and is idempotent for an existing edge. A task with any prerequisite not in `done` is `blocked` and cannot be assigned or started. When all prerequisites are `done`, it becomes `accepted` and the lead may assign it; it is never started automatically. A `stopped`, `unknown` or otherwise unfinished prerequisite keeps dependents blocked until the prerequisite is reconciled or the edge is removed. Adding a dependency to a running or done task is refused. Lead tools and status views expose dependency ids, blocked reasons and unsatisfied prerequisites.

The lead uses model-facing orchestration tools to create tasks, manage graph edges, assign or reassign work, start/follow up/stop helper runs, inspect status, wait for events and reconcile results. Workers participate through the node adapter plus a supervisor enforcing task identity, local capacity, resource locks and budgets. Assignment is explicit: a chosen worker or constraints over advertised capabilities such as OS, workspace, resource labels and free slots. First-version placement uses explicit constraints and simple free-capacity choice, not hidden load inference. A worker refuses work when saturated, offline, revoked or missing a compatible workspace/resource.

Repository tasks use a separate checkout or worktree at a pinned commit inside an allowed workspace on the worker. Worktree creation uses worker-local git/DSH capabilities; the lead never edits worker files. Results are commits, branches, patches or artifact references and integration is serial on the lead side or by the human. No PC shares a working directory. Each task has worker-enforced time and cost budgets.

Attempts are immutable once started. A worker operation is cancelled only by stopping its named attempt; late results carry task, attempt, term and epoch and are rejected if stale. Unknown outcomes are not automatically retried elsewhere; the next lead queries the worker and reconciles. Helper sessions and task/session links survive leader failover and worker restart.

### Node adapter, durable helper sessions and backpressure

The shared node adapter exposes versioned operations: supported capabilities, configured workspaces, presets, capacity and resource slots; session listing; session creation from validated workspace ids/paths and preset ids; prompt/follow-up admission; event reads; run stop; and an authorized bounded view of session history. Operations accept request ids and persist attempted/done records around side effects. Create reserves/derives a stable session id for retries; prompt uses DSH request-id deduplication and requires a durable flush; stop pins the observed open turn so a retry cannot stop a later run.

The adapter keeps a bounded durable event queue. Events are removed only after acknowledgement by the leader; duplicate delivery is deduplicated by event id. When unacknowledged entries reach a configured entry/byte bound, the worker stops admitting new remote task work while existing runs may continue, retains terminal and attention events, and resumes after acknowledgements free space. It never drops terminal or attention events to make room. The local human can still read local sessions and answer approvals while the leader is absent.

Question and approval listeners remain on the worker. A local GUI decision and a remotely relayed decision carrying a valid owner-UI proof race for the first valid decision; local authority is preserved, invalid/unproven relayed decisions are refused, and unanswered approvals expire fail-closed. The relay carries structured requests and decisions, not tool inputs or credentials. The lead model receives status/attention only and cannot approve. The node adapter authorizes every RPC caller and session scope.

### Activation states and DSH client seams

The remote-agents bundle ships **disabled by default** in setup. Activation has three explicit states:

- **disabled** — the plugin row/bundle is off: no network listener, no discovery advertisement, no pairing, and no target-PC selector, Cluster block or Remote agents section.
- **enabled/unconfigured** — the bundle/plugin is on but cluster setup is not enabled: the Remote agents admin page is reachable through the existing plugin settings/page mechanism, with no network listener, discovery, or main-shell cluster components.
- **configured** — cluster setup is enabled and this PC has an identity: the cluster service starts and the three main-shell components render with their loading, empty, offline and error states. Disabling cluster setup stops the service and removes those components.

The three main-shell components require explicit DSH client seams because of the installed client structure:

1. **Sidebar Cluster block.** Add a root-scoped sidebar section seat where a plugin renders a sibling section to the workspace browser. The Cluster block is plugin-rendered from a Host stream and opens sessions through a plugin-owned remote-session navigation contract. `ui-workspace` remains in use. A lone navigation item is not the agreed block and is not a substitute.
2. **Target-aware New Session draft.** Because `conversation.hero.options` is session-scoped and branch/worktree controls are local, add a remote-draft New Session contract: the New Session row and options work without a local session, and when a plugin targets a remote PC it supplies target-aware workspace, branch and worktree controls while keeping Creator mode in place. Submission goes to the plugin's target-PC creation callback without creating a local session; local submission is unchanged; errors preserve the draft. The plugin's selector appears after Creator mode and lists local and paired PCs with state, leader role, free capacity and unavailable reasons.
3. **Plugin-owned remote-session navigation.** Add a client navigation contract to open a plugin-owned remote-session view keyed by node and session from a Session-panel activity row, Cluster row or lead-session controls, with a return stack/breadcrumb, focus restoration, loading and missing-target errors. The plugin uses it for both the remote lead-session view and helper-session views.

Remote agents itself uses `sessionPanelActivities` with id `remote-agents` only on the leader PC's local bound lead session. The section lists helpers with PC, task, status and time, attention/count/island state, hides when no helpers or unconfigured, and is absent for ordinary/helper sessions. Activating a row opens the helper's plugin-owned remote session with history, composer, inline approvals and a breadcrumb back to the lead; opening the same helper from Cluster shows the same view and session. Remote views render their own Remote agents section from the same Host data because no local session id exists on the viewing PC. Remote helpers never enter the local session store or Subagents catalog.

If upstream will not accept a seam, its UI lane remains blocked; replacing `sidebar.workspaces`, DOM patching or fabricating local sessions is not an acceptable fallback. The shared library, Telegram migration and Host orchestration lanes do not depend on the client seams.

### Data, configuration and limits

Cluster identity, owner-device keys, roster and Raft/board state live under `$DSH_HOME/remote-agents/` in owner-protected files, separate from `telegram-mesh/`. Session logs stay in normal DSH storage on their host. Configuration covers cluster participation, node id/label, explicit peer seeds or trusted certificates, voter/worker role, allowed workspace roots, resource labels, concurrency limits and default task budgets. Machine-local trust material stays in the profile or identity files, never in tracked files.

First version binds one cluster per DSH host, works over LAN/VPN and has no NAT traversal. All task limits and workspace allowlists are enforced by the worker even if the lead is gone. Model credentials stay on the worker; no model credential is copied from the lead. A worker's local human can inspect local sessions and answer approvals locally. Summaries and result references cross the mesh; full transcripts cross only an authenticated owner's session-view stream, not Raft.

## Risks / Trade-offs

- **Worker load destabilizes quorum** → separate voter set from worker-only nodes, enforce worker concurrency caps, keep lease heartbeats independent of task execution, and test saturated-worker-only quorum stability.
- **Raft storage/restart growth** → ship versioned snapshots/compaction with the shared core before enabling task history; snapshot complete reducer state including Telegram Hub, exclude transcripts/keys/credentials, and test backup/rollback. Tuning bounds are configurable.
- **Leader failure during dispatch or completion** → idempotent node operations, immutable attempts, term/epoch/attempt fencing, worker budgets and reconciliation; never auto-replay unknown outcomes. Test lost requests, delayed responses and failover.
- **Split brain or stale leader** → majority lease, terms/epochs, fencing before/after calls, worker-side authority and stale-caller rejection; test partitions, queued work on an old leader, and a rejoining former leader.
- **Relay/malicious model forges a human decision** → owner-device signing keys not available to models or helpers, target-verified single-use proofs, no owner secrets in prompts/tools/helper env, and negative tests for lead/helper/peer attempts, replay, expiry, wrong target and revoked keys.
- **Remote helper mistaken for a local subagent** → separate session identity, Remote agents section and plugin-owned helper/lead views; no writes to the local session store or Subagents catalog. Back navigation and PC labels keep the remote origin explicit.
- **Wrong workspace or filesystem assumption** → workspaces are node-scoped and worker-local; no implicit sync; return git commits/patches; test same-named workspaces on different PCs and missing roots.
- **Pairing trust mistakes** → independent keys, expiring one-time invitations confirmed on both sides with fingerprint matching, no Telegram-token trust in remote agents, revocation and re-pairing tests; discovery never enrolls.
- **Event queue growth during leader outage** → bounded backlog with backpressure on new admissions, retained terminal/attention events, resume after acknowledgements; local sessions stay inspectable.
- **Upstream DSH seams rejected or delayed** → keep them tracked external prerequisites with upstream PR/release evidence; block only the UI lane; no hacks or fabricated sessions.
- **Telegram regression or state loss during extraction** → keep Hub behavior, adapters and Telegram enrollment policy; legacy state compatibility, full-Hub snapshot restore, verified backup before compaction and rollback test; run existing Telegram suites before switching imports.
- **Shared library packaging breaks setup or standalone installs** → library-only direct imports with no row/service; generator/validator explicitly vendor declared files once, skip runtime hoisting, version-sync and validate setup and standalone install fixtures.
- **Secrets leak through logs or snapshots** → redact credentials, exclude transcripts/keys from snapshots, owner-only identity files, test diagnostics for tokens, owner keys and helper credentials.

## Migration Plan

1. Land the upstream DSH client seams (sidebar section seat, target-aware remote New Session draft, plugin-owned remote-session navigation) or stop before the UI lane; record upstream PRs, merged commits and the first released DSH version.
2. Add the `packages/mesh-core` library and repository workspace/TS wiring, then extend generator/validators/release versioning for the shared library dependency and vendor behavior with tests.
3. Move generic transport/discovery/pairing/Raft/adapter code into the shared library with versioned compatibility for legacy Telegram state and full Telegram Hub snapshot/compaction tests; switch `plugin-telegram` over with existing behavior suites green.
4. Build the remote-agents Host on the shared library with a fake-node harness for activation, pairing/admin, human-origin proofs, dependencies/board, lead binding, task execution, budgets, backpressure and failover fencing.
5. Build and test the client admin page and three main-shell components against Host streams and upstream seams, including remote lead/helper views and all activation/offline/error states.
6. Add the remote-agents bundle (disabled by default), setup defaults, generated/vendored outputs, docs and release notes; pin the DSH floor that contains the seams.

Rollback: disable cluster setup or remove the remote-agents bundle; the shared library and Telegram bridge remain functional. Telegram mesh state keeps its existing location; the shared core reads legacy state, writes a verified backup before its first compaction, and a downgrade restores that backup before running the older binary. Remote-agents has no pre-existing user state to migrate.
