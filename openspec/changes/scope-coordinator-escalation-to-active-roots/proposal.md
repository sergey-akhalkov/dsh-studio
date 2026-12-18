# Proposal

## Why

Escalation currently treats every live root Session as a peer, even when its agent is idle. Opening notices, outcomes, and periodic retries can therefore start unsolicited turns, consuming resources and interrupting Sessions that have stopped working.

## What Changes

- **BREAKING** Restrict escalation peers to other root Sessions in the same workspace and Host whose agents have `status === 'running'` at selection time. Exclude the caller, coordinator managers, and subagents. Pinning has no effect on eligibility.
- Return `no peers` when no eligible peer exists. Create no coordinator or topic, send no notices, and wake nobody.
- Record the asker and selected peers as the participants of each new topic. Wait for coordinator acceptance before reporting success or sending opening notices. Inject opening notices only into selected peers that are still running in the workspace at delivery time.
- Restrict coordinator question dispatch and every agent-facing board read, including dynamic system context, handover, and decision tool results, to the current coordinator in the topic's workspace and Host. Preserve earlier chat history after a move or replacement.
- On a move, honor saved decisions and deadlines for prior topics and seek a successor for the new question. Use the existing fallback for an unavailable successor (`unavailable`) or rejected question delivery (`failure`).
- Allow the workspace coordinator to wake when needed to handle an escalation. Allow the asker to wake for its requested outcome if it has become idle.
- Inject outcomes into other participants only while they are running. Keep undelivered outcomes durably pending until those participants resume work.
- Apply the same delivery rules to coordinator decisions, fallback outcomes, periodic retries, agent adoption, and recovery after a Host restart, including existing persisted topics. Preserve duplicate-delivery protection, including when accepted notices are still queued in the recipient agent's inbox.

## Capabilities

### New Capabilities

### Modified Capabilities

- `session-coordinator` — Update `openspec/specs/session-coordinator/spec.md` to define active peer eligibility, workspace-scoped board access and role-specific notice delivery across the following requirements.
  - Root-only escalation within one Host
  - On-demand creation and reuse
  - Board-based handover
  - Autonomous decisions and bounded authority
  - Autonomous fallback
  - Durable workspace board
  - User observation without a user-question dependency

## Impact

- The coordinator Host plugin under `packages/plugin-coordinator/src/host/` is affected through peer selection, handover and delivery in `lifecycle.ts`, dynamic system context in `scope.ts`, notice dispatch in `notices.ts`, adoption and periodic evaluation in `index.ts`, and the existing board and delivery records in `board.ts`.
- Coordinator tests and fixtures under `packages/plugin-coordinator/test/` need coverage for activity transitions, pin independence, permitted wake-ups, workspace changes, board visibility, decision-result authority, close precedence, rejected questions, queued inbox receipts, deferred outcomes, and recovery.
- The setup bundle ships the revised behavior through the existing coordinator plugin. The public tool schema, asynchronous result contract, and coordination message source remain unchanged.
- No new dependencies, configuration, UI, persistence schema, or migration are required. Coordinator rotation, decision authority, fallback policy, claims, leases, and Host isolation remain unchanged.
