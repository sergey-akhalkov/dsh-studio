# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, code or generated-output edit.

## 1. Delivery guidance, rulebook and tests

**Owns:** `packages/plugin-openspec/assets/guidance/delivery-guidance.md`,
`packages/plugin-openspec/src/host/rulebook.ts`,
`packages/plugin-openspec/test/skill-provider.test.ts`,
`packages/plugin-openspec/test/rulebook.test.ts`

- [x] 1.1 Test first: extend `packages/plugin-openspec/test/skill-provider.test.ts` with assertions
  for the bounded post-GREEN simplification pass within task scope before lane review (behavior,
  contracts and tests unchanged; "no safe simplification" accepted; no separate artifact) and for
  the change-scoped seam pass over the merged diff before conformance and the full gate
  (duplicate mechanisms, state or rules and unnecessary adapters; refresh affected lane reviews and
  rerun affected checks when code changes; no artifact or user gate; repo-wide or architectural
  refactoring stays separate). Run `pnpm exec vitest run
  packages/plugin-openspec/test/skill-provider.test.ts` and expect RED. Then update
  `packages/plugin-openspec/assets/guidance/delivery-guidance.md` within the existing 10,240-byte
  budget, rerun the suite and expect GREEN. After GREEN, run the bounded task-scoped
  simplification pass over this task's guidance and test changes before lane review; keep
  behavior, contracts and tests green, and record the result or "no safe task-scoped
  simplification" in the task progress note without adding an artifact.
- [x] 1.2 Test first: extend `packages/plugin-openspec/test/rulebook.test.ts` with assertions that
  the Propose and Apply summaries name the bounded post-GREEN simplification before lane review and
  the change-scoped seam pass before conformance. Run `pnpm exec vitest run
  packages/plugin-openspec/test/rulebook.test.ts` and expect RED. Then update both summaries in
  `packages/plugin-openspec/src/host/rulebook.ts`, rerun the suite and expect GREEN. After GREEN,
  run the bounded task-scoped simplification pass over this task's rulebook and test changes
  before lane review; keep behavior, contracts and tests green, and record the result or "no safe
  task-scoped simplification" in the task progress note without adding an artifact.
- [x] 1.3 Lane review — a fresh independent read-only reviewer checks tasks 1.1–1.2 against the
  delta spec and design, confirms guidance delivery, semantic preservation, byte budget, rulebook
  match and test evidence, and records PASS or blockers in
  `openspec/changes/add-green-refactor-pass/reviews/lane-1.md`.

## 2. Generated outputs and delivery

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/add-green-refactor-pass/**`

- [x] 2.1 Regenerate compiled and setup-vendored outputs with `pnpm build` and `pnpm gen`; verify
  `pnpm gen:check`, `pnpm validate:repo` and `pnpm exec biome check` on the touched source, test
  and Markdown files pass with no unrelated generated drift.
- [ ] 2.2 Seam simplification pass — run the bounded behavior-preserving seam pass over the merged
  change diff (guidance, rulebook, tests and generated outputs) and look for duplicate mechanisms,
  duplicate state or rules and unnecessary adapters introduced by this change; keep behavior,
  contracts and tests green, remain within the approved scope and allow "no safe simplification".
  If the pass changes code, regenerate affected outputs, refresh the affected lane review and
  rerun affected checks before conformance. Record the result or "no safe simplification" in
  `reviews/conformance.md`; add no separate artifact or user gate.
- [ ] 2.3 Conformance — map every delta requirement and scenario, proposal goal and design
  decision to guidance, rulebook, test and check evidence; record the matrix in
  `openspec/changes/add-green-refactor-pass/reviews/conformance.md`, including the seam-pass
  result; fix gaps before the gate.
- [ ] 2.4 Full gate — run `pnpm check`, `pnpm gen:check`, `git diff --exit-code` after
  `pnpm build`, `pnpm validate:repo`, `pnpm validate:composition` and `openspec validate
  add-green-refactor-pass --strict` on the integrated tree; record exact results.
- [ ] 2.5 Integration review — a fresh independent read-only reviewer checks the combined tree,
  verifies the conformance matrix and records PASS or blockers in
  `openspec/changes/add-green-refactor-pass/reviews/integration-review.md`; new code, merges,
  conflicts or base updates invalidate PASS.
- [ ] 2.6 GIF — this change has no visible runtime behavior; record that a GIF is not applicable
  in `openspec/changes/add-green-refactor-pass/reviews/gif-evidence.md`.
- [ ] 2.7 PR — fetch the target branch, merge or rebase it into the working branch, resolve
  conflicts, rerun the full gate and integration review and refresh any affected lane review when
  code or the base changed, push and open the PR with the change link, review records and gate
  results; confirm it is mergeable with no conflicts and leave merging to the owner. No release or
  archive happens before the owner merges.
