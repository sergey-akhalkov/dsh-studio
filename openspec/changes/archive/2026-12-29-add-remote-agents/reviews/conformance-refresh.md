# Conformance refresh — rc106 current tree

- Change: `add-remote-agents`
- Baseline reviewed commit: `7f9e5fbb5` (`release: v11.0.0-rc106`).
- This file refreshes the older `reviews/conformance.md` map (baseline `7e2909d3d`) for the current delta specs. It keeps the old file as historical evidence and maps every current requirement and scenario below; status is the weakest scenario status.
- **A**: automated implementation/test evidence at the cited boundary; **P**: implemented with partial evidence and a remaining owner/Desktop/physical acceptance obligation; **G**: no sufficient evidence (none below after the rc106 repairs; owner-only acceptance is recorded as P under task 4.8).
- Owner-only acceptance (real Windows Hello/hardware key, real DSH Desktop and installed Web, physical second PC) remains open as task 4.8/4.10; automated loopback and virtual-authenticator checks are not physical acceptance.

## Coverage counts

| Delta | Requirements | Scenarios | A requirements | P requirements |
| --- | --- | --- | --- | --- |
| cluster-mesh requirements | 13 | 52 | 13 | 0 |
| remote-agents requirements | 40 | 154 | 27 | 13 |
| **Total** | **53** | **206** | **40** | **13** |

## Requirement and scenario matrix

### cluster-mesh

| Requirement | Status | Implementation/test evidence |
| --- | --- | --- |
| Authenticated peer transport | A | `packages/mesh-core/test/transport.test.ts`; authenticated encrypted peer transport. |
| Independent per-PC pairing and revocation | A | `packages/mesh-core/test/pairing.test.ts`, `transport.test.ts`, `packages/plugin-remote-agents/test/host/host-network.test.ts`; admission reconciliation and revocation covered. |
| Discovery is only a hint | A | `packages/mesh-core/test/discovery.test.ts`, `host-network.test.ts`; discovery never enrolls or grants trust. |
| Console-free LAN join channel | A | `host-network.test.ts`, `lan-onboarding.test.ts`, `test/client/onboarding.test.ts`, `reviews/lan-onboarding-review.md`; encrypted provisioning, admission, expiry, retry and revocation covered on real loopback. |
| Pluggable authorization policy | A | `packages/mesh-core/test/policy.test.ts`, `owner.test.ts`, `packages/plugin-remote-agents/test/host/remote-decision.test.ts`; Telegram and remote-agents policies preserved. |
| Quorum leader election and lease fencing | A | `packages/mesh-core/test/raft.test.ts`, `packages/plugin-remote-agents/test/host/host-runtime.test.ts`, `host-network.test.ts`. |
| Membership roles and removal | A | `packages/mesh-core/test/membership.test.ts`, `packages/plugin-remote-agents/test/host/cluster.test.ts`. |
| Durable replicated state with snapshot compaction | A | `packages/mesh-core/test/raft-snapshot.test.ts`, `packages/plugin-remote-agents/test/host/cluster.test.ts`; no transcripts/attachments/credentials in snapshots. |
| Idempotent node session operations | A | `packages/mesh-core/test/adapter.test.ts`; request ids, dedup, conflict and crash recovery. |
| Durable node event queue and backpressure | A | `packages/mesh-core/test/adapter.test.ts`, `packages/plugin-remote-agents/test/host/worker.test.ts`; bounded queue and backpressure. |
| Node question and approval authority | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `interaction-bridge.test.ts`, `remote-decision.test.ts`; decisions are owner-authorized and replicated state excludes transcripts. |
| Node RPC authorization and capability advertisement | A | `packages/plugin-remote-agents/test/host/host-network.test.ts`, `session-actions.test.ts`; peer authorization, allowlists and capabilities. |
| Telegram bridge compatibility through shared core | A | `packages/plugin-telegram/test/mesh-*.test.ts`, `packages/mesh-core/test/*`; shared mesh and replicated state suites green. |

#### Scenarios

