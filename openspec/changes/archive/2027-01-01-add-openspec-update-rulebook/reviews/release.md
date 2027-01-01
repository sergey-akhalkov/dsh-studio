# Release

- **Change**: `add-openspec-update-rulebook`
- **Version**: `11.0.0-rc97`
- **Release commit**: `b3bf88823f7b96bb8012620e73f1d6fb6d1f94c0`
- **Push**: fast-forward of `origin/main` from `53dfb32e0f0aa78ac320cd8751cd9c63c3106490`
- **CI run**: <https://github.com/sergey-akhalkov/dsh-studio/actions/runs/52499571551> — success
  (`versions`, `validate`, `gate`, `publish`, `release`, `close-issues`; rc policy skipped the
  affected-module Vitest step after the author's green `pnpm verify:changed` gate)
- **Tag and GitHub Release**: `v11.0.0-rc97` created at the release commit
- **Published index**: <https://sergey-akhalkov.github.io/dsh-studio/index.json> lists
  `@dsh-studio/setup` and `@dsh-studio/plugin-openspec` at `11.0.0-rc97` with commit
  `b3bf88823f7b96bb8012620e73f1d6fb6d1f94c0`
- **Dogfood**: `pnpm dogfood` passed against a copy of the live desktop profile; the live profile
  was not modified by dogfood
- **Release closeout**: the desktop profile was backed up before rollout (source and backup file
  counts both 4,883); `plugin_manager` `install_bundle` with the released commit spec returned
  `application: applied`, `version: 11.0.0-rc97`. The profile dependency, setup bundle selection,
  installed setup version, installed rulebook `id: 'update'` and client row summary naming Update
  were verified. The live Host rules route returns HTTP 401 to unauthenticated requests, so its
  rendered data was not read directly; the applied plugin bundle contains the new rulebook data.
- **Concurrency note**: no other release commit was present on `origin/main` at push time.
