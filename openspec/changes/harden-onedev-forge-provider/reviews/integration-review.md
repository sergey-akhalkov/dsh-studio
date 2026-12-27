# Integration Review

## Conformance Matrix (lead)

### Proposal goals

| Goal | Evidence |
| --- | --- |
| Retry transient patch failures, invalidate on target identity, cache only successes and over-cap results | `packages/plugin-onedev-cli/src/host/forge.ts:1074-1138`, `:1317-1324`; tests `forge.test.ts:247-393` |
| Paginate head lookup with offset/count 100, raw-page progress, dedupe, short/repeated/malformed handling, 10-page cap, filters | `forge.ts:42-43`, `:617-675`; tests `forge.test.ts:395-512` |
| Document retries, over-cap zero lines, and lookup bounds | `docs/plugins.md:386-391`, `:558-560` |
| Regenerate and commit `lib/` and setup-vendored output | Commits `380ba7c11`, `a33efda27`; equal SHA-256 for both `lib/forge.js` copies; `pnpm gen:check` |
| Deliver through UI acceptance, full gate, independent integration review, sanitized GIF, and PR from current `origin/main` | Merged-tree full gate passed (2.2); integration review re-run pending after merge (2.3); tasks 2.4-2.5 pending |
| Explicit non-goals unchanged | `proposal.md:23-25`, `design.md:52-57`; no changes to DSH contract, optional forge capabilities, multi-server/fork/subpath |

### Modified Requirement: OneDev pull-request status and checks

| Requirement / scenario | Evidence |
| --- | --- |
| Provider maps snapshots and briefs; briefs skip statistics | `forge.ts:862-1008`, `:1047-1071`; tests `forge.test.ts:157-226` |
| Statistics counted from hunks, cached per head and target; only success/over-cap persist | `forge.ts:1074-1138`; `countPatchLines` and target helpers at end of file; tests `forge.test.ts:247-393` |
| Status snapshot carries state, branches, reviewers, conflicts, checks, lines, merge method/readiness | `forge.ts:862-1008`; test `forge.test.ts:157-226` |
| Brief poll returns brief fields without patch request | `forge.ts:1047-1071`; test `forge.test.ts:226-246` |
| Patch fallback uses patch-info and authenticated patch download with token | `forge.ts:784-840`; test `forge.test.ts:368-393` asserts `download?.token === 'secret-token'` |
| Oversized diff returns zero lines and later polls reuse over-cap result | `forge.ts:1105-1127`; test `forge.test.ts:247-263` (two polls, one patch request) |
| Transient patch failure is not cached and later poll reports counted lines | `forge.ts:1105-1127`; test `forge.test.ts:264-289` |
| Target branch, base commit, or target head change invalidates statistics | `forge.ts:1317-1324`, `:1074-1138`; test `forge.test.ts:290-324` covers each component |
| Pending target change does not join or overwrite statistics | `forge.ts:1083-1138` generation guard and tuple-keyed in-flight reads; test `forge.test.ts:325-367` |

### Added Requirement: OneDev head-branch lookup pagination

| Requirement / scenario | Evidence |
| --- | --- |
| Offsets 0..900, count 100, dedupe, stop on short/repeated/no-new/ten pages, 1,000 safety cap | `forge.ts:42-43`, `:617-675` |
| Multiple pages and short final page | Test `forge.test.ts:429-448` |
| Repeated raw page without duplicates | Test `forge.test.ts:449-463` |
| Filtered-only full page continues to later match | Test `forge.test.ts:464-482` |
| Malformed later page fails whole lookup without partial refs | `forge.ts:641-642`; test `forge.test.ts:483-499` |
| Ten full pages stop without an eleventh request | `forge.ts:635-668`; test `forge.test.ts:500-512` |
| Source branch, same source/target project, open state, default-branch and fork exclusions remain on every page | `forge.ts:627-660`; tests `forge.test.ts:395-428` and `:464-482` |

### Design decisions and boundaries

| Decision | Evidence |
| --- | --- |
| Per-change-request entry holds head, target identity, counts/over-cap; target identity uses `targetBranch`, `baseCommitHash`, latest update `targetHeadCommitHash` | `forge.ts:1074-1138`, `:1317-1324` |
| Full tuple in in-flight key plus generation commit guard | `forge.ts:1086-1138`; test `forge.test.ts:325-367` |
| One-megabyte statistics cap, hunk counting, brief skip unchanged | `forge.ts:1105-1127`, `:862-1008`; tests `forge.test.ts:157-263` |
| Pagination checks non-array before exposing refs; raw page key detection independent of filters | `forge.ts:635-668`; tests `forge.test.ts:464-512` |
| Branch delivery updates from current `origin/main` and validates mergeability | Tasks 2.5 (pending) |

