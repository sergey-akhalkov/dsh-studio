## 1. Host plugin and snapshot

- [x] 1.1 Add `packages/plugin-selection-sync` with manifest, fragment, metadata, TypeScript project,
  and deterministic saved-state reader/format (`src/host/selection.ts`).
- [x] 1.2 Add the bounded Git plumbing publisher (`src/host/git.ts`): fetch, create commit containing
  only the snapshot, no-force push, rejected-push retry, no working-tree changes.
- [x] 1.3 Wire the opt-in update on start and `plugin-manager/changed`, coalesced and disposable, with
  `desktop`-only default profile and safe state path.
- [x] 1.4 Add tests for saved-state composition, path validation, publication, concurrent push, and
  plugin wiring, including rejected-push retry; verify with
  `pnpm exec vitest run packages/plugin-selection-sync/test` (22 passed).

## 2. Composition, docs, and gate

- [x] 2.1 Regenerate plugin/setup composition and vendored output with `pnpm gen`.
- [x] 2.2 Document the opt-in configuration, snapshot contract, and Git behavior in `docs/plugins.md`
  and the README plugin table.
- [x] 2.3 Run the affected static, generation, build, and runtime checks; record the results and
  leave the main-branch publication to the handoff. Passed: `pnpm build`, `pnpm gen:check`,
  `pnpm validate:repo`, `pnpm validate:composition`, `pnpm exec biome check` on touched files, and
  `pnpm exec vitest run scripts/test/dev-loop.test.ts packages/plugin-selection-sync/test`
  (138 tests across 4 files).
- [x] 2.4 Classify `profiles/<name>.plugins.json` as data-only in `scripts/affected-tests.ts` with
  coverage in `scripts/test/affected-tests.test.ts`, and document that automatic snapshot commits
  select no test suite in CI or `pnpm verify:changed`.
