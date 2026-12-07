# Tasks

## 1. Cache the repository facts

- [x] 1.1 Add the per-workspace facts cache with the short TTL in `trackedRepository` (`src/host/index.ts:276`), keeping the known-checkout registration; verify the existing plugin-worktrees tests pass.
- [x] 1.2 Clear the cache on the plugin's own create, remove, and resume paths and on `refreshKnownCheckouts`; verify with a test that a mutation is not served stale.
- [x] 1.3 Test reuse (two reads, one `readRepository`), TTL expiry with a fake clock, and the destructive path (`readCandidateWorktree` stays fresh) in the plugin-worktrees suite.

## 2. Verify

- [x] 2.1 Run `tsc`, the plugin-worktrees suite, and `pnpm build`; verify all green.
- [ ] 2.2 Live e2e on the dev host: in the same session, measure the per-tool time (tool/call -> tool/result in the session log) before and after the change, record both numbers in the change, and confirm a real worktree create/remove still behaves correctly; the task passes only when the after value drops materially.

## Workflow follow-up

- Rebuild `lib`/vendor with `pnpm build` and `pnpm gen`, run the full gate, and archive after the review requirements.
