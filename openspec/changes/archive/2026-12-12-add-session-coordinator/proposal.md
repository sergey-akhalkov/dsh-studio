# Proposal

## Why

When two root Sessions work in the same workspace, both can have a legitimate claim on the same resource. They need a way to settle that question and continue working without asking the user to arbitrate. The user should be able to find the Session that made the decision in the ordinary chat sidebar.

## What Changes

- Add `@dsh-studio/plugin-coordinator` to the portable setup. A live root Session can escalate a coordination question. With no peer it continues alone. With a peer, the plugin creates or reuses one workspace coordinator.
- Use an ordinary, pinned root Session for the coordinator. Users can read its chat and supply constraints. The coordinator makes decisions autonomously and never asks the user a question.
- Give the Host plugin responsibility for delivering notices, maintaining resource claims and leases, recording decisions, and settling unanswered topics. A successor takes over from the durable board.
- Mark the coordinator in the left sidebar with a quiet users icon in the existing leading cell. Keep the title `Coordinator · <workspace> · #N` and preserve the stock running spinner.

## Capabilities

### New Capabilities

- `session-coordinator` covers root-to-root escalation, coordinator lifecycle, durable coordination state, autonomous decisions, and identification in the stock sidebar.

### Modified Capabilities

## Impact

The change adds a Host and Client package under `packages/plugin-coordinator`, a complete owner-default row in `packages/setup/defaults.yml`, generated plugin and setup artifacts, tests, and entries in `README.md` and `docs/plugins.md`. It uses existing DSH Session, storage, messaging, and Client slot APIs.

Coordination covers live roots sharing a workspace in one Host. Subagents report through their roots. Decisions are advisory except for the plugin's lease table. Approval for a destructive action remains with the acting Session. Cross-Host coordination and a separate management panel are outside scope.
