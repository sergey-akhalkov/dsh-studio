# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, code or manifest edit.

## 1. Update polish guidance, wiring and tests

**Owns:** `packages/plugin-openspec/assets/guidance/update-polish.md`,
`packages/plugin-openspec/src/host/skills.ts`, `packages/plugin-openspec/package.json`,
`packages/plugin-openspec/test/skill-provider.test.ts`

- [x] 1.1 Test first, then implement and simplify: add failing assertions in
  `packages/plugin-openspec/test/skill-provider.test.ts` for update-change loading the polish asset
  after delivery guidance and reviewer routing and before the adapter note; only update-change
  loading it; the asset being LF-only and at most 4,096 UTF-8 bytes; the manifest listing it; the
  delivered procedure covering the default `/openspec-update-change <name>` audit, accepted-spec
  mapping without editing accepted specs, deriving the checklist from the currently loaded
  customization guidance, explicit non-duplication of policy, gap statuses, plan-only repair and
  missing plan-artifact permission, truthful implementation history, no fabricated verdicts or
  evidence, and fresh spec review after material edits. Assert the asset does not copy concrete
  current policy requirements such as lane tasks, the final serial group or GIF evidence. Run
  `pnpm exec vitest run packages/plugin-openspec/test/skill-provider.test.ts` and expect RED. Then
  add `assets/guidance/update-polish.md`, wire it in `src/host/skills.ts` and add it to the
  `package.json` `files` list without changing `delivery-guidance.md`; rerun the suite until PASS.
  Apply a bounded simplification pass after GREEN to this task's direct changes: remove removable
  paths, state, duplication or unnecessary adapters, keep behavior, contracts and tests, record
  `no safe simplification` if none exists, and rerun the suite after any simplification.
- [ ] 1.2 Lane review — a fresh read-only reviewer checks task 1.1 against the delta spec and
  design, confirms load order, exclusions, budget, manifest, non-duplication and test coverage, and
  records PASS or blockers in `openspec/changes/add-openspec-update-polish/reviews/lane-1.md`.

## 2. Generated output, verification and release

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/add-openspec-update-polish/**`, release manifests and `pnpm-lock.yaml`

- [ ] 2.1 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo` and
  `pnpm exec biome check` on touched source, test, Markdown and generated files pass.
- [ ] 2.2 Change-scoped seam pass — inspect the merged change diff for duplicate mechanisms, state,
  rules or unnecessary adapters introduced by this change; remove them while keeping behavior,
  contracts and tests green; allow `no safe simplification`; if this changes tracked source or
  guidance, regenerate outputs and rerun affected checks and the lane review; add no artifact or
  gate.
- [ ] 2.3 Conformance — map every delta requirement and scenario, proposal goal and design
  decision to guidance, source, tests and check evidence; record the matrix in
  `openspec/changes/add-openspec-update-polish/reviews/conformance.md`.
- [ ] 2.4 Full gate — run `pnpm verify:changed` (static checks plus affected package tests,
  including the setup suite selected by the plugin manifest change); if hooks change code or the
  platform base, rerun affected checks and review; record results in
  `openspec/changes/add-openspec-update-polish/reviews/full-gate.md`.
- [ ] 2.5 Integration review — a fresh read-only reviewer checks the combined tree and verifies the
  conformance matrix; record PASS or blockers in
  `openspec/changes/add-openspec-update-polish/reviews/integration-review.md`.
- [ ] 2.6 GIF — this change has no visible runtime behavior; record that a GIF is not applicable in
  `openspec/changes/add-openspec-update-polish/reviews/gif-evidence.md`.
- [ ] 2.7 Release — fetch `origin/main` and update the working branch from it; rerun required
  checks and renew integration review if the base changed. After green checks run
  `pnpm release:prepare --version 11.0.0-rc95` (or the next rc if main advanced), stage the
  prepared tree, verify `git diff --exit-code`, commit the release bump, push to `main` and verify
  CI, the `v<version>` tag, the published package and the plugin index. Then run `pnpm dogfood`,
  back up the profile files, apply the released setup in-process through `plugin_manager`
  `install_bundle` with the released commit spec, and verify the installed version and bundle
  selection; never restart/reload or run `install.ps1` from a hosted shell. The owner explicitly
  authorized this release; no PR is opened for this direct release flow, and spec sync/archive
  stay owner-owned.