## Full Gate

Base merge `5d5a8e2ac` merged `origin/main` (`f30dc83e3`, `v11.0.0-rc64`) into the branch. The
merge resolved only `version` conflicts in the two OneDev `package.json` files (kept `rc64` and the
branch's description). The merged tree was reverified:

- `pnpm build` — passed; fresh rebuild left no diff under `packages/plugin-onedev-cli/lib` or the
  setup-vendored plugin directory.
- `git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`
  — passed.
- `pnpm gen:check` — passed: 805 generated files match for 25 plugins.
- `pnpm verify:changed` — passed: 226 test files, 3,249 tests passed, 3 skipped; `validate-repo`
  scanned 1,825 files with no problems.
- `pnpm validate:composition` — passed for DSH `0.4.0-rc.1`.
- `pnpm validate:repo` — passed: 1,825 files scanned, 25 plugin packages, no problems.

Note: the merge brought `origin/main`'s removal of `packages/plugin-backlog` and its move of the
Explore guidance from `openspec/config.yaml` to the plugin asset. The branch worktree had stale
untracked `node_modules` under `packages/plugin-backlog` and an obsolete local Explore block in
`openspec/config.yaml`; the stale directory was moved to `.tmp/stale-plugin-backlog-node_modules`
and the config was restored to `origin/main` (local backup retained at
`.tmp/openspec-config-local-before-merge.yaml`), leaving a clean tracked tree.

## Independent Integration Review

**Superseded:** the prior PASS on `212ffc3af` was invalidated by the base merge to `5d5a8e2ac`;
a fresh independent read-only review of the merged tree is pending.

- **Reviewer / session:** `integration-reviewer`, fresh independent read-only subagent of lead
  session `session-d716ebcc-7784-477d-bd50-24b746455399` (tree `tree-ee0ef0a8dfc21ab7`)
- **Reviewed commit:** `212ffc3af` (change base `b2727230c`)
- **Verdict:** **PASS**
- **Blocking findings:** None.

### Scenario matrix

Every scenario of the modified requirement `OneDev pull-request status and checks` and the added
requirement `OneDev head-branch lookup pagination` returned **met**:

- **Status/checks requirements and scenarios:** `forge.ts:862-1138`, `:1287-1324`; tests
  `forge.test.ts:157-393`. Status snapshot, brief poll, authenticated patch fallback, over-cap
  reuse, transient retry, each target identity component, and the pending target-change generation
  guard were each verified with concrete assertions.
- **Pagination requirement and scenarios:** `forge.ts:42-43`, `:617-675`; tests
  `forge.test.ts:395-512`. Multiple pages, short final page, repeated raw page, filtered-only
  continuation, malformed later page, ten-page/1,000-ref cap, and per-page filters were each
  verified. Non-blocking note: `sourceProject` and non-open exclusions are verified by code
  inspection without a dedicated test assertion.

### Verification performed by reviewer

- `pnpm exec vitest run packages/plugin-onedev-cli/test/forge.test.ts --retry=0` — 22/22 passed.
- `openspec validate harden-onedev-forge-provider --strict` — valid.
- `pnpm gen:check` — 946 generated files match across 26 plugins.
- `pnpm validate:repo` — 2,173 files scanned, no problems.
- `pnpm validate:composition` — passed for DSH `0.4.0-rc.1`.
- `pnpm exec biome check` on `forge.ts`, `forge.test.ts`, `docs/plugins.md` — clean.
- Fresh `tsc` emit matches committed `lib/` files; both `forge.js` copies hash `09A8D037E413…94FE2`.

### Review and gate validity

- Lane review `reviews/lane-1.md` is valid: PASS on `a33efda27` (code from `380ba7c11`); commits
  after it changed only review records and `tasks.md`.
- Spec review `reviews/spec-review.md` is valid: PASS on `c298d8fdc`; proposal, design, and delta
  spec are unchanged since that commit.
- Full gate record matches independent spot checks; generated output is fresh-build reproducible.
- Proposal/design consistency and task traceability: no contradictions. The ordered `Map` described
  in design is implemented as an array plus `Set`, preserving host order and deduplication.
  Optional identity fields fall back to empty strings rather than failing snapshots.
- Security/compatibility: no new dependencies, endpoints, or config keys; bearer token handling is
  unchanged; pagination is bounded to 10 requests of 100 rows; cache stores only successful or
  over-cap counts under the ref/head/target tuple with a generation guard.
- Non-blocking note addressed: the proposal-goal row no longer labels completed task 2.2 as pending.
  The pre-existing uncommitted `openspec/config.yaml` change was not part of the reviewed diff and
  remains untouched.

New code, merges, conflicts, or base updates invalidate this PASS and require rerunning the full
gate and integration review.
