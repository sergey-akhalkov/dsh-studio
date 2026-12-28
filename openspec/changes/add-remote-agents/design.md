# Design

## Context

See `proposal.md` for motivation. The current Telegram mesh in `packages/plugin-telegram/src/host/mesh` combines four concerns: authenticated peer transport, Raft and membership, LAN discovery/enrollment, and a DSH `Connector` that creates/prompts/stops local sessions and relays questions and approvals. Telegram-specific Hub state, topics, outbox and routing live beside them. Automatic enrollment trusts a key derived from the Telegram bot token, every voter is also a Hub candidate, membership is add-only, and the Raft log has no snapshot or compaction. The Connector prompt limit is 4096 characters, and connector RPC dispatch does not authorize the caller by its authenticated peer id.

DSH `0.4.0-rc.1` already exposes the local operations the node adapter needs through `sessionController`, `workspaceRegistry`, `workspaceController` and `sessionQuery`. Durable sessions and workspace membership are host-local. The client has `conversation.hero.options` in the New Session row and a Session panel activity API, `sessionPanelActivities`, which renders the shipped `Subagents` section and supports plugin-owned sections, icons, counts, timers and actions. `sidebar.workspaces` is a single shipped region owned by `ui-workspace`; it has row decoration and action seats but no seat for an additional PC/session tree. Programmatic Remote API access through `/connect` uses the process launch token and creates an owner principal; it is useful for people, not as a machine-to-machine control plane.

Subagents are local child sessions in a local subagent catalog. The native external `SubagentProvider` is one-shot and has no follow-up, while the agreed remote helper must remain a durable session that can be revisited. Several client behaviors needed by the agreed UX therefore require small upstream DSH seams before the client plugin can complete them.

## Goals / Non-Goals

**Goals:**

- Reuse one mesh core and one node adapter in Telegram and remote agents; no second transport, Raft implementation or session adapter.
- Keep one active leader and at most one bound lead session, with a human-controlled way to reach and continue them from any paired PC after failover.
- Make remote helpers durable, resumable DSH sessions on workers, and make task placement, capacity and resource ownership explicit.
- Preserve Telegram's current user-visible behavior while moving it onto the shared core.
- Make the agreed three UI components native to DSH in look, behavior, accessibility and recovery.
- Keep the trust root independent of Telegram and keep all secrets and model credentials on their PCs.

**Non-Goals:**

- Internet relay, NAT traversal or a hosted control plane.
- Live migration of a DSH session or the lead conversation between PCs; only the board and remote sessions survive failover.
- A shared filesystem or implicit directory synchronization between PCs.
- Adding remote helpers to the local `Subagents` catalog or making them local child sessions.
- One-shot remote execution as the primary helper model; an optional adapter can come later.
- Automatic load-based placement in the first version, automatic workspace creation, or multi-tenant cluster administration.
- Replacing `sidebar.workspaces`, creating local proxy sessions, or relying on the DSH owner launch token for machine calls.

## Decisions

### Package and ownership boundaries

Add a shared Host bundle package `packages/plugin-mesh-core` (`@dsh-studio/plugin-mesh-core`, row `dsh-studio-mesh-core`) exporting the peer transport, discovery/pairing primitives, Raft core, membership and the DSH node adapter. It is a normal plugin-shaped workspace package with bundle metadata, because every `packages/plugin-*` package is discovered by the repository generator. Both `packages/plugin-telegram` and the new `packages/plugin-remote-agents` depend on it and inject any shared Cordis service it provides.

`plugin-telegram` keeps `Hub`, Telegram routing, Telegram state-machine commands, outbox, topics and Telegram-specific enrollment policy. Its only changes are to use the shared transport/leadership/adapter services and to delete the duplicated underlying mesh implementations. The new `plugin-remote-agents` owns the remote-agents protocol, the Raft task-board reducer, leader-session binding, orchestration tools and both Host and Client UI code. Split wire types so node commands, cluster membership and Telegram Hub state do not share one file or module.

Connector extraction is by responsibility, not by moving the whole directory. The generalized adapter owns idempotent DSH operations, command records, event queues and question/approval authority. Telegram words, 4096-character prompt limits and Hub outbox fields stay in Telegram; the shared adapter validates caller scope and has a configured request-size policy.

### Trust, identity and pairing