| Requirement | Scenario | Status | Evidence / note |
| --- | --- | --- | --- |
| Authenticated peer transport | Unknown peer calls a method | A | Covered by requirement evidence and cited automated tests. |
| Authenticated peer transport | Sender identity does not match transport identity | A | Covered by requirement evidence and cited automated tests. |
| Authenticated peer transport | Paired peer calls an allowed method | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Discovery does not enroll a PC | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Human confirms both sides | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Invitation is expired, reused or mismatched | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Join fails after partial exchange | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Uncertain admission outcome is reconciled | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | A node is revoked and tries to rejoin | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Telegram credential is presented | A | Covered by requirement evidence and cited automated tests. |
| Independent per-PC pairing and revocation | Pairing needs no Telegram token | A | Covered by requirement evidence and cited automated tests. |
| Discovery is only a hint | Forged or stale announcement | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Trusted PC publishes a join target | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Fresh PC discovers without trust | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Request creates no trust | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Code-confirmed approval provisions the joiner | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Deny, expiry or mismatch commits nothing | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Retry after a lost response is idempotent | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | Approved admission survives expiry and restart | A | Covered by requirement evidence and cited automated tests. |
| Console-free LAN join channel | No secrets in discovery, status or logs | A | Covered by requirement evidence and cited automated tests. |
| Pluggable authorization policy | Telegram enrollment policy is preserved | A | Covered by requirement evidence and cited automated tests. |
| Pluggable authorization policy | Remote-agents policy rejects an unproven command | A | Covered by requirement evidence and cited automated tests. |
| Pluggable authorization policy | Replicated proof cannot be replayed | A | Covered by requirement evidence and cited automated tests. |
| Quorum leader election and lease fencing | Leader loses quorum | A | Covered by requirement evidence and cited automated tests. |
| Quorum leader election and lease fencing | No quorum | A | Covered by requirement evidence and cited automated tests. |
| Quorum leader election and lease fencing | Ordinary remote session without quorum | A | Covered by requirement evidence and cited automated tests. |
| Quorum leader election and lease fencing | Stale result returns after failover | A | Covered by requirement evidence and cited automated tests. |
| Quorum leader election and lease fencing | Single voter | A | Covered by requirement evidence and cited automated tests. |
| Membership roles and removal | Add a worker | A | Covered by requirement evidence and cited automated tests. |
| Membership roles and removal | Remove a voter | A | Covered by requirement evidence and cited automated tests. |
| Membership roles and removal | Worker-only node attempts leadership | A | Covered by requirement evidence and cited automated tests. |
| Membership roles and removal | Worker reaches its task capacity | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Restart from snapshot and tail | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Compaction preserves Telegram Hub state | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Snapshot excludes full transcripts and secrets | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Legacy Telegram state is upgraded with backup | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Older binary refuses compacted state | A | Covered by requirement evidence and cited automated tests. |
| Durable replicated state with snapshot compaction | Installed restore entry point | A | Covered by requirement evidence and cited automated tests. |
| Idempotent node session operations | Retried create | A | Covered by requirement evidence and cited automated tests. |
| Idempotent node session operations | Retried prompt | A | Covered by requirement evidence and cited automated tests. |
| Idempotent node session operations | Late stop retry | A | Covered by requirement evidence and cited automated tests. |
| Durable node event queue and backpressure | Event acknowledgement is lost | A | Covered by requirement evidence and cited automated tests. |
| Durable node event queue and backpressure | Backlog reaches its bound | A | Covered by requirement evidence and cited automated tests. |
| Durable node event queue and backpressure | All in-flight tasks finish while the leader is offline | A | Covered by requirement evidence and cited automated tests. |
| Durable node event queue and backpressure | Multiple sequential attention requests while the leader is offline | A | Covered by requirement evidence and cited automated tests. |
| Node question and approval authority | Two answers arrive | A | Covered by requirement evidence and cited automated tests. |
| Node question and approval authority | Approval expires | A | Covered by requirement evidence and cited automated tests. |
| Node RPC authorization and capability advertisement | Unauthorized workspace request | A | Covered by requirement evidence and cited automated tests. |
| Node RPC authorization and capability advertisement | Capabilities reflect configuration | A | Covered by requirement evidence and cited automated tests. |
| Node RPC authorization and capability advertisement | Non-leader orchestration RPC | A | Covered by requirement evidence and cited automated tests. |
| Telegram bridge compatibility through shared core | Existing Telegram mesh behavior | A | Covered by requirement evidence and cited automated tests. |
| Telegram bridge compatibility through shared core | Shared core without Telegram | A | Covered by requirement evidence and cited automated tests. |

### remote-agents

