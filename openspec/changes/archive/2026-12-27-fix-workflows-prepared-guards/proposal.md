# Proposal

## Why

In 7.10.2, `write` and `edit` can remain permanently blocked because each model retry carries a new call ID, while `apply_patch` can modify the same file without passing the equivalent write guard. Cold message and worker lane checks also require repeated model invocations for preparation that could finish during the original call.

## What Changes

- Remove the redundant Change Lead proof prerequisite and retain authoritative assignment and writing-capacity checks.
- Recognize all `apply_patch` targets in the shared file-write recognizer, enforce existing authorization and Change Lead restrictions, and invalidate prepared review inputs.
- Avoid classifying read-only shell commands in sibling worktrees as escaping writes.
- Give `send_message` and tagged worker starts up to one second to consume a background guard decision in the original invocation, preserving reservation ownership and safe timeout behavior.
- Start existing host readiness preparation earlier to reduce avoidable cold `workflows start` refusals.
- Account for bounded guard suspension separately from handler own work.
- Move heavy read-only review settlement, digest and due-unit preparation outside the shared admission lock; keep only freshness checks, reservations and due-state commits serialized.
- Bound background turn-close preparation with a 30 s watchdog that clears preparation ownership and wakes waiters on completion, timeout, cancellation or failure.
- Keep ordinary `tools/result` recording responsive during slow close preparation and preserve prepared close decisions across automatic pending-close retries.
- Extend admission-lock regression coverage for timeout cleanup and lock ownership.
- Update existing regression tests and documentation, then deliver patch release 7.10.3.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` — retry-safe write admission, consistent patch protection, accurate shell write classification and bounded lane guard preparation.

## Impact

- `packages/plugin-workflows/src/host/index.ts`, `gates.ts`, `write-attribution.ts` and the existing runtime span instrumentation.
- Existing Workflows regression suites and `docs/workflows.md`.
- Generated plugin output and the vendored setup bundle.
- No new dependencies, configuration options, persisted formats or public tool schemas.
- Full-lifecycle multi-session regression scenario using existing isolated fixtures and suites. Exercise pre-step, tool pre-execute, execution, result, next pre-step and turn close across concurrent sessions with a large run store and a held admission lock. Verify ordinary tool progress, bounded guard fallback, Stop and reservation integrity through the existing acceptance coverage and affected-module gate.