Cluster enrollment is independent of Telegram. Each node creates a persistent identity key pair and stores its private material under `$DSH_HOME/remote-agents/identity/` with owner-only permissions. The local UI shows a short fingerprint. Pairing requires human confirmation on the joining PC and on an already-trusted PC, using a one-time invitation or a matching code; discovery packets are hints and never enroll. The trusted side sends a signed/encrypted enrollment bundle to the joining node's state key. The cluster maintains an authenticated node roster; each node receives a peer credential bound to its node id and signs/encrypts mesh RPCs with authenticated transport (mutual TLS with pinned peer IDs, or an equivalent authenticated channel with a unique key per node). A static certificate configuration can bootstrap an offline cluster, but no common Telegram-derived key may be accepted by the remote-agents cluster.

Every RPC binds the authenticated node id to the envelope sender and authorizes the operation after authentication. Revocation is a replicated roster change that rejects further RPCs from that node, removes it from membership and closes its active peer connections. Rotation or re-pairing uses the same owner-confirmed flow. Identity and roster state never enter the profile patch or log output.

Telegram's automatic enrollment stays a Telegram policy: it still derives its enrollment proof from the Telegram token when configured, and static Telegram certificates keep working. The shared core exposes generic discovery, handshake and trusted-roster primitives; it does not require Telegram or a bot token.

### Raft, leases, membership and bounded state

The generic Raft core is extracted from the Telegram implementation but is parameterized by state machine and command type. It persists term, vote, log, commit index and snapshot metadata before use, and applies only committed deterministic commands. Add snapshot installation and log compaction. Snapshot payloads contain orchestration/membership decisions and task metadata, never session transcripts. A restarted or newly caught-up node restores the latest snapshot and reapplies the tail.

The active leader must hold a majority-backed monotonic lease with term and epoch. All state mutations and all remote-session side effects pass through one fence that checks the lease before and after an external call. If quorum is lost, the leader stops new dispatches and rejects late acknowledgements; a new leader uses a new term/epoch, and stale attempts are rejected. Tests cover single-voter, even/odd voter quorum, partition and delayed-response cases.

Membership is replicated and has two independent bits of authority: **voter** (can elect and lead) and **worker** (can receive orchestration tasks). Voter changes use catch-up and safe quorum transitions (joint consensus as in the current Raft code); worker changes do not alter quorum. A node can be both. A removed node is rejected and receives no new work. The default topology recommendation keeps the voter set small and lightly loaded so a saturated worker does not cause election churn; a worker may also be a voter when it has enough headroom.

The existing Telegram mesh state is migrated onto the shared Raft/storage API without losing its committed state. Tests load a Telegram mesh state fixture and verify that the shared persistence layer remains compatible; if a schema change is unavoidable, it gets an explicit compatible reader and migration test. Telegram state-machine serialization stays in `plugin-telegram`.

### Lead-session binding and human access

The remote-agents Raft state contains an optional `leadBinding` for the current term/epoch: node id, DSH session id, state and the time it was bound. Leadership itself does not start a model conversation. An authenticated human owner creates or selects a session on the active leader and binds it, or replaces an existing binding after an explicit confirmation. A binding is valid only while the node holds the active lease and the term/epoch matches. The orchestration tools check both the node lease and the calling session id; a second session on the leader PC, a helper session or a session on another PC is refused.

The human control channel is separate from model-facing orchestration tools. Every paired PC's client can read the replicated cluster status and the current leader's binding state, request the leader node to create a session, subscribe to its events and send an owner-authored prompt. The Host forwards these requests over the authenticated cluster channel to the current leader's node adapter; the human's PC is only a window. The UI exposes a clear "no leader reachable" state when quorum is unavailable and never substitutes a local leader. When a former leader reconnects, the view follows the new leader; the old session stays in history with a non-leading marker.

A new leader continues from the replicated task board, not from the previous lead's transcript. Creating a new lead session gives it the board summary and unresolved attention items as context. Old lead sessions remain ordinary history and lose orchestration authority. The owner can inspect them and can send ordinary session messages only if the session's owning node authorizes them; they cannot mutate the board.

The **Cluster** block is the human entry point. It is not inside a local Workspaces group: local Workspaces list local sessions, while a remote session is a reference. The leader PC has the current lead-session row pinned at the top of its PC group; other PCs list their active and recent sessions. The add-session control on a PC opens the New Session form with that PC selected, and selecting a session opens the same remote-session view used by Remote agents. A plugin-owned navigation entry is not a sufficient substitute for the agreed block, because the block needs to sit beside Workspaces and survive panel collapse; the upstream sidebar seat is therefore required.

