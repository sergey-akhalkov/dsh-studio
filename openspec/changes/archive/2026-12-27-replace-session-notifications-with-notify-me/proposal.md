# Proposal

## Why

The in-repo `@dsh-studio/plugin-notifications` bundle duplicates a mature third-party capability and
was judged a home-grown bicycle in the owner's plugin review. The owner chose the published
`dsh-notify-me` bundle as the default session notifier and asked to remove the in-repo package so
the setup keeps one notification implementation with native toast actions, configurable sounds, and
maintained host helpers.

## What Changes

- Add `github:chromoany/dsh-notify-me#7c76c685f199935f6740e4923e992036bc34a37c` (version 1.28.19) to
  `dsh.json` → `installBundles.git` and `install.ps1` → `$GitBundles`. The installer and the
  development runner already fetch, install, and select every commit-pinned spec in that list before
  the setup bundle, so `dsh-notify-me` becomes a default profile dependency without vendoring it,
  adding a setup row, or publishing it in the setup market index.
- Delete `packages/plugin-notifications/**`, its root project reference, its setup dependency, its
  generated setup row and vendored copy, its lockfile importer, its tests, and its documentation.
- Record the `dsh-notify-me` pin in the dependency inventory and regenerate the embedded inventory.
- Document `dsh-notify-me` as the default notifier, its Settings → Notifications section, its
  opt-out, and the removal of the in-repo bundle.
- Remove the `session-notifications` capability because no repository code implements it anymore.

The OpenSpec archive, historical sections of `docs/openspec-status.md`, committed review records,
and git history are not rewritten.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `portable-setup`: the existing pinned-third-party-bundle requirement now covers the default
  `dsh-notify-me` declaration and adds the fresh-install scenario for the default session notifier.
- `session-notifications`: removed; the capability now belongs to the installed upstream bundle and
  has no repository contract.

## Impact

- Removed package and generated references: `packages/plugin-notifications/**`, `tsconfig.json`,
  `pnpm-lock.yaml`, `packages/setup/package.json`, `packages/setup/cordis.patch.yml`, and
  `packages/setup/node_modules/@dsh-studio/plugin-notifications/**`.
- Defaults and installer metadata: `dsh.json`, `install.ps1`, and
  `packages/plugin-dependencies/dependencies.yml` with its generated inventory.
- Docs and specs: `README.md`, `docs/install.md`, `docs/plugins.md`,
  `docs/openspec-status.md`, `openspec/specs/portable-setup/spec.md`, and removal of
  `openspec/specs/session-notifications/spec.md`.
- No new installer mechanism, setting, network call, or rollback switch is introduced by the
  repository. The upstream bundle's optional external push and host-side fallback remain off by
  default.
