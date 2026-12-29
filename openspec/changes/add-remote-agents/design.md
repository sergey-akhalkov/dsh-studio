# Design

## Context

The change moves the Telegram mesh's transport, pairing, Raft, membership, snapshot and node-adapter primitives into the shared `@dsh-studio/mesh-core` library, preserves Telegram's Hub and enrollment behavior on those primitives, and builds `@dsh-studio/plugin-remote-agents` for ordinary remote DSH sessions, lead orchestration, owner verification and cluster administration. Groups 1-3 (Host read model/verification, mesh library, Host orchestration) are already implemented and reviewed; rc94 contains a first client bridge that opens remote sessions in the stock Conversation, but its event mapping, projections, Workspaces grouping and native action coverage are incomplete.

The pinned target is DSH `0.4.0-rc.1`. Its stock `ui-workspace` browser reads `workspaces.list`/`workspaces.environments`, `sessions.list`, and `remoteAccess` sources; New Session follows `uiWorkspace.startSession` → `connectBlank` → `sessions.create({workspaceId, sessionId?, agentPreset?})` → native Conversation. `WorkspaceView` contains `workspaceId`, `defaultEnvironmentId`, `path`, `title`, `sessionIds` and timestamps, with no public external workspace-provider, PC-group parent or folder-icon seam; nesting is path-derived and folder icons are fixed. Native Conversation and Session panel bind to the session controller (`sessions`, `ISession`, `SessionEventSource`, projections, `uiSession` scopes). Chat event matchers require the complete validated native event envelope, including `surfaceOp` and replacement metadata; remote events that dropped those fields render only turn-tail separators. Native extensions such as Forge and worktree status call the local Host with the session id unless addressed by the bridge.

The owner approved updating `add-remote-agents` in place, a version-pinned plugin-side adapter for the missing native Workspaces grouping/DnD seam (no DSH source change), full native parity for ordinary remote sessions including attachments, fork/archive and cross-PC search, personal per-Desktop PC-group order, and New Session inheriting the active remote workspace when one is active (otherwise local). Manual add/edit/delete of workspaces on remote PCs is excluded; target-side agents may still add their own workspaces outside the bridged UI. Orca is UX inspiration only; all visible controls and tokens are DSH-native.

## Goals / Non-Goals

**Goals:**

- Reuse one mesh core and one node adapter in Telegram, ordinary remote sessions and helper orchestration; no second transport or Raft implementation.
- Let a person at any paired PC open, create and work in ordinary DSH sessions on any other paired PC in its already-registered workspaces, with the stock DSH Workspaces, Conversation, Chat and Session panel experience.
- Preserve the lead/helper orchestration layer on the same mesh for delegating tasks to worker agents; ordinary sessions are real target-Host sessions and do not require a board task or lead lease.
- Keep owner-device verification for human-only actions; local worker owner-UI authority remains.
- Keep secrets, session transcripts, attachments, model credentials and workspace registration on their owning PCs; Raft carries summaries/links only.
- Keep offline behavior honest: cached tree/history read-only, no stale running state, explicit retry, preserved drafts.

**Non-Goals:**

- Internet relay, NAT traversal or a hosted control plane.
- Live migration of a session between PCs; sessions stay on their owning Host.
- A shared filesystem or implicit directory synchronization.
- Manual workspace add/edit/delete on a remote PC through the bridged UI; only workspaces registered on that PC are selectable.
- Turning remote helpers into local DSH subagents or durable local sessions; remote helpers stay real sessions on workers.
- Changing DeepSeek Harness source, shipping a custom DSH build or copying the native Conversation implementation as a second UI.
- Replacing native local Workspaces behavior or moving workspaces between PCs by drag-and-drop.

## Decisions

### Shared library, Host and package boundaries

`@dsh-studio/mesh-core` is a library imported directly by `plugin-telegram` and `plugin-remote-agents`; it is not a mounted row or Cordis service. `plugin-telegram` keeps its Hub/topics/outbox/enrollment policy and uses the shared transport, Raft, membership, snapshot and adapter. `plugin-remote-agents` owns the node protocol, task-board reducer, owner verification, ordinary remote-session service, Host read model and native client bridge.

