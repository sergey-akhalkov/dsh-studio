# Tasks

## 1. Cache the repository facts

- [x] 1.1 Add the per-workspace facts cache with the short TTL in `trackedRepository` (`src/host/index.ts:276`), keeping the known-checkout registration; verify the existing plugin-worktrees tests pass.
- [ ] 1.2 Clear the cache on the plugin's own create, remove, and resume paths and on `refreshKnownCheckouts`; verify with a test that a mutation is not served stale.
- [ ] 1.3 Test reuse (two reads, one `readRepository`), TTL expiry with a fake clock, and the destructive path (`readCandidateWorktree` stays fresh) in the plugin-worktrees suite.

## 2. Verify

- [ ] 2.1 Run `tsc`, the plugin-worktrees suite, and `pnpm build`; verify all green.
- [ ] 2.2 Live e2e on the dev host: in the same session, measure the per-tool time (tool/call -> tool/result in the session log) before and after the change, record both numbers in the change, and confirm a real worktree create/remove still behaves correctly; the task passes only when the after value drops materially. Measured 2026-12-07: this cache is off the tool-admission path - the observed per-tool drop came from `speed-up-workflow-admission`, so this task stays open until the list route itself is measured.

## Workflow follow-up

- Rebuild `lib`/vendor with `pnpm build` and `pnpm gen`, run the full gate, and archive after the review requirements.
