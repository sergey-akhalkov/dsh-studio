# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance or code edit.

## 1. Feasibility guidance, rulebook and tests

**Owns:** `packages/plugin-openspec/assets/guidance/**`,
`packages/plugin-openspec/src/host/rulebook.ts`,
`packages/plugin-openspec/test/explore-guidance.test.ts`,
`packages/plugin-openspec/test/skill-provider.test.ts`,
`packages/plugin-openspec/test/rulebook.test.ts`

- [x] 1.1 Add the feasibility, prototype and review rules to the delivered guidance. Test first:
  extend `packages/plugin-openspec/test/explore-guidance.test.ts` and
  `packages/plugin-openspec/test/skill-provider.test.ts` with assertions for the feasibility gate
  before options, verified prototype mechanism, unapproved external changes, independent reviewer
  feasibility checks, blocking upstream prerequisites and reassessment when the base or scope
  changes, direct Propose/Update without Explore, in-scope task feasibility, and suspended or
  unavailable Codex collaboration keeping the lead-only evidence threshold; run
  `pnpm exec vitest run packages/plugin-openspec/test/explore-guidance.test.ts
  packages/plugin-openspec/test/skill-provider.test.ts` and expect RED. Then update
  `packages/plugin-openspec/assets/guidance/explore-context.md` and
  `packages/plugin-openspec/assets/guidance/delivery-guidance.md` with concise wording that keeps
  the delivery guidance at most 10,240 UTF-8 bytes; rerun the two suites until PASS.
- [x] 1.2 Reflect the feasibility rules in the rulebook. Test first: extend
  `packages/plugin-openspec/test/rulebook.test.ts` to expect the feasibility note on Explore and
  proposal/apply descriptions; run `pnpm exec vitest run
  packages/plugin-openspec/test/rulebook.test.ts` and expect RED. Then update
  `packages/plugin-openspec/src/host/rulebook.ts` without claiming automatic validation; rerun the
  suite until PASS.
- [x] 1.3 Lane review — an independent read-only reviewer checks tasks 1.1–1.2 against the delta
  specs and design, confirms the guidance is delivered to the intended skills, budgets hold,
  rulebook matches, and records PASS or blockers in
  `openspec/changes/require-design-feasibility/reviews/lane-1.md`.

## 2. Generated setup and verification

**Owns:** `packages/setup/**`, `packages/plugin-openspec/lib/**`,
`openspec/changes/require-design-feasibility/**`

- [x] 2.1 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo` and
  `pnpm exec biome check` on touched source, test and Markdown files pass.
- [ ] 2.2 Conformance — map every delta requirement and scenario, proposal goal and design
  decision to guidance, rulebook, test and check evidence; record the matrix in
  `openspec/changes/require-design-feasibility/reviews/conformance.md`.
- [ ] 2.3 Full gate — run the integrated affected checks (`pnpm exec vitest run
  packages/plugin-openspec/test`, `pnpm exec tsc -p tsconfig.check.json`, `pnpm exec biome check .`,
  `node scripts/generate.ts --check`, `pnpm validate:repo`) and record results.
- [ ] 2.4 Integration review — an independent read-only reviewer checks the combined tree and
  verifies the conformance matrix; record PASS or blockers in
  `openspec/changes/require-design-feasibility/reviews/integration-review.md`.
- [ ] 2.5 GIF — this change has no visible runtime behavior; record that a GIF is not applicable.
- [ ] 2.6 PR — fetch the target branch, rebase or merge it into the working branch, rerun required
  checks if the base changed, push and open the PR with the change link, review records and gate
  results only after the owner authorizes publication; resolve every conflict, rerun the full
  gate and renew integration review when code or base changed, confirm the PR has no merge
  conflicts before completion, and leave merging to the owner.
