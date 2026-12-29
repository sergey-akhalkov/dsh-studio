# Tasks

Serial plan: one lane owns the single client module, its CSS, the shared panel helpers and the row
tests; generated output and the final gate follow.

## 1. Percentage gutter and clean card UI

**Owns:** `packages/plugin-openspec/src/client/index.tsx`,
`packages/plugin-openspec/src/client/panel.ts`, `packages/plugin-openspec/test/panel.test.ts`

- [ ] 1.1 RED — update and add failing row tests for the floored completion percentage in active
  and archived gutters, the exact counts in its title, the dash with no tasks, `100%` only when all
  tasks are done, absence of status labels/dots and active-detail status tag, the `Finish plan`
  action, and the tasks navigation entry without a repeated total; verify the updated test file
  fails against the old UI for the intended assertions.
- [ ] 1.2 GREEN — implement the shared percentage gutter helper and remove derived status labels
  and dots from the change cards, the active detail status tag, and the unused `phaseTone`/`phaseDot`
  helpers; replace the planning status control with the `Finish plan` action and update the English
  label map; run the narrow panel test and record the GREEN result. Then perform the bounded
  simplification pass over the changed helper, markup and label map and record the result.
- [ ] 1.3 Polish — apply the token-only card polish in `PANEL_CSS`: 72px centred gutter, 18px
  percentage type with semantic progress colours, compact spacing, shipped `Button` actions, and
  no status-row or dot rules; verify the CSS contract test and narrow panel test pass.
- [ ] 1.4 Lane review — a fresh independent read-only reviewer checks tasks 1.1–1.3 against the
  delta spec and design, the changed code and tests, and records PASS or blockers in
  `openspec/changes/polish-openspec-change-cards/reviews/lane-1.md`.

## 2. Generated output and delivery

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/polish-openspec-change-cards/**`

- [ ] 2.1 Regenerate compiled and setup-vendored outputs with `pnpm build` and `pnpm gen`; verify
  `pnpm gen:check`, `pnpm validate:repo`, and Biome on touched files pass with no unrelated generated
  drift.
- [ ] 2.2 Seam simplification pass — run the bounded behavior-preserving seam pass over the change
  diff and remove duplicate mechanisms/state or unnecessary adapters; record the result in
  `reviews/conformance.md`; refresh lane review and checks if code changes.
- [ ] 2.3 Conformance — map every delta requirement and scenario, proposal goal and design decision
  to code, test and rendered evidence; record the matrix in `reviews/conformance.md`, including
  viewport/theme rendered evidence under `reviews/ui/`, and fix gaps before the gate.
- [ ] 2.4 Full gate — run `pnpm check`, `pnpm gen:check`, `git diff --exit-code` after `pnpm build`,
  `pnpm validate:repo`, and `openspec validate polish-openspec-change-cards --strict` on the
  integrated tree; record exact results.
- [ ] 2.5 Integration review — a fresh independent read-only reviewer checks the combined tree, the
  conformance matrix and the rendered evidence, and records PASS or blockers in
  `reviews/integration-review.md`.
- [ ] 2.6 GIF / PR — record rendered visible evidence (or state why a GIF is not applicable) and,
  only with the owner's explicit publication authorization, fetch the target branch, rebase, rerun
  checks and open the PR; leave merging and spec sync/archive to the owner.
