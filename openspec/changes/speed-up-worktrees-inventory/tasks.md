# Tasks

## 1. Read depth and facts — `packages/plugin-worktrees/src/host/git.ts`, `packages/plugin-worktrees/src/host/policy.ts`

- [x] 1.1 Add `readDepth?: 'display' | 'full'` to `GitOptions` with `full` as the default and honor it in `readWorktree`, so `display` skips the flagged-file passes, the submodule listings, the ignored listing, and the nested-checkout walk; keep `inventorySlot` in its positional place; verify `git.test.ts` asserts that a display read's recorded commands hold none of `ls-files -v`, `ls-files -s`, `ls-tree -r -d`, `ls-files --others --ignored` and no nested walk, that a full read still issues each of them, and that the timed-out slot-retention test stays green.
- [x] 1.2 Add `WorktreeFacts.deep: boolean` filled from the depth; verify the display facts report `flaggedComplete: false`, `ignoredComplete: false`, `nestedComplete: false` and an empty submodule graph instead of a clean one, and the full facts keep today's values.
- [x] 1.3 Thread the flag through `planWorktree` and `planRepository` so a display fact set never yields `safe` or `eligible`, keeps every protection it can still prove (primary, locked, DSH-owned, snapshot, live agent), and states in the row reason that the deep safety read runs when the removal starts; verify `policy.test.ts` covers a merged and clean display row, a locked display row, a live-agent workspace, and the unchanged full-row classification.
- [x] 1.4 Keep every removal caller on `full` and pass the depth only through the options object; verify a grep of `readCandidateWorktree`, the diff route, and the sweep finds no positional depth argument and `routes.test.ts` still exercises each removal refusal.

## 2. Host cache and routes — `packages/plugin-worktrees/src/host/index.ts`, `packages/plugin-worktrees/src/host/routes.ts`, `packages/plugin-worktrees/src/host/sizes.ts`

- [x] 2.1 Add the per-workspace inventory cache with a display and a deep snapshot, their instants, one in-flight refresh per kind, and the rule that a missing snapshot is stale; a cold request performs the display read inline and starts the first deep refresh immediately, and the deep refresh takes its own fresh registration read plus the repository identity check; verify `host-index.test.ts` on a controlled clock holds the deep read pending and asserts exactly one display read and one background full read across two list calls, no extra start on the second call, `deepAt: null` before the refresh lands, `fresh` after it, and a failed refresh that keeps the previous snapshot and logs.
- [x] 2.2 Make `/list` answer from the cache and report `cache: { state, displayAt, deepAt }` plus `deep` on every row; verify `routes.test.ts` asserts `cold` on the first call, `refreshing` while the deep read is pending, that the two calls start one display read and one background full read in total, and that a `deep: false` row has `safe`, `eligible`, and `confirmable` false.
- [x] 2.3 Make `/overview` answer from the cached snapshots of every retained workspace, merge the newest deep facts onto one registration version (a checkout the deep snapshot does not cover carries `deep: false`), and classify with the list's precedence; verify `overview.test.ts` compares counts with the list buckets before and after the first deep refresh, and after a new registration completes while an older deep read was still running.
- [x] 2.4 Make `views.measure` take the checkout paths from the cached display snapshot, verify them against a fresh registration read for the requested repository, and drop a path that is no longer registered before the walk; verify the sizes route test with a moved checkout and an ordinary directory at its old path finds the scanner does not enter it, and that the deep refresh never reads that path either.
- [x] 2.5 Make `/diff`, `/detail`, and `/remove` plan from the fresh registration read plus the common-directory identity and read only the requested checkout completely, repeated guard reads of that same path included; verify `routes.test.ts` requests one of two checkouts on each of the three routes and observes full facts only for the requested path, one distinct path per addressed removal with no neighbor facts, and still fires every existing refusal (unknown path, permanent protection, live turn, stale fingerprint, the same-commit detach at the final guard read).
- [x] 2.6 Clear both snapshots when a workspace's repository identity changes, as the size cache already does; verify the replacement-repository test clears all three.
- [x] 2.7 Keep the sweep on the full repository read: it plans every row and re-reads each candidate before removal; verify the sweep tests are unchanged and the report still names every kept row.

