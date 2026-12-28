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
- Keep the trust root independent of Telegram, keep human-only authority verifiable where a decision applies, and keep secrets and model credentials on their PCs.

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

`plugin-telegram` keeps `Hub`, Telegram routing, Telegram state-machine commands, outbox, topics and Telegram-specific enrollment policy; only its storage/transport/Raft/adapter internals move to the shared library. The new `plugin-remote-agents` owns the remote-agents protocol, the Raft task-board reducer, its owner-authority policy, orchestration tools and both Host and Client UI code. Split wire types so node commands, cluster membership and Telegram Hub state do not share one file or module.

The generalized node adapter owns idempotent DSH operations, command records, event backlogs and question/approval authority. Telegram wording, 4096-character prompt limits and Hub outbox fields stay in Telegram; the shared adapter validates caller scope and has a configured request-size policy.

### Trust, identity, pairing and administration

Cluster enrollment is independent of Telegram. Each node creates a persistent node identity key pair under `$DSH_HOME/remote-agents/identity/` with owner-only permissions. **Owner-device authority is separate from node pairing.** An owner explicitly enrolls a UI device (not a worker-only or headless node) with a non-exportable platform authenticator or hardware security key that requires human user verification for each signature. The authenticator holds the private key outside the Harness home, Host process and model-accessible filesystem; no owner private key or silently callable signer exists in the DSH home or Host plugin. Only the enrolled owner public key joins the replicated owner-trust set. Revoking a node removes its node identity from trust; revoking an owner device removes its owner public key. Owner authorization never transfers automatically to other paired PCs.

Pairing uses an expiring, single-use invitation and a short fingerprint/code shown on both PCs. A person confirms on the joining PC and on an already-trusted PC; the trusted side signs/encrypts the enrollment bundle to the joining node's state key. Discovery packets only populate the admin surface's candidates; they never enroll. Failed, mismatched, expired or reused invitations commit no credential and no roster change. Re-pairing a revoked node needs fresh human confirmation. A static certificate configuration can bootstrap an offline cluster, but no Telegram-derived credential or token-derived key may authenticate a remote-agents node or be written to its state or logs.

The admin surface (in the Remote agents plugin settings/page, reachable after the bundle is enabled) shows this PC's node id and fingerprint, optional owner-device authenticator enrollment, cluster enable/disable, discovered join candidates and pending confirmations, trusted nodes with voter/worker/both roles, role changes, revoke with confirmation, and trusted owner devices. It handles expired, failed and unreachable states. Admin requests carry owner-device signatures; they are not agent tools and non-owner peers or model sessions are refused. Role changes propagate to trusted nodes; a revoked node is removed from trust, receives no further roster updates or work, and gets only a terminal rejection on its next contact.

Telegram's automatic enrollment remains a Telegram policy, built on generic discovery, handshake and trusted-roster primitives. Its static certificate mode keeps working. The shared library does not require Telegram or a bot token.

### Pluggable authorization and owner-device authority

Node-to-node transport authenticates nodes; it does not make a relayed decision human-originated. The shared core therefore provides an **authorization policy hook** and proof/trust primitives, while each plugin chooses its policy. Telegram keeps its existing token/owner-chat automatic and static enrollment policy unchanged. Remote agents installs an owner-authority policy for approvals, answers that release tools, lead-session binding/replacement, and membership, role and revocation changes.

Remote-agents owner actions require a signature from an enrolled owner-device authenticator with explicit human user verification (WebAuthn/passkey or hardware-backed equivalent). The authenticator is opt-in per owner UI device and completely separate from node pairing; worker-only and headless nodes receive node identity only and no cryptographic owner signing authority, which does not remove their local UI's authority to decide their own local approval prompts. The Host plugin never holds a private owner key or offers a silent signing method. The browser/client owner UI requests an assertion from the authenticator for the exact command challenge, and the signed proof names the action, target node, request id, relevant task/session/tool-call identities, leader term/epoch when applicable, nonce, issue/expiry times and payload hash. A proof contains no credentials. Relays may read and forward a signed envelope, but they MUST NOT mint, alter or reuse it; a model with filesystem, shell or ordinary computer tools cannot extract a non-exportable key or produce a valid proof without the authenticator's user-presence verification. Owner launch tokens, cookies, authenticator handles and admin RPC handles never appear in prompts, tool results, helper environments or network responses.