### Orchestration state, tasks and scheduling

The remote-agents Host plugin owns a deterministic reducer over replicated commands. State includes the lead binding, task records, dependencies, assignments, attempts, resource reservations, result references, worker capacity snapshots and attention items. Task states are `accepted`, `assigned`, `running`, `waiting-human`, `done`, `stopped` and `unknown`. Every command carries a stable id; worker events are ingested idempotently by event id. Helper transcripts are never replicated; only summaries, status, result references and attention data are.

The lead uses model-facing orchestration tools to create tasks, assign or re-assign them, start work on a worker, send follow-ups, inspect status, wait for events, stop a run and reconcile results. A worker node participates through its shared node adapter plus a supervisor that enforces task identity, local capacity and resource locks. Assignment is explicit: a chosen worker, or constraints over worker capabilities such as OS, workspace, app/device resource labels and free slots. First-version scheduling uses these explicit constraints and a simple free-capacity choice; it does not infer hidden load. A worker must refuse work when saturated, offline, revoked or missing a compatible workspace/resource.

Repository work runs in a separate checkout or worktree for each task, at a pinned commit, inside an allowed workspace on the worker. Worktree creation uses the worker's local git/DSH capabilities; the lead never edits files on the worker. Results are commits, branches, patches or artifact references. Integration is serial on the lead side or by the human; no PC shares a working directory. A worker's task records carry a run-time and cost budget enforced by the worker itself.

Attempts are immutable once started. A worker operation can be cancelled only by stopping the named attempt; a late result carries its task, attempt, term and epoch and is rejected as stale if those do not match. An unknown outcome is not automatically retried on another worker; the next lead queries the worker and reconciles. The worker keeps helper sessions and task/session links durable across leader failover and process restart.

### Node adapter and durable helper sessions

The shared node adapter is the generalized DSH `Connector`. It advertises supported operations, configured workspaces, presets, capacity and resource slots; lists sessions; creates sessions with validated workspace ids/paths and preset ids; starts or queues prompts; reads session events; stops a run; creates or targets a follow-up; and reads a bounded event/transcript view for the authorized owner. Operations accept a request id and persist an `attempted`/`done` record before/after side effects. Create derives or reserves a stable session id for retry safety; prompt uses the DSH request-id deduplication and requires a durable flush; stop pins the open turn it observed so a retry cannot stop a later run.

Question and approval listeners remain on the worker. A local GUI answer and a relayed answer race for the first valid decision; local authority is preserved and unanswered approvals expire fail-closed. The Relay carries structured requests, not tool inputs or secrets. A human opening a helper session sees its history and pending interactions and can answer them; the lead model only receives attention/status and cannot approve. The node adapter exposes only configured capabilities and authorizes every RPC caller and session scope.

### DSH client seams and the three UI components

The three UI components share DSH theme tokens, layout patterns, keyboard behavior and focus restoration; loading, empty, offline and error states name the cause and next action and preserve drafts.

1. **New Session target-PC selector.** The selector is rendered through `conversation.hero.options` immediately after Creator mode. It lists the local PC and paired PCs with online/offline state, leader marker, capacity and unavailable reasons. Choosing a PC updates the workspace, branch and worktree data to that PC's context. The DSH client needs a target-aware New Session route so the hero does not create a local placeholder; the plugin creates the ordinary session and first prompt through the selected node adapter. The option control is plugin-supplied, but the routing seam is an upstream prerequisite. Offline PCs are disabled, a leader PC still creates an ordinary session, and creation failure returns an actionable error without clearing the draft.
2. **Cluster block.** Add a root-scoped sidebar section seat in the DSH client where a plugin can render a sibling section to the workspace browser. The plugin renders the Cluster tree from its Host stream: leader and pinned lead session, PC groups with their sessions, status, disclosure and add-session action. It opens sessions through the new remote-session navigation contract. `ui-workspace` remains in use and no local session is fabricated. Without the seat, the agreed block cannot be delivered; a lone navigation item is not the same UX and is not a fallback in this change.
3. **Remote agents section.** The plugin registers one `sessionPanelActivities` source id `remote-agents`; `Subagents` remains untouched. The source observes and returns items only for the bound lead session. Rows show PC, helper name, task, status and time; a waiting item has the attention state, count and panel-toggle presence. Clicking a row opens a plugin-owned remote-session view keyed by node id and session id, in the main area or a right-sidebar tab, with breadcrumbs back to the lead, event history, composer and inline approval cards. The same view is opened from Cluster. Remote helper sessions are never inserted into the local session store or `Subagents` catalog. A small DSH client navigation seam is required for the plugin to open and return from its own view from the Session panel and sidebar.