## 3. Client classification — `packages/plugin-worktrees/src/client/panel.ts`, `packages/plugin-worktrees/src/client/index.tsx`

- [x] 3.1 Treat `row.deep === false` as the review bucket in `cleanupBucket` and keep `rowLocked` true only for a live turn, a permanent protection, an unknown base, and a row that is neither safe nor confirmable *with* deep facts; verify the client and pane tests cover the bucket, the selection, and the absent preselection.
- [x] 3.2 Render the deferred-deep reason and the existing `Updating…` state without a new locale key or control; verify the locale test reports no missing key and the pane test finds no new button.
- [x] 3.3 Handle a covered `deep: false` row whose candidate read reports `safe`: keep it selected, send no removal while the owner has not acted, and on the owner's removal action take the safe path without a confirmation; a clean merged row outside the managed scope stays on the confirmation path, and a refusal or read error deselects the row. Verify the pane test covers the safe answer with zero removal calls before the action, the unconfirmed removal after it, the `manual` row that still needs a confirmation, and the deselection on failure.

## 4. Verification

- [x] 4.1 Run `pnpm exec vitest run packages/plugin-worktrees` plus the typecheck and Biome for the touched packages; verify green.
- [ ] 4.2 Measure the change on this workspace with the shipped runner: a cold list is at most 10 s, a warm list at most 250 ms, a candidate read for one row is at most 3 s, and the deep refresh still finishes; record the numbers in `design.md`.
- [x] 4.3 Run `pnpm check` and `git diff --exit-code`; verify the gate is green or every failure is triaged as a flake or an owned defect.

## Workflow follow-up

- Sections 1 to 3 are code lanes with disjoint files; section 5 is the tail because it documents and rebuilds what every code lane produces.
- Keep the 2000-directory cap and the size-scan placement out of this change; both are recorded in `issues.md`.
- Run the task reviews per section and the integration review during apply; a checked task needs a committed `reviews/<taskId>.json` PASS.
- Sync the delta into `openspec/specs/worktree-cleanup/spec.md` and archive after the reviews; run `pnpm reviews:check --change speed-up-worktrees-inventory` before archiving.
- Release only when the owner asks; batch the release with the other verified changes.

## 5. Docs and generated tree (serial, resource:generated-tree) — `docs/plugins.md`, `docs/DETAIL.md`, `packages/plugin-worktrees/lib/**`, `packages/setup/**`

- [x] 5.1 Update `docs/plugins.md` (Worktrees panel) and `docs/DETAIL.md` (routes table, read split, cache, removal planning): the list and overview read a cached snapshot, a row carries deep facts or not, the removal routes verify the registration and read one candidate, and the size scan verifies its roots; verify neither page claims the list reads every checkout's flagged state.
- [x] 5.2 Run `pnpm build` and then `pnpm gen`, and commit the regenerated `packages/plugin-worktrees/lib/**` together with the refreshed vendored copy under `packages/setup/node_modules/@dsh-studio/plugin-worktrees/**`; verify `pnpm gen:check` and `git diff --exit-code` after the build show no drift.

## 6. Post-merge review fixes

- [ ] 6.1 Close the path-boundary findings of the merged review: a moved checkout nested inside a still-registered checkout is excluded from the parent size walk; the deep refresh matches the display snapshot paths against its fresh registration, excludes vanished subtrees (including a path a list replacement dropped earlier and one only a newer display snapshot names), reads no checkout containing one, and keeps its row `deep: false`, including when both snapshots refresh together and the display refresh lands during the deep identity check; the size walk takes its roots and exclusions from the last verified registration read immediately before it; a candidate that becomes prunable at the final registration read is refused before any file read in its old directory; a prunable registration is hidden from the cold list and a non-deep deep row never replaces the display row. The same round keeps a display-detected edit over an older deep row, scopes the size cache to the repository, and withholds a confirmation when a turn starts during the fingerprint. Verify `git.test.ts`, `routes.test.ts`, `host-index.test.ts`, and `sizes.test.ts` cover the probes, then run the task review.
