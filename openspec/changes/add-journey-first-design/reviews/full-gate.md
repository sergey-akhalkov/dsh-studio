# Full Gate

- **Change**: `add-journey-first-design`
- **Target DSH packages**: pinned to `0.4.0-rc.1`
- **Runner**: `lead` on the merged change worktree
- **Result**: PASS on the pinned target, with one pre-existing validator drift noted below.

## Commands and results

| Check | Command | Result |
| --- | --- | --- |
| Build | `node scripts/build.ts` | exit 0; 26 workspace packages and 10 client bundles written |
| Affected tests | `pnpm exec vitest run packages/plugin-huashu-design/test packages/plugin-openspec/test` | exit 0; 18 files, 520 tests passed |
| Typecheck | `pnpm exec tsc -p tsconfig.check.json` | exit 0 after the full-gate test fix |
| Lint | `pnpm exec biome check .` | exit 0; repository-wide 141 existing warnings and 33 infos, no errors |
| Generated drift | `node scripts/generate.ts --check` | exit 0; 894 generated files match across 26 plugins |
| Repository validation | `pnpm validate:repo` | exit 0; 2137 files scanned, 26 plugin packages, AGENTS.md 12923/16000 bytes, no problems |
| Setup composition | `pnpm validate:composition` | exit 0; setup bundle composes on DSH 0.4.0-rc.2 |
| Installer (pinned target) | `DSH_VERSION=0.4.0-rc.1 pnpm validate:installer` | exit 0; all steps passed including the composed profile check and installed huashu adapter probe |
| Installer (default latest rc) | `pnpm validate:installer` | exit 1 on one unrelated marker; see below |

## Full-gate fixes

The first integrated run failed the typecheck on an implicit callback parameter in the new
lane-1 test, and the installer probe exposed that its minimal skills-only context does not provide
`systemPrompt`. Fixed in `d15c74f02` (type-only annotation) and `fc8e97fad` (guard section
registration when `ctx.systemPrompt` is absent, add regression test, regenerate `lib/index.js` and
setup vendor copies). Both fixes received fresh read-only lane-1 review PASS
(`lane-reviewer-journey-design-1b`, `lane-reviewer-journey-design-1c`). The installer adapter probe
then passed in both installer runs.

## Validator drift note

With the default newest published DSH (`0.4.0-rc.2`), `pnpm validate:installer` reports one
remaining failing check: the composed profile lacks `@deepseek-ai/dsh-subagent-codex`. That marker
belongs to the DSH version's registry bundle set and is unrelated to this change (no installer,
bundle-selection, or registry expectation in this diff). The repository's pinned target
`0.4.0-rc.1` passes the complete installer validator, including the huashu adapter probe, as
recorded above. No out-of-scope validator or dependency-pin change was made.

## Scope checks

Only this change's guidance, plugin source/tests/metadata, lockfile, README row, compiled `lib/**`
outputs and generated setup copies changed. No upstream huashu bytes, no new plugin/skill/row,
and no Remote agents paths changed by this change.

## Branch refresh gate

Task 3.7 merged the current `origin/main` (`823967067`, release `v11.0.0-rc115`) into the change
branch at merge commit `c42131ac7`. The only conflicts were the huashu package manifest and its
generated setup vendor copy: the source keeps `11.0.0-rc115` with this change's description, and
the setup copy matches the source. `pnpm install --frozen-lockfile` and
`node scripts/generate.ts --check` passed before the refreshed gate.

The complete gate was rerun on the merged tree at `c42131ac7` with `DSH_VERSION=0.4.0-rc.1`:

| Check | Result |
| --- | --- |
| `node scripts/build.ts` | exit 0; 26 workspace packages and 10 client bundles |
| `pnpm exec vitest run packages/plugin-huashu-design/test packages/plugin-openspec/test` | exit 0; 18 files, 520 tests passed |
| `pnpm exec tsc -p tsconfig.check.json` | exit 0 |
| `pnpm exec biome check .` | exit 0; 141 warnings and 33 infos, no errors |
| `node scripts/generate.ts --check` | exit 0; 894 generated files match |
| `pnpm validate:repo` | exit 0; 2137 files scanned, no problems |
| `pnpm validate:composition` | exit 0; setup composes on DSH 0.4.0-rc.2 |
| `DSH_VERSION=0.4.0-rc.1 pnpm validate:installer` | exit 0; all steps passed including the adapter probe |

The worktree remained clean after the gate. The rc.1 target and the documented rc.2 registry-marker
drift are unchanged.

## Release preparation

`DSH_SKIP_UPDATE=1 pnpm release:prepare --version 11.0.0-rc116` completed with exit 0:
all shared package versions and the lockfile moved from `11.0.0-rc115` to `11.0.0-rc116`,
generation wrote the expected setup outputs, and the rc static gate
(`pnpm typecheck && pnpm lint && pnpm build && pnpm gen:check && pnpm validate:repo`) passed with
DSH pinned at `0.4.0-rc.1`.

The first local prepare attempt let the default `pretypecheck` hook try an unrelated DSH
rc.1 → rc.2 pin update and fail while starting `pnpm`; its uncommitted changes were discarded and
the prepared tree was rerun with `DSH_SKIP_UPDATE=1`, the same hook skip CI uses. The final release
bump changes only shared version strings; no DSH pin or unrelated file changed.

On the bumped `11.0.0-rc116` tree before committing, the affected suites passed again
(`pnpm exec vitest run packages/plugin-huashu-design/test packages/plugin-openspec/test`:
18 files, 520 tests), `pnpm validate:composition` passed, and
`DSH_VERSION=0.4.0-rc.1 pnpm validate:installer` passed all steps including the adapter probe.