| Requirement | Status | Implementation/test evidence |
| --- | --- | --- |
| One bound lead session per term | A | `packages/plugin-remote-agents/test/host/lead.test.ts`, `host-runtime.test.ts`; single lead binding with term/epoch fencing. |
| Remote-agents owner-device authority | A | `owner-verification.test.ts`, `host-runtime.test.ts`, `tools.test.ts`; owner device proofs are required for administrative and remote decisions. |
| Plugin-owned loopback owner verification | P | `owner-verification.test.ts` and `reviews/owner-acceptance.md` cover loopback page, virtual authenticator and two local hosts; real Windows Hello/hardware-key Desktop/Web acceptance remains task 4.8. |
| Owner-device enrollment and trust updates | P | `owner-verification.test.ts`, `host-runtime.test.ts`, `reviews/owner-acceptance.md`; virtual authenticator proven; real hardware owner enrollment remains 4.8. |
| Owner-device loss recovery limit | A | `packages/plugin-remote-agents/test/host/owner-verification.test.ts`, `host-runtime.test.ts`; local first-owner reset limit enforced. |
| Replicated owner decisions | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `remote-decision.test.ts`, `host-network.test.ts`. |
| Proof freshness and deterministic verification | A | `owner-verification.test.ts`, `remote-decision.test.ts`, `packages/mesh-core/test/owner.test.ts`. |
| Local worker approval authority | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `interaction-bridge.test.ts`; local owner UI decisions on trusted Host. |
| Worker owner-trust freshness | A | `worker.test.ts`, `remote-decision.test.ts`; stale/revoked owner trust refused against quorum-confirmed trust. |
| Human access to the current leader | P | `packages/plugin-remote-agents/test/client/activities.test.ts`, `native-conversation-bridge.test.ts`, `host-network.test.ts`; automated leader open/stream; physical two-PC UI acceptance remains 4.8. |
| Remote lead-session view | P | `host-network.test.ts`, `native-conversation-bridge.test.ts`, `reviews/client-interaction-smoke.md`; automated loopback/UI helpers; final Desktop/installed-Web acceptance remains 4.8. |
| Replicated orchestration board and task lifecycle | A | `packages/plugin-remote-agents/test/host/board.test.ts`, `lead.test.ts`. |
| Task dependency graphs | A | `packages/plugin-remote-agents/test/host/board.test.ts`, `tools.test.ts`. |
| Durable helper sessions with follow-up | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `host-runtime.test.ts`. |
| Explicit parallel placement and worker capacity | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `host-network.test.ts`; admission limits and worker capacity. |
| Workspace and repository isolation | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `git-workspace.test.ts`; workspace roots and worktree isolation. |
| Human approval and worker authority | P | `worker.test.ts`, `interaction-bridge.test.ts`, `remote-decision.test.ts`; automated approval paths; real hardware/owner-device acceptance remains 4.8. |
| Leader failure and task reconciliation | A | `packages/plugin-remote-agents/test/host/worker.test.ts`, `lead.test.ts`, `host-runtime.test.ts`. |
| Worker-side run limits | A | `packages/plugin-remote-agents/test/host/worker.test.ts`; turn, time and cost budgets. |
| Remote lead and helper relation sections | P | `packages/plugin-remote-agents/test/client/activities.test.ts`, `sections.test.ts`, `selection.test.ts`; automated section/navigation tests; mounted Desktop/Web acceptance remains 4.8. |
| Ordinary remote sessions from any paired PC | A | Host/client/gateway tests: `session-actions.test.ts`, `host-network-actions.test.ts`, `native-actions-bridge.test.ts`, `native-conversation-bridge.test.ts`; physical two-PC acceptance remains 4.8. |
| Remote session request idempotence and unknown outcomes | A | `session-actions.test.ts` (persisted attempted/unknown/stop turn/result validation), `native-actions-bridge.test.ts` (retry id reuse), `host-network-actions.test.ts` (real loopback concurrent local + two remote targets). |
| Native remote session action parity | P | `native-actions-bridge.test.ts`, `native-conversation-bridge.test.ts`, `session-actions.test.ts`, `host/session-ui.test.ts`; automated actions, capability gating, uploads, offline block, native approval/question bridge; live installed-client action checklist remains owner acceptance 4.8. |
| Mesh orchestration independence | A | `host-runtime.test.ts`, `session-actions.test.ts`, `native-actions-bridge.test.ts`; ordinary sessions carry no lead binding, board task or helper budget. |
| Version-pinned native integration guard | A | `test/client/native-workspaces-guard.test.ts` (source SHA-256 pin, contract fingerprint, exact DSH version including unknown rejection), `native-workspaces-controller.test.ts`; live dev host mounted adapter with zero console errors. |
| Remote session identity and selection | A | `test/client/selection.test.ts`, `tree.test.ts`, `state.test.ts`, `interaction.test.ts`; composite address identity and main-view selection. |
| Stale selection and relation changes | A | `selection.test.ts`, `tree.test.ts`, `native-conversation-bridge.test.ts`; stale instance/profile targets refused. |
| Remote PC workspace tree in Workspaces | P | `native-workspaces-order.test.ts`, `native-workspaces-controller.test.ts`, `native-workspaces-guard.test.ts`, `native-actions-bridge.test.ts`; live dev host mounted adapted browser with local tree; paired-PC tree/DnD acceptance remains 4.8. |
| Remote PC groups and native Workspaces layout | P | `native-workspaces-order.test.ts`, `native-workspaces-controller.test.ts`, `reviews/lane-4.md`, `reviews/lane-6.md`; vendored stock adapter, PC groups, cloud cue, anchor model and presentation-only boundary DnD implemented; live paired-PC visual/DnD acceptance remains 4.8. |
| Native Conversation parity for remote sessions | A | `native-conversation-bridge.test.ts` with rc.1 fixtures; stock native Chat rendering verified in prior live smoke; full envelope validated. |
| Remote bridge state and offline behavior | A | `native-actions-bridge.test.ts` offline composer block and reconnect clear, `interaction.test.ts` per-address drafts, `remote-session-bridge.test.ts` state and unknown outcomes. |
| Owner verification for remote actions | P | `remote-decision.test.ts`, `host/owner-verification.test.ts`, `test/client/api.test.ts`; automated decision proof rules; real Windows Hello/hardware-key acceptance remains 4.8. |
| Remote decision delivery | A | `remote-decision.test.ts`, `api.test.ts`, `native-actions-bridge.test.ts`; accepted/refused/unknown delivery and deterministic retry ids. |
| Remote workspace and session catalog | A | `host/session-actions.test.ts` catalog/allowlist/environments/presets/models; `native-actions-bridge.test.ts` target scope. |
| Remote session history and commands | A | `host/session-actions.test.ts`, `host/native-read-model.test.ts`, `native-conversation-bridge.test.ts`; paged history, stream and commands. |
| Pending interaction bridge | A | `host/interaction-bridge.test.ts`, `native-actions-bridge.test.ts` native approval/question waterfall bridge; `session-actions.test.ts` decision outcome and stop reconciliation. |
| Cluster administration and pairing surface | P | `test/client/onboarding.test.ts`, `test/client/settings` coverage via `packages/plugin-remote-agents/test`, `reviews/owner-acceptance.md` two-local-host virtual authenticator flow; physical second-PC Desktop/Web acceptance remains 4.8. |
| Cluster activation states | A | `test/client/state.test.ts`, `native-workspaces-controller.test.ts`, `test/client/index.test.ts`; configured/unconfigured/disabled/incompatible/error states. |
| Settings-only LAN cluster onboarding | P | `reviews/lan-onboarding-review.md`, `owner-acceptance.md`, `host-network.test.ts`, `test/client/onboarding.test.ts`; automated real-loopback/virtual-authenticator flow; real two-PC/hardware-key acceptance remains 4.8. |
| Offline and no-quorum human states | P | `native-actions-bridge.test.ts` offline composer block/return, `interaction.test.ts` draft preservation, `state.test.ts`; mounted real offline/no-quorum browser acceptance remains 4.8. |