The existing `NodeAdapter` already exposes idempotent `status`, `list`, `create`, `prompt`, `stop`, `events` and `title` with durable request records and caller authorization. Generalize it (or extract its operation core) into a node session service used both by the human gateway and the worker supervisor with different authorizers. Add candidate `sessionId` support for native blank-session reuse, plus addressed operations required by native session parity. `requestId` records survive retries: the same id and arguments return the recorded result; the same id with different arguments is refused; a timeout after dispatch is `unknown`, never silently treated as not created.

### Trust, owner authority, identity and pairing

Cluster enrollment is independent of Telegram. Each node has an owner-protected persistent identity under `$DSH_HOME/remote-agents/`. Node pairing and node role grant no human authority. Owner authority uses opt-in non-exportable platform/hardware authenticators with human user verification; only owner public keys enter replicated trust and private keys/silent signers never enter the Harness home, Host process or model-accessible files.

Owner verification is plugin-owned: a loopback page at a fixed origin (default `http://localhost:47823`, RP ID `localhost`; configurable only before enrollment) issues challenge-bound requests, verifies WebAuthn registration/assertion itself, and reports busy-port, missing-browser, unsupported, cancelled, timed-out and origin-mismatch states. First owner bootstrap requires explicit local confirmation on an unconfigured PC; later owner additions/removals require proof from an already-trusted owner verified by every voter. Losing all trusted owner devices has no remote recovery; each voter is reset locally and the cluster re-bootstrapped or a verified pre-loss backup restored.

Pairing uses expiring single-use invitations with matching fingerprints shown on both PCs and explicit confirmation; failed, mismatched, expired or reused invitations commit no trust. Revoked nodes receive no further roster updates or work and get terminal rejection on contact. Static certificates may bootstrap an offline cluster; no Telegram credential authenticates a remote-agents node.

### Console-free LAN onboarding

The normal setup path lives in the plugin's `settings.section` and needs no console, pasted JSON, node/invitation id, IP, PSK or config edits. Creating the first cluster uses the local owner-device bootstrap and generates owner-protected network material. The configured trusted PC advertises only public join-target metadata via UDP discovery and serves an authenticated join listener. A fresh PC stays unconfigured until explicit scan-only discovery opt-in; outbound requests use its persistent identity and an ephemeral X25519 key; discovery and join requests create no trust. The trusted owner sees the pending code, the joiner confirms the same code, and approval is a proof-carrying replicated membership command. Approval is journaled before propose with the invitation/node/keys/session key/pairing credential/proof correlation; uncertain outcomes stay unresolved and are reconciled against authoritative membership/log state instead of being treated as non-commit. Only approved provisioning carries the encrypted cluster id, PSK, peer endpoints, roster and node credential; the joiner reports success only after provisioning and observed replicated membership/owner trust. Retries and restarts reuse persisted admission/joint state without duplicate enrollment. Manual invitation JSON remains only a secondary Advanced fallback.

### Raft, leases, membership and snapshots

Raft persists term/vote/log/commit before use and applies only committed deterministic commands. Snapshots contain the complete reduced state of every participating reducer (including full Telegram Hub and remote-agents board/binding/membership/owner-trust state), bounded Hub payloads but never session/helper transcripts, attachments, private keys or credentials. Versioned snapshots/log compaction, legacy compatibility, verified pre-compaction backup, older-binary fail-closed behavior and the installed/restore entry point (`scripts/restore-mesh-state.ts`) remain as previously designed.

The active leader holds a majority-backed monotonic lease with term/epoch; mutations, dispatch and remote-session side effects are fenced before and after external calls. Quorum loss pauses new dispatch and rejects late results. Membership has independent voter and worker authorities with safe catch-up/quorum transitions and joint consensus; worker changes do not alter quorum; revoked/removed nodes are rejected.

### Owner proof and remote decisions

Node transport authenticates nodes, not humans. Pluggable authorization policies select per-plugin rules; remote-agents installs owner-device proof for remote-relayed decisions, lead binding/replacement and membership/role/revocation/owner-trust changes. Proofs bind action, target, request id, task/session/tool ids, leader term/epoch where applicable, nonce, expiry and payload hash; ingress checks freshness and every voter deterministically verifies signature/action/target/trust revision/proof id without wall-clock rejection. Applying consumes the proof id atomically. Workers accept relayed decisions only while owner trust is confirmed current within the staleness bound; local owner-UI decisions keep local OS/user authority. The Host bridges real DSH approval/question lifecycles to pending-interaction state so the original waiting request receives exactly the first valid decision; denial does not stop the helper or ordinary session.

