# Integration Review

## Conformance Matrix (lead)

### Proposal goals

| Goal | Evidence |
| --- | --- |
| Retry transient patch failures, invalidate on target identity, cache only successes and over-cap results | `packages/plugin-onedev-cli/src/host/forge.ts:1074-1138`, `:1317-1324`; tests `forge.test.ts:247-393` |
| Paginate head lookup with offset/count 100, raw-page progress, dedupe, short/repeated/malformed handling, 10-page cap, filters | `forge.ts:42-43`, `:617-675`; tests `forge.test.ts:395-512` |
| Document retries, over-cap zero lines, and lookup bounds | `docs/plugins.md:385-390`, `:555-559` |
| Regenerate and commit `lib/` and setup-vendored output | Commits `380ba7c11`, `a33efda27`; equal SHA-256 for both `lib/forge.js` copies; `pnpm gen:check` |
| Deliver through UI acceptance, full gate, independent integration review, sanitized GIF, and PR from current `origin/main` | Tasks 2.2-2.5 (pending) |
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

- `pnpm build` — passed; fresh rebuild left no diff under `packages/plugin-onedev-cli/lib` or the
  setup-vendored plugin directory.
- `git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`
  — passed.
- `pnpm gen:check` — passed: 946 generated files match for 26 plugins.
- `pnpm verify:changed` — passed: 277 test files, 4,565 tests passed, 3 skipped; `validate-repo`
  scanned 2,173 files with no problems.
- `pnpm validate:composition` — passed for DSH `0.4.0-rc.1`.

## Independent Integration Review (pending)
