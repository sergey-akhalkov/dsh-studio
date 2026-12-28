# Proposal

## Why

DSH can run independent sessions on several PCs, and the Telegram bridge already has a LAN mesh with quorum-elected leadership, but an agent cannot delegate work to durable sessions on other PCs. Execution hosts move tool calls, not DSH sessions, and the existing subagent backends are local or one-shot. A person also needs to reach, administer and continue the current leader from any paired PC after leadership moves.

## What Changes

- Extract the reusable secure LAN peer mesh from the Telegram plugin into a shared **library**, `@dsh-studio/mesh-core`: authenticated encrypted peer transport, independent per-PC pairing with expiring invitations and revocation, Raft leader election with lease/term/epoch fencing, complete reducer snapshots with log compaction, replicated membership with voter and worker roles and removal, a DSH node adapter for durable sessions and events, and pluggable authorization policies with replicated verification primitives for commands that require proof. The library is imported directly by plugins; it is not a separately mounted bundle row or Cordis service.
- Keep Telegram Hub, topics, outbox, Telegram state and Telegram-specific enrollment policy in the Telegram plugin. Move it onto the shared library and node adapter without changing its user-visible behavior or its existing enrollment policy, preserve existing mesh state through a compatible, backed-up upgrade, and remove duplicated mesh code.
- Add a remote-agents orchestrator plugin with a replicated task board and dependency graphs, one lead session bound to the active leader lease, explicit task placement and worker capacity, exclusive resource locks, worktree-per-task repository handling, durable helper sessions with follow-up and stop, worker-enforced budgets, term/attempt fencing, bounded event backlogs and backpressure, and human-only approvals.
- Make human-only authority enforceable through the wire: remote-agents uses opt-in owner-device authenticators that require human user verification, separate from node pairing. Cryptographic owner signing authority is absent on worker-only and headless nodes, and no owner private key or silent signer exists in the Harness home or Host process. Remote-relayed approvals, answers that release tools, lead-session binding or replacement, and membership, role or revocation changes carry owner-device proof in the replicated command, verified and consumed deterministically by every voter from replicated trust state; a worker's local owner UI may decide local approvals by local OS/user authority without a remote proof. Relays may forward a signed proof but cannot mint, alter or reuse it, and owner tokens, cookies, signing keys and proof secrets never reach models or helpers.
- Provide the required human control and administration surfaces:
- An admin/setup surface for cluster enablement, node fingerprint, pairing confirmations, optional owner-device authenticator enrollment with user verification, revocation and role changes; revocation removes a node from trust and stops all roster updates and work, leaving only terminal rejection on its next contact, while role changes propagate to trusted nodes.
- Any paired PC can observe and continue the current leader session, and with an enrolled owner device create or bind a lead session on the current leader.
  - The lead can delegate work to durable helper sessions on other PCs and revisit them; helper sessions survive leader loss and remain reachable by the owner.
- Add the three agreed main-shell UI components:
  - A target-PC selector after Creator mode in the New Session row, with target-aware workspace, branch and worktree controls creating an ordinary session on the chosen paired PC.
  - A left-sidebar Cluster block that shows the leader PC with its pinned lead session, other PCs with their active and recent sessions, session navigation and add-session preselection; local Workspaces remain.
  - A Remote agents section in the lead session's views whose rows open full durable helper sessions, like subagents, with history, approvals, composer and breadcrumbs back to the lead.
- Define explicit cluster activation states: the remote-agents bundle ships disabled by default; when enabled but unconfigured it exposes only the admin setup page; when configured it starts cluster services and shows the main-shell components. Disabling removes them again.
- Declare the minimal DSH client prerequisites for the agreed UI: a sidebar section seat for Cluster, a sessionless/target-aware remote New Session draft contract with plugin-supplied target controls and submission callback, and navigation to plugin-owned remote lead/helper session views from Session-panel, Cluster and lead controls. These are an explicit upstream prerequisite; replacing the workspace browser or fabricating local sessions is out of scope.
- Extend repository generation, validation and release versioning for the shared library dependency, and ship the remote-agents bundle and setup defaults with inert defaults. Document cluster setup, trust boundaries, worker load rules, backup/rollback with `scripts/restore-mesh-state.ts` and older-binary fail-closed behavior, and first-version limits.

## Capabilities

### New Capabilities

- `cluster-mesh`: shared authenticated LAN peer mesh, pluggable authorization policies with replicated verification, quorum leadership and fencing, membership roles and removal, complete reducer snapshots with compaction, and the reusable DSH node adapter.
- `remote-agents`: cluster orchestration, owner-device authority and local worker approvals, replicated task graphs and task state, durable helper sessions, human leader access and administration, and the UI components for target-PC creation, Cluster, lead/helper views and Remote agents.

### Modified Capabilities

None. Telegram's existing requirements are preserved by the migration.

## Impact

- New packages: library `packages/mesh-core` (`@dsh-studio/mesh-core`) and Host+Client plugin `packages/plugin-remote-agents` (`@dsh-studio/plugin-remote-agents`).
- Refactored package: `packages/plugin-telegram` depends directly on `@dsh-studio/mesh-core` and keeps its Hub, Telegram state and enrollment policy.
- Repository tooling: pnpm workspace and root TypeScript references, release version synchronization, and setup generator/validator/manifest/vendor handling for the internal library dependency.
- Upstream DSH client prerequisites: the sidebar section seat, target-aware remote New Session draft controls/submission, and plugin-owned remote-session navigation must be accepted and released in DeepSeek Harness before the UI lane can complete; the plan includes an explicit upstream lane and pin.
- Setup and generated files: remote-agents bundle selection, row and disabled default, vendored copies, generator changes, locale, icon, documentation and root README.
- State and credentials: new remote-agents node state stays under the Harness home; owner authority resides only in opt-in non-exportable authenticators on owner UI devices and only public owner keys are replicated. Telegram mesh state stays in place, is read compatibly, and is backed up before the first snapshot/compaction; older binaries fail closed on compacted state, and `scripts/restore-mesh-state.ts` verifies and restores the backup before a downgrade. No session data is migrated. The upstream DSH core remains outside this repository; its seams and released version are an external prerequisite for the UI requirements.