### Ordinary remote session service (general, not only board work)

Ordinary sessions use the same authenticated mesh and node identity but a separate session service from the task board:

- **Catalogs:** each Host exposes registered workspaces with their default environment/resources, safe environment descriptors, agent presets, safe model descriptors (no credentials), and a real session catalog covering ordinary, active, completed and blank sessions, subagent relationships, lead/helper links and capabilities. The catalog is the source for Workspaces and native Conversation; Raft never carries transcripts or attachments.
- **Addressed commands:** create (with candidate session id for blank reuse), open/history paging/stream, prompt, queue/steer, stop, rename, slash command, model/preset selection, attachment/file reference resolution and upload, fork, archive/unarchive, pin/reorder, search, and question/approval decisions. Each is authorized for the caller's paired-node scope and the target session's workspace; creation accepts only a registered workspace id on the target Host (not an arbitrary `cwd`), and manual workspace add/edit/delete is not offered through the bridged UI. Target-side agents may still add workspaces on their own Host by its own rules.
- **Create/blank flow:** native `sessions.create` with a remote workspace id is routed to the owning Host. The target creates or reuses the remote blank session using the native `sessionController.create({workspaceId, sessionId?, agentPreset?})` semantics, returns its composite id, and the client opens it through the stock Conversation. A dropped response is reconciled by request id; retrying the same id never creates a second session. New Session without an explicit folder continues the active remote workspace when there is one, otherwise stays local; explicit remote workspace New Session always targets that workspace.
- **Per-session Host context:** model and preset catalogs/selections are resolved against the session's owning Host through its session scope, never through a global “active PC”. Safe descriptors may cross the mesh; credentials and provider configuration stay on the target Host. Attachments and file references are uploaded/staged and resolved on the owning Host, bounded and authorized; no local surrogate session is created.
- **Independence:** ordinary sessions do not require a lead binding, board task, helper role or task budget. The lead's orchestration tools may still create/reuse durable helper sessions through their existing supervisor path; the two services share identity/transport but keep different authorization and lifecycle records.

### Native Conversation bridge and full parity

Remote sessions appear in stock DSH Conversation/Chat through a version-pinned client adapter:

- **Identity and scope:** composite identity includes cluster/node/DSH profile or instance and session id; the client maps it to an opaque native-compatible session id and creates a native session binding/scope/event source. Remote ids remain client presentation identities only and never become durable local sessions, local subagent entries or persisted local Host records. Route validation rejects stale profile/instance incarnations.
- **Events and projections:** preserve the complete validated native event envelope from the owning Host, including `surfaceOp`, `sourceEventSeqs`, `ignorable` and all replacement/append semantics. Do not synthesize `surfaceOp: 'append'` for every event. Host-computed projections (title, session-list metadata, inbox, subagent catalog, continuation, model/preset/plan/goal/working-directory and registered keys used by native surfaces) come from the target Host. Snapshot/lifecycle fields, `blank`, running, open/history state, submissions, deferred older-history publication and reconnect baselines follow the native session contract. Prompt/queue/steer/stop/rename/fork/archive/search/attachment operations preserve request ids, accepted/refused/unknown outcomes), local submission echo lifetime and unknown-outcome reconciliation; offline input is disabled and drafts preserved for explicit retry.
- **Native surfaces:** stock Chat renders messages, tool blocks, reasoning, approvals/questions and turn separators from the valid events. Native model/preset selectors, attachments, slash commands, queue/steer, rename, fork/archive, Subagents, Environment and Forge/worktree status are routed to the owning Host through address-aware bridges; a section that the target Host cannot support is omitted with an explicit capability reason, never shown as a misleading local error. Local-only Host calls (Forge/worktree following, workspace resource checks, local filesystem access) must not be sent for a remote session id.
- **History and reconnect:** paged history preserves cursors and has-more state; deferred `loadOlder` publication matches the native scroll contract; polling/stream failures surface an explicit offline/error state with last loaded history read-only and an explicit Retry; no auto-resend after reconnect.
- **Owner decisions:** native pending approvals/questions for remote sessions use the existing Host pending-interaction bridge and owner-verification page where proof is required; local worker owner-UI decisions stay local. The bridge displays the original interaction bound to node/session/request id and reports success only after the owning Host confirms it.
- **No second primary UI:** the rc94 plugin-owned `main` session panel is retired as the primary presentation (only a diagnostic compatibility state may remain). All normal remote session work uses stock Conversation and Session panel controls.

