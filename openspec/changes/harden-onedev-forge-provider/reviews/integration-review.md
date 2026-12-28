# Integration Review

## Conformance Matrix (lead)

### Proposal goals

| Goal | Evidence |
| --- | --- |
| Retry transient patch failures, invalidate on target identity, cache only successes and over-cap results | `packages/plugin-onedev-cli/src/host/forge.ts:1074-1138`, `:1317-1324`; tests `forge.test.ts:247-393` |
| Paginate head lookup with offset/count 100, raw-page progress, dedupe, short/repeated/malformed handling, 10-page cap, filters | `forge.ts:42-43`, `:617-675`; tests `forge.test.ts:395-512` |
| Document retries, over-cap zero lines, and lookup bounds | `docs/plugins.md:386-391`, `:558-560` |
| Regenerate and commit `lib/` and setup-vendored output | Commits `380ba7c11`, `a33efda27`; equal SHA-256 for both `lib/forge.js` copies; `pnpm gen:check` |
| Deliver through UI acceptance, full gate, independent integration review, sanitized GIF, and PR from current `origin/main` | Full gate passed on the `rc65`-merged tree (2.2); integration review PASS on `a245d1fe4` (2.3); sanitized GIF attached to PR #79 and released/installed as `v11.0.0-rc66` (2.4-2.5); see `reviews/gif-evidence.md` |
| Explicit non-goals unchanged | `proposal.md:23-25`, `design.md:52-57`; no changes to DSH contract, optional forge capabilities, multi-server/fork/subpath |

### Modified Requirement: OneDev pull-request status and checks

| Requirement / scenario | Evidence |
| --- | --- |
| Provider maps snapshots and briefs; briefs skip statistics | `forge.ts:862-1027`, `:1047-1071`; tests `forge.test.ts:157-245` |
| Statistics counted from hunks, cached per head and target; only success/over-cap persist | `forge.ts:1074-1138`; `countPatchLines` and target helpers at end of file; tests `forge.test.ts:247-393` |
| Status snapshot carries state, branches, reviewers, conflicts, checks, lines, merge method/readiness | `forge.ts:862-1027`; test `forge.test.ts:157-224` |
| Brief poll returns brief fields without patch request | `forge.ts:1047-1071`; test `forge.test.ts:226-245` |
| Patch fallback uses patch-info and authenticated patch download with token | `forge.ts:784-840`; test `forge.test.ts:368-393` asserts `download?.token === 'secret-token'` |
| Oversized diff returns zero lines and later polls reuse over-cap result | `forge.ts:1105-1127`; test `forge.test.ts:247-262` (two polls, one patch request) |
| Transient patch failure is not cached and later poll reports counted lines | `forge.ts:1105-1127`; test `forge.test.ts:264-288` |
| Target branch, base commit, or target head change invalidates statistics | `forge.ts:1317-1324`, `:1074-1138`; test `forge.test.ts:290-323` covers each component |
| Pending target change does not join or overwrite statistics | `forge.ts:1083-1138` generation guard and tuple-keyed in-flight reads; test `forge.test.ts:325-366` |

### Added Requirement: OneDev head-branch lookup pagination

| Requirement / scenario | Evidence |
| --- | --- |
| Offsets 0..900, count 100, dedupe, stop on short/repeated/no-new/ten pages, 1,000 safety cap | `forge.ts:42-43`, `:617-675` |
| Multiple pages and short final page | Test `forge.test.ts:429-447` |
| Repeated raw page without duplicates | Test `forge.test.ts:449-462` |
| Filtered-only full page continues to later match | Test `forge.test.ts:464-481` |
| Malformed later page fails whole lookup without partial refs | `forge.ts:641-642`; test `forge.test.ts:483-498` |
| Ten full pages stop without an eleventh request | `forge.ts:635-668`; test `forge.test.ts:500-512` |
| Source branch, same source/target project, open state, default-branch and fork exclusions remain on every page | `forge.ts:627-660`; tests `forge.test.ts:395-427` and `:464-481` (sourceProject/non-open verified by code inspection) |

### Design decisions and boundaries

