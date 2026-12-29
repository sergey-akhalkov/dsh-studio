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

## Console-free onboarding affected check (5e05bd533 / d9b867e3c / 2a34c3d2a) — not the final 6.2 gate

Run with the bundled Node runtime on the worktree branch; pnpm pre-hooks were not invoked.

- `node node_modules/typescript/bin/tsc -p tsconfig.check.json --noEmit` — exit 0.
- `node node_modules/@biomejs/biome/bin/biome check .` — exit 0 (125 warnings, 33 infos, no errors).
- `node scripts/build.ts` — exit 0 (26 packages, 10 client bundles); `node scripts/generate.ts` — exit 0 (890 files); `node scripts/generate.ts --check` — exit 0 (890 generated files match).
- `node node_modules/vitest/vitest.mjs run packages/plugin-remote-agents/test packages/mesh-core/test` — 40 files passed, 313 tests passed (on the `2a34c3d2a` tree).
- `node scripts/validate-repo.ts` — exit 0 (2082 files, 26 plugin packages); `node scripts/validate-composition.ts` — exit 0; `node scripts/validate-installer.ts` — exit 0; `openspec validate "add-remote-agents" --strict` — valid.
- Mounted Web check: installed DSH Web `0.4.0-rc.1` on two isolated throwaway hosts with a virtual authenticator completed cluster creation, LAN discovery, request, matching-code confirmation on both hosts, owner-approved admission, encrypted provisioning and replication of owner trust/worker role; recorded in `reviews/owner-acceptance.md` with screenshots in `reviews/ui/`. This is automated loopback evidence only.
- These are affected checks for the onboarding change, not the final integration/full gate; 6.1/6.3–6.5 and the remaining 4.8/4.10 acceptance gaps stay open.

## Pre-release full gate for v11.0.0-rc81 (95060a076)

Run directly with bundled Node v24.22.3 before `release-prepare --version 11.0.0-rc81`; pnpm pre-hooks were not invoked for tests/build/generation.

- `node node_modules/typescript/bin/tsc -p tsconfig.check.json --noEmit` — exit 0.
- `node node_modules/@biomejs/biome/bin/biome check .` — exit 0 (125 warnings, 33 infos, no errors).
- `node scripts/build.ts` — exit 0 (26 packages, 10 client bundles); `node scripts/generate.ts` — exit 0 (890 files); `node scripts/generate.ts --check` — exit 0.
- `node node_modules/vitest/vitest.mjs run` — 272 files passed, 1 skipped (273); 3613 tests passed, 5 skipped (3618); exit 0.
- `node scripts/validate-repo.ts` — exit 0 (2082 files, 26 plugin packages); `node scripts/validate-composition.ts` — exit 0; `node scripts/validate-installer.ts` — exit 0; `openspec validate "add-remote-agents" --strict` — valid; build/generation drift — none.
- `release-prepare` static gate (`verify:changed:static`: typecheck, lint, build, gen:check, validate:repo) — exit 0; all packages set to `11.0.0-rc81`.
- This is a clean full-tree run, but not the final delivery acceptance: 4.8 real Windows Hello/hardware/Desktop/two-PC evidence, 4.10 G2/G3 lane evidence, 6.1 refreshed conformance, 6.3 integration review, 6.4 GIF and 6.5 PR/merge closure remain open and are not claimed here.

## Integrated full gate at rc107 (`0f92a84a0`)

Run with bundled Node v24.22.3 on the clean released tree after the
vendored Workspaces adapter and gateway/idempotence repairs.

| Check | Command | Result |
| --- | --- | --- |
| Full repository Vitest | `node node_modules/vitest/vitest.mjs run` | 281 files passed, 1 failed, 1 skipped (283); **3681 tests passed, 5 skipped**. The single failure was the known unrelated `packages/plugin-onedev-cli/test/index.test.ts` Windows `ENOTEMPTY` temp-cache cleanup; isolated rerun passed **14/14**. |
| Remote-agents package | `node node_modules/vitest/vitest.mjs run packages/plugin-remote-agents/test` | **39 files / 282 tests PASS**. |
| Typecheck | `node node_modules/typescript/bin/tsc -p tsconfig.check.json --noEmit` | exit 0. |
| Lint/format | `node node_modules/@biomejs/biome/bin/biome check .` | exit 0 (140 warnings, 33 infos, no errors). |
| Build | `node scripts/build.ts` | 26 packages, 10 client bundles written. |
| Generation | `node scripts/generate.ts` / `generate.ts --check` | 893 files for 26 plugins, 1 library, 20 defaults, 864 vendored; all match. |
| Repository validation | `node scripts/validate-repo.ts` | 2132 files scanned, 26 plugin packages, no problems. |
| Composition validation | `node scripts/validate-composition.ts` | setup bundle composes on DSH `0.4.0-rc.2`, exit 0. |
| OpenSpec | `openspec validate add-remote-agents --strict` | valid. |
| CI rc107 | GitHub Actions run `52563696298` on `0f92a84a0a10727ea6838d86095c5e04a28b1429` | validate (0.4.0-rc.2), gate, publish, release and close-issues **success**. |
| CI rc106 installer evidence | GitHub Actions run `52559277368` on `7f9e5fbb5` | validate (including installer and composition checks), gate, publish and release **success** on the same installer/setup tree. |

Local `validate-installer` on this workstation reports one environment-dependent
failure at the composed-profile check (`composed dump lacks
"@deepseek-ai/dsh-subagent-codex"`); CI installer/composition validation passed
on the pushed tree, and the failing local check is recorded as a residual
workstation discrepancy rather than a tree defect. No code drifted after rc107.

Owner acceptance (4.8 real Windows Hello/hardware key, Desktop/installed-Web,
physical two-PC plus 4.10 paired-PC visual/DnD and 7.4 GIFs) remains open.