### Native Workspaces integration, PC groups and DnD

There is no public DSH `0.4.0-rc.1` seam for host-group parents, external workspace providers, folder icons or cross-provider DnD. The approved approach is a version-pinned plugin-side adapter over the installed client contracts, with contract/version guards:

- **Native data bridge:** remote workspaces, environments, sessions (including blank candidates) and access answers are supplied to the stock `workspaces`/`sessions` services for native Conversation, workspace picker, Environment and New Session. The native local Workspaces tree remains mounted and retains all local actions. Remote workspace rows carry real environment/default-folder identity so blank sessions start in the registered main folder and Environment checks are answered for the owning Host, not the local filesystem.
- **Remote PC groups:** each paired PC is a top-level presentation group in Workspaces with online/offline reachability and last contact, its real workspaces as folder rows and active/completed real sessions. A remote cue (cloud icon in the native icon slot, with tooltip naming the PC/workspace) distinguishes remote folders from local ones; native row height, icon slots, tokens and the indent formula `row-padding − paint-inset + workspace-depth * 12px` match local rows. The PC root exposes no manual workspace add; each remote workspace exposes the stock New Session action.
- **Order and DnD:** dragging a PC group reorders it among other PC groups and relative to the local tree (above, between or below local workspaces), with a pure presentation order persisted per Desktop profile; dragging never moves or renames a workspace on any Host. Native local workspace/session DnD stays native. Remote session order within a workspace uses the owning Host's ordering or a Desktop presentation order with explicit behavior; native group expansion, hover, focus and keyboard behavior are preserved. A pointer/keyboard reorder path is provided for accessibility.
- **Stability and fallback:** the adapter is pinned to DSH `0.4.0-rc.1` and guarded by contract tests and a runtime compatibility check. If the client contract does not match, remote native integration is disabled with an explicit admin/settings state; local Workspaces and Conversation stay functional. No DSH source change is required. The existing portal/groups code must align with native metrics instead of forcing an unaligned first-child insertion that cannot participate in DnD.

### Lead/helper orchestration and relation sections

The replicated board, dependencies, placement, budgets, worktrees, fencing, attention headroom and durable helper sessions remain as previously specified. Ordinary remote sessions are not board tasks; helper sessions are still real DSH sessions on workers and survive leader loss. The lead binding remains owner-verified per term/epoch and is independent of node role.

Native `sessionPanelActivities` contribute `Remote subordinary agents` (default order 210) for a lead and `Lead agent` (default order 211) for a helper on local sessions. The same relation sections appear in the native Session panel for bridged remote sessions, using decoded composite identity and Host data; sections hide when empty/unconfigured, remain user-reorderable, show PC/task/status/time/attention and open the related session. Remote helpers never become native local subagents. Row navigation resolves stored historical relation ids and never silently redirects an open session when relations change.

### Activation, administration and compatibility

Activation states remain disabled / enabled-unconfigured / configured. Disabled: no listener, discovery, pairing, remote groups or relation sources. Enabled-unconfigured: only the settings admin page; explicit LAN discovery opt-in opens only the scan-only socket. Configured: cluster service starts, publishes join target, installs the native Workspaces/Conversation adapter, remote PC groups and relation sources. Disabling stops the service and releases all registrations; native local UI stays intact. On a DSH client version incompatible with the pinned adapter contract, configured mode shows an explicit integration-unavailable state and leaves local UI untouched. A broken/unreachable remote PC never disables local UI.

### Data, configuration, limits and security