| Decision | Evidence |
| --- | --- |
| Per-change-request entry holds head, target identity, counts/over-cap; target identity uses `targetBranch`, `baseCommitHash`, latest update `targetHeadCommitHash` | `forge.ts:1074-1138`, `:1317-1324` |
| Full tuple in in-flight key plus generation commit guard | `forge.ts:1086-1138`; test `forge.test.ts:325-367` |
| One-megabyte statistics cap, hunk counting, brief skip unchanged | `forge.ts:1105-1127`, `:862-1008`; tests `forge.test.ts:157-263` |
| Pagination checks non-array before exposing refs; raw page key detection independent of filters | `forge.ts:635-668`; tests `forge.test.ts:464-512` |
| Branch delivery updates from current `origin/main` and validates mergeability | Tasks 2.5 (pending) |

## Full Gate

The branch was updated from `origin/main` twice. Merge `5d5a8e2ac` merged `f30dc83e3`
(`v11.0.0-rc64`); after `main` advanced to `4ccf41a8b` (`v11.0.0-rc65`, including `07cf27d12`
"stop syncing Explore guidance into project config"), merge `5ddf4a4f2` merged that base. Both
merges had only `version` conflicts in the two OneDev `package.json` files, resolved to the current
base version (`rc65` at the second merge) with the branch description retained. The `rc65`-merged
tree was reverified:

- `pnpm build` — passed; fresh rebuild left no diff under `packages/plugin-onedev-cli/lib` or the
  setup-vendored plugin directory.
- `git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`
  — passed.
- `pnpm gen:check` — passed: 801 generated files match for 25 plugins.
- `pnpm verify:changed` — passed: 224 test files, 3,211 tests passed, 3 skipped; `validate-repo`
  scanned 1,813 files with no problems.
- `pnpm validate:composition` — passed for DSH `0.4.0-rc.1`.
- `pnpm validate:repo` — passed: 1,813 files scanned, 25 plugin packages, no problems.

Note: the merge brought `origin/main`'s removal of `packages/plugin-backlog` and its move of the
Explore guidance from `openspec/config.yaml` to the plugin asset. The branch worktree had stale
untracked `node_modules` under `packages/plugin-backlog` and an obsolete local Explore block in
`openspec/config.yaml`; the stale directory was moved to `.tmp/stale-plugin-backlog-node_modules`
and the config was restored to `origin/main` (local backup retained at
`.tmp/openspec-config-local-before-merge.yaml`), leaving a clean tracked tree.

## Independent Integration Review

- **Reviewer / session:** `integration-reviewer-rc65`, fresh independent read-only subagent of lead
  session `session-d716ebcc-7784-477d-bd50-24b746455399` (tree `tree-ee0ef0a8dfc21ab7`)
- **Reviewed commit:** `a245d1fe4` (merged base `5ddf4a4f2`; merge parents `e16b37bae` and
  `4ccf41a8b` = `v11.0.0-rc65`; change base `b2727230c`)
- **Verdict:** **PASS**
- **Blocking findings:** None.
- **Earlier passes:** PASS on `212ffc3af` and `0adc9e9bd` were invalidated by later base merges
  and are superseded by this review.

### Scenario matrix

Every scenario of the modified requirement `OneDev pull-request status and checks` and the added
requirement `OneDev head-branch lookup pagination` returned **met**. The reviewer's per-scenario
matrix:

| Scenario | Status | Evidence |
| --- | --- | --- |
| Status snapshot | met | `forge.ts:862-1027`; `forge.test.ts:157-224` |
| Brief poll | met | `forge.ts:1047-1071`; `forge.test.ts:226-245` |
| Patch fallback | met | `forge.ts:784-837`; `forge.test.ts:368-393` (token at `:392`) |
| Oversized diff | met | `forge.ts:41,1105-1127`; `forge.test.ts:247-262` |
| Transient patch failure retried | met | `forge.ts:1117-1126`; `forge.test.ts:264-288` |
| Target identity changes | met | `forge.ts:1074-1090,1129-1138,1317-1324`; `forge.test.ts:290-323` |
| Pending target change | met | `forge.ts:1081-1138`; `forge.test.ts:325-366` |
| Multiple pages / short final page | met | `forge.ts:42-43,617-675`; `forge.test.ts:429-447` |
| Repeated page | met | `forge.ts:643-651,668`; `forge.test.ts:449-462` |
| Filtered-only page continues | met | `forge.ts:650-668`; `forge.test.ts:464-481` |
| Malformed later page | met | `forge.ts:641-642,671-674`; `forge.test.ts:483-498` |
| Safety cap | met | `forge.ts:42-43,635-668`; `forge.test.ts:500-512` |
| Matching filters remain | met | `forge.ts:630,656-660,664`; `forge.test.ts:395-427`, `:464-481`; `sourceProject` and non-open filters verified by code inspection (non-blocking coverage note) |

