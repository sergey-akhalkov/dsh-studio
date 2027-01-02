# Tasks

## 1. Installer default and isolated tests

- [ ] 1.1 Extend `install.ps1` to add missing top-level `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` to the Codex config selected by `CODEX_HOME` or `$HOME/.codex`, preserving existing values, comments, tables, and read-only TOML syntax-aware detection of bare and quoted keys plus multi-line strings/arrays/inline tables, inserting only new bytes so original line endings and missing trailing newline are untouched, backing up an existing file, reporting the plan in dry run, and writing atomically. Verify with `pnpm exec vitest run scripts/test/installer-codex-effort.test.ts`.
- [ ] 1.2 Add `scripts/test/installer-codex-effort.test.ts` covering fresh creation, dry-run no-write, rerun idempotence, partial top-level keys with a table-scoped key, quoted keys, multi-line strings/arrays/inline tables, preserved local override, backup content, mixed line endings without a trailing newline, the `$HOME/.codex` fallback, and a deterministic concurrent-edit case; include the suite in `scripts/affected-tests.ts` `SETUP_TESTS`.
- [ ] 1.3 Isolate Codex config writes from the real owner profile: set a throwaway `CODEX_HOME` in `scripts/validate-installer.ts`, `scripts/dogfood.ts`, and the installer call in `scripts/accept-hindsight.ts`, and clear inherited `CODEX_HOME` in `scripts/test/installer-hindsight-removal.test.ts`. Verify the affected installer suites pass.
- [ ] 1.4 Re-read the Codex config immediately before applying the default and retry the merge when it changed during backup or before replace; abort with a rerun message instead of overwriting a concurrent edit. Verify with the concurrent-edit regression test.

## 2. Spec, checks, and release

- [ ] 2.1 Record the requirement in the `portable-setup` delta, sync it into `openspec/specs/portable-setup/spec.md`, validate with `openspec validate installer-codex-max-effort`, and archive the change.
- [ ] 2.2 Run static checks (`pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`) and affected tests (`pnpm verify:changed`) with fresh inputs.
- [ ] 2.3 Prepare and publish the next RC release with `pnpm release:prepare --version <next>`, push `main`, wait for green CI and the published GitHub release.
- [ ] 2.4 After release run `pnpm dogfood`, back up live profile files, apply the released setup via `plugin_manager` in-process, and verify the installed version and bundle.
