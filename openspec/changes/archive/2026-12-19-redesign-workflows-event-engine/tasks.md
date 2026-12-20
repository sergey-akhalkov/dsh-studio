# Tasks

## 1. Event fast lane (stage 2 first slice)

- [x] 1.1 Add the observational fast lane in `recordNow` for events with no matching active definition, preserving write involvement, shadow trigger evaluation and journaling; verify with a regression test that an unmatched `tools/result` completes while the admission lock is held.
- [x] 1.2 Verify an installed active `tool.result` definition still takes the serialized slow path; add a regression test.
- [x] 1.3 Verify the fast lane does not read run history or await recovery; add a fault-injection test with an unreadable/large run store.
- [x] 1.4 Update `AGENTS.md`, `docs/workflows.md`, `docs/contributing.md` and `docs/releasing.md` with the P0 freeze rule, full-lifecycle evidence requirement, latency budgets and prohibition on bypassing release validation; verify `pnpm validate:repo` and Markdown formatting.
- [x] 1.5 Add a release-workflow guard test asserting the validate job has no skip condition and publication requires a successful gate; verify `scripts/test/release-workflow.test.ts`.

## Workflow follow-up

- Future engine migration (separate change, not part of 7.7.0): transactional operational state (SQLite/embedded candidate), background worker for history/recovery/Git/review/UI projection, per-event sequence boundaries replacing `pendingObservations`, bounded isolated gate reads and idempotent saga recovery with lease/generation fencing.
- Build the full isolated multi-session load matrix (0/100/1553/2149/10000 runs, 1/4/8/16 sessions, slow journal, held admission, Stop, crash points) before that migration.
- Archive this change after review approval and release minor 7.7.0 through the restored full CI gate; keep Workflows disabled until the follow-up acceptance passes.