For **replicated** decisions (membership, roles, revocation, lead binding/replacement), the signed proof and authorization context are fields of the replicated command. Every voter deterministically verifies the proof against the trusted owner-key set at that log position and applies the command once; consumed proof ids/nonces and owner-trust keys live in replicated state, so leader failover, log replay and restart cannot reapply a proof. A revoked node need not receive or apply its own removal, and gets no further membership updates or work. For **worker-local** decisions, the worker's own owner UI may decide its local question or approval by local OS/user authority without a remote proof; remotely relayed decisions must carry an owner-device signature verified by the worker against its owner-trust state and consumed durably on the worker. If the worker cannot verify current trust, it fails closed. Negative tests cover lead/helper/paired-node attempts to bind, replace, approve, answer or change membership; tampered or unproven leader proposals; failover and replay; role changes and revocation; wrong action/target; expired or revoked owner keys; and a model with file/shell tools being unable to read or invoke the authenticator.

### Raft, leases, membership and complete snapshots

Extract the generic Raft core parameterized by state machine and command type. It persists term, vote, log, commit index and snapshot metadata before use and applies only committed deterministic commands. Snapshots contain the **complete opaque reduced state of every participating reducer**, including the full Telegram Hub state (binding, offsets, pending updates and events, topics, interactions, drafts, actions, outbox, attention and journals) and the remote-agents board/binding/membership state. Bounded Telegram Hub routing/outbox payloads are part of that reduced state and are allowed in snapshots. Snapshots must not contain full session or helper transcripts, attachments, private keys or credentials. Session logs remain on their hosts and are not reducers.

Add snapshot installation and log compaction with a versioned state format. Existing Telegram Raft state files are readable by the shared core. Before the first compaction or rewrite, the core writes and verifies a backup of the legacy state, then atomically installs the versioned snapshot/log representation. An older binary that encounters compacted state fails closed without rewriting it. A repository maintenance command (`scripts/restore-mesh-state.ts`) verifies the backup and restores it atomically before an older release runs. Tests cover snapshot-plus-tail restore, Telegram Hub state preservation across compaction (topics, outbox, interactions, drafts, actions, journals), exclusion of full transcripts/keys/credentials while retaining allowed bounded Hub payloads, backup creation, restore/rollback and the older-binary refusal.

The active leader holds a majority-backed monotonic lease with term and epoch. State mutations, task dispatch and remote-session side effects pass a fence before and after external calls. On quorum loss the leader stops new dispatches and rejects late acknowledgements; a new leader uses a new term/epoch and rejects stale attempts. Tests cover single-voter election, odd/even quorum, no-quorum pause, partitions, delayed responses and old-leader fencing.

Membership is replicated with two independent authorities: **voter** (can elect and lead) and **worker** (can receive orchestration tasks). Voter changes use catch-up and safe quorum transitions (joint consensus as in the current Raft code); worker changes do not alter quorum. A node can be both. A removed or revoked node is rejected and receives no new work. Keep the voter set small and lightly loaded so worker saturation does not cause election churn; a saturated worker-only node must not change the voter set or quorum.

### Lead-session binding, human access and the remote lead view

The remote-agents Raft state contains an optional `leadBinding` for the current term/epoch: node id, DSH session id, state and binding time. Leadership does not auto-start a model conversation. An owner uses the local owner UI with an enrolled owner-device authenticator to create/select a session and sign the bind or replace command; replacing an existing binding requires an explicit confirmation naming the current leader and session, and a cancel changes nothing. The signed command and proof are replicated and verified by voters before applying the binding. Only the bound session plus a valid active lease can call orchestration tools; other sessions on the leader PC, helper sessions and sessions elsewhere are refused.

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

The adapter keeps a bounded durable event queue. Events are removed only after acknowledgement by the leader; duplicate delivery is deduplicated by event id. Routine progress events are coalesced; terminal and attention records are retained and never dropped. The configured admission threshold reserves headroom for one terminal/attention record for every in-flight task, so the total queue stays within a hard cap even if all in-flight tasks finish while the leader is offline. At the admission threshold the worker stops admitting new remote task work (existing runs may continue), and resumes admissions after acknowledgements free space. The local human can still read local sessions and answer approvals while the leader is absent.

Question and approval listeners remain on the worker. A local owner-UI decision at the worker needs no remote proof; a remotely relayed decision must carry a valid enrolled owner-device signature verified by the worker. The two race for the first valid decision; local authority is preserved, invalid/unproven relayed decisions are refused, and unanswered approvals expire fail-closed. The relay carries structured requests and decisions, not tool inputs or credentials. The lead model receives status/attention only and cannot approve. The node adapter authorizes every RPC caller and session scope.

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

Node identity, roster and Raft/board state live under `$DSH_HOME/remote-agents/` in owner-protected files, separate from `telegram-mesh/`. Owner-device private keys live only in non-exportable platform/hardware authenticators; only owner public keys enter replicated state. Session logs stay in normal DSH storage on their host. Configuration covers cluster participation, node id/label, explicit peer seeds or trusted certificates, voter/worker role, allowed workspace roots, resource labels, concurrency limits and default task budgets. Machine-local trust material stays in the profile, identity files or authenticator, never in tracked files.

