# Measurements and verification evidence

Implementation revision: initial diagnostics in `8c358f4bf`; review-hardening fixes on
`lane/review-latency` after merging main (see the latest lane commit).
All measurements ran in the lane worktree on Windows with Node 24 using the configured Vitest
worker pool and throwaway temporary Git workspaces / `DSH_HOME` only.

## Admission measurement (tasks 1.7 and 1.8)

Test: `packages/plugin-workflows/test/review-host.test.ts` —
`measures request-to-admission on equivalent small and large authenticated histories`.
It exercises the real Host tool start path through tool confirmation, shared admission and the
winning review reservation, with a controlled 40 ms high-risk confirmation delay.

| History | Signed run records (including the started run) | Admission `admittedAt - requestedAt` |
| --- | --- | --- |
| small | 1 | 138 ms (repeat 57 ms) |
| large | 1,554 (1,553 filler records + the started run) | 10,797 ms (repeat 4,400 ms) |

The fixture records and the phase timestamps are read from the authenticated run. The reusable
preparation and revision recheck pattern is the one already landed on main in `72c31fa26` and
`c8ff1dc93` (not rewritten here); the guard tests in the same suite cover one persisted winner
for two concurrent starts, Stop during pre-admission confirmation, and the existing live
partial-overlap / resume suites cover interrupted candidates and independent units.

## Snapshot fallback workload (tasks 1.15 and 1.16)

Repeatable harness: `packages/plugin-workflows/test/review-latency-measurement.test.ts`.

| Outcome | Starts |
| --- | --- |
| safe frozen `snapshot` | 20 |
| `unmerged-index` | 5 |
| `repo-root` | 2 |
| `scratch-ignore` | 2 |
| `thread-context` | 2 |
| total isolated starts | 31 |

Classification: `unmerged-index` (5) is a required protective refusal — the real index stayed
unchanged and guarded live mode is mandatory; `repo-root`, `scratch-ignore`, and
`thread-context` (6) are required protective refusals for unusable roots/scratch or an unprovable
thread baseline. Confirmed builder defects reproduced: **0**. Unconfirmed failures: **0**.
Because no builder defect was reproducible, no speculative builder correction or reduction claim
is made; the mandatory guarded-live fixture and the optional-thread-restore/unborn-repository
snapshot fixtures remain in `review-snapshot.test.ts`.

## Completion latency acceptance (tasks 1.32 and 1.42)

Test: `packages/plugin-workflows/test/review-host.test.ts` —
`measures at least 20 durable completions from the final approval publication`.
The revised acceptance starts 20 real Host task-review runs on 20 changes (two checked tasks
each) with controlled reviewer `PASS` outcomes, waits for their accepted review records and
portable task-A approvals, then atomically publishes each final task-B portable approval after
an independent 20 ms controlled verification delay. Wall clock starts at that atomic rename and
ends at the durable observer event for the completed run; any missing settlement fails the run.

| Count | Median | Nearest-rank P95 | Max | Missing settlements |
| --- | --- | --- | --- | --- |
| 20 | 553 ms (joint-run repeat 338 ms) | 1,149 ms (repeat 416 ms) | 2,469 ms (repeat 869 ms) | 0 |

Actual representative mode/fallback distribution: `snapshot` 20, `live` 0, fallback categories 0.
Nearest-rank P95 is 1,149 ms, below the 5,000 ms target; every eligible coverage step settled.
The 31-start snapshot classification table above remains a forced regression fixture set,
separate from this representative acceptance workload.

## Activation and boundary counts (task 1.41)

- Two simultaneous starts of the same unit: one persisted run and one reviewer activation
  (`admits one winner for two concurrent starts of the same unit`).
- Recovered authoritative current `PASS` with current coverage: completed with zero provider
  activations (`settles a published record and current coverage after a crash with zero activations`).
- Guarded live mutation / edit-and-restore: existing `review-host.test.ts` live-fallback
  `reviewed-inputs-changed` cases and `review.test.ts` mutation-guard cases retain no `PASS` or
  new portable approval (run in the task 1.40 combined suite).
- Stop during admission: no run committed and no reviewer activated
  (`commits no run when the user stops during pre-admission confirmation`).
- Real Host start diagnostics: safe snapshot records `snapshot` with no fallback category;
  a real unmerged index records `live` + `unmerged-index` before verdict and after settlement;
  tampering the signed run removes diagnostics from the live route and makes status reject the
  unauthenticated file (`real review diagnostic paths and recovery completion`).
- Recovery completion without turn close: a recovered pending coverage run settles from the
  approval watcher (20 ms+ debounce) with zero activations and preserved session
  (`settles recovered coverage when the final approval arrives without a turn close`).

## Checks

- `pnpm exec openspec validate reduce-review-start-latency --strict` — exit 0, change valid.
- `pnpm design:mockups:check reduce-review-start-latency` — exit 0, records no mockup.
- `pnpm build` — exit 0 (29 workspace packages, 10 client bundles).
- `pnpm gen` — exit 0; `pnpm gen:check` — exit 0 (962 generated files match);
  `pnpm validate:repo` — exit 0 (2,279 files scanned, no problems).
- Narrow suites: tools/projection/api/review-status/review-panel-view/client/review-snapshot/
  recovery-completion passed after the change; red evidence against `8c358f4~1` source showed 12
  new failures (tools 2, projection 2, api 1, review-status 2, review-panel-view 1, client 1,
  recovery-completion 3) before restoring green source.
- Combined task 1.40 suite: 513 of 514 tests passed; the single failure is a 300 s timeout in
  the existing `review-host.test.ts` case “keeps a scoped integration obligation due while an
  earlier round reviews another worktree”. The same timeout reproduces with the baseline
  `077b7f0aa` source switched in temporarily, so it is not introduced by this lane; the remaining
  8 files and all other review-host cases pass. `review-restart`, `review-resume`, `evidence`,
  `client-reviews-panel`, `redact`, and `no-side-effects` together passed 131/131 tests.
- `pnpm typecheck` — `packages/plugin-workflows` has no errors; the repository-wide command still
  reports pre-existing errors in `packages/plugin-notifications/src/client/engine.ts:207`
  (unrelated to this change). The final full `pnpm check` (task 1.45) and review/archive work are
  intentionally left to the lead after live reviews settle.
- Post-review hardening: the joint task 1.40 nine-file suite passed **9 files, 524 tests** (exit 0)
  after the fixes; build/gen/gen:check/validate:repo and strict OpenSpec validation are green on
  the same tree. Admission measurement repeat: small 1 record 60 ms, large 1,554 records 5,073 ms.
- Hardening red evidence against `7b3477668~1` source (new tests left in place, then source
  restored from HEAD): 5 failures — section task replacement/deletion (old code returned
  `completed`), individual task identity change (old code returned `completed`), scheduler
  transaction barrier (`scheduler.publicationsBusy is not a function`), unprovable Git root
  (old code still produced a snapshot instead of `repo-root`), and multi-phase status reported the
  first completed review step instead of the executing step. The hardening commit is
  `7b3477668`; its new diagnostics/recovery watcher behavior is additionally covered by the
  real-Host tests recorded above.
