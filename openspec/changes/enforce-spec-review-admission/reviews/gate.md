# Full Gate Results

- **Change**: `enforce-spec-review-admission`
- **Tree**: `324c50553fdba6216b5ecb30d2493de1763c1fc2` (code plus evidence docs; final HEAD after
  this record is committed), on top of the merged `origin/main` rc124
  `4cabd98a2ac6a3b11fae3e40e6b69bf073842aab` at
  `87e19df5e6c3d0120f4e3f212faf0f82ad26fb40` (previous merged base `dd975d50d`, rc123). New
  implementation: official stages `81e0f36cc`, guidance fixes `4e95f6195`/`2a0d2ccd8`, formatter-only
  `324c50553` (`review-admission.ts` type-alias layout), outputs `aaa73df06`. Branch
  `enforce-spec-review-admission`.
- **Environment**: Windows, Node v26.15.1, pnpm 11.28.5, DSH pins at `0.4.0-rc.2`.
  `DSH_SKIP_UPDATE=1` was set for all commands to skip the repo's pin-update pre-hooks. The
  installed Desktop CLI is still rc.1 and is rejected by this rc124 checkout, so `dogfood` ran with
  `DSH_CLI` pointing to a clean shim around the cached `@deepseek-ai/dsh@0.4.0-rc.2` CLI; the shim
  prints only the CLI output and was removed after the run. No DSH pin was changed.

## Commands and results

| Command | Result |
| --- | --- |
| `DSH_SKIP_UPDATE=1 pnpm check` | PASS — `tsc -p tsconfig.check.json`, Biome check, build (27 workspace packages, 10 client bundles) and Vitest all passed. `Test Files 300 passed | 1 skipped (301)`, `Tests 3880 passed | 5 skipped (3885)`; the skipped file is `packages/plugin-computer-use-recorder/test/windows-acceptance.test.ts` (2 skipped) and five platform-gated tests were skipped. |
| `pnpm gen:check` | PASS — `gen:check: 932 generated files match (27 plugin(s), 1 library(ies))`. |
| `pnpm validate:repo` | PASS — `validate-repo: 2243 file(s) scanned, 27 plugin package(s), AGENTS.md 13275 bytes (budget 16000), no problems`. |
| `pnpm validate:composition` | PASS — all composition checks `ok`; script reported composing on `@deepseek-ai/dsh@0.4.0-rc.2` (its own latest-rc resolution), pinned tree unchanged. |
| `pnpm dogfood` (with rc.2 `DSH_CLI` shim) | PASS — `install.ps1 round-trip passed against a copy of 'desktop'`; live profile and running Harness untouched. |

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
- **Final stage/PR run on merged rc124 tree `324c50553`**: first `pnpm check` exposed one
  error-level Biome formatting diagnostic in `packages/plugin-openspec/src/host/review-admission.ts`
  (type-alias line layout changed by the merged toolchain); formatting-only fix
  `324c50553` resolved it with no behavior change and no generated-output diff. `pnpm check` then
  passed with `Test Files 300 passed | 1 skipped (301)`, `Tests 3880 passed | 5 skipped (3885)`;
  `gen:check` 932 files; `validate:repo` 2243 files; composition PASS. Initial `dogfood` attempts
  failed because the installed CLI is rc.1 and `pnpm dlx` adds its own output to the version probe;
  a clean rc.2 CLI shim made `dogfood` PASS. The final table rows above reflect this run.
- `pnpm gen:check` and `git diff --exit-code` after `pnpm build` were clean at the time of task 4.1;
  the final tree keeps generated outputs in sync (verified again by `gen:check` above).
- Live UI/GIF inspection is recorded in `reviews/ui/comparison.md` and `reviews/ui/captures/`; this
  file records the automated full-gate commands only.
