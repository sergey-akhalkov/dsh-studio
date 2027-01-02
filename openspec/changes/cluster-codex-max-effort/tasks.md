# Tasks

## 1. Host policy and regression tests

- [ ] 1.1 Add `packages/plugin-remote-agents/src/host/codex-effort.ts` with CODEX_HOME path resolution, TOML-aware forced top-level max replacement for `model_reasoning_effort` and `plan_mode_reasoning_effort`, a per-file exclusive lock, targeted in-place value writes for existing keys, byte-preserving insertion, updates for existing profile files and configured-workspace project configs, compare-before-replace retry/skip for rewrites, and an activation plus periodic enforcer with cleanup. Verify with the new unit test suite.
- [ ] 1.2 Add `packages/plugin-remote-agents/test/codex-effort.test.ts` covering fresh creation, explicit lower-value overwrite, preserved comments/tables/mixed line endings/missing trailing newline, quoted keys, multi-line string/array/inline-table lookalikes, CODEX_HOME and HOME fallback, higher-precedence existing profile and project configs without creating missing ones, idempotence, periodic correction after a local edit, deterministic unrelated edit after the last check on the in-place path, change before replace retry on the rewrite path, exhaustion preserving the concurrent edit, lock serialization, and write-error isolation.
- [ ] 1.3 Wire the enforcer into `plugin-remote-agents/src/host/index.ts` after config resolution with configured workspace roots, register disposal through `ctx.effect`, and document the policy in the plugin README. Verify with `pnpm exec vitest run packages/plugin-remote-agents/test/codex-effort.test.ts packages/plugin-remote-agents/test/host-scaffold.test.ts`.

## 2. Verification, spec, and release

- [ ] 2.1 Record the requirement in the `remote-agents` delta, sync it into `openspec/specs/remote-agents/spec.md`, validate with `openspec validate cluster-codex-max-effort`, and archive the change.
- [ ] 2.2 Run static checks (`pnpm verify:changed`) and the affected plugin suites with fresh inputs.
- [ ] 2.3 Prepare and publish the next RC, push `main`, wait for green CI and the published GitHub release.
- [ ] 2.4 Run `pnpm dogfood`, back up live profile files, apply the released setup via `plugin_manager`, and verify the installed version, Codex max config, and automatic overwrite behavior.
