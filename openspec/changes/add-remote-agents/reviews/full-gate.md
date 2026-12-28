# Full gate (provisional, current tree)

- Change: `add-remote-agents`
- Commit: `a3275677f` (code through `9a5ceeb68`, docs record `a3275677f`)
- Status: **passes all checks on this tree**, but not the final delivery gate because 4.3, 4.8 and 4.10 remain blocked/open and 6.1/6.3–6.5 are not complete.

## Commands and results

Run directly with the bundled Node runtime; pnpm pre-hooks (`prebuild`, `pretypecheck`, `pretest`) were not invoked so the pinned DSH version was not changed.

| Check | Command | Result |
|---|---|---|
| Full repository tests | `node node_modules/vitest/vitest.mjs run` | **268 files passed, 1 skipped**; **3587 tests passed, 5 skipped** (3592 total), 87.08s |
| Typecheck | `node node_modules/typescript/bin/tsc -p tsconfig.check.json --noEmit` | exit 0 |
| Lint/format | `node node_modules/@biomejs/biome/bin/biome check .` | exit 0; 125 warnings, 33 infos, no errors |
| Build | `node scripts/build.ts` | 26 packages, 10 client bundles written |
| Generation | `node scripts/generate.ts` | 888 files for 26 plugins, 1 library, 20 defaults, 859 vendored |
| Build/generation drift | `git diff --exit-code` after build/gen | exit 0, no diff |
| Generated-file check | `node scripts/generate.ts --check` | 888 generated files match |
| Repository validation | `node scripts/validate-repo.ts` | 2070 files scanned, 26 plugin packages, no problems |
| Composition validation | `node scripts/validate-composition.ts` | setup bundle composes on DSH `0.4.0-rc.1`, exit 0 |
| Installer validation | `node scripts/validate-installer.ts` | `install.ps1` enables setup on DSH `0.4.0-rc.1`, exit 0 |
| OpenSpec validation | `openspec validate "add-remote-agents" --strict` | valid |

## Not yet final

The tree still has open 4.3 (full local Workspaces parity), 4.8 (real Windows Hello/hardware-key Desktop/installed-Web and two-PC acceptance) and 4.10 (lane-4 PASS), so conformance (6.1), integration review (6.3), GIF (6.4) and PR (6.5) are not started. If code or base changes after this record, rerun the affected checks and this gate.

## Current-tree rerun (`cc632859b`, code through `002b1a2ff`)

Run directly with the bundled Node runtime (pnpm pre-hooks not invoked, so the pinned DSH version was not changed).

| Check | Command | Result |
| --- | --- | --- |
| Full repository tests | `node node_modules/vitest/vitest.mjs run` | 269 files passed, 1 failed, 1 skipped; 3597 tests passed, 1 failed, 5 skipped (3603 total), 90.08s. The single failure was `packages/plugin-onedev-cli/test/index.test.ts` — `publishes parameter schemas accepted by the installed DSH validator` — transient Windows `ENOTEMPTY` removing its temp `cache` directory. Isolated rerun of that file: **14/14 passed**. |
| Typecheck | `node node_modules/typescript/bin/tsc -p tsconfig.check.json --noEmit` | exit 0 |
| Lint/format | `node node_modules/@biomejs/biome/bin/biome check .` | exit 0; 125 warnings, 33 infos, no errors |
| Build | `node scripts/build.ts` | exit 0 |
| Generation | `node scripts/generate.ts` | exit 0 |
| Build/generation drift | `git diff --exit-code` after build/gen | exit 0, no diff |
| Generated-file check | `node scripts/generate.ts --check` | exit 0 |
| Repository validation | `node scripts/validate-repo.ts` | 2074 files scanned, 26 plugins, no problems |
| Composition validation | `node scripts/validate-composition.ts` | exit 0 |
| Installer validation | `node scripts/validate-installer.ts` | exit 0 |
| OpenSpec validation | `openspec validate "add-remote-agents" --strict` | valid |

This rerun is not the final delivery gate: 4.8 (real Windows Hello/hardware-key Desktop/installed-Web and two-PC acceptance), 4.10 (mounted browser/Tab/focus/visual and live drag-and-drop evidence), conformance 6.1, integration review 6.3, GIF 6.4 and PR 6.5 remain open. The failed full-suite test is unrelated to this change and passed on isolated rerun; no source change was needed.

## Published-tree rerun (4c0c4551, v11.0.0-rc80)

Run directly with the bundled Node runtime on origin/main rc80 (branch erify-rc80).

- Full repository tests: 270 files passed, 1 skipped; 3599 tests passed, 5 skipped (3604 total), 89.47s; exit 0.
- Typecheck exit 0; Biome check exit 0 (125 warnings, 33 infos); generate --check exit 0 (888 files match); validate-repo exit 0 (2074 files, 26 plugin packages); validate-composition exit 0; validate-installer exit 0; openspec validate add-remote-agents --strict valid.
- This is the published rc80 tree; 4.8 real two-PC/hardware-key acceptance, 4.10 lane PASS, 6.1 conformance, 6.3 integration review, 6.4 GIF and 6.5 PR closure remain open.
