# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, test, metadata or generated-output edit.

## 1. Universal decision-question rule

**Owns:** `packages/plugin-working-principles/assets/working-principles/contract.md`,
`packages/plugin-working-principles/test/prompt.test.ts`,
`packages/plugin-working-principles/test/budget.test.ts`,
`packages/plugin-working-principles/test/skill-provider.test.ts`,
`packages/plugin-working-principles/package.json`,
`packages/plugin-working-principles/locale/en.json`

- [x] 1.1 Add failing assertions in `prompt.test.ts`, `budget.test.ts`, and `skill-provider.test.ts`
  for the explicit precedence line, universal scope, one focused question when an unverifiable
  choice changes scope or acceptance, user-requested batch wording, options with benefit/cost,
  conditional grounded `(Recommended)` recommendation and rationale, known options without a
  grounded recommendation, `multi_select` only for combinable choices, free text for unlisted
  choices, open-ended or ungrounded questions without invented options or recommendation,
  preselection/skip non-consent and pending as neither an answer nor consent, text fallback, no
  extra approvals, the raw 1,860-byte cap, the rendered 2,000-byte/500-token cap, and the updated
  opt-out behavior. Run
  `pnpm exec vitest run packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts packages/plugin-working-principles/test/skill-provider.test.ts`
  and expect RED.
- [x] 1.2 Replace the first line and question line in `assets/working-principles/contract.md` with
  the precedence line and universal bullet, and update the plugin descriptions in `package.json`
  and `locale/en.json`; rerun the same three suites until GREEN and keep the measured rendered
  section within the owner-approved 2,000-byte/500-token budget. After GREEN, run a bounded
  task-scoped simplification pass over the changed guidance, metadata and tests, keep
  behavior/contracts/tests, and record the result or "no safe task-scoped simplification" in the
  task progress note without adding an artifact.
- [x] 1.3 Lane review — a fresh read-only reviewer checks tasks 1.1–1.2 against the delta specs and
  design, confirms the precedence wording, universal rule conditions, marker, budget, metadata and
  test evidence, and records PASS or blockers in
  `openspec/changes/require-user-question-rule/reviews/lane-1.md`.

## 2. Generated outputs, verification and delivery

**Owns:** `packages/setup/node_modules/@dsh-studio/plugin-working-principles/**`,
`openspec/changes/require-user-question-rule/**`

- [ ] 2.1 Regenerate the setup-vendored plugin with `pnpm gen`; verify `pnpm gen:check` passes and
  the vendored contract, manifest and locale match the source files.
- [ ] 2.2 Seam simplification pass — inspect the merged change diff for duplicate mechanisms, state,
  rules or unnecessary adapters introduced by this change; remove them while keeping behavior,
  contracts and tests green; allow "no safe simplification". If the pass changes tracked files,
  regenerate outputs and rerun affected checks and the lane review; add no artifact or gate.
- [ ] 2.3 Behavioral smoke check — with the updated plugin loaded in a host/profile, check a normal
  session, Explore and another active workflow for the DSH card with options, descriptions and
  recommendation, the text fallback when the tool is unavailable, and removal of the section with
  `alwaysOn: false`. If live model compliance cannot be checked, record that limitation instead of
  claiming it.
- [ ] 2.4 Conformance — map every delta requirement and scenario, proposal goal and design decision
  to asset, tests, generated output and check evidence; record the matrix and seam-pass result in
  `openspec/changes/require-user-question-rule/reviews/conformance.md` and fix gaps.
- [ ] 2.5 Full gate — run `pnpm verify:changed`, `pnpm gen:check`, `pnpm validate:repo`,
  `openspec validate require-user-question-rule --strict`, and `pnpm exec biome check` on touched
  files; verify `pnpm build` leaves no diff; record exact results in
  `openspec/changes/require-user-question-rule/reviews/full-gate.md`.
- [ ] 2.6 Integration review — a fresh read-only reviewer checks the combined tree and conformance
  matrix against the delta specs, design, tests and final evidence, and records PASS or blockers in
  `openspec/changes/require-user-question-rule/reviews/integration-review.md`.
- [ ] 2.7 GIF evidence — this change has no UI code changes; the owner explicitly accepted the
  existing DSH question card as the UX reference and waived new journey variants and GIF
  (recorded in `design.md`). Record that a GIF is not applicable in
  `openspec/changes/require-user-question-rule/reviews/gif-evidence.md`.
- [ ] 2.8 PR — after owner authorization for publication, fetch the target branch, merge or rebase
  it into the working branch, resolve conflicts, rerun the full gate and integration review (and
  refresh the affected lane review) when code or the base changed, push and open the PR with the
  change link, review records and gate results; confirm it is mergeable with no conflicts and leave
  merging to the owner.
