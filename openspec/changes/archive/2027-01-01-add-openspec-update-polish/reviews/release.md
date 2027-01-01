# Release

- **Change**: `add-openspec-update-polish`
- **Version**: `11.0.0-rc95`
- **Release commit**: `cbbff03656bc9a18559df493f4384d871955ee95`
- **Push**: fast-forward of `origin/main` from `56d75481101b7de3951d6ddc210598e229134df8`
- **CI run**: <https://github.com/sergey-akhalkov/dsh-studio/actions/runs/52494320200> — success
  (`versions`, `validate`, `gate`, `publish`, `release`, `close-issues`; rc policy skipped the
  affected-module Vitest step after the author's green `pnpm verify:changed` gate)
- **Tag and GitHub Release**: `v11.0.0-rc95` created at the release commit
- **Published index**: <https://sergey-akhalkov.github.io/dsh-studio/index.json> lists
  `@dsh-studio/setup` and `@dsh-studio/plugin-openspec` at `11.0.0-rc95` with commit
  `cbbff03656bc9a18559df493f4384d871955ee95`
- **Dogfood**: `pnpm dogfood` passed against a copy of the live desktop profile; the live profile
  was not modified by dogfood
- **Release closeout**: the desktop profile was backed up before rollout (source and backup file
  counts both 4,876); `plugin_manager` `install_bundle` with the released commit spec returned
  `application: applied`, `version: 11.0.0-rc95`, and the profile dependency, bundle selection,
  installed setup version and bundled `update-polish.md` asset hash were verified
- **Concurrency note**: a concurrent session published `11.0.0-rc96` on `origin/main` after this
  release while closeout ran; this record covers `11.0.0-rc95`. No tracked source or generated
  file changed after the release commit.
