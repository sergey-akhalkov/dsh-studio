# Tasks

## 1. Event fast lane (stage 2 first slice)

- [x] 1.1 Add the observational fast lane in `recordNow` for events with no matching active definition, preserving write involvement, shadow trigger evaluation and journaling; verify with a regression test that an unmatched `tools/result` completes while the admission lock is held.
- [x] 1.2 Verify an installed active `tool.result` definition still takes the serialized slow path; add a regression test.
- [ ] 1.3 Verify the fast lane does not read run history or await recovery; add a fault-injection test with an unreadable/large run store.
- [x] 1.4 Update `AGENTS.md`, `docs/workflows.md`, `docs/contributing.md` and `docs/releasing.md` with the P0 freeze rule, full-lifecycle evidence requirement, latency budgets and prohibition on bypassing release validation; verify `pnpm validate:repo` and Markdown formatting.
- [x] 1.5 Add a release-workflow guard test asserting the validate job has no skip condition and publication requires a successful gate; verify `scripts/test/release-workflow.test.ts`.

## 2. Full 7.7.0 redesign (remaining, do not release before complete)

- [ ] 2.1 Build an isolated multi-session load/repro harness (0/100/1553/2149/10000 runs, 1/4/8/16 sessions, held admission, slow journal, Stop) and record baseline vs fixed latency.
- [ ] 2.2 Introduce transactional operational state (SQLite/embedded candidate) for runs, steps, obligations, trigger keys, review claims, inbox/outbox and session state with migration and signature verification.
- [ ] 2.3 Move history verification, recovery, Git/digest/snapshot, review execution and UI projection into a background worker independent of DSH event handlers.
- [ ] 2.4 Replace `pendingObservations` coarse wait with per-event sequence boundaries so gates wait only for relevant predecessors.
- [ ] 2.5 Move archive/merge/goal/review/turn-close gates onto bounded isolated state reads with clear per-action refusals; ordinary tools stay unaffected by gate/store failures.
- [ ] 2.6 Implement idempotent saga recovery, lease/generation fencing for late results, absolute Stop priority and crash reconciliation.
- [ ] 2.7 Run the full acceptance matrix on an isolated Windows stand with Workflows disabled, 7.6.3 and 7.7.0; archive the change, update instructions and release minor 7.7.0 through the restored full CI gate.
