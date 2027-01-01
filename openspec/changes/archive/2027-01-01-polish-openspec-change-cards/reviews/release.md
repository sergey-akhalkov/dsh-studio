# Release

- **Change**: `polish-openspec-change-cards`
- **Version**: `11.0.0-rc100`
- **Release commit**: `b5552be64d1178ebd16b55d32489f61a2621cdd9`
- **Merge base**: `origin/main` at `1cf87373607a6647ee8d49ffdac7d7d84b64c4ae` (`v11.0.0-rc99`),
  merged into the change branch in `2b00fe2a5`
- **Push**: fast-forward of `origin/main` from `1cf873736` to `b5552be64`
- **CI run**: <https://github.com/sergey-akhalkov/dsh-studio/actions/runs/52506567037> — success
  (`versions`, `validate`, `gate`, `publish`, `release`, `close-issues`; rc policy skipped the
  affected-module Vitest step after the author's green `pnpm check` gate with 3647 passed tests)
- **Tag and GitHub Release**: `v11.0.0-rc100` created at the release commit
  (<https://github.com/sergey-akhalkov/dsh-studio/releases/tag/v11.0.0-rc100>)
- **Published index**: <https://sergey-akhalkov.github.io/dsh-studio/index.json> includes
  `@dsh-studio/setup` and `@dsh-studio/plugin-openspec` at `11.0.0-rc100` with commit
  `b5552be64d1178ebd16b55d32489f61a2621cdd9`
- **Dogfood**: `pnpm dogfood` passed against a copy of the live desktop profile; the live profile
  was not modified by dogfood
- **Release closeout**: the desktop profile was backed up before rollout at
  `.tmp/profile-backups/desktop-20261229-140745` (backup and pre-rollout source
  file counts both 4,889). The pre-rollout profile was at `11.0.0-rc99` from the concurrent prior
  release. `plugin_manager` `install_bundle` with the released commit spec returned
  `application: applied`, `version: 11.0.0-rc100`; the profile dependency now points at
  `github:sergey-akhalkov/dsh-studio#b5552be64...&path:/packages/setup`, installed setup and
  OpenSpec plugin package versions are `11.0.0-rc100`, and the applied plugin client bundle
  contains `taskPercent`, `dsh-openspec-change-percent` and `Finish plan`.
- **Concurrency note**: no other release commit was present on `origin/main` at push time;
  `origin/main` later received the unrelated profile-sync commit `4622bc8e1`, after which the
  release record commit was fast-forwarded on top.

## Follow-up release: 11.0.0-rc103

- **Version**: `11.0.0-rc103` (follow-up tweak removing the visible `TASKS` caption and restoring
  `tasks N` in navigation)
- **Release commit**: `d131b1e524c09d27b4a6766518d5cacdabf1efa6`
- **Merge base**: `origin/main` at `10c771b64d8ed8ff00ea840cc78cc15ca87255c0` (`v11.0.0-rc102`),
  merged into the change branch in `6dac5c1ba`
- **Push**: fast-forward of `origin/main` from `10c771b64` to `d131b1e52`
- **CI run**: <https://github.com/sergey-akhalkov/dsh-studio/actions/runs/52511065175> — success
  (`versions`, `validate`, `gate`, `publish`, `release`, `close-issues`; rc policy skipped the
  affected-module Vitest step after the author's green `pnpm check` gate with 3649 passed tests)
- **Tag and GitHub Release**: `v11.0.0-rc103` created at the release commit
  (<https://github.com/sergey-akhalkov/dsh-studio/releases/tag/v11.0.0-rc103>)
- **Published index**: <https://sergey-akhalkov.github.io/dsh-studio/index.json> includes
  `@dsh-studio/setup` and `@dsh-studio/plugin-openspec` at `11.0.0-rc103` with commit
  `d131b1e524c09d27b4a6766518d5cacdabf1efa6`
- **Dogfood**: `pnpm dogfood` passed against a copy of the live desktop profile; the live profile
  was not modified by dogfood
- **Release closeout**: the desktop profile was backed up before rollout at
  `.tmp/profile-backups/desktop-20261229-143351` (backup and pre-rollout source file counts both
  4,895). The pre-rollout profile was at `11.0.0-rc102`. `plugin_manager` `install_bundle` with
  the released commit spec returned `application: applied`, `version: 11.0.0-rc103`; the profile
  dependency now points at `github:sergey-akhalkov/dsh-studio#d131b1e52...&path:/packages/setup`,
  installed setup version is `11.0.0-rc103`, and the applied OpenSpec client bundle has no
  `dsh-openspec-change-gutter-label` and restores the task-total label in navigation.
- **Concurrency note**: `origin/main` was at `10c771b64` at push time; rc102 CI finished before
  this push. The post-release record commit is fast-forwarded after rollout.
