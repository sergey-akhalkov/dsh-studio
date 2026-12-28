## 1. Provider resilience — packages/plugin-onedev-cli/src/host/forge.ts, packages/plugin-onedev-cli/test/forge.test.ts, packages/plugin-onedev-cli/lib/, packages/setup/node_modules/@dsh-studio/plugin-onedev-cli/, docs/plugins.md

- [x] 1.1 Retry transient statistics failures and key the cache by head and target identity.
  - Test first: add cases in `packages/plugin-onedev-cli/test/forge.test.ts` where a transient patch failure is followed by a successful read at the same head, an over-cap patch is reused without another request, and a change in each identity component (`targetBranch`, `baseCommitHash`, `targetHeadCommitHash`) while the head stays fixed forces a reread. Also cover a target change while the previous patch read is still pending so the newer target cannot join or be overwritten by the old read, and assert the old-server fallback download carries the resolved bearer token. Expected RED: the current code caches the transient zero permanently, ignores target changes, and deduplicates only by head.
  - Implement: replace the per-head statistics map with one entry per change request carrying head, complete target identity, and either counted lines or an over-cap marker; cache only successful counts and explicit over-cap results; key in-flight reads by change request, head, and target identity; commit a result only while its tuple still matches the current desired entry via a generation guard; include `targetBranch`, optional `baseCommitHash`, and latest update `targetHeadCommitHash` in the identity.
  - Verify: `pnpm exec vitest run packages/plugin-onedev-cli/test/forge.test.ts --retry=0` passes with the new cases.

- [x] 1.2 Paginate head-branch lookup with deduplication and the 1,000-item safety cap.
  - Test first: add cases in `packages/plugin-onedev-cli/test/forge.test.ts` for matches across two pages, a short final page, a repeated raw page, ten full pages without an eleventh request, a filtered-only full page followed by a matching page, and a non-array later page failing without partial results. Expected RED: the current code requests only offset 0 and has no later-page failure path.
  - Implement: loop offsets `0, 100, ..., 900` against `query-pull-requests` with count 100; detect repetition and progress from raw page rows, stop on a short page, repeated or no-new raw page, or after ten pages; fail on any non-array page; deduplicate matches by pull-request number; keep the existing branch, project, open-state, default-branch, and fork filters on every page.
  - Verify: the same `forge.test.ts` command passes with the pagination cases.

- [x] 1.3 Document statistics retries, over-cap zero lines, and head-lookup bounds.
  - Edit `docs/plugins.md` in the OneDev Change requests section and its limitations paragraph to state that transient patch failures are retried, over-cap patches report `+0 −0` and reuse that result for the same head/target, and branch lookup reads up to ten pages of 100 results.
  - Verify: `pnpm exec biome check --write docs/plugins.md` and `pnpm validate:repo` pass.

- [x] 1.4 Regenerate committed runtime and vendored plugin output from the source changes.
  - Run `pnpm build` and `pnpm gen`; verify generated output is unchanged by a fresh rebuild (`git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`) and `pnpm gen:check` passes.
  - Commit `packages/plugin-onedev-cli/lib/` and `packages/setup/node_modules/@dsh-studio/plugin-onedev-cli/` together with the lane changes; `pnpm verify:changed` alone does not reject stale committed build output.

- [x] 1.5 Lane review — an independent read-only reviewer verifies tasks 1.1–1.4 against the lane diff, tests that fail on reversion, error paths, generated output, and the delta requirements; the reviewer returns the verdict, and the lead commits `openspec/changes/harden-onedev-forge-provider/reviews/lane-1.md` naming the reviewer and session, reviewed commit, verdict, blocking findings, and their closure. Check this only after PASS; new lane code invalidates it.

## 2. Final serial group — serial delivery

- [x] 2.1 Conformance — map every modified and added requirement, scenario, proposal goal, and design decision to implementation and test evidence in `openspec/changes/harden-onedev-forge-provider/reviews/integration-review.md`; return any gap to lane 1 and refresh its review before continuing.

- [x] 2.2 Full gate — run `pnpm build`, verify `git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`, run `pnpm gen:check`, `pnpm verify:changed`, and `pnpm validate:composition` on the integrated tree; record commands and outcomes for the integration reviewer. Fix failures in lane 1 and rerun the affected checks.

- [x] 2.3 Integration review — an independent read-only reviewer checks the combined tree after lane review and full gate and returns `met` or `gap` evidence for every requirement and scenario with the verdict; the lead records the reviewer and session, reviewed commit, verdict, blocking findings, and closure in `reviews/integration-review.md`. Check this only after PASS; new code, conflicts, or base updates invalidate it.

- [ ] 2.4 GIF evidence — record a sanitized GIF of the real DSH Change requests card and Session row for a live OneDev pull request with at least running checks, review state, conflict state, and merged or closed state where available; inspect it for expected behavior and secrets; attach it to the pull request. A local path alone does not complete this task.

- [ ] 2.5 Pull request — fetch `origin/main`, merge or rebase it into the working branch, resolve conflicts, rerun the full gate and integration review if code or base changed, push the branch, and open or update the pull request with the change link, review records, gate results, GIF, and deferred findings; confirm the PR is mergeable with no conflicts and keep the worktree for review.
