# Full Gate

- **Change**: `explore-am-design-docs`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660` (includes the fallback
  repair made after integration review round 1)
- **Tree measured**: `e9ec626a3` (final generated outputs and refreshed evidence; later changes
  are review records and task bookkeeping only)
- **Base**: merged `origin/main` `f6d9707f3` at `c5d695b97`; pinned DSH runtime `0.4.0-rc.1`;
  pinned `answer-me-with-html` 0.6.6 (`0cb929d`)

## Required checks

| Check | Result |
|---|---|
| `pnpm exec tsc -p tsconfig.check.json` | PASS (exit 0) |
| `pnpm exec biome check .` | PASS (exit 0; existing repository warnings outside touched files; touched 6 files have no diagnostics) |
| `node scripts/build.ts` | PASS (exit 0) |
| `pnpm gen:check` | PASS — 894 generated files match (26 plugins, 1 library) |
| `pnpm validate:repo` | PASS — 2135 files scanned, 26 plugin packages, no problems |
| `node scripts/affected-tests.ts` | PASS — 25 test files, 663 tests passed |
| `pnpm validate:composition` | PASS — setup composes on the currently selected DSH |
| `DSH_VERSION=0.4.0-rc.1 pnpm validate:installer` | PASS — `install.ps1` enables the setup on pinned DSH `0.4.0-rc.1` |
| `git diff --exit-code` after build | PASS (exit 0; no generated drift) |
| `pnpm verify:changed` | Blocked by lifecycle auto-update, see below |

### Validator caveats

- `pnpm validate:installer` without `DSH_VERSION` resolved the newest published DSH
  `0.4.0-rc.2` and failed one check: `composed dump lacks "@deepseek-ai/dsh-subagent-codex"`.
  This change does not touch `dsh.json`, `install.ps1`, setup bundle selections or the registry
  bundle list, and the composed dump still includes every selected bundle that DSH `rc.2`
  provides. The same validator passes on the repository-pinned runtime `0.4.0-rc.1`. This is an
  external latest-DSH compatibility gap, not a regression from this change; it must be resolved
  before publishing/merging against a DSH `rc.2` base. The PR task remains pending.
- `pnpm verify:changed` was attempted first. Its `pretypecheck` hook ran
  `node scripts/update-dsh.ts --install --build --gen`, attempted to move the repo from DSH
  `0.4.0-rc.1` to `0.4.0-rc.2`, modified 31 tracked manifest/installer files, then failed with
  `ERR_UNKNOWN_FILE_EXTENSION` for a pnpm executable. Those 31 out-of-scope edits were reverted
  with `git restore --worktree .`, `pnpm install --frozen-lockfile` restored the locked
  dependencies, and the tree was confirmed clean before rerunning the exact constituent commands
  above directly without lifecycle hooks. No DSH pin, spec, prototype or design file changed.
- After the fallback repair (`847ad9055`), the same constituent commands were rerun on the final
  tree: typecheck, lint, build, gen check, validate:repo, affected tests (25 files / 663 tests),
  composition and pinned installer all passed; post-build diff was empty. Final evidence was
  refreshed in `e9ec626a3` and no code changed afterward.

## Scope conclusion

All change-scope checks pass on the pinned supported runtime, and no generated or approved
reference drift remains. The only unresolved failure is the pre-existing latest-DSH installer
validator gap noted above. This record is written before integration review; it does not
authorize publishing or merging.
