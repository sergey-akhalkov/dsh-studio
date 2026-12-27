# Lane 4 review — shared cleanup and repository guards

- Reviewer: Codex agent-18, fresh read-only session
- Reviewed commit: `452958448c2a030ffbb4028eaff413d019ccc8f9`
- Range: lane 4 commits `0ffd60d2e`, `52ec7dc18`, `38cc8095a`, `452958448`
- Verdict: PASS
- Date: 2026-12-27

## Scope

Tasks 4.1–4.5: release helper relocation, Backlog removal, dev-host review-deferral removal,
shared documentation and `openspec/config.yaml` cleanup, and repository policy guards.

## Findings and closure

1. Session-retro still read Backlog monitor/issue state and the Backlog registry and secret key.
   Moved its settings to `.dsh/session-retro/config.json`, removed the release-closeout state
   machinery and its tests/fixtures, renamed the default secret key to
   `dsh-studio-session-retro/github-app`, and updated skill, docs and generated outputs.
2. The guard excluded all of `openspec/`, so a Workflows instruction in `openspec/config.yaml`
   passed. `scanOpenSpecConfigPolicy` now runs the removed-dependency scanner over the config too,
   with a regression test.
3. Test files were exempt without bound, so a positive removed dependency inside a test passed.
   Replaced the blanket exemption with explicit bounded negative test/fixture paths and added a
   test asserting a positive dependency in an ordinary test file is rejected.
4. Backlog directory checks built `plugin/backlog` instead of `plugin-backlog`. Corrected both live
   and vendored paths and tested that each directory is caught with harmless content.

The prior review also found the observability guidance row still named the removed
`working-principles` skill; it now points at `verify-change`. All fixes were re-reviewed in
`452958448`; no blocking findings remain.

## Evidence

- `pnpm validate:repo`: no problems, 24 plugin packages.
- `pnpm gen:check`: 700 generated files match.
- `node scripts/build.ts`: 24 workspace packages and 6 client bundles built.
- `pnpm exec vitest run scripts/test/openspec.test.ts`: 17 tests passed.
- `pnpm exec vitest run packages/plugin-session-retro/test`: 157 tests passed.
- `pnpm exec vitest run packages/plugin-observability/test packages/plugin-working-principles/test`:
  all package tests passed during the fix cycle.

## Deferred notes

- Historical archives, release notes, `docs/openspec-status.md` and dated acceptance records remain
  unchanged and are excluded from the policy guards.
- Pre-existing generated stale vendored source/test copies were replaced by `pnpm gen`; the setup
  now contains only publishable package files.