#### Scenarios

| Requirement | Scenario | Status | Evidence / note |
| --- | --- | --- | --- |
| One bound lead session per term | Two sessions on the leader PC | A | Covered by requirement evidence and cited automated tests. |
| One bound lead session per term | Leadership changes | A | Covered by requirement evidence and cited automated tests. |
| One bound lead session per term | Human binds a lead session from another PC | A | Covered by requirement evidence and cited automated tests. |
| One bound lead session per term | Model, helper or relay node tries to bind | A | Covered by requirement evidence and cited automated tests. |
| Remote-agents owner-device authority | Owner device is enrolled separately | A | Covered by requirement evidence and cited automated tests. |
| Remote-agents owner-device authority | Worker PC with owner UI enrolls | A | Covered by requirement evidence and cited automated tests. |
| Remote-agents owner-device authority | Model or helper tries to sign | A | Covered by requirement evidence and cited automated tests. |
| Remote-agents owner-device authority | Relay or replay cannot alter authority | A | Covered by requirement evidence and cited automated tests. |
| Plugin-owned loopback owner verification | Fixed loopback origin | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Plugin-owned loopback owner verification | Origin changes after enrollment | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Plugin-owned loopback owner verification | Owner page is unavailable | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Plugin-owned loopback owner verification | Verification data does not match | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device enrollment and trust updates | First owner device bootstrap | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device enrollment and trust updates | Add a second owner device | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device enrollment and trust updates | Self-enrollment without an existing owner | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device enrollment and trust updates | Revoke an owner device | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device enrollment and trust updates | Stable authenticator origin | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner-device loss recovery limit | All owner devices are lost | A | Covered by requirement evidence and cited automated tests. |
| Replicated owner decisions | Replicated role or membership change | A | Covered by requirement evidence and cited automated tests. |
| Replicated owner decisions | Revoked node does not receive updates | A | Covered by requirement evidence and cited automated tests. |
| Replicated owner decisions | Leader or follower tampers with a command | A | Covered by requirement evidence and cited automated tests. |
| Replicated owner decisions | Failover and replay | A | Covered by requirement evidence and cited automated tests. |
| Proof freshness and deterministic verification | Proof expires after admission | A | Covered by requirement evidence and cited automated tests. |
| Proof freshness and deterministic verification | Clock skew across voters | A | Covered by requirement evidence and cited automated tests. |
| Proof freshness and deterministic verification | Expired proof at ingress | A | Covered by requirement evidence and cited automated tests. |
| Proof freshness and deterministic verification | Replay after restart | A | Covered by requirement evidence and cited automated tests. |
| Local worker approval authority | Local worker decision | A | Covered by requirement evidence and cited automated tests. |
| Worker owner-trust freshness | Revoked owner key before worker sync | A | Covered by requirement evidence and cited automated tests. |
| Worker owner-trust freshness | Partitioned worker has stale trust | A | Covered by requirement evidence and cited automated tests. |
| Human access to the current leader | Failover while the owner is on the former leader | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human access to the current leader | Replacing an existing lead session | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human access to the current leader | New leader continues from the board | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead-session view | Owner opens the leader from another PC | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead-session view | Bridged Conversation shows the lead relation section | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead-session view | Reconnect preserves the view | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Replicated orchestration board and task lifecycle | Leader fails after assigning work | A | Covered by requirement evidence and cited automated tests. |
| Replicated orchestration board and task lifecycle | Duplicate command arrives | A | Covered by requirement evidence and cited automated tests. |
| Replicated orchestration board and task lifecycle | Outcome is unknown | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Cycle is rejected | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Dependent task waits for prerequisites | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Prerequisite finishes | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Prerequisite stops or is unknown | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Dependency added to a running or done task | A | Covered by requirement evidence and cited automated tests. |
| Task dependency graphs | Lead inspects graph state | A | Covered by requirement evidence and cited automated tests. |
| Durable helper sessions with follow-up | Lead sends a follow-up | A | Covered by requirement evidence and cited automated tests. |
| Durable helper sessions with follow-up | Leader fails while a helper works | A | Covered by requirement evidence and cited automated tests. |
| Durable helper sessions with follow-up | Owner continues a helper | A | Covered by requirement evidence and cited automated tests. |
| Durable helper sessions with follow-up | Stop request | A | Covered by requirement evidence and cited automated tests. |
| Explicit parallel placement and worker capacity | Parallel tasks on two workers | A | Covered by requirement evidence and cited automated tests. |
| Explicit parallel placement and worker capacity | Exclusive resource is already held | A | Covered by requirement evidence and cited automated tests. |
| Explicit parallel placement and worker capacity | Worker is saturated or offline | A | Covered by requirement evidence and cited automated tests. |
| Workspace and repository isolation | Two tasks on one repository | A | Covered by requirement evidence and cited automated tests. |
| Workspace and repository isolation | Requested workspace is unavailable | A | Covered by requirement evidence and cited automated tests. |
| Workspace and repository isolation | Results return to the lead | A | Covered by requirement evidence and cited automated tests. |
| Human approval and worker authority | Lead model attempts approval | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human approval and worker authority | Relay node forwards an unproven decision | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human approval and worker authority | Local worker owner decides | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human approval and worker authority | Human approves inside the helper session | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Human approval and worker authority | Request is denied or expires | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Leader failure and task reconciliation | Old leader is partitioned | A | Covered by requirement evidence and cited automated tests. |
| Leader failure and task reconciliation | New leader reconciles in-flight work | A | Covered by requirement evidence and cited automated tests. |
| Leader failure and task reconciliation | Stale attempt result arrives | A | Covered by requirement evidence and cited automated tests. |
| Leader failure and task reconciliation | Cancellation is acknowledged | A | Covered by requirement evidence and cited automated tests. |
| Worker-side run limits | Budget expires while the lead is offline | A | Covered by requirement evidence and cited automated tests. |
| Worker-side run limits | Next leader reads the terminal outcome | A | Covered by requirement evidence and cited automated tests. |
| Remote lead and helper relation sections | Local lead session has remote helpers | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead and helper relation sections | Helper session shows its lead | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead and helper relation sections | Ordinary session | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead and helper relation sections | Helpers are empty or cluster unconfigured | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead and helper relation sections | User reorders sections | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote lead and helper relation sections | A helper awaits the human | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Ordinary remote sessions from any paired PC | Create a session in a remote workspace | A | Covered by requirement evidence and cited automated tests. |
| Ordinary remote sessions from any paired PC | Reuse a remote blank session | A | Covered by requirement evidence and cited automated tests. |
| Ordinary remote sessions from any paired PC | No folder chosen | A | Covered by requirement evidence and cited automated tests. |
| Ordinary remote sessions from any paired PC | Manual remote workspace mutation is unavailable | A | Covered by requirement evidence and cited automated tests. |
| Ordinary remote sessions from any paired PC | Work on several PCs at once | A | Covered by requirement evidence and cited automated tests. |
| Remote session request idempotence and unknown outcomes | Lost create response | A | Covered by requirement evidence and cited automated tests. |
| Remote session request idempotence and unknown outcomes | Conflicting retry | A | Covered by requirement evidence and cited automated tests. |
| Remote session request idempotence and unknown outcomes | Uncertain prompt or stop | A | Covered by requirement evidence and cited automated tests. |
| Native remote session action parity | Model and preset are scoped to the owning PC | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Attachments and slash commands | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Fork, archive and search | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Cross-PC search with a partially available cluster | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Environment and Subagents | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Pending interaction in native Conversation | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native remote session action parity | Unsupported target capability | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Mesh orchestration independence | Ordinary session without a leader | A | Covered by requirement evidence and cited automated tests. |
| Mesh orchestration independence | Lead delegates to helpers | A | Covered by requirement evidence and cited automated tests. |
| Mesh orchestration independence | Ordinary session is not a task | A | Covered by requirement evidence and cited automated tests. |
| Version-pinned native integration guard | Incompatible DSH client | A | Covered by requirement evidence and cited automated tests. |
| Remote session identity and selection | Open a helper from the relation section | A | Covered by requirement evidence and cited automated tests. |
| Remote session identity and selection | Return to the lead | A | Covered by requirement evidence and cited automated tests. |
| Remote session identity and selection | Same remote session from Workspaces and relation row | A | Covered by requirement evidence and cited automated tests. |
| Remote session identity and selection | Remote helper is not a local subagent | A | Covered by requirement evidence and cited automated tests. |
| Stale selection and relation changes | Rapid selection | A | Covered by requirement evidence and cited automated tests. |
| Stale selection and relation changes | Relation changes while a session is open | A | Covered by requirement evidence and cited automated tests. |
| Remote PC workspace tree in Workspaces | Remote PC shows real contents | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC workspace tree in Workspaces | Offline PC stays visible | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC workspace tree in Workspaces | Local workspaces remain | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC workspace tree in Workspaces | Same workspace name on two PCs | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC workspace tree in Workspaces | Empty PC or workspace | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC workspace tree in Workspaces | Initial and persisted layout order | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Disabled or unconfigured plugin | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Native local actions remain untouched | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Remote rows match native metrics and cue | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Remote PC group opens remote sessions | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Drag a PC group below local workspaces | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | PC group between two local workspaces survives reopen | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Keyboard reorder | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote PC groups and native Workspaces layout | Offline PC keeps the native tree usable | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Native Conversation parity for remote sessions | Messages and tools render | A | Covered by requirement evidence and cited automated tests. |
| Native Conversation parity for remote sessions | Replacement and compaction events | A | Covered by requirement evidence and cited automated tests. |
| Native Conversation parity for remote sessions | Paged history and reconnect | A | Covered by requirement evidence and cited automated tests. |
| Remote bridge state and offline behavior | Offline session is read-only | A | Covered by requirement evidence and cited automated tests. |
| Remote bridge state and offline behavior | Reconnect preserves the draft | A | Covered by requirement evidence and cited automated tests. |
| Remote bridge state and offline behavior | Remote read error | A | Covered by requirement evidence and cited automated tests. |
| Owner verification for remote actions | Approve a remote action with owner verification | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner verification for remote actions | Verification is unavailable | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Owner verification for remote actions | Local worker owner decision | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Remote decision delivery | Deny a remote action | A | Covered by requirement evidence and cited automated tests. |
| Remote decision delivery | Decision is not confirmed | A | Covered by requirement evidence and cited automated tests. |
| Remote workspace and session catalog | Catalog includes non-board sessions | A | Covered by requirement evidence and cited automated tests. |
| Remote workspace and session catalog | Catalog carries target-Host context | A | Covered by requirement evidence and cited automated tests. |
| Remote session history and commands | Unknown delivery outcome | A | Covered by requirement evidence and cited automated tests. |
| Remote session history and commands | Create and action outcomes | A | Covered by requirement evidence and cited automated tests. |
| Pending interaction bridge | Pending approval is bridged | A | Covered by requirement evidence and cited automated tests. |
| Pending interaction bridge | First valid answer wins | A | Covered by requirement evidence and cited automated tests. |
| Pending interaction bridge | Request times out or is cancelled | A | Covered by requirement evidence and cited automated tests. |
| Pending interaction bridge | Reconnect has no lost events | A | Covered by requirement evidence and cited automated tests. |
| Cluster administration and pairing surface | Enable cluster setup | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Enroll an owner device | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Owner loopback service is unavailable | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Authenticator is unavailable | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Approve a joining PC | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Reject or lose a join request | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Change a node role | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Revoke a node | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster administration and pairing surface | Non-owner tries administration | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Cluster activation states | Setup default is disabled | A | Covered by requirement evidence and cited automated tests. |
| Cluster activation states | Plugin enabled before cluster setup | A | Covered by requirement evidence and cited automated tests. |
| Cluster activation states | Cluster is configured | A | Covered by requirement evidence and cited automated tests. |
| Cluster activation states | Cluster is disabled again | A | Covered by requirement evidence and cited automated tests. |
| Cluster activation states | Plugin disabled or absent while configured | A | Covered by requirement evidence and cited automated tests. |
| Settings-only LAN cluster onboarding | Create a cluster from Settings | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Settings-only LAN cluster onboarding | Fresh PC discovers and requests to join | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Settings-only LAN cluster onboarding | Pending request approve or deny on the trusted PC | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Settings-only LAN cluster onboarding | Joining PC waiting, success, expiry and retry states | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Settings-only LAN cluster onboarding | Joining PC recovers an interrupted fetch or sync | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | No quorum | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | Ordinary sessions without quorum | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | Disconnected former leader | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | Connectivity returns | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | Remote PC goes offline with a draft open | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |
| Offline and no-quorum human states | Helper view loses connection | P | Implemented; acceptance/visual/physical evidence remains under task 4.8/4.10. |

