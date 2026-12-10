# Proposal

## Why

On December 8, two gates were running alongside the dev host and build watcher. One gate was still
in `pnpm test` after 52 minutes. Earlier release runs used `VITEST_MAX_WORKERS=1` after timing tests
failed at the configured four-worker cap. The December 1 Vitest report puts 77% of summed file time
in 15 files. Its slowest file, `plugin-worktrees/test/routes.test.ts`, spent 206.5 seconds on 42
cases that repeatedly construct real Git repositories.

The same loaded-host measurements put typecheck at 49.2 seconds. Installer validation failed after
625 seconds because its fixture URL had an empty port. Both costs recur in the default `pnpm validate`.

## What Changes

- Keep the four-worker gate default, fix the timing-sensitive tests, and retire the single-worker
  full-gate rerun from the release procedure.
- Build a reusable Git template for each repeated fixture shape in the dominant suites. Give every
  case its own writable repository and create its linked worktrees there.
- Make `pnpm validate` run `pnpm check`, `pnpm gen:check`, and `pnpm validate:repo`. Keep composition
  and installer validation as standalone commands and explicit release and CI checks.
- Enable incremental checking for the existing `pnpm typecheck` project.
- Publish the installer fixture server's bound port atomically and validate it before building a URL.
- Key goal-continuity's cold-resume entries and settled-root records by session and child handle, so a
  start consumes only its own session's entry and two sessions that share a handle keep their own roots.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. Verification cadence and gate procedures are documented in `docs/`. This tooling change
carries no spec delta.

## Impact

The implementation touches test fixtures and timing tests, `package.json`, `tsconfig.check.json`,
`scripts/validate-installer.ts`, and the command references in `README.md`, `AGENTS.md`,
`docs/contributing.md`, and `docs/releasing.md`. The Windows validation and tag workflows already
invoke both standalone validators explicitly. The change requires no new dependency.
