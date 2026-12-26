# Proposal

## Why

The owner loses time throughout the engineering cycle, from opening a session and preparing a model step
to building, testing, reviewing, integrating, and releasing a change. Repeated history verification,
avoidable review waits, redundant work, serialized independent tasks, CI retries, and slow UI interactions
can all delay the same result.

The existing observability and workflow journals expose parts of this cost. The active performance changes
address individual problems, but the setup has no recurring investigation that compares their impact,
identifies the most expensive remaining bottleneck, and checks whether completed optimizations returned
the expected time.

The owner needs one evidence-based finding per observation window at most, with enough information to
decide whether to approve an optimization or introduce a missing measurement.

## What Changes

- Add `performance-tuning` to the backlog registry as a discovery job with the
  `backlog-performance-tuning` skill, disabled by default, scheduled daily at 03:00 UTC, with cap 1.
- Run each scheduled investigation in a fresh Harness session in the existing automation checkout.
  Use the installed `openspec-explore` method for the read-only causal investigation.
- Add a bounded, read-only `performance_evidence` Host tool that collects measurements from the main
  project, excludes the investigation's own sessions, and reports unavailable measurements explicitly.
- Rank bottlenecks across the engineering cycle by recoverable owner waiting time. Keep confirmed owner
  wait separate from estimated time-to-result savings. Report engineering task-minutes and measured
  resource savings independently.
- Use fixed daily observation windows, seven-day repeatability evidence, and thirty-day historical
  context. Record the evidence, baseline, uncertainty, coverage, and rejection reasons for each candidate.
- Publish at most one app-authored finding per window with the `performance-optimization` label. Prefer
  a proven optimization. When a specific missing measurement blocks a decision about an observed costly
  scenario, allow a measurement finding. Otherwise retain a private report.
- Reuse canonical issues, reconcile findings with active OpenSpec changes and existing issues, and
  preserve one selected finding across retries, comments, and reopens.
- Verify completed optimizations against comparable subsequent observations and report supported
  regressions through the same publication protocol.
- Close the shared publication contract: the publisher already keeps the unfinished-create note on an
  indeterminate answer, so the change keeps it on every indeterminate result, lets the existing
  reconciliation confirm an accepted create on retry, and clears the note only by a confirmed create or
  a complete unlabelled marker-only proof of absence. An occurrence comment is added only for a new unconfirmed
  occurrence, never for a confirmed or reconciled one.
- Keep the owner approval boundary, existing backlog activation model, GitHub App identity, dedicated
  checkout, monitor, and publication sanitizer.

## Capabilities

### New Capabilities

- `performance-tuning` — scheduled engineering-cycle investigations, evidence collection, recoverable-time
  calculations, candidate ranking, bounded reproduction, measurement gaps, publication selection,
  recurrence, and subsequent verification.

### Modified Capabilities

- `backlog-automation` — add the disabled performance discovery default, its publication limit, and its
  read-only discovery protocol. Apply this delta after `add-backlog-automation` syncs its capability into
  the main specs.

## Impact

- `packages/plugin-backlog/` gains a registry default, a bundled skill, conditional prerequisite checks,
  the performance evidence tool, the shared performance contracts and fixtures, window ownership and
  publication modules, tests for the lost-answer and new-occurrence publication contracts, and
  investigation state; the shared publisher's fingerprint, label, cap, and read-back contracts stay
  unchanged.
- `packages/plugin-observability/` supplies existing interval, episode, comparison, and coverage
  calculations through internal integration. Its public report, dashboard, ranges, and persistence
  contracts remain unchanged.
- `packages/plugin-workflows/` remains authoritative for available workflow and review evidence.
  Missing phase boundaries are reported as unknown.
- `packages/setup/` receives regenerated, vendored plugin output. The backlog row and the new job remain
  disabled by default.
- `docs/plugins.md` documents activation, schedule, evidence interpretation, publication behavior,
  limitations, and rollback.
- `add-backlog-automation` is the parent capability. Coordinate overlapping registry deltas with
  `add-dependency-update-automation` before synchronization.
- No new dashboard, scheduling service, monitor, GitHub credential, profiler, persistent metrics store,
  release request, or version bump is introduced.
