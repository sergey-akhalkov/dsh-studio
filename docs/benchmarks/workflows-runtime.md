# Workflows runtime benchmark

This page records the benchmark for the `zero-latency-workflows-runtime` execution SLOs and the
full-lifecycle acceptance scenario required by the `workflows` capability. It separates what the
source at HEAD executes from what is still planned; the OpenSpec change remains the authority for
requirements. At HEAD 29 of 48 tasks are checked; the full test suite passed all 425 files and 8957 tests on the receipt UI revision, with repeated full-gate exit flakiness from unrelated Windows temp-file tests.
source revision `61d595cbb7737f3cd7a073ecf4c54216f2f771a1` (425 test files, 8,949 tests), and a Codex
static review returned PASS on `61d595c`. The source at HEAD matches that revision, and the only
other changes are `tasks.md` checkboxes and documentation; archive/release remain undone.

## What the benchmark measures

- **Handler own-work latency** — the per-handler prefix excluding `next()` and the requested tool
  execution, recorded as a `HandlerSpan` (`ownWorkMs`, `excludedNextMs`, `budgetMs`, `exceeded`) by
  `packages/plugin-workflows/src/host/runtime/spans.ts`. Budgets and their HEAD status are in
  [workflows.md](../workflows.md#handler-own-work-budgets).
- **trigger-to-actionable-result** — from the obligation being observed/requested through admission,
  input and snapshot preparation, activation, reviewer queue/TTFT/generation, evidence publication,
  gate readiness and the next actionable step. Retries, recovery and re-queues are included and
  never reset the timer (pure `ExecutionMetrics` in
  `packages/plugin-workflows/src/host/runtime/execution-metrics.ts`).
- **SDLC blocked time** — the union of intervals where the main agent cannot proceed because of
  Workflows, reported as `sdlcBlockedMs` from the same timeline.
- **Engine overhead versus provider time** — engine overhead is trigger-to-actionable-result minus
  provider time; provider queue, TTFT, generation, tokens and tool calls stay visible separately and
  remain inside the user-visible total.
- **Integrity counters** — `missingTriggers`, `duplicateTriggers`, `partialSnapshots`,
  `lostEvidence` and `weakenedReviews`; any non-zero counter fails the gate.
- **Cache, single-flight and interruption counters** — cache hits/misses/hit ratio, single-flight
  joins, and retries/recoveries/requeues with their time.

## Budgets

Nearest-rank percentiles (p50/p95/p99/max) are evaluated by `evaluateSlo` against `ENGINE_SLO_RULES`
and `FULL_RUN_BUDGETS`:

| Phase / run                     | Workload      | Budget                 |
| ------------------------------- | ------------- | ---------------------- |
| admission                       | warm and cold | p95 ≤ 100 ms           |
| warm inputs (cache hit)         | warm          | p95 ≤ 50 ms            |
| incremental snapshot            | warm          | p95 ≤ 500 ms           |
| cold snapshot                   | cold          | p95 ≤ 5 s, p99 ≤ 10 s  |
| activation                      | warm and cold | p95 ≤ 500 ms           |
| evidence → gate                 | warm and cold | p95 ≤ 50 ms            |
| gate → next step                | warm and cold | p95 ≤ 100 ms           |
| warm engine overhead            | warm          | p95 ≤ 1.5 s, p99 ≤ 4 s |
| task review                     | full run      | p95 45 s, p99 90 s     |
| lane / section / spec review    | full run      | p95 90 s, p99 180 s    |
| integration review              | full run      | p95 180 s, p99 360 s   |
| verify (no external tests)      | full run      | p95 15 s, p99 30 s     |
| retro                           | full run      | p95 45 s, p99 90 s     |
| intent → action                 | full run      | p95 300 ms, p99 1 s    |
| due → admission                 | full run      | p95 250 ms, p99 1 s    |
| retry after resource release    | full run      | p95 500 ms, p99 2 s    |
| active-run recovery             | full run      | p95 2 s, p99 5 s       |
| unknown workflow type (generic) | full run      | p95 1.5 s, p99 4 s     |

Provider queue/TTFT/tokens are reported separately but remain in user-visible time. A repeatable
handler ceiling breach is a P0; any SLO regression, missing or duplicate trigger, partial snapshot,
lost evidence or weakened review blocks acceptance.

## Deterministic harness at HEAD

Files:

- `packages/plugin-workflows/src/host/runtime/execution-metrics.ts` — pure metrics, report, SLO and
  baseline evaluation (`ExecutionMetrics`, `evaluateSlo`, `comparePerformanceReports`,
  `PERFORMANCE_INTEGRITY_COUNTERS`).
- `packages/plugin-workflows/test/runtime/performance-harness.ts` — deterministic synthetic harness.
- `packages/plugin-workflows/test/runtime/performance.test.ts` — the gate assertions.
- `packages/plugin-workflows/test/runtime/real-lifecycle-benchmark.test.ts` — real-host lifecycle
  benchmark over the actual plugin `apply` and handlers.

Command (included in `pnpm test` and therefore in `pnpm check`):

```sh
pnpm exec vitest run packages/plugin-workflows/test/runtime/performance.test.ts \
  packages/plugin-workflows/test/runtime/run-acceleration.test.ts \
  packages/plugin-workflows/test/runtime/snapshot-performance.test.ts
pnpm exec vitest run packages/plugin-workflows/test/runtime/real-lifecycle-benchmark.test.ts
```

What it actually executes:

- `runPerformanceBenchmark` creates an isolated temp workspace with a synthetic manifest and, only
  when `materializeRecords` is requested, synthetic run files. The incident fixtures are metadata:
  `incident-large-tree` declares 5,901 files / 62.8 MB dirty and untracked, and
  `incident-one-file` declares one snapshot file inside the same 5,901-file / 62.8 MB logical tree.
  The run-size matrix is 0, 12, 2,149, 10,000 synthetic records; sessions are 1, 4, 8, 16, 32 and
  processes are 2, 3, 4.
- Timings are simulated on a fake clock (`SyntheticClock`) with injected per-phase delays and
  held-lock delays. The warm scenario uses 20 runs with cache hits and a single-flight join, cold
  uses 10 cache-miss runs, the one-file scenario uses 5 runs, plus session/process matrices and
  crash-recovery/retried runs. Default warm delays pin the warm baseline
  (trigger-to-actionable-result p95 21,490 ms, engine overhead p95 320 ms, activation p95 100 ms);
  default cold snapshot is 1,200 ms and one-file snapshot 18 ms; the crash/recovery fixture includes
  recovery and retry time without resetting the timer.
- Injected fault and regression cases assert that the gate fails: a 555–592 s snapshot delay is
  attributed to the snapshot phase and fails the SLO; a slow provider queue stays inside engine
  overhead while remaining in the total; a slower warm activation fails baseline comparison;
  missing baseline metrics fail coverage; a non-zero integrity counter fails the gate; and candidate
  model/context changes must pass the fixed review-quality suite in `run-acceleration.test.ts`.
- Real-Git unit coverage lives in `snapshot-performance.test.ts` and `review-preparation.test.ts`:
  canonical digest compatibility, changed-entry rehashing with size/mtime checks, single-flight Git
  status walks, immutable snapshot reuse/cancellation/tamper rejection, and manifest-based copies
  without shared writable hardlinks. These tests use small temporary repositories, not the
  incident-sized 5,901-file tree.
- `real-lifecycle-benchmark.test.ts` drives the actual plugin host `apply`, DSH handlers, `HostAuth`
  HMAC signing, run-store writes, admission file lock and plugin journal: 20 lifecycle samples with
  12 materialized signed runs at a small incident-shaped metadata fixture, a held admission-lock
  responsiveness case, and a two-process scheduler/journal sanity run. It does not materialize the
  5,901-file tree, 2,149/10,000 runs or a multi-process full lifecycle.

What is not executed at HEAD (full acceptance remains open: tasks 1.4, 1.5, 5.1, 5.2, 5.4):

- No complete automated acceptance replay across the full matrix and the whole
  `agent/created → agent/pre-step → tools/pre-execute → tools/execute → tools/result → next pre-step
  → agent/turn-stopping` lifecycle under real blocked workers, held locks for 5 s/60 s/10 min, slow
  Git/digest/snapshot/journal, crash injection at every boundary or a multi-hour soak. Handler spans
  are unit-checked with a fake clock in `handler-spans.test.ts`, and the real-host benchmark drives
  the lifecycle at a small materialized workload with one held admission lock; neither is the full
  matrix.
- No real 5,901-file / 62.8 MB snapshot copy, no incident-sized slow-Git/slow-journal scenario, no
  multi-process full lifecycle or crash/restart injection, and no 100,000-run or multi-hour run.
  The `workflows start/resume/cancel` submitted receipt is asserted in tool and mutation-receipt
  tests; the real-host benchmark does not measure the full review preparation/activation path.
- The runtime modules are not wired into the host: `submitRuntimeEvent` is a no-op, the host rule
  reducer is absent and `HostRuntimeBridge` is imported only as a type, so runtime events, durable
  projections, runtime guarded execution and lease-epoch fencing do not drive live gates. The shadow
  observer, owner-intake retry queue and protected executor have no live host call sites: live
  owner-intake protected-gate wiring was attempted and reverted after P0 review findings, so the
  module remains isolated. The mutation receipt API route and client helpers/view projection exist,
  but the UI view is not mounted. The shadow differential observer and fail-closed downgrade
  assessment (tasks 1.6, 5.3), multi-process leases (2.10), durable owner-intake retry (2.8) and
  duplicate-start/cancellation hardening (4.5) are verified at module, queue or host-test level,
  not as part of this benchmark.
- The incremental worktree index and immutable snapshot cache are integrated into review-preparation
  helpers and tested on small temporary repositories. The dependency-graph/prewarm orchestrator
  (`host/review/dependency-preparation.ts`, adapted by `host/review/host-preparation.ts`) is wired
  into the live review-start path with fallback freshness rechecks and awaited cancellation cleanup,
  and a checked task triggers low-priority prewarm of shared index/history only (tasks 6.4–6.7
  checked). Integrating the incremental index/digest engine and content-addressed snapshot pipeline
  into review preparation remains open (tasks 6.2, 6.3). The host-preparation wiring test exercises
  this path in a real host fixture, not the full acceptance matrix.
- The synthetic gate and the real-host lifecycle benchmark run inside `pnpm test`, but neither is
  evidence for the full-lifecycle acceptance scenario; do not mark that scenario passed from them.

## Full-lifecycle acceptance scenario (planned)

Run with Workflows' live plugin off in a throwaway profile and workspace (never the live desktop
profile), then assert:

