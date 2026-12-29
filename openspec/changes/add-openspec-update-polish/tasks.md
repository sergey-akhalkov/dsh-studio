# Tasks

> Preconditions: implementation runs in the change's worktree; a spec-review PASS is recorded in
> `reviews/spec-review.md` before any guidance, code or manifest edit.

## 1. Update polish guidance, wiring and tests

**Owns:** `packages/plugin-openspec/assets/guidance/update-polish.md`,
`packages/plugin-openspec/src/host/skills.ts`, `packages/plugin-openspec/package.json`,
`packages/plugin-openspec/test/skill-provider.test.ts`

- [ ] 1.1 Add failing assertions in `packages/plugin-openspec/test/skill-provider.test.ts` for:
  update-change loads the polish asset after delivery guidance and reviewer routing and before the
  adapter note; only update-change loads it; the asset is LF-only and at most 4,096 UTF-8 bytes;
  the manifest lists it; and the delivered text requires a delivery-policy audit, gap matrix,
  accepted-spec-to-change resolution, plan-only boundaries, missing plan-artifact permission,
  truthful implementation history and fresh spec review after material edits. Run
  `pnpm exec vitest run packages/plugin-openspec/test/skill-provider.test.ts` and expect RED.
- [ ] 1.2 Add `assets/guidance/update-polish.md`, wire it in `src/host/skills.ts` and add it to
  the `package.json` `files` list without changing `delivery-guidance.md`. Rerun the skill-provider
  suite until PASS.
- [ ] 1.3 Lane review — a fresh read-only reviewer checks tasks 1.1–1.2 against the delta spec and
  design, confirms load order, exclusions, budget, manifest and test coverage, and records PASS or
  blockers in `openspec/changes/add-openspec-update-polish/reviews/lane-1.md`.

## 2. Generated output, verification and release

**Owns:** `packages/plugin-openspec/lib/**`, `packages/setup/**`,
`openspec/changes/add-openspec-update-polish/**`, release manifests and `pnpm-lock.yaml`

- [ ] 2.1 Regenerate compiled and setup-vendored outputs with `node scripts/build.ts` and
  `node scripts/generate.ts`; verify `node scripts/generate.ts --check`, `pnpm validate:repo` and
  `pnpm exec biome check` on touched source, test, Markdown and generated files pass.
- [ ] 2.2 Conformance — map every delta requirement and scenario, proposal goal and design
  decision to guidance, source, tests and check evidence; record the matrix in
  `openspec/changes/add-openspec-update-polish/reviews/conformance.md`.
- [ ] 2.3 Full gate — run `pnpm exec vitest run packages/plugin-openspec/test`,
  `pnpm exec tsc -p tsconfig.check.json`, `pnpm exec biome check .`,
  `node scripts/generate.ts --check` and `pnpm validate:repo`; record results in
  `openspec/changes/add-openspec-update-polish/reviews/full-gate.md`.
- [ ] 2.4 Integration review — a fresh read-only reviewer checks the combined tree and verifies the
  conformance matrix; record PASS or blockers in
  `openspec/changes/add-openspec-update-polish/reviews/integration-review.md`.
- [ ] 2.5 GIF — this change has no visible runtime behavior; record that a GIF is not applicable in
  `openspec/changes/add-openspec-update-polish/reviews/gif-evidence.md`.
- [ ] 2.6 Release — fetch `origin/main` and update the working branch from it; rerun required
  checks and renew integration review if the base changed. After green checks run
  `pnpm release:prepare --version 11.0.0-rc95` (or the next rc if main advanced), stage the
  prepared tree, verify `git diff --exit-code`, commit the release bump, push to `main` and verify
  CI, the `v<version>` tag and the published package. The owner explicitly authorized this release;
  no PR is opened for this direct release flow, and spec sync/archive stay owner-owned.
