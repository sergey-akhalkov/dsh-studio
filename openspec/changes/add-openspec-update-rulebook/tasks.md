# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any source, test or generated edit.

## 1. Rulebook Update entry, client types and summary

**Owns:** `packages/plugin-openspec/src/host/rulebook.ts`,
`packages/plugin-openspec/src/client/panel.ts`,
`packages/plugin-openspec/src/client/index.tsx`,
`packages/plugin-openspec/test/rulebook.test.ts`,
`packages/plugin-openspec/test/panel.test.ts`

- [x] 1.1 Test first, then implement and simplify: extend
  `packages/plugin-openspec/test/rulebook.test.ts` to expect workflows in lifecycle order
  `explore, propose, update, apply, archive`, assert the Update `custom: true`, skill
  `openspec-update-change`, command `/openspec-update-change <name>`, instructions summary and
  notes for load order, customization-derived checklist, accepted-spec mapping, no panel button
  and plan-only handoff, and update the two workflow-length expectations from 4 to 5. Update the
  `panel.test.ts` translation stub and rendering test with an Update workflow, assert the command
  and plugin-managed text render, and assert the `view: 'summary'` row summary names Update. Run
  `pnpm exec vitest run packages/plugin-openspec/test/rulebook.test.ts packages/plugin-openspec/test/panel.test.ts`
  and expect RED. Then add the Update entry between Propose and Apply, widen the host and client
  workflow id types with `update`, and update the `rulebook.summary` copy to list Update; rerun
  both suites until PASS. Apply a bounded simplification pass after GREEN to this task's direct
  changes, keep behavior/contracts/tests, record `no safe simplification` if none exists, and
  rerun the suites after any simplification.
- [x] 1.2 Lane review — a fresh read-only reviewer checks task 1.1 against the delta spec and
  design, confirms the Update card data, lifecycle order, client type/summary change, tests and
  read-only behavior, and records PASS or blockers in
  `openspec/changes/add-openspec-update-rulebook/reviews/lane-1.md`.

## 2. Generated output, verification and release

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/add-openspec-update-rulebook/**`, release manifests and `pnpm-lock.yaml`

- [x] 2.1 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo` and
  `pnpm exec biome check` on touched source, test, Markdown and generated files pass.
- [x] 2.2 Change-scoped seam pass — inspect the merged change diff for duplicate mechanisms, state,
  rules or unnecessary adapters introduced by this change; remove them while keeping behavior,
  contracts and tests green; allow `no safe simplification`; if this changes tracked source or
  guidance, regenerate outputs and rerun affected checks and the lane review; add no artifact or
  gate.
- [x] 2.3 Conformance and rendered evidence — exercise the plugin settings page on the final tree
  in a sanitized throwaway `DSH_HOME` or dev host; capture and inspect real rendered evidence of
  the Update card including skill, command and rules under
  `openspec/changes/add-openspec-update-rulebook/reviews/ui/` with commit, viewport/theme and
  scenario, and map every delta requirement and scenario, proposal goal and design decision to
  guidance, source, tests, rendered evidence and check evidence in
  `openspec/changes/add-openspec-update-rulebook/reviews/conformance.md`.
- [x] 2.4 Full gate — run `pnpm verify:changed` (static checks plus affected package tests,
  including the suites selected by the changed plugin files); if hooks change code or the
  platform base, rerun affected checks and review; record results in
  `openspec/changes/add-openspec-update-rulebook/reviews/full-gate.md`.
- [x] 2.5 Integration review — a fresh read-only reviewer checks the combined tree and verifies the
  conformance matrix; record PASS or blockers in
  `openspec/changes/add-openspec-update-rulebook/reviews/integration-review.md`.
- [x] 2.6 GIF evidence — record and inspect a genuine GIF of the visible Update card on the final
  tree without secrets or unrelated sessions, store it under
  `openspec/changes/add-openspec-update-rulebook/reviews/`, and record its metadata and
  inspection result in `reviews/gif-evidence.md`. If no genuine GIF can be produced, leave this
  task open and record the concrete reason or an explicit owner exception; do not substitute a
  single frame. If the capture reveals a defect, fix it and repeat conformance, full gate and
  integration review.
- [x] 2.7 Release — fetch `origin/main` and update the working branch from it; rerun required
  checks and renew integration review if the base changed. After green checks run
  `pnpm release:prepare --version 11.0.0-rc97` (or the next rc if main advanced), stage the
  prepared tree, verify `git diff --exit-code`, commit the release bump, push to `main` and verify
  CI, the `v<version>` tag, the published package and the plugin index. Then run `pnpm dogfood`,
  back up the profile files, apply the released setup in-process through `plugin_manager`
  `install_bundle` with the released commit spec, and verify the installed version and bundle
  selection; never restart/reload or run `install.ps1` from a hosted shell. The owner requested
  this follow-up after the update-polish release; no PR is opened for this direct release flow,
  and spec sync/archive stay owner-owned.