1. **Load shapes.** 0, 12, 2,149 and 10,000 signed synthetic runs (~52 MB of events; 100,000 in the
   design matrix), cold/warm/stale/corrupt signed snapshots, 1/4/8/16/32 sessions and 2–4 host
   processes sharing a workspace.
2. **Incident trees.** A 5,901-file / 62.8 MB dirty/untracked worktree and the one-file snapshot
   with a large dirty tree and slow `worktreeDigest`.
3. **Faults.** Held admission, run, execution, publication and journal locks for 5 s, 60 s and
   10 min; slow Git, digest, snapshot, journal, recovery and publication; concurrent external
   writes; Stop; corrupt HMAC; crash/restart at each lifecycle boundary; a multi-hour soak.
4. **Lifecycle.** 16 sessions running `agent/created → agent/pre-step → tools/pre-execute →
   tools/execute → tools/result → next pre-step → agent/turn-stopping`, plus `workflows
   start/resume/cancel`, review preparation and activation, evidence, gates, review/recovery and
   due dispatch; all independent due lanes start concurrently.
5. **Pass criteria.**
   - Every ordinary handler reports own work within its budget (p50/p95/p99/max and hard ceiling)
     while background work and locks stay held; ordinary tools, prompt and status proceed; the Stop
     acknowledgement does not wait for the worker.
   - Protected operations return immediate structured `PENDING`/`DENY` on stale or unproven
     authority and execute no side effect; after catch-up each trigger and gate fires exactly once;
     no duplicate reviewer or run, lost mandatory event, partial snapshot, lost evidence or weakened
     review; Stop prevents late activation and mutation; submitted versus accepted receipts stay
     truthful through crash and restart.
   - The SLO gate passes on all phases and full-run budgets, with provider time reported separately;
     baseline comparison and integrity counters pass. Any SLO regression or integrity failure blocks
     acceptance, and release validation must not skip the benchmark.
