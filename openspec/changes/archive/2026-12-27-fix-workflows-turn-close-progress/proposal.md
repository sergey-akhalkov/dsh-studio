# Proposal

## Why

Workflows can keep a turn in `workflows state is being prepared; retry close` even after all review runs are cancelled and locks are released, requiring a plugin reload to recover. Across 15 involved changes, repeated close attempts queued expensive review evaluations, started duplicate `retro` runs and delayed ordinary session progress, while trigger-heavy events could exceed the journal record limit.

Fixes #75

## What Changes

- Return the current prepared close decision or an immediate pending response within the `agent/turn-stopping` budget of p95 ≤ 5 ms and max ≤ 15 ms, removing the five-second wait.
- Ensure background close preparation makes progress across retries without repeating unchanged review work or firing active triggers such as `retro` again on synthetic retries.
- After 30 seconds of unresolved preparation, allow the turn to finish with a visible warning. Keep mandatory reviews open across turns and record no approval. Preserve applicable checkpoint and verification obligations while their turn remains open and retain visibly unfulfilled timeout outcomes for any still unresolved when it ends. Continue refusing archive, merge, goal completion and other protected operations until current state is recovered.
- Make a pending close diagnostic explicitly non-actionable for the model: it states that preparation is automatic, does not tell the model to retry closing or start reviews, and never presents a tool call as the remedy. Continue the existing repair/operator guidance from `require-repair-before-rereview` instead of inventing a close action.
- Do not treat a read-only step or an all-suppressed `workflows start all:true` batch as genuine close activity. Such a no-op MUST NOT invalidate preparation or start a new 30-second logical close; only user input, a workspace mutation or an actual run transition does.
- Single-source the 30-second deadline in warning text and health details and include the oldest incomplete significant record ticket (kind and age) in close-timeout diagnostics, so `30s` and `120 seconds` cannot contradict and the blocking record is identifiable.
- Guarantee that every event produces a bounded journal record within 4,096 bytes, even when compacted trigger evaluations exceed the limit. Make omitted diagnostic detail visible without losing required workflow observations.
- Limit workspace admission for explicit and automatic review starts to short reservation and commit work. Keep expensive Git, digest and review coverage checks outside the lock while preserving freshness and ownership checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` - bounded turn-close preparation, retry-safe active triggers, recovery without reload, preserved protected gates and short review admission.
- `workflow-observability` - bounded journal records under high trigger counts, visible diagnostic truncation and close preparation timeout warnings.

## Impact

- Workflows Host event handling, prepared close decisions, trigger evaluation, journal recording, review admission and health reporting under `packages/plugin-workflows/src/host/`, plus the overview in `src/client/overview.tsx`.
- Existing regression suites under `packages/plugin-workflows/test/` and `docs/workflows.md`.
- Reproduce and verify the full-lifecycle multi-session load scenario in an isolated Host with live Workflows disabled, at least 2,149 signed runs, a large journal, 15 or more involved changes, concurrent sessions, held admission and run locks, and delayed Git and digest operations. Exercise `agent/pre-step` → `tools/pre-execute` → `tools/execute` → `tools/result` → next `agent/pre-step` → `agent/turn-stopping` → pending close retries. Cancel the runs, release the locks and retry close without a reload. Verify ordinary tool progress, handler latency, trigger deduplication, bounded records with 42 and 76 evaluations, timeout warnings and continued protection of mandatory obligations.
- Replay the observed retry loop with a scripted model that answers every pending diagnostic with `workflows start all:true`: verify the pending text never commands a close retry or review start, the all-suppressed batch does not renew the logical close or deadline, no review starts, and the turn reaches one terminal outcome. Replay a second scripted model that follows the diagnostic with a source repair: verify permitted work proceeds and the real mutation starts fresh close preparation.
- Target `origin/main` at 7.11.1. No backport to 7.10.x, new dependencies, configuration options or persisted run format changes. Earlier prepared-guard and Change Lead write-guard fixes remain out of scope.
- The exact operation responsible for the reported multi-minute admission hold remains unconfirmed. Verify lock duration under delayed review preparation for both explicit and automatic starts.