### Merge and integrity verification

- The `rc65` merge changed 32 branch-only and 93 main-only files, all matching their respective
  parent; overlap was only `docs/plugins.md` and the two OneDev manifests. Both conflicts were
  resolved to `11.0.0-rc65` with the branch description and forge devDependencies preserved.
  `docs/plugins.md` keeps main's `07cf27d12` edits; the branch addition is only the OneDev block
  (+27/−1).
- `forge.ts`, `forge.test.ts`, and `lib/forge.js` are byte-identical to `380ba7c11` / lane commit
  `a33efda27`; `HEAD` has no Explore block in `openspec/config.yaml`.

### Verification performed by reviewer

- `pnpm exec vitest run packages/plugin-onedev-cli/test/forge.test.ts --retry=0` — 22/22 passed.
- Full OneDev plugin suite — 17 files, 164 tests passed.
- Full `pnpm exec vitest run --retry=0` — 224 files, 3,211 passed, 3 skipped.
- `openspec validate harden-onedev-forge-provider --strict` — valid.
- `pnpm gen:check` — 801 generated files match for 25 plugins.
- `pnpm validate:composition` — passed for DSH `0.4.0-rc.1`.
- `pnpm validate:repo` — 1,813 files, 25 plugin packages, no problems.
- `pnpm exec tsc -p tsconfig.check.json --incremental false` — exit 0; `pnpm exec biome check .` —
  no errors (126 existing warnings, 31 infos).
- In-memory TypeScript emit matches all 44 committed host files under `lib/`; the setup-vendored
  copy's 45 files match the canonical `lib/`. Both `forge.js` copies hash
  `09A8D037E4134CE26F1157114F36AFC54248ACAFA12E00A56504906EF7994FE2`.
- Scoped `git diff --exit-code -- packages/plugin-onedev-cli/lib packages/setup/node_modules/@dsh-studio/plugin-onedev-cli`
  — exit 0.
- The reviewer did not rerun `pnpm build`/`pnpm verify:changed` (pre-hooks would touch tracked
  files); the gate values were confirmed through in-memory emit, copy comparison, and the
  read-only checks above.

### Review and gate validity

- Lane review `reviews/lane-1.md` is valid in substance: PASS on `a33efda27` (code from
  `380ba7c11`); lane source, tests, and generated output are unchanged since then. Its
  pre-merge `docs/plugins.md:385-390` / `:555-558` references are superseded by current
  `:386-391` / `:558-560` used in the matrix.
- Spec review `reviews/spec-review.md` is valid: PASS on `c298d8fdc`; proposal, design, and delta
  spec are unchanged since that commit.
- Merged full gate record matches independent spot checks; generated output is fresh-build
  reproducible.
- Proposal/design consistency and task traceability: no contradictions. The ordered `Map` described
  in design is implemented as an array plus `Set`, preserving host order and deduplication.
  Optional identity fields fall back to empty strings rather than failing snapshots.
- Security/compatibility: no new dependencies, endpoints, or config keys; bearer token handling is
  unchanged; pagination is bounded to 10 requests of 100 rows; cache stores only successful or
  over-cap counts under the ref/head/target tuple with a generation guard.
- Non-blocking notes: design's historical `rc63` delivery context predates the `rc65` base; the
  combined PR's forge devDependencies come from the branch's original provider commit, not the
  hardening diff. The reviewer observed one unreproducible ordering failure in baseline
  `change-detail.test.ts:2444`; isolated repeats and a full rerun passed (224/3,211/3). Also the
  live old OpenSpec plugin may rewrite an uncommitted Explore block into `openspec/config.yaml`;
  the committed blob and recorded gate are clean and the file must be restored before local
  validation and never committed.

New code, merges, conflicts, or base updates invalidate this PASS and require rerunning the full
gate and integration review.
