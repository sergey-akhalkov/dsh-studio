# Lane 1 Review

- **Reviewer / session:** `lane-reviewer-1`, fresh independent read-only reviewer (subagent of
  session `session-d716ebcc-7784-477d-bd50-24b746455399`)
- **Lane base:** `b2727230c`
- **Reviewed commit:** `a33efda27` (implementation `380ba7c11`, task ticks `a33efda27`)
- **Verdict:** **PASS**

## Findings and closure

None blocking. Non-blocking coverage note: pagination tests do not explicitly assert non-open or
`sourceProject` filtering on a later page, although the unchanged filter chain is applied inside
every page (`packages/plugin-onedev-cli/src/host/forge.ts:656-660`) and existing tests cover
source-branch, target-project, and default-branch exclusion.

## Verified evidence

- **1.1:** `forge.ts:1074-1138` caches only successful counts and explicit `too-large` results,
  retries transient failures, keys cache and in-flight reads by change request, head, and target
  identity with a generation commit guard, and derives identity from `targetBranch`,
  `baseCommitHash`, and the latest update's `targetHeadCommitHash` (`:1317-1324`). Tests at
  `forge.test.ts:247-393` cover over-cap reuse, transient retry, each identity component, a pending
  target change, and the fallback download bearer token.
- **1.2:** `forge.ts:617-675` loops offsets `0..900` with count 100, derives progress from raw
  page rows, stops on short, repeated, no-new, or ten-page boundaries, returns the sanitized
  failure on any non-array page without partial refs, deduplicates by number, and preserves every
  filter per page. Tests at `forge.test.ts:429-512` cover short-page stop, repeated raw page,
  filtered-only continuation, malformed later page, and the 10-page/1,000-ref cap.
- **1.3:** `docs/plugins.md:385-390` and `:555-558` describe retries, over-cap `+0 −0` reuse, and
  the ten-page/100-result head lookup; Biome check passed.
- **1.4:** committed `lib/forge.js` matches TypeScript emit; the setup-vendored copy has the same
  SHA-256 (`09A8D037…94FE2`); `pnpm gen:check` reports 946 generated files match and
  `pnpm validate:repo` passed.

**Checks run by reviewer:** `pnpm exec vitest run packages/plugin-onedev-cli/test/forge.test.ts
--retry=0` (22/22 passed); `openspec validate harden-onedev-forge-provider --strict` (valid). No
files were modified.