## Proposal, design and decision traceability

The older `reviews/conformance.md` baseline traceability tables for proposal goals, design goals/non-goals, decisions and risks remain the historical map. Current-tree additions:

- Pinned vendored `ui-workspace` adapter and source/contract/version guard: `packages/plugin-remote-agents/src/client/native-workspaces/**`, `test/client/native-workspaces-*.test.ts`, `reviews/lane-4.md`.
- General ordinary-session Host API, idempotence/unknown reconciliation, target-context isolation and gateway: `packages/plugin-remote-agents/src/host/read-model.ts`, `runtime.ts`, `src/client/remote-session-bridge.ts`, `test/host/host-network-actions.test.ts`, `reviews/lane-6.md`.
- Native Conversation/action/pending-interaction bridge: `src/client/remote-session-bridge.ts`, `test/client/native-actions-bridge.test.ts`, `native-conversation-bridge.test.ts`, `reviews/lane-6.md`.
- Owner-only acceptance, Desktop/Web/Windows Hello/physical two-PC: task 4.8 remains open; automated evidence is recorded in `reviews/owner-acceptance.md` and `reviews/live-web-smoke.md` only as automated evidence.

### Proposal goals (current What Changes bullets)

| Proposal goal | Status | Mapping |
| --- | --- | --- |
| Extract reusable secure LAN mesh library `@dsh-studio/mesh-core` | A | Requirements M1–M9, M11–M13; `packages/mesh-core/test/*`; no bundle row (M12 and setup validation). |
| Move Telegram Hub/state onto shared mesh without behavior change | A | M13; `packages/plugin-telegram/test/mesh-*.test.ts`; `reviews/lane-2.md`, `lane-5.md`. |
| Keep lead/helper orchestration separate from ordinary remote sessions | A | Remote orchestration requirements; `host/board.test.ts`, `worker.test.ts`, `lead.test.ts`, `host-network.test.ts`. |
| Wire-enforceable human-only owner-device authority | P/A | Owner authority/proof requirements; `owner-verification.test.ts`, `remote-decision.test.ts`, `tools.test.ts`; real hardware acceptance remains 4.8. |
| Owner bootstrap, trust updates and loss recovery | P/A | Owner requirements; `host-runtime.test.ts`, `owner-verification.test.ts`; real hardware enrollment remains 4.8. |
| Console-free LAN onboarding from Settings | P | Console-free join and Settings onboarding requirements; `lan-onboarding.test.ts`, `host-network.test.ts`, `client/onboarding.test.ts`, `reviews/lan-onboarding-review.md`; physical two-PC acceptance remains 4.8. |
| General addressed remote-session service with idempotence/unknown outcomes | A | Ordinary-session, idempotence, catalog/history requirements; `read-model.ts`, `runtime.ts`, `host-network-actions.test.ts`, `session-actions.test.ts`, `native-actions-bridge.test.ts`. |
| Native stock Conversation/Chat/composer/Session panel parity | A | Native Conversation and pending-interaction requirements; `native-conversation-bridge.test.ts`, `native-actions-bridge.test.ts`, rc.1 fixtures, `reviews/lane-6.md`. |
| Integrate remote PCs/workspaces/sessions into native Workspaces with pinned adapter | P | Remote PC tree/groups/layout requirements; `native-workspaces/**`, `native-workspaces-*.test.ts`, `reviews/lane-4.md`; live paired-PC visual/DnD acceptance remains 4.8/4.10. |
| Native New Session flow with blank reuse and draft preservation | A | Ordinary-session and native action requirements; `native-actions-bridge.test.ts`, `interaction.test.ts`, `read-model.ts`. |
| Lead/helper relation sections and native pending surfaces | P/A | Relation and pending interaction requirements; `activities.test.ts`, `sections.test.ts`, `native-actions-bridge.test.ts`; real hardware owner approval remains 4.8. |
| Offline read-only behavior and explicit reconnect/retry | A | Remote bridge/offline requirement; `native-actions-bridge.test.ts` offline composer block, `interaction.test.ts` drafts, `state.test.ts`. |
| Generated setup/vendor/release wiring, docs, contract guard and limits | A | Lane 5 requirements; `scripts/generate.ts`, `validate-repo`, `reviews/lane-5.md`; `remote-agents.md` corrected for persisted presentation anchors. |

