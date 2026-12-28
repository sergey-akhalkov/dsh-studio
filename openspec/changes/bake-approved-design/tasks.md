# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, code or generated-output edit.

## 1. Guidance, rulebook and tests

**Owns:** `packages/plugin-openspec/assets/guidance/**`,
`packages/plugin-openspec/src/host/rulebook.ts`,
`packages/plugin-openspec/test/explore-guidance.test.ts`,
`packages/plugin-openspec/test/skill-provider.test.ts`,
`packages/plugin-openspec/test/rulebook.test.ts`

- [x] 1.1 Add the tracked approved-prototype rule, spec-review check, conformance visual evidence,
  integration comparison/evidence-currentness rules and Explore handoff. Test first: extend
  `packages/plugin-openspec/test/skill-provider.test.ts` with assertions for
  `openspec/changes/<name>/design/approved/`, `index.html`, required local assets and state captures,
  `design.md` link/approved states/flows/artifact revision/user approval, scratch or ignored paths,
  spec-review verification, renewed approval/spec review for any change to the reference,
  approved states/flows or approved UX (no material qualifier),
  `reviews/ui/` final evidence with commit/viewport/theme/scenario, integration comparison and
  approved-deviation exception, evidence currentness (contradictory added or changed evidence
  reopens; consistent supplementary evidence leaving reviewed inputs unchanged preserves), and the
  modified `Spec review precedes the human handoff` scenario: checkbox/review-record/GIF-delivery
  exemptions do not cover contradictory added or changed comparison evidence;
  extend `packages/plugin-openspec/test/explore-guidance.test.ts` for the approved-prototype handoff
  and Explore writing no OpenSpec artifact; extend
  `packages/plugin-openspec/test/rulebook.test.ts` for the new Explore/Propose/Apply obligations.
  Run
  `pnpm exec vitest run packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/explore-guidance.test.ts packages/plugin-openspec/test/rulebook.test.ts`
  and expect RED. Then update `delivery-guidance.md` (compress existing prose to stay within 10,240
  UTF-8 bytes), `explore-context.md` and `rulebook.ts`; rerun the three suites until PASS.
- [x] 1.2 Lane review — an independent read-only reviewer checks task 1.1 against the delta specs
  and design, confirms guidance delivery, semantic preservation, byte budget, rulebook match and
  test evidence, and records PASS or blockers in
  `openspec/changes/bake-approved-design/reviews/lane-1.md`.

## 2. Generated outputs and verification

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/bake-approved-design/**`

- [x] 2.1 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo` and
  `pnpm exec biome check` on touched source, test and Markdown files pass.
- [x] 2.2 Conformance — map every delta requirement and scenario, proposal goal and design decision
  to guidance, rulebook, test and check evidence; record the matrix in
  `openspec/changes/bake-approved-design/reviews/conformance.md`.
- [x] 2.3 Full gate — run the integrated affected checks (`pnpm exec vitest run
  packages/plugin-openspec/test`, `pnpm exec tsc -p tsconfig.check.json`, `pnpm exec biome check .`,
  `node scripts/generate.ts --check`, `pnpm validate:repo`) and record results.
- [x] 2.4 Integration review — an independent read-only reviewer checks the combined tree and
  verifies the conformance matrix; record PASS or blockers in
  `openspec/changes/bake-approved-design/reviews/integration-review.md`.
- [x] 2.5 GIF — this change has no visible runtime behavior; record that a GIF is not applicable.
- [x] 2.6 PR — fetch the target branch, merge or rebase it into the working branch, rerun required
  checks if the base changed, push and open the PR with the change link, review records and gate
  results only after the owner authorizes publication; resolve every conflict, rerun the full gate
  and renew integration review when code or base changed, confirm the PR has no merge conflicts
  before completion, and leave merging to the owner. Opened
  https://github.com/sergey-akhalkov/dsh-studio/pull/85 against `origin/main` `4cdfe0c64`;
  mergeable with no conflicts; the owner authorized merge and release.
