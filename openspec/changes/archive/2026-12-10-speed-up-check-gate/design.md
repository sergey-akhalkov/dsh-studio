# Design

## Context

The measured Windows host has four physical cores and eight logical processors. Vitest caps the
pool at four workers, matching the four-core CI runner. Two archived changes record single-worker
gate passes. The saved integration log identifies two `host-wiring.test.ts` cases that failed with
`the host did not settle in time` while checking run admission at capacity.

The December 1 full report recorded 1,089 seconds of summed file time over 1,136 seconds of wall
time. Under load, even the same `workflows-parity.test.ts` file took 78.8 and 139.3 seconds three
minutes apart. The December 8 observation of 52 minutes is a lower bound for an unfinished test
phase. Comparisons need the same command, clock, worker settings, and comparable host load.

A seven-process Git fixture took 2.255 seconds on the loaded host. Initialization, three config
writes, staging, and committing accounted for about 1.7 seconds before the first worktree was
created. Separately, composition validation passed in 16 seconds. Installer validation failed
after 625 seconds when `serveFixtures` returned `http://127.0.0.1:/archives/a.tgz`.

## Goals / Non-Goals

**Goals:**

- Make a full gate pass at the configured worker cap with its existing coverage.
- Reduce repeated Git setup and warm typecheck time, and measure each with its existing command.
- Make the two expensive validators independently selectable locally and reliable when run for release.

**Non-Goals:**

- Changing product behavior beyond the cross-session resume guard the timing failure exposes, OpenSpec`n  capabilities, dependencies, test discovery, or the DSH matrix.
- Tuning Defender, changing Git precedence on `PATH`, or enforcing one gate at a time. These are
  owner-controlled machine choices.

## Decisions

1. **Keep the configured worker cap.** Run the gate with `VITEST_MAX_WORKERS` unset. Start with the
   two recorded capacity failures in `packages/plugin-workflows/test/host-wiring.test.ts`. Make
   startup and admission completion observable in the test fixture, and exercise the capacity
   boundary with the smallest run set that proves it. Preserve the assertions for ordinary-run
   suppression and review admission. Reproduce failures with other files in the same Vitest pool.
   Keep the global timeouts and retry setting. Use zero retries for focused stability checks. The
   checkpoint fixture also keeps production honest: the resume map in the goal-continuity handler is
   module-wide while a start belongs to one session, so it is keyed by session and child handle and a
   start reads and removes only its own session's entry; two sessions that use the same child handle
   therefore keep their own reacquired root.

2. **Copy the repository before linking worktrees.** Start with `routes.test.ts`. Its `initRepo`
   creates the same committed tree as the existing branch-specific template in `git.test.ts`.
   Reuse that setup and the lazy initialization pattern in `host-wiring.test.ts`. For each distinct
   repeated fixture, cache its base within the suite or worker, including its initial branch, local
   config, seed files, and committed or unborn HEAD. Copy the full directory, including `.git`,
   into a fresh case directory with timestamps preserved. Run case-specific commits, worktree adds,
   locks, and dirty-tree setup against the copy. A linked worktree records checkout paths, so the
   cached base must contain no linked worktrees. Register template and copy roots with the existing
   cleanup hooks, including failed setup attempts.

3. **Shorten the local aggregate at the script boundary.** Set `validate` to
   `pnpm check && pnpm gen:check && pnpm validate:repo`. Keep `check` in its existing order of
   typecheck, lint, build, and tests. The release procedure calls `pnpm validate:composition` and
   `pnpm validate:installer` explicitly. Both Windows workflows already do this for each DSH matrix
   entry. The existing commands cover all three uses without another wrapper or CI change.

4. **Give the no-emit project its own cache.** In `tsconfig.check.json`, enable `incremental` and
   set `tsBuildInfoFile` to `.tmp/tsconfig.check.tsbuildinfo`, an ignored, checkout-local path
   separate from `tsc -b` metadata. Keep the existing compiler checks and include patterns for
   source, tests, scripts, and `vitest.config.ts`. A clean checkout performs a full first check.
   Subsequent checks can reuse compiler state without emitting JavaScript or declarations.

5. **Publish a complete port from the listening child.** Keep the child server because the installer
   uses `spawnSync`. In the `listen` callback, write the OS-assigned port to a sibling temporary
   file, close it, then rename it to the unique `PORT_FILE`. The parent keeps its bounded startup
   wait and accepts only decimal digits representing a port from 1 through 65535. On timeout or
   invalid content, stop the child and report a fixture startup error before invoking the installer.
   File existence currently races the write. Atomic publication also prevents a partial but
   numerically valid port from being accepted.

## Risk posture

The goal-continuity start and exit handlers run in one process for every session that shares it, so
the only cross-session state is the pending-resume map, the settled-root records, and the durable
lane-root store. Losing a session's pending resume is a P1: the reservation stays blocked in the store,
and a later start of that session does not reclaim it because the start only consumes a pending resume
entry. The operator clears the stale entry in `<git-common-dir>/.dsh/lane-roots.json` after checking
that its `callId` belongs to the settled session and that no live child names that root; no code path
hands the root to another session. A record written before this change names no session, so a scoped
read treats it as unreadable and refuses the resume instead of trusting an unknown owner. The supported identity is the runtime's: session ids and tool call ids are unique, and a child handle
names one child within its parent session. The harness deliberately duplicates a handle and a call id
across sessions to stress the store, so the remaining duplicate-identity interleavings are recorded as
hardening (P1), not as P0: every store lookup keys the known pair, and a cache hit is no longer
authoritative (the handle-keyed settled-root cache is gone). A failed tool call only releases a
reservation it created: a resume's pending entry is matched by sender and call id, and the root is
freed under the recorded owner. Handing one session's root to another session is a P0 and
must be reproduced before it blocks a round. This change keys both the resume map and the settled-root
records by session and child handle, and leaves the lane-root store format unchanged; P1 findings
about fixture documentation or measurement gaps are recorded and accepted instead of reopening a
reviewed lane.
## Risks / Trade-offs

- [A retry masks a timing failure] → Run affected files together at the configured cap several
  times with retries disabled. Keep the normal gate settings for integration.
- [A fixture copy changes Git behavior or leaks state] → Preserve each seed's branch and commit
  history, then mutate one copy and inspect the other copy and template for changes.
- [Local release coverage drifts after the script split] → List both standalone commands in the
  release procedure and check them against the validation and tag workflows.
- [Load variation obscures a speedup] → Pair before-and-after `pnpm test:runtime` measurements and
  record cold and warm typechecks separately. Keep the existing 360-second per-file budget.