First version binds one cluster per DSH host, works over LAN/VPN and has no NAT traversal. All task limits and workspace allowlists are enforced by the worker even if the lead is gone. Model credentials stay on the worker; no model credential is copied from the lead. A worker's local human can inspect local sessions and answer approvals locally. Summaries and result references cross the mesh; full transcripts cross only an authenticated owner's session-view stream, not Raft.

## Risks / Trade-offs

- **Worker load destabilizes quorum** → separate voter set from worker-only nodes, enforce worker concurrency caps, keep lease heartbeats independent of task execution, and test saturated-worker-only quorum stability.
- **Raft storage/restart growth** → ship versioned snapshots/compaction with the shared core before enabling task history; snapshot complete reducer state including Telegram Hub, exclude transcripts/keys/credentials, and test backup/rollback. Tuning bounds are configurable.
- **Leader failure during dispatch or completion** → idempotent node operations, immutable attempts, term/epoch/attempt fencing, worker budgets and reconciliation; never auto-replay unknown outcomes. Test lost requests, delayed responses and failover.
- **Split brain or stale leader** → majority lease, terms/epochs, fencing before/after calls, worker-side authority and stale-caller rejection; test partitions, queued work on an old leader, and a rejoining former leader.
- **Relay/malicious model forges a human decision** → owner-device private keys stay non-exportable in authenticators requiring user verification, Host never holds a silent signer, replicated commands embed proofs verified by every voter, worker-local decisions need no remote proof, and tests cover model file/shell attempts, unproven leader proposals, failover replay, wrong target, expiry, revocation and model/helper/peer attempts.
- **Remote helper mistaken for a local subagent** → separate session identity, Remote agents section and plugin-owned helper/lead views; no writes to the local session store or Subagents catalog. Back navigation and PC labels keep the remote origin explicit.
- **Wrong workspace or filesystem assumption** → workspaces are node-scoped and worker-local; no implicit sync; return git commits/patches; test same-named workspaces on different PCs and missing roots.
- **Pairing trust mistakes** → independent keys, expiring one-time invitations confirmed on both sides with fingerprint matching, no Telegram-token trust in remote agents, revocation and re-pairing tests; discovery never enrolls.
- **Event queue growth during leader outage** → coalesced progress, reserved headroom for all in-flight terminal/attention records, hard-cap backpressure on new admissions, resume after acknowledgements, and a worst-case test where all in-flight tasks finish offline; local sessions stay inspectable.
- **Upstream DSH seams rejected or delayed** → keep them tracked external prerequisites with upstream PR/release evidence; block only the UI lane; no hacks or fabricated sessions.
- **Telegram regression or state loss during extraction** → keep Hub behavior, adapters and Telegram enrollment policy; legacy state compatibility, full-Hub snapshot restore, verified backup before compaction and rollback test; run existing Telegram suites before switching imports.
- **Shared library packaging breaks setup or standalone installs** → library-only direct imports with no row/service; generator/validator explicitly vendor declared files once, skip runtime hoisting, version-sync and validate setup and standalone install fixtures.
- **Secrets leak through logs or snapshots** → redact credentials, exclude transcripts/keys from snapshots, owner-only identity files, test diagnostics for tokens, owner keys and helper credentials.

## Migration Plan

1. Land the upstream DSH client seams (sidebar section seat, target-aware remote New Session draft, plugin-owned remote-session navigation) or stop before the UI lane; record upstream PRs, merged commits and the first released DSH version.
2. Add the `packages/mesh-core` library and repository workspace/TS wiring, then extend generator/validators/release versioning for the shared library dependency and vendor behavior with tests.
3. Move generic transport/discovery/pairing/Raft/adapter code and pluggable authorization hooks into the shared library with versioned compatibility for legacy Telegram state and full Telegram Hub snapshot/compaction tests; switch `plugin-telegram` over with existing behavior suites green.
4. Build the remote-agents Host on the shared library with a fake-node harness for activation, pairing/admin, owner-device proofs and replicated authorization, dependencies/board, lead binding, task execution, budgets, backpressure and failover fencing.
5. Build and test the client admin page (including owner-device enrollment), three main-shell components and remote lead/helper views against Host streams and upstream seams, including all activation/offline/error states.
6. Add the remote-agents bundle (disabled by default), setup defaults, generated/vendored outputs, backup/restore maintenance command, docs and release notes; pin the DSH floor that contains the seams.

Rollback: disable cluster setup or remove the remote-agents bundle; the shared library and Telegram bridge remain functional. Telegram mesh state keeps its existing location; the shared core reads legacy state, writes a verified backup before its first compaction, older binaries fail closed on versioned compacted state, and `scripts/restore-mesh-state.ts` verifies and restores that backup before running the older release. Remote-agents has no pre-existing user state to migrate.
