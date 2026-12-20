# Proposal

## Why

Workflows 7.6.3 still freezes ordinary agent sessions when enabled. The hotfix made only
`tools/pre-execute` fast for unmatched events, while every `tools/result`, `agent/pre-step`, turn
event and watcher event still enters `recordNow`, which unconditionally runs definition loading,
startup recovery, due-state loading, trigger seeding, authenticated run-history verification and the
workspace-wide `admission` file lock. At 2,149 runs the store is expensive to verify, and every
session in the workspace serializes behind that lock. Diagnostic records show tens of seconds spent
in the recorder and delayed events arriving minutes late. The 7.6.3 release also bypassed the CI
validation job, and tests did not cover the full tool lifecycle under load.

## What Changes

- Split event handling into a dependency-free observational fast lane and the existing gated/saga
  engine. Ordinary tool results, pre-steps and subagent events whose trigger kind has no active
  definition are evaluated from cached definitions and written to the journal without admission,
  run-history reads, recovery, seeding, auth, Git or due-state scans.
- Keep write-involvement attribution on the fast lane so goal/archive gates still see edits.
- Add explicit latency invariants and regression tests for the full `pre-step -> tool -> result ->
  next step -> turn close` cycle with multiple sessions, a large run store and a held admission lock.
- Restore and protect release validation: no skip-validate escape hatch; release and hotfix
  instructions require reproducing and re-verifying the original user-visible symptom.
- Document that Workflows must be developable and reviewable with its own live plugin disabled, and
  that a hang caused by Workflows is a P0 requiring architectural review, not another narrow patch.

## Capabilities

### New Capabilities

### Modified Capabilities

- `workflows`: observational event processing latency, separation from admission/history, and
  session-responsiveness guarantees.

## Impact

Affected code: `packages/plugin-workflows/src/host/index.ts` (record event fast lane), tests and
host diagnostics. Instructions: `AGENTS.md`, `docs/workflows.md`, `docs/contributing.md`,
`docs/releasing.md`. No run file schema or public tool API changes in this phase.
