# Proposal

## Why

DSH can run independent sessions on several PCs, and the Telegram bridge already has a LAN mesh with quorum-elected leadership, but an agent cannot delegate work to durable sessions on other PCs. Execution hosts move tool calls, not DSH sessions, and the existing subagent backends are local or one-shot. A person also needs to reach the current leader from any paired PC after leadership moves.

## What Changes

- Extract the reusable secure LAN peer mesh from the Telegram plugin into a shared Host bundle: authenticated encrypted peer transport, independent per-PC pairing and revocation, Raft leader election with lease/term/epoch fencing, replicated membership with voter and worker roles and removal, snapshots/log compaction, and a generic DSH node adapter for durable sessions, events, workspaces, questions and approvals.
- Keep Telegram Hub, topics, outbox, Telegram state and Telegram-specific enrollment policy in the Telegram plugin. Move it onto the shared mesh and node adapter without changing its user-visible behavior, and remove duplicated mesh code from that package.
- Add a remote-agents orchestrator plugin with a replicated task board, one lead session bound to the active leader lease, explicit task placement and worker capacity, exclusive resource locks, worktree-per-task repository handling, durable helper sessions with follow-up and stop, term/attempt fencing, and human-only approvals.
- Provide the agreed human control paths:
  - Any paired PC can see the current leader and its lead session, open or send messages to that session, and create or bind a lead session on the current leader.
  - A task on the current leader can be delegated to durable helper sessions on other PCs and revisited later.
- Add three UI components:
  - A target-PC selector after Creator mode in the New Session row, creating an ordinary session on the chosen paired PC.
  - A left-sidebar Cluster block that shows the leader PC with its pinned lead session, other PCs with their active and recent sessions, and session navigation; local Workspaces remain.
  - A Remote agents section in the leader session's Session panel whose rows open full helper sessions, like subagents, with history, approvals, composer and breadcrumbs back to the lead.
- Declare the minimal DSH client prerequisites for the agreed UI: a sidebar seat for the Cluster block, target-PC routing for New Session submission, and navigation to a plugin-owned remote session view from Session-panel and Cluster rows. This plan treats them as an explicit upstream prerequisite; replacing the shipped workspace browser or creating local proxy sessions is out of scope.
- Ship the new bundles through the setup with inert defaults until cluster setup or pairing enables them, and document cluster setup, trust boundaries, worker load rules and first-version limits.

## Capabilities

### New Capabilities

- `cluster-mesh`: shared authenticated LAN peer mesh, quorum leadership and fencing, membership roles and removal, and the reusable DSH node adapter.
- `remote-agents`: cluster orchestration, replicated task state, durable helper sessions, human leader access, and the three UI components for choosing a PC, browsing Cluster and opening Remote agents.

### Modified Capabilities

None. Telegram's existing requirements are preserved by the migration.

## Impact

- New packages under `packages/plugin-*`: a shared mesh core bundle and a remote-agents Host+Client bundle.
- Refactored packages: `packages/plugin-telegram` depends on the shared mesh core and node adapter while keeping its Hub and Telegram state.
- Upstream DSH client prerequisites: the sidebar section seat, target-PC New Session routing and remote-session view navigation must be accepted into DeepSeek Harness before the corresponding UI lanes can complete.
- Setup and generated files: bundle selection, rows, defaults, vendored copies, shared generation/validation support, locale, icons, documentation and root README.
- State and credentials: new remote-agents data stays under the Harness home with separate per-node identity and cluster state; Telegram mesh state keeps its existing location and no session data is migrated. The upstream DSH core remains outside this repository; its seams are an external prerequisite for the UI requirements.
