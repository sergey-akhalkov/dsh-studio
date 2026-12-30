# Full Gate Results

- **Change**: `enforce-spec-review-admission`
- **Tree**: `3af467c7c6b1a3fa457042009ae95ef0e2349317` (merged `origin/main` `801cb00b9`/`1ddb3249c`; client fixes `914a2f11fae738ab915a7d53d1388ebdef65d6c0`, `5e1b3be5c0dd4c0430fdabbb5529bafb34b99b0a`, `91aa9d7e0cdb49a1d9f1ec755c5037d367c38a0b`, `61f349bb07eb9369cbdf7362d9655ea6a7171e85`; branch `enforce-spec-review-admission`)
- **Environment**: Windows, Node v26.15.1, pnpm 11.28.5, DSH pins unchanged at 0.4.0-rc.1.
  `DSH_SKIP_UPDATE=1` was set for all commands because the repository's `prebuild`/`pretest`/
  `pretypecheck` hooks run `scripts/update-dsh.ts`, which attempts a DSH pin bump and fails spawning
  `pnpm.exe` through Node v26 on this machine. Skipping the updater keeps the pinned tree unchanged
  and still executes the actual check/build/test scripts.

## Commands and results

| Command | Result |
| --- | --- |
| `DSH_SKIP_UPDATE=1 pnpm check` | PASS — `tsc -p tsconfig.check.json`, Biome check, build (27 workspace packages, 10 client bundles) and Vitest all passed. `Test Files 300 passed | 1 skipped (301)`, `Tests 3879 passed | 5 skipped (3884)`; the skipped file is `packages/plugin-computer-use-recorder/test/windows-acceptance.test.ts` (2 skipped) and five platform-gated tests were skipped. |
| `pnpm gen:check` | PASS — `gen:check: 932 generated files match (27 plugin(s), 1 library(ies))`. |
| `pnpm validate:repo` | PASS — `validate-repo: 2243 file(s) scanned, 27 plugin package(s), AGENTS.md 13275 bytes (budget 16000), no problems`. |
| `pnpm validate:composition` | PASS — all composition checks `ok`; script reported composing on `@deepseek-ai/dsh@0.4.0-rc.2` (its own latest-rc resolution), pinned tree unchanged. |
| `pnpm dogfood` | PASS — `install.ps1 round-trip passed against a copy of 'desktop'`; live profile and running Harness untouched. |

## Notes

- An earlier `pnpm check` on `b610cacc4` failed typecheck with seven test typing errors; they were
  fixed in `5972791f6` (test-only typing/stub corrections, including replacing an unused
  `steerAfter` test stub with the actual `steer` mock) and the full check was rerun on this final
  tree.
- The final gate was rerun after the integration-review fixes (`117c44023`/`f5f4b4e1f`), including
  durable overlay reload, session-less panel reads, delivery-evidence exclusion and portable record
  format changes: all commands passed with 3825 tests passing and 5 platform-gated tests skipped.
- It was rerun again after replay and session-isolation fixes (`b5c08a6f6`/`a17b7caa7`): all
  commands passed with 3827 tests passing and 5 platform-gated tests skipped.
- It was rerun after explicit-overlay priority and workspace-scoped archive fixes
  (`41b10e09e`/`e78d3f759`): all commands passed with 3829 tests passing and 5 platform-gated tests
  skipped.
- It was rerun on the final tree after the live-audit client fixes (`914a2f11f`/`cc451d829`):
  typecheck/lint/build and Vitest all passed again (`Test Files 290 passed | 1 skipped (291)`,
  `Tests 3829 passed | 5 skipped (3834)`), with `gen:check`, `validate:repo`,
  `validate:composition` and `dogfood` all passing.
- It was rerun after the visual-state and Chat-column-width fixes (`5e1b3be5c`/`91aa9d7e0`,
  outputs `c379ba882`): the first run hit one flaky `ENOTEMPTY` cleanup error in the unrelated
  `packages/plugin-github-cli/test/index.test.ts`; that file passed alone (7/7), and the full gate
  rerun passed with `Test Files 290 passed | 1 skipped (291)`, `Tests 3830 passed | 5 skipped
  (3835)` (including the new complete-PASS copy test), plus `gen:check`, `validate:repo`,
  `validate:composition` and `dogfood`.
- It was rerun once more on the merged tree `801cb00b9` after resolving the `delivery-guidance.md`
  conflict (combined rules within 11233 ≤ 11264 bytes) and refreshing generated/vendored outputs:
  all commands passed with `Test Files 300 passed | 1 skipped (301)`, `Tests 3879 passed | 5
  skipped (3884)`, 932 generated files, 2243 scanned files and all plugins composed; the 587
  `plugin-openspec` tests also passed. Table totals above are from this final merged-tree run.
- It was rerun again on `3af467c7c` after the Planning tab-label fix `61f349bb0`: all commands
  passed with the same totals (`Test Files 300 passed | 1 skipped (301)`, `Tests 3879 passed | 5
  skipped (3884)`, `gen:check` 932 files, `validate:repo` 2243 files, composition and dogfood).
- `pnpm gen:check` and `git diff --exit-code` after `pnpm build` were clean at the time of task 4.1;
  the final tree keeps generated outputs in sync (verified again by `gen:check` above).
- Live UI/GIF inspection is recorded in `reviews/ui/comparison.md` and `reviews/ui/captures/`; this
  file records the automated full-gate commands only.
