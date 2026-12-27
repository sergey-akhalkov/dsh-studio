## 1. Provider resilience — packages/plugin-onedev-cli/src/host/forge.ts, packages/plugin-onedev-cli/test/forge.test.ts, docs/plugins.md

- [ ] 1.1 Retry transient statistics failures and key the cache by head and target identity.
  - Test first: add cases in `packages/plugin-onedev-cli/test/forge.test.ts` where a transient patch failure is followed by a successful read at the same head, an over-cap patch is reused without another request, and a target branch or target head change while the head stays fixed forces a reread. Expected RED: the current code caches the transient zero permanently and ignores target changes.
  - Implement: replace the per-head statistics map with one entry per change request carrying head, target identity, and either counted lines or an over-cap marker; cache only successful counts and explicit over-cap results; keep in-flight deduplication and clear it after failure; include `targetBranch`, optional `baseCommitHash`, and latest update `targetHeadCommitHash` in the identity.
  - Verify: `pnpm exec vitest run packages/plugin-onedev-cli/test/forge.test.ts --retry=0` passes with the new cases.

- [ ] 1.2 Paginate head-branch lookup with deduplication and the 1,000-item safety cap.
  - Test first: add cases in `packages/plugin-onedev-cli/test/forge.test.ts` for matches across two pages, a short final page, a repeated page, ten full pages without an eleventh request, and filtered rows on later pages. Expected RED: the current code requests only offset 0.
  - Implement: loop offsets `0, 100, ..., 900` against `query-pull-requests` with count 100; stop on a short page, a page with no new matching numbers, or after ten pages; deduplicate by pull-request number; keep the existing branch, project, open-state, default-branch, and fork filters on every page.
  - Verify: the same `forge.test.ts` command passes with the pagination cases.

- [ ] 1.3 Document statistics retries, over-cap zero lines, and head-lookup bounds.
  - Edit `docs/plugins.md` in the OneDev Change requests section and its limitations paragraph to state that transient patch failures are retried, over-cap patches report `+0 −0` and reuse that result for the same head/target, and branch lookup reads up to ten pages of 100 results.
  - Verify: `pnpm exec biome check --write docs/plugins.md` and `pnpm validate:repo` pass.

- [ ] 1.4 Lane review — independent read-only reviewer verifies tasks 1.1–1.3 against the lane diff, tests that fail on reversion, error paths, and the delta requirements; record PASS or findings in `openspec/changes/harden-onedev-forge-provider/reviews/lane-1.md`. Check this only after PASS.

## 2. Final serial group — serial delivery

- [ ] 2.1 Conformance — map every modified and added requirement, scenario, proposal goal, and design decision to implementation and test evidence in `openspec/changes/harden-onedev-forge-provider/reviews/integration-review.md`; return any gap to lane 1 and refresh its review before continuing.

- [ ] 2.2 Full gate — run `pnpm verify:changed` and `pnpm validate:composition` on the integrated tree; record commands and outcomes for the integration reviewer. Fix failures in lane 1 and rerun the affected checks.

- [ ] 2.3 Integration review — an independent read-only reviewer checks the combined tree after lane review and full gate, returns `met` or `gap` evidence for every requirement and scenario, and records the verdict in `reviews/integration-review.md`. Check this only after PASS; new code, conflicts, or base updates invalidate it.

- [ ] 2.4 GIF evidence — record a sanitized GIF of the real DSH Change requests card and Session row for a live OneDev pull request with at least running checks, review state, conflict state, and merged or closed state where available; inspect it for expected behavior and secrets; attach it to the pull request. A local path alone does not complete this task.

- [ ] 2.5 Pull request — fetch `origin/main`, merge or rebase it into the working branch, resolve conflicts, rerun the full gate and integration review if code or base changed, push the branch, and open or update the pull request with the change link, review records, gate results, GIF, and deferred findings; confirm the PR is mergeable with no conflicts and keep the worktree for review.