Node identity, roster and Raft/board state stay under `$DSH_HOME/remote-agents/` owner-protected, separate from Telegram. Owner public keys only enter replicated state; no private keys or owner secrets in files/logs. Session logs, attachments, model credentials and workspace registration stay on the owning Host; transcripts/attachments never enter Raft. PC-group order is per-Desktop profile presentation state. The bridge validates composite addresses and target capabilities; remote create/upload/attachment sizes are bounded; authorization is checked on every addressed call; no arbitrary remote `cwd` or workspace mutation is allowed from the bridged UI. Configuration retains cluster participation, identity/label, peer material, roles, allowed roots, resources, concurrency/budget limits and owner origin. If all trusted owner devices are lost, local voter reset/re-bootstrap or verified backup restore is required.

## Risks / Trade-offs

- **Native client contracts are private and version-sensitive** → pin to DSH `0.4.0-rc.1`, add contract fixture tests covering native event envelope, session list/binding, workspace snapshots, DnD/access and slot contracts, and fail closed with an explicit state on mismatch; keep the adapter narrow and document upgrade work.
- **Remote chat renders without messages or with local errors** → preserve full event envelopes/projections/snapshot lifecycle and route Forge/worktree/Environment/Subagents through owning-Host adapters; add valid-rc.1 transcript fixtures and real Desktop checks, not just `data:{}` unit stubs.
- **Native Workspaces has no host-group seam** → the approved pinned plugin-side adapter supplies PC grouping, cloud cue, indent and DnD; test local Workspaces parity, contract drift and graceful incompatibility; never silently copy a broken custom tree.
- **Codex/owner scope requires full parity** → model/preset catalogs, attachments, queue/steer, approvals/questions, fork/archive, search and subagent/environment status must be routed by owning Host; any deferred capability must be explicit and owner-approved rather than silently returning `not-supported`.
- **Remote create/duplicate side effects** → stable request ids, blank reuse, unknown-outcome reconciliation, target-side validation and workspace allowlists; tests for lost responses, retries and concurrent creation.
- **Owner proof, revocation and stale trust** → keep ingress/apply verification, deterministic trust revisions, local worker authority and fail-closed states; tests for tampering, replay, clock skew, revoked keys and stale workers.
- **Wrong isolation or secret leakage** → transcripts/attachments/credentials stay on owning Host, Raft carries summaries only, logs/status redact secrets, workspace mutation from bridged UI is forbidden, no local surrogate sessions.
- **UI regression** → stock local Workspaces/Conversation regression tests, offline/read-only/draft retry tests, accessible keyboard DnD and real Desktop evidence; the old plugin panel is not kept as a second visual system.
- **Mesh/orchestration regression** → keep existing shared-library, Telegram, owner-verification, board, worker, recovery and onboarding gates; ordinary remote sessions must not alter task/lead semantics.
- **Raft/mesh state compatibility** → retain versioned snapshots/compaction, legacy backup/restore, older-binary refusal and state-compatibility tests.

## Migration Plan

1. Approve this revised plan and refresh OpenSpec artifacts; run a fresh independent spec review before applying code.
2. Keep completed mesh/Telegram/owner-verification/onboarding layers intact; revise the client/Host surfaces without breaking existing orchestration tests.
3. Implement the general Host session service and request-id/idempotence contracts, then the native Conversation event/projection/lifecycle bridge and routing for Environment/Forge/worktree/Subagents/approvals/models/presets/attachments/actions.
4. Implement remote workspace/environment/session supply and native New Session/blank-reuse, then the pinned Workspaces PC-group/DnD/cloud adapter and Desktop-profile order persistence.
5. Complete parity for fork/archive/unarchive/pin/reorder/search, tests for valid rc.1 transcripts and multi-PC concurrency, retain offline/reconnect/draft behavior, and add the runtime version guard.
6. Update docs/generated setup and locale; run the full gate, fresh lane/integration reviews and real Desktop two-PC evidence; retire obsolete custom panel/override code and keep old screenshots as history.

Rollback: disable cluster setup or remove the remote-agents bundle; the native Workspaces/Conversation UI stays functional and all registrations/adapters release. Keep native local state; no session data migration. An incompatible DSH client disables remote integration with an explicit state rather than breaking local UI. Telegram and mesh state keep existing backup/restore and downgrade safeguards.
