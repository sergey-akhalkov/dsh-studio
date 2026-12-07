# Design

## Context

`recordNow` runs for every journal event. It called `stableKnownNow()`, which read and verified every
stored run to complete a deferred observational run whose trigger later evaluates `not-applicable`.
The store on this workspace holds 1,115 run files: `storedRuns` 689 ms, a plain `readFile` pass 3.1 s,
`listAuthenticatedRuns` 10,801 ms. `stableRuns` repeats the pass up to three times when a write lands
during it. The read runs under `acquireAdmission` - one lock per workspace - and `agent/pre-step`
awaits `record()`, so the cost serialized tool admissions across every live session.

## Decisions

### One snapshot per store revision

The host keeps the last stable authenticated snapshot per workspace and serves it while the store
revision is unchanged. A snapshot read while the store moves is never memoized; the existing
`stable` flag still refuses to act on an unstable read.

### The revision lives in the run store, not in the host

Every durable mutation goes through `writeRun` (also reached by the host's `writeCommit`) or
`writeRunSync`, and removals through `pruneRuns`. Those three bump the revision, so a snapshot is
invalidated by any writer, including tests and a reload that seeds runs directly. A host-local
counter missed those writers - the first implementation did, and five turn-close tests failed with
a stale snapshot.

### Only event-time reads use the cache

The destructive and authority-sensitive paths keep their fresh reads: `readAuthenticatedRun` inside
`persistRunLocked`, the not-applicable completion's own re-read under the run lock, and the archive
authorization. The sweep and removal paths are untouched.

## Measurements

Same dev host, same workspace, one plugin rebuild apart. Journal append lag is the direct signal:
the workflows journal row is appended after `recordNow` returns, so the lag covers the queue wait
plus the observation work.

| Signal | Before (n) | After (n) |
| --- | --- | --- |
| `tools/result` journal append lag | 12,178 / 30,533 / 41,149 ms (3) | 84 / 397 / 550 / 618 ms (4) |
| `agent/pre-step` journal append lag | 84,333 ms (1) | 45 / 508 ms (2) |
| `tools/pre-execute` journal append lag | 33 - 527 ms (4) | 132 - 767 ms (3) |
| tool call `read` | 92,661 ms (1 sampled) | 57 / 377 ms |
| tool call `grep` | 78,738 / 96,107 / 132,792 / 207,633 ms | 572 ms |
| tool call `edit` | not sampled | 219 ms |
| tool call `glob` | 12,013 ms | 1,221 ms |

Every sampled `read`/`edit`/`glob`/`pwsh` call after the reload finished in under 2.5 s except the
`pnpm build` call itself (55.7 s of real work) and one `job_output` wait (173 s, expected).

## Risks / Trade-offs

- A store write by another process is invisible until this host writes itself. The dev host is the
  only writer of the workspace store, and a stale snapshot only delays a not-applicable completion
  or a capacity decision by one event; it never authorizes a removal.
- One parsed snapshot per workspace stays resident (about 2 MB here) and is replaced on the next
  store write.
- Tests that count exact store reads now count the cached read; one assertion was updated.

## Open Questions

The DSH engine's own per-step barriers (session flush, workspace-change recorder) were not
instrumented. Residual latency they add is out of this change's scope and still unmeasured.
## Review response (round 1)

The integration review returned FINDINGS. What changed:

- **P0, cached incomplete listing.** A single transient read error made a stored run read as absent, and
  the cache then served that incomplete list as stable for several events, so a close could miss an
  open step. `listAuthenticatedRunsReporting` now reports completeness: only `ENOENT` means absent
  history, a readable-but-invalid file is a permanent skip, and any other read error marks the listing
  incomplete. `stableRuns` retries and returns `stable: false` for an incomplete listing, and the
  cache memoizes only a stable one. Covered by a new `runs.test.ts` case.
- **P1, store write during the read.** `stableRuns` compared a host-local counter, so a direct
  `writeRunSync` could change the store while the snapshot still claimed `stable: true`. The read now
  compares the store revision per workspace, and the host-local `storeRevision` counter is gone.
- **P1, one workspace invalidating every cache.** The revision is a per-workspace map, so a write in
  one workspace no longer forces another workspace to re-read its history.
- **P1, the change could not be archived.** `.openspec.yaml` now carries `skip_specs: true`, matching
  the sibling worktrees change.
- **P1, no task-review PASS records.** Open: the change is not archived, and the task-review runs are
  still required before archiving.
## Reproducing the measurement

1. Decode the session log: split `session.v4.jsonl.zstd` on the frame magic `28 B5 2F FD`,
   `zstdDecompressSync` each frame, keep the first `tool/result` per call id, and compute `tool/result.time - tool/call.time` for that id.
2. Poll `.dsh/workflows/events/*.jsonl` every 150 ms, record when a new line appears, and subtract the
   line's own `at`: that lag covers the admission queue plus `recordNow`.
3. The store read cost is reproducible without the host:
   `await listAuthenticatedRuns(workspace, await HostAuth.load())` over 1,115 files takes about 10.8 s on this
   machine (readdir+stat 689 ms, plain reads 3.1 s, per-file realpath and HMAC the rest).
## Review response (round 2)

- **P0, one workspace under two drive-letter cases.** The revision map was keyed by the raw path, so
  `V:\probe` and `v:\probe` were two keys while `sameWorkspace` treated them as one directory: a write
  under one spelling left the reader's cache warm. One canonical key (separators, trailing slash, and
  on Windows the case) now backs both the comparison and the revision. Covered by a Windows-only
  `runs.test.ts` case.
- **P0, a successful final read was discarded.** The last attempt always returned `stable: false`, and
  the close skips its obligation check on an unstable snapshot, so three transient errors followed by
  a good read passed the close without the gate. Every attempt, the last one included, is now checked
  for completeness and an unchanged revision; only a genuinely unreadable store stays unstable.
- **P1, capacity admitted from an unverified listing.** `startRun` counted live runs without checking
  `stable`, so a listing that missed a file could admit one run too many. An unstable snapshot now
  counts as at the limit and defers the start to the next event.
- **P1, no task-review PASS records.** The task-review runs for both sections are the remaining step
  before archiving; the change is not archived.

## Review response (round 3)

- **P0, a suppressed start dropped the turn's obligation.** Treating an unstable listing as "at the
  limit" refused the verify start on a transient read error, and the close never re-admitted it, so a
  code-writing turn could close without the verification. Reverted: an unstable listing still admits
  the start; the obligation is never dropped by a false capacity refusal.
- **P1, capacity from an unverified listing.** Accepted as hardening: the opposite overshoot is the
  lesser cost, and the class needs a follow-up issue rather than blocking this change. The
  completeness retry (four checked attempts) narrows the window.
- **P1, docs drift.** The formula is now `tool/result.time - tool/call.time`, the store measurement
  awaits `HostAuth.load()`, and the paired `grep` sample (572 ms) is in the table.
- **P1, task-review records.** Closed: `pnpm reviews:check --change speed-up-workflow-admission`
  reports task-review PASS 7/7, archive-ready.
- **P1, shared snapshot array.** The close copies the snapshot array before settling it, so a cached
  snapshot is never mutated by a rejected write.
- **P1, listing/stat failures.** A throwing listing is an incomplete read inside the retry loop
  instead of aborting the observation.
- **P1, cache key spelling.** The snapshot cache uses the same normalized workspace key as the
  revision, so two drive-letter spellings share one snapshot.

## Review response (round 4)

PASS. The single remaining finding is the accepted capacity hardening recorded above; the obligation
path is unchanged by it, so no further code change belongs to this round.

