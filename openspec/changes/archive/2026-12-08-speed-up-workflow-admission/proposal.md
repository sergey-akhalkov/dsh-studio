# Proposal

## Why

Every workflow journal event (`agent/pre-step`, `tools/result`, `agent/turn-stopping`) read and
HMAC-verified the whole run store before it could act: 1,115 run files / 1.71 MB on this workspace.
Measured on the live dev host: directory listing 689 ms, plain reads 3.1 s, `listAuthenticatedRuns`
(per-file realpath + parse + signature) 10,801 ms, with `stableRuns` retrying the pass up to three
times. The read holds the workspace-wide admission lock and `agent/pre-step` awaits it, so one
session's observation stalls every other session's tool admission. Live journal append lag before
the fix: `tools/result` 12.2 s / 30.5 s / 41.1 s, `agent/pre-step` 84.3 s.

## What Changes

- Memoize the authenticated run snapshot per workspace in the workflows host, keyed by a run-store
  revision.
- Bump that revision on every durable run write or removal (`writeRun`, `writeRunSync`, `pruneRuns`)
  so a snapshot is served only while nothing was written after it.
- Use the memoized snapshot at the two event-time reads: `recordNow`'s not-applicable completion and
  the turn-close snapshot.
- No public API, route, configuration, or run-file format change.

## Impact

- `packages/plugin-workflows/src/host/index.ts`: the cache and its two call sites.
- `packages/plugin-workflows/src/host/runs.ts`: the store revision.
- `packages/plugin-workflows/test/host-wiring.test.ts`: one test counted the exact number of store
  reads; the reopen's re-read is now the first read after the close, not the third.
- Generated `lib/**` and the vendored setup copy are rebuilt by `pnpm build` and `pnpm gen`.