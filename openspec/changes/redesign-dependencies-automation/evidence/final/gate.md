# Final gate

Tree: `fb1c14f4c` on `redesign-dependencies-automation` (later commits are review/task records only).

Environment: Windows, Node 24 from the DSH primary runtime, pnpm 12.23.0, declared DSH runtime
`0.4.0-rc.1` (`dsh.json`).

| Command | Result |
|---|---|
| `pnpm exec tsc -p tsconfig.check.json --noEmit` | exit 0 |
| `pnpm exec biome check .` | exit 0 (842 files; 149 warnings, 139 infos, no errors) |
| `node scripts/generate.ts --check` | exit 0 (`909 generated files match (26 plugin(s), 1 library(ies))`) |
| `node scripts/validate-repo.ts` | exit 0 (`2176 file(s) scanned, 26 plugin package(s), AGENTS.md 13275 bytes (budget 16000), no problems`) |
| `node scripts/validate-composition.ts` | exit 0 (`setup bundle composes on DSH pnpm dlx @deepseek-ai/dsh@0.4.0-rc.2`) |
| `pnpm exec vitest run` | exit 0 when run alone: `Test Files 288 passed | 1 skipped (289)`, `Tests 3698 passed | 5 skipped (3703)`, 83.69s |
| `node scripts/build.ts && git diff --exit-code` | exit 0 (`26 workspace package(s), DSH 0.4.0-rc.1`; `10 client bundle(s) written`; clean diff) |
| `DSH_VERSION=0.4.0-rc.1 node scripts/validate-installer.ts` | exit 0 (all install/profile/registry/bundle steps `ok`; final line `validate-installer: install.ps1 enables the setup on DSH 0.4.0-rc.1`) |

## Vitest concurrency note

One gate run with the installer validator and other heavy commands running concurrently hit an
unrelated flaky cleanup failure in `packages/plugin-github-cli/test/index.test.ts`
(`ENOTEMPTY` removing its temp `cache` directory). The file passed alone (`7/7`), and the full
`pnpm exec vitest run` rerun alone on the same tree passed all 3698 tests as listed above.

## Installer validator runtime note

`validate-installer.ts` defaults to the newest published DSH (currently `0.4.0-rc.2`). On this
machine its default run failed only when composing the installed profile because the locally
installed Desktop CLI is `0.4.0-rc.1`, so the registry bundle `@deepseek-ai/dsh-subagent-codex` was
installed at `0.4.0-rc.1` and skipped by the `0.4.0-rc.2` composed dump as incompatible. The
validator was therefore run pinned to the declared runtime (`DSH_VERSION=0.4.0-rc.1`), which is
supported by the validator and by CI (`DSH_VERSION` matrix). The pinned run passed every step with
exit 0 on the final tree. `validate-composition` passed against the newest published `0.4.0-rc.2`.

## Scope of affected suites

The full Vitest run includes `packages/plugin-dependencies`, `packages/plugin-remote-agents`,
`packages/mesh-core`, and all `scripts/test` suites, including the full-lifecycle multi-session
placement scenario in
`packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts` and the
regression tests for transient repository/registry/Git failures, actual Remote agents `stateDir`
resolution, and removal of legacy dashboard artifacts.

## UI and GIF

Final UI evidence and the sanitized first-time-user GIF were captured from the built Host on the
unchanged UI code (`fc959988c` code tree, recaptured with neutral fixture paths) in a throwaway
`DSH_HOME`; see `evidence/lane-3/ui/README.md`, `interaction-notes.md`, and
`evidence/lane-3/first-time-flow.gif`.

## No forbidden external setup

`.github/**` is unchanged; no GitHub App/workflow/CI/secret or repository-specific configuration was
added for Dependencies.