If upstream will not provide a seam, the affected UI lane is blocked rather than implemented through a replacement of `sidebar.workspaces`, DOM patching or a fake local session. The Host, mesh-core, orchestration and Telegram migration lanes do not depend on those seams.

### Data, configuration and limits

Cluster identity, roster and Raft/board state live under `$DSH_HOME/remote-agents/` in owner-protected files, separate from `telegram-mesh/`. Session logs stay in DSH's normal session storage on their host. Configuration covers cluster participation, node id/label, explicit peer seeds or trusted certificates, voter/worker role, allowed workspace roots, resource labels, concurrency limits and default task budgets. Machine-local trust material stays in the profile or identity files, never in tracked files.

The first version binds only one cluster per DSH host, supports LAN/VPN reachability and does not traverse NAT. All task limits and workspace allowlists are enforced on the worker even if the lead is gone. A helper session's model and credentials remain on the worker; no model credential is copied from the lead. A worker's local human can always inspect local sessions and answer approvals locally. Text summaries and result references cross the mesh; full transcripts cross only an authenticated owner's session-view stream, not the Raft log.

## Risks / Trade-offs

- **Heavy worker load destabilizes quorum** → separate the voter set from workers, enforce worker concurrency caps and keep lease heartbeats independent of task execution; explicitly test an overloaded worker and a voter under load.
- **Raft storage/restart growth** → ship snapshot/compaction with the shared core before enabling task history; store decisions, not transcripts; test snapshot restore, lagging-node catch-up and compaction. If acceptable bounds need tuning, make them config-driven rather than dropping compaction.
- **Leader failure during dispatch or completion** → idempotent node operations, immutable attempts, term/epoch/attempt fencing, worker budgets, and reconciliation; never auto-replay an unknown outcome. Tests cover lost requests and delayed responses.
- **Split brain or stale leader** → majority lease, terms/epochs, fencing before and after external calls, worker-side authority and rejection of stale callers; test partitions, old leader with queued work and rejoining former leaders.
- **Remote helper mistakenly treated as a local subagent** → keep separate session identity, session-panel section and helper view; no writing to the local session store or Subagents catalog. UI labels and back navigation make the remote PC explicit.
- **Wrong workspace or filesystem assumption** → remote sessions use workspaces on their own PC; workspace ids are node-scoped; artifacts return through git/patches; test same-named workspaces on different PCs and missing roots.
- **Pairing trust and revocation mistakes** → independent keys, human confirmation on both sides, no Telegram-token trust in remote agents, encrypted transport, roster-bound authorization and revocation tests. Automatic LAN enrollment remains opt-in per PC and is not trusted from discovery alone.
- **Upstream DSH seams are not accepted in time** → keep them a tracked prerequisite and block only the UI lanes; do not replace the workspace browser, fabricate local sessions or claim the agreed UI is done.
- **Telegram regression during extraction** → preserve Hub behavior and Telegram enrollment/state through adapter boundaries; run the existing Telegram suites and a state-compatibility fixture before switching the plugin's imports.
- **Secrets leak through logs or snapshots** → redact credentials, exclude transcripts/keys from snapshots, keep private identity files owner-only and test that diagnostics do not contain tokens.

## Migration Plan

1. Land the upstream DSH client seams (sidebar section seat, target-PC New Session routing, remote-session navigation) or stop before the UI lane.
2. Introduce `plugin-mesh-core`, move the generic transport/discovery/Raft/adapter code into it with compatibility fixtures for existing Telegram mesh state, and switch `plugin-telegram` over with its existing behavior tests green.
3. Build the remote-agents Host (`plugin-remote-agents`) on the shared core with a fake-node test harness: cluster pairing/revocation, board reducer, lead binding, node-adapter task lifecycle, worker limits and failover fencing.
4. Build and test the three Client UI components against the Host streams and the upstream seams.
5. Add bundle rows, setup defaults, vendored/generated outputs, docs and release notes. Ship the remote-agents bundle disabled by default and inert until a user explicitly enables cluster setup or pairing; using it must not make Telegram credentials a prerequisite.

Rollback: disable or remove the remote-agents bundle; the shared mesh core and Telegram bridge remain functional. No Telegram mesh state is rewritten in place, and remote-agents has no pre-existing user state to migrate.
