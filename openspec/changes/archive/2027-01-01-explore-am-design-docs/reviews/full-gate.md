# Full Gate

- **Change**: `explore-am-design-docs`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660` (includes the fallback
  repair made after integration review round 1)
- **Tree measured**: `0d8a19735` (fresh-base merge; code and generated outputs match the repaired
  implementation, later release version bump excluded)
- **Base**: fresh `origin/main` `a26fed6f0` (`v11.0.0-rc112`) merged at `0d8a19735`; earlier
  planning base was `f6d9707f3` merged at `c5d695b97`; pinned DSH runtime `0.4.0-rc.1`; pinned
  `answer-me-with-html` 0.6.6 (`0cb929d`)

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
| `DSH_SKIP_UPDATE=1 pnpm verify:changed` | PASS — 25 test files, 663 tests; pinned DSH stays `0.4.0-rc.1` |

### Validator caveats

- In this workstation environment, `pnpm validate:installer` without `DSH_VERSION` resolved the
  newest published DSH
  `0.4.0-rc.2` and failed one check: `composed dump lacks "@deepseek-ai/dsh-subagent-codex"`.
  This change does not touch `dsh.json`, `install.ps1`, setup bundle selections or the registry
  bundle list. The same validator passes on the repository-pinned runtime `0.4.0-rc.1`, and
  repository CI run `52581847779` for `v11.0.0-rc112` passed validation on DSH `0.4.0-rc.2`,
  including the installer step. The local `rc.2` failure therefore appears environment-specific;
  release CI remains the authoritative validation for the released commit.
- `pnpm verify:changed` without the guard was attempted first. Its `pretypecheck` hook ran
  `node scripts/update-dsh.ts --install --build --gen`, attempted to move the repo from DSH
  `0.4.0-rc.1` to `0.4.0-rc.2`, modified 31 tracked manifest/installer files, then failed with
  `ERR_UNKNOWN_FILE_EXTENSION` for a pnpm executable. Those 31 out-of-scope edits were reverted
  with `git restore --worktree .`, `pnpm install --frozen-lockfile` restored the locked
  dependencies, and the tree was confirmed clean before rerunning the exact constituent commands
  above directly without lifecycle hooks. Running the standard wrapper with the documented
  `DSH_SKIP_UPDATE=1` guard (the same no-update behavior CI uses) passed all checks and tests
  while keeping DSH `0.4.0-rc.1` pinned. No DSH pin, spec, prototype or design file changed.
- After the fallback repair (`847ad9055`), the same constituent commands were rerun on the final
  tree: typecheck, lint, build, gen check, validate:repo, affected tests (25 files / 663 tests),
  composition and pinned installer all passed; post-build diff was empty. Final evidence was
  refreshed in `e9ec626a3` and no code changed afterward.
- After merging fresh `main` (`a26fed6f0`) at `0d8a19735`, the final tree was checked again:
  typecheck, lint, build, gen check, validate:repo, affected tests (25 files / 663 tests),
  composition, pinned installer and `DSH_SKIP_UPDATE=1 pnpm verify:changed` passed; post-build
  diff was empty and approved reference unchanged. Only `packages/**/package.json` versions
  auto-merged.

## Scope conclusion

All change-scope checks pass on the pinned supported runtime and fresh merged base, and no
generated or approved reference drift remains. The owner subsequently authorized a direct release
to `main` without a PR; release preparation and CI must still use the guarded update behavior so
the release does not silently change the DSH pin. This record does not itself authorize publishing.