### Design decisions and risks

| Design section | Status | Mapping / residual |
| --- | --- | --- |
| Shared library, Host and package boundaries | A | M1–M13, setup/library requirements; `packages/mesh-core`, `packages/plugin-remote-agents`, vendored imports and validators. |
| Trust, owner authority, identity and pairing | P | Pairing/owner requirements; automated tests and virtual-authenticator smoke; real Windows Hello/hardware-key acceptance is 4.8. |
| Console-free LAN onboarding | P | Join-channel and Settings onboarding requirements; real-loopback and virtual-authenticator evidence; physical two-PC acceptance is 4.8. |
| Raft, leases, membership and snapshots | A | M4–M8; raft/membership/snapshot tests and host runtime tests. |
| Owner proof and remote decisions | A/P | Proof freshness, replicated decisions and worker trust tested; physical owner-device acceptance remains 4.8. |
| Ordinary remote session service | A | Session service/idempotence/catalog/history requirements; host read-model and gateway tests. |
| Native Conversation bridge and full parity | A/P | Native contract fixtures, action/pending bridges and capability gating tested; live installed action checklist remains 4.8. |
| Native Workspaces integration, PC groups and DnD | P | Vendored stock adapter, guard, anchors, keyboard and boundary drag code/tests; paired-PC live visual/DnD acceptance remains 4.8/4.10. |
| Lead/helper orchestration and relation sections | A/P | Board/worker/lead and activity/section tests; physical UI acceptance remains 4.8. |
| Activation, administration and compatibility | A | State/activation/onboarding compatibility tests including strict DSH version/contract guard and shared status state. |
| Data, configuration, limits and security | A | No transcripts/attachments/credentials in Raft/logs; allowlist/window bounds and owner redaction tests; `reviews/lane-6.md`. |
| Risks / trade-offs and Migration Plan | P | No session data migration/rollback required; documented limits and residual owner acceptance recorded in lane reviews and full-gate. |

Residual gaps are owner-only acceptance and live paired-PC browser/DnD evidence (4.8/4.10); automated coverage is marked A, partial/owner-dependent coverage P, with no unmarked scenario.

## Owner closeout (2026-12-29)

The owner accepted the current release and the remaining owner-only acceptance items (4.8, 4.10, 7.4) and authorized closing the change and archiving it. No new physical-hardware, two-PC or GIF evidence was captured for this closeout; the automated evidence mapped above stands.
