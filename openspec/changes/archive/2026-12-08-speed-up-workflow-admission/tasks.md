# Tasks

## 1. Memoize the run snapshot

- [x] 1.1 Add the store revision in `src/host/runs.ts`, bumped by `writeRun`, `writeRunSync`, and
      `pruneRuns`, and serve a stable authenticated snapshot from it in `src/host/index.ts`
      (`stableRunsCached`).
- [x] 1.2 Route the event-time reads through the cache: `recordNow`'s not-applicable completion and
      the turn-close `stableRuns` call.
- [x] 1.3 Adapt the one test that counted exact store reads (`test/host-wiring.test.ts`, "leaves a
      completed verify run closed when the stop lands inside the turn-close reopen write"): the
      reopen's re-read is the first read after the close, not the third.
- [x] 1.4 Report listing completeness from the run store: only `ENOENT` means absent history, an
      unreadable file marks the listing incomplete, and an incomplete listing is never memoized. The
      host-local revision is replaced by the per-workspace store revision.

## 2. Verify

- [x] 2.1 `pnpm build` and `pnpm gen`; host-wiring, gates, journal, runs, and recovery-completion
      suites: 420 passed, 0 failed, plus the new completeness case.
- [x] 2.2 Live e2e on the dev host, same session and tool set, before and after the rebuild: the
      journal append lag and the tool-call deltas are recorded in `design.md` under Measurements.
      Before: `tools/result` 12-41 s, `agent/pre-step` 84 s. After: 84-618 ms and 45-508 ms.
- [x] 2.3 Regression test: an unreadable stored run is reported as an incomplete listing, not as
      absence (`runs.test.ts`).

## Workflow follow-up

- Rebuild `lib`/vendor with `pnpm build` and `pnpm gen`, run the full gate, and archive after the
  review requirements.