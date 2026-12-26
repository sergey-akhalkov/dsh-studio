# Proposal

## Why

DSH releases often, and the setup's DSH dependencies were pinned to an old release candidate. A
one-time bump would be stale within weeks. Every plugin should load on newer DSH runtimes by default,
and the default CLI, validators, and development loop should pull the newest published stable or rc
DSH without a hand-written version edit or setup release.

## What Changes

- Make the repository's DSH compatibility declaration an open floor (`>=` with no upper ceiling), so
  a newer runtime is accepted without changing every manifest.
- Make the default CLI fallback, composition validator, installer validator, and acceptance runner
  resolve the newest published stable or rc `@deepseek-ai/dsh` inside that floor. Alpha and beta
  releases stay opt-in.
- Add `scripts/update-dsh.ts` and `pnpm dsh:update`. It resolves the suite version from the
  `@deepseek-ai/dsh` package, rewrites all DSH pins, the open floor, matching Cordis ranges, and the
  Node floor, then installs the lockfile, builds, and regenerates the setup.
- Run the same sync from the default `dev`, `build`, `build:watch`, `typecheck`, and `test` hooks so
  ordinary local commands pull the latest release first. CI keeps the committed baseline and selects
  the newest stable or rc at run time; automatic hooks skip when `CI=true` or `DSH_SKIP_UPDATE=1`.
- Refresh the repository baseline and adapt the five DSH 0.3 API changes (commands brand export,
  SessionStore value export, tool registry list, observability registry shape, real-session test
  harness). Document the policy and cover selection, update, and CLI fallback with tests.

## Capabilities

### Modified Capabilities

- `dev-loop`: the CLI resolution fallback selects the newest published stable or rc DSH, and the
  default development command syncs the repository baseline first.
- `portable-setup`: the `engines.dsh` declaration is an open floor and the installer accepts newer
  DSH releases without a list edit.

## Impact

- `scripts/lib/dsh-releases.ts`, `scripts/lib/dsh-update.ts`, `scripts/update-dsh.ts`, root lifecycle
  hooks,
  `scripts/lib/cli.ts`, `scripts/lib/dependencies.ts`, `scripts/dev.ts`, `scripts/dogfood.ts`,
  validators, and acceptance entry points.
- All plugin manifests, `dsh.json`, `install.ps1`, the dependency inventory, lockfile, built output,
  and vendored setup.
- DSH 0.3 API adapters in admin-indicator, loop-guard, mcp-lazy, and observability.
- Documentation and both main capability specs.
