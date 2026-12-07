# Proposal

## Why

Five or six long-lived sessions in one DSH host push the host process to about 100% of one core.
The host, not DeepSeek, is the bottleneck: the gap between steps measured 26 s p50, 179 s p90 and
574 s p99, a 1.4 KB file read took 209 s, and the first step after a user message took 177 s. Model
TTFT stayed at 1.0-1.35 s p50 and output at 197-291 tokens/s over 2026-12-01..06.

Two repository-side costs add to that saturation. The workflows change watcher took a full snapshot
of `openspec/changes` on every edit batch, including 133 archived change directories and 2392 files.
The Hindsight export scheduler retried a failed full-bank export on the next interval with no
cooldown, so an unavailable local server kept a heavy cycle in the queue.

## What Changes

- The workflows change watcher does not rescan or hash archived change files. It lists the archive
  root once per reconcile and keeps one synthetic entry per archived change directory, so a move
  into the archive still emits one `created` event for `openspec/changes/archive/<name>` and the
  `openspec-change-archived` shadow trigger keeps firing. The active tree drops a reconcile from
  about 0.9 s to about 0.05 s and the watcher attaches 133 fewer directory watches.
- The Hindsight export scheduler gains a bounded failure backoff. A failed cycle skips the interval
  and idle triggers until the cooldown expires; consecutive failures grow the cooldown up to a
  configured maximum, and a successful cycle resets it. A dispose trigger still runs the final
  best-effort cycle.
- A host profile with one and with four active sessions records the per-step hot spot, and an
  upstream issue names it when the profile is available. The upstream fix stays outside this
  repository.
- No new dependency, no release, and no host restart from an agent session.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `hindsight-memory`: the export scheduling requirement keeps the next-cycle retry but adds a
  bounded failure backoff, its growth, and its reset after success.

## Impact

- `packages/plugin-workflows/src/host/fs-change.ts`, `packages/plugin-workflows/test/fs-change.test.ts`,
  and the generated `lib/fs-change.js` plus the vendored setup copy.
- `packages/plugin-hindsight/src/host/export-scheduler.ts`,
  `packages/plugin-hindsight/test/export-scheduler.test.ts`, and the export configuration default.
- `openspec/specs/hindsight-memory/spec.md` through this change's delta spec.
- Measurement evidence in `.dsh/workflows/drafts/reduce-host-load-under-parallel-sessions/`.
- No migration: the watcher baseline starts silently and the export scheduler starts with no failure
  count.
