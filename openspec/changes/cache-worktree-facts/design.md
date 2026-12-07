# Design

## Context

See `proposal.md` - Why. The plugin-worktrees host reads the full repository facts (`RepositoryFacts`)
through `trackedRepository` (`packages/plugin-worktrees/src/host/index.ts:276`) on every tool
admission for the read-only policy guard. `readRepository` lists the checkouts through the cheap
`git worktree list`, then reads each checkout with `readWorktree`, which runs up to four nested-checkout
walks (`readNestedCheckouts`) plus the flagged, status, and ignored reads. On this repository that is
about 36 seconds per tool.

The destructive path is separate: `readCandidateWorktree` re-reads one checkout immediately before a
removal, and the delete re-validation compares snapshots. The current spec already requires that fresh
read.

## Goals / Non-Goals

**Goals:**

- Stop re-reading unchanged repository facts for the read-only guard and status display.
- Keep every destructive decision on a fresh read.
- No public API, route, or configuration change.

**Non-Goals:**

- Changing `readNestedCheckouts`, pruning ignored directories, or weakening the removal safety.
- The model, review, or browser latency outside this plugin.

## Decisions

### The cache lives in `trackedRepository`

`trackedRepository` is the single choke point every read-only facts consumer already goes through
(the policy guard, the status/overview routes). The removal functions (`readCandidateWorktree`, the
delete re-validation) do not call it, so they stay fresh without extra code. Alternative: cache inside
`readRepository` itself, which is also reachable from the destructive paths - rejected.

### TTL plus own-mutation invalidation

The cache holds the facts per workspace for a 30-second TTL (an internal constant). A 2-second TTL
would expire between most tool calls, because the model's own thinking gaps are seconds, and every
tool would pay the full read again. The plugin's own create, remove, and resume paths clear the
entry, the known-checkout refresh clears it when the checkout set changes, and the automatic sweep's
initial plan reads fresh facts on its own path. Alternative: only the watcher-driven invalidation,
which is more code for the same effective freshness window.

### The destructive path is untouched

`readCandidateWorktree`, the delete re-validation, and the removal snapshot comparison keep their
fresh reads. The cache must never feed a removal decision.

### The key is the workspace

The facts are keyed by the workspace path; the entry stores the facts and the read time. The map is
bounded by the workspaces the Host serves; a small TTL keeps memory flat.

## Risks / Trade-offs

- An external `git worktree` change (a shell command, another Host) inside the TTL is invisible to
  the read-only guard and status for up to thirty seconds -> the TTL is bounded, and every sweep
  plan read and every destructive decision re-reads fresh, so no removal can act on the stale view.

## Risk posture

- A stale read-only view (the panel, the policy guard) for up to 30 seconds is acceptable: it can
  show a checkout that already moved, but it cannot remove anything.
- A stale automatic-sweep candidate is NOT acceptable: the sweep plan reads fresh facts, and the
  removal decision keeps its own fresh `readCandidateWorktree`.
- Any removal or re-validation that reads the cache is a P0 defect; the fix is to bypass the cache,
  not to shorten the TTL.
- The tests must drive a fake clock; a real 2-second sleep in a test is a timing flake -> the cache
  takes the clock from the options.
- The memory of a cached `RepositoryFacts` per workspace -> a few MB bounded by the workspace count
  and the TTL.

## Measured finding (live dev host, 2026-12-07)

This cache is not on the tool-admission path. `trackedRepository` is wired to the HTTP routes
(`index.ts:879` -> `routes.ts:578`), and `agent/pre-step` only fires an un-awaited `identify()`
(`index.ts:1298`). The measured per-tool stall came from `plugin-workflows`, which read and
HMAC-verified the whole run store on every journal event while holding the workspace admission lock:
`agent/pre-step` journal append lag was 84.3 s before that fix and 22-508 ms after it, and
`tools/result` went from 12-41 s to 84-618 ms. The fix is `speed-up-workflow-admission`.

The worktrees cache stays as a display/route optimization. It must not be credited with a tool-latency
win, and the after value for task 2.2 has to be measured on the list route this cache serves.
