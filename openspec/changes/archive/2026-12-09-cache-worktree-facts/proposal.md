# Proposal

## Why

Every tool admission reads the full repository worktree facts for the read-only policy guard. On this
repository that means up to four nested-checkout walks per facts read (the whole checkout tree,
ignored directories included), and the same facts are re-read on the very next tool a second later.
The measured per-tool cost is about 36 seconds; the worktree data itself changes only when a checkout
is created, removed, or resumed.

## What Changes

- Cache the full `RepositoryFacts` per workspace in the plugin's `trackedRepository` choke point
  (`packages/plugin-worktrees/src/host/index.ts:276`) with a short TTL.
- Invalidate the cache on the plugin's own create/remove/resume paths and on the known-checkout
  refresh, so a topology change is never served from the cache.
- Keep every destructive read fresh: `readCandidateWorktree`, the delete re-validation, and the
  removal snapshot comparison are unchanged.
- Add tests for cache reuse, invalidation, TTL expiry, and the fresh destructive path.
- Add a live end-to-end task that measures per-tool latency on the dev host before and after the
  change, so the effect is observed rather than inferred from unit tests.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The destructive removal safety requirements already demand a fresh inventory and fresh
conditions immediately before removal; this change does not relax them.

## Impact

- `packages/plugin-worktrees/src/host/index.ts`: the cache and its invalidation.
- `packages/plugin-worktrees/test/`: cache and destructive-path tests.
- Generated `lib/**` and the vendored setup copy are rebuilt by `pnpm build` and `pnpm gen`.
- No public API, route, or configuration change. The TTL is an internal constant, not a user knob.
