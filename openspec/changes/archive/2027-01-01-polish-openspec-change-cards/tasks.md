# Tasks

Serial plan: one lane owns the single client module, its CSS, the shared panel helpers and the row
tests; generated output and the final gate follow.

## 1. Percentage gutter and clean card UI

**Owns:** `packages/plugin-openspec/src/client/index.tsx`,
`packages/plugin-openspec/src/client/panel.ts`, `packages/plugin-openspec/test/panel.test.ts`

- [x] 1.1 Test-first implementation and polish — update and add failing row tests for the floored
  completion percentage and exact counts in active and archived gutters (title plus
  assistive-technology text), the dash with no tasks, `100%` only when all tasks are done, absence
  of status labels/dots and active-detail status tag, the `Finish plan` action, and the tasks
  navigation entry showing its total; verify RED against the old UI. Implement the shared
  percentage gutter helper, remove derived status labels/dots, active-detail status tag and unused
  `phaseTone`/`phaseDot` helpers, replace the planning status with `Finish plan`, update the label
  map, and apply the token-only CSS polish (72px centred gutter without a visible caption, shipped `--dsw-font-m-18`
  percentage type — 16px/28px in the installed host — with semantic progress colours, compact
  spacing, shipped `Button` actions, no status-row/dot rules); verify GREEN
  on the narrow panel and CSS contract tests. Then run the bounded behavior-preserving
  simplification pass over the changed helper, markup, CSS and label map and record RED/GREEN and
  the simplification result in the task progress note.
- [x] 1.2 Lane review — a fresh independent read-only reviewer checks task 1.1 against the
  delta spec and design, the changed code and tests, and records PASS or blockers in
  `openspec/changes/polish-openspec-change-cards/reviews/lane-1.md`.

## 2. Generated output and delivery

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/polish-openspec-change-cards/**`

- [x] 2.1 Regenerate compiled and setup-vendored outputs with `pnpm build` and `pnpm gen`; verify
  `pnpm gen:check`, `pnpm validate:repo`, and Biome on touched files pass with no unrelated generated
  drift.
- [x] 2.2 Seam simplification pass — run the bounded behavior-preserving seam pass over the change
  diff and remove duplicate mechanisms/state or unnecessary adapters; record the result in
  `reviews/conformance.md`; refresh lane review and checks if code changes.
- [x] 2.3 Conformance — map every delta requirement and scenario, proposal goal and design decision
  to code, test and rendered evidence; record the matrix in `reviews/conformance.md`, including
  viewport/theme rendered evidence under `reviews/ui/`, and fix gaps before the gate.
- [x] 2.4 Full gate — run `pnpm check`, `pnpm gen:check`, `git diff --exit-code` after `pnpm build`,
  `pnpm validate:repo`, and `openspec validate polish-openspec-change-cards --strict` on the
  integrated tree; record exact results.
- [x] 2.5 Integration review — a fresh independent read-only reviewer checks the combined tree, the
  conformance matrix and the rendered evidence, and records PASS or blockers in
  `reviews/integration-review.md`; new code, merges, conflicts, base updates or changed
  comparison evidence invalidate PASS.
- [x] 2.6 GIF — record and inspect a sanitized GIF of the approved card scenario on the final tree
  with no secrets or unrelated sessions, store it under `reviews/ui/`, and record its metadata and
  inspection result in `reviews/ui/README.md`.
- [x] 2.7 Release — fetch `origin/main` and update the working branch from it; rerun required
  checks and renew integration review if the base changed. After green checks run
  `pnpm release:prepare --version 11.0.0-rc100` (and later `11.0.0-rc103` for the follow-up
  caption/total tweak, using the next rc when main advanced), stage the
  prepared tree, verify `git diff --exit-code`, commit the release bump, push to `main` and verify
  CI, the `v<version>` tag, the published package and the plugin index. Then run `pnpm dogfood`,
  back up the profile files, apply the released setup in-process through `plugin_manager`
  `install_bundle` with the released commit spec, and verify the installed version and bundle
  selection; never restart/reload or run `install.ps1` from a hosted shell. The owner requested
  this follow-up after the card-polish release; no PR is opened for this direct release flow,
  and spec sync/archive stay owner-owned.
