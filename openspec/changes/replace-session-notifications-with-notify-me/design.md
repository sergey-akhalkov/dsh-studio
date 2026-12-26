# Design

## Use the existing commit-pinned third-party channel

`dsh-notify-me` is an npm package whose GitHub repository carries the published `lib/` and helper
assets at commit `7c76c685f199935f6740e4923e992036bc34a37c` (version 1.28.19). The setup already has
one channel for third-party defaults: a commit-pinned git spec in `dsh.json` →
`installBundles.git`, mirrored literally in `install.ps1` → `$GitBundles`.

Adding a second registry channel only for this package would duplicate the installer, dogfood,
development-runner, selection, and validation logic. Adding the package to the existing git list
instead makes the installer install and select it on fresh and rerun profiles, makes `pnpm dev`
ensure it in the development profile, and lets `validate:repo` compare the two owners plus the
dependency inventory row. The pin is a commit, so every machine gets the same tree, and the
upgrade path is the existing dependency-dashboard edit of `dsh.json`, `install.ps1`, and the
inventory row.

The bundle stays out of `@dsh-studio/setup`: it is not a setup dependency, not vendored, not a
setup row, and not listed in the setup market index. A failed fetch keeps the installer's existing
behavior: warn, finish the rest of the profile, and retry on the next run.

## Removal boundary

The repository stops shipping, building, testing, documenting, or installing
`@dsh-studio/plugin-notifications`. Removing the package directory and its root reference, then
running `pnpm install` and `pnpm gen`, removes the lockfile importer, the setup dependency, the
aggregated setup row, and the vendored copy. The `session-notifications` main spec is removed with
the capability; the archived changes and historical status notes that describe how it was built
stay intact.

A profile that previously selected the standalone `@dsh-studio/plugin-notifications` bundle must
remove that selection and dependency itself; the setup installer never edits another bundle's
selection. A profile patch entry targeting `dsh-studio-notifications` or its legacy
`dsh-setup-notifications` spelling becomes inert, so the migration table no longer retargets the
legacy id. Dogfood accepts both retired row ids so an owner copy carrying such an override still
verifies the rest of the installation.

## Runtime and privacy notes

`dsh-notify-me` is third-party code running with the Harness process's permissions. Its default path
delivers local notifications, sounds, and title markers, with native toast actions on Windows
Desktop. External push targets and the host-side fallback are opt-in through the profile patch;
they are not enabled by this change. The dependency inventory records the pin and the review risk
so the dashboard can report newer upstream versions.
