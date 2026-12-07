# Tasks

## 1. Workflows watcher archive exclusion (`packages/plugin-workflows/src/host/fs-change.ts`, `packages/plugin-workflows/test/fs-change.test.ts`)

- [x] 1.1 Verify the corrected watcher: `snapshot()` never recurses into `openspec/changes/archive` and never hashes archived files, and it adds one synthetic entry per archived change directory so a move into the archive emits one `created` event for `openspec/changes/archive/<name>`.
- [x] 1.2 Keep the active-tree create, modify, and delete coverage and the archived-file no-event case; add the move test that asserts exactly one archive event and no event for archived files.
- [x] 1.3 Add the end-to-end check that the emitted archive path matches the `openspec-change-archived` trigger filter (`openspec/changes/archive/**`, created-or-modified), and run `pnpm exec vitest run packages/plugin-workflows/test/fs-change.test.ts`.

## 2. Hindsight export failure backoff (`packages/plugin-hindsight/src/host/export-scheduler.ts`, `packages/plugin-hindsight/test/export-scheduler.test.ts`, `packages/plugin-hindsight/src/host/export-config.ts`, `packages/plugin-hindsight/src/host/index.ts`, `packages/plugin-hindsight/test/export-cleanup.test.ts`, `packages/plugin-hindsight/test/export-end-to-end.test.ts`, `packages/plugin-hindsight/test/export-config.test.ts`)

- [x] 2.1 Add the failure count and the next allowed attempt time to the scheduler; set the minimum cooldown after `outcome: "failed"`, double it on consecutive failures, cap it at the maximum, and reset it after a successful cycle. Interval and idle triggers return `undefined` during the cooldown; dispose still runs the final cycle.
- [x] 2.2 Add `minBackoffMs`/`maxBackoffMs` to `ExportConfig`, resolve them (the minimum capped by an explicit maximum), and pass the resolved values from `index.ts` to the scheduler; the defaults are five minutes and one hour.
- [x] 2.3 Add tests for the cooldown, the growth, the cap, the reset after success, and the dispose bypass. The test file imports `lib`, so it runs after the build in 4.1.

## 3. Host profile and upstream report (`mode: read`, `.dsh/workflows/drafts/reduce-host-load-under-parallel-sessions/`)

- [x] 3.1 Record the profile limitation: the packaged Electron Desktop strips `NODE_OPTIONS`, so a verified CPU profile of it is unavailable, and the `pnpm dev` host method is unverified. Capture the measured evidence (host CPU 20.2 s per 20 s at six sessions, step gaps 26 s p50 and 179 s p90, read of a 1.4 KB file 209 s); a controlled one-versus-four measurement needs the owner to pause sessions.
- [x] 3.2 Record the upstream report boundary: function names, package-relative paths, session count, and aggregate timings are allowed; absolute local paths, raw profiles, credentials, and session text are not. File the upstream issue only with owner approval.

## 4. Serial integration (serial, `resource:build`)

- [x] 4.1 Run `pnpm build` and `pnpm gen`, then `pnpm exec vitest run packages/plugin-workflows/test/fs-change.test.ts packages/plugin-hindsight/test/export-scheduler.test.ts packages/plugin-hindsight/test/export-config.test.ts` (the Hindsight tests import `lib`, so they must run after the build), then `pnpm gen:check`.
- [x] 4.2 Run `pnpm validate:repo` plus the three narrow suites; the full `pnpm check` is the release gate, not this plugin-only handoff.
- [x] 4.3 Record the before measurement and the after limitation (the running Desktop host loads the installed setup) in the draft directory, then update the spec delta and this task list if a measurement changes the plan.
