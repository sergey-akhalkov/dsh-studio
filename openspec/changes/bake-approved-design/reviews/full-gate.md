# Full Gate

- **Change**: `bake-approved-design`
- **Tree**: `92e6530fe` (includes the integration repair to rulebook source/tests and regenerated
  outputs; the earlier gate ran on `34be8762f` with the same results)
- **Result**: PASS with non-blocking pre-existing lint warnings.

## Commands and results

- `node scripts/build.ts` — built 25 workspace packages and 9 client bundles; no file drift.
- `pnpm exec vitest run packages/plugin-openspec/test` — 15 files, 493 tests passed.
- `pnpm exec tsc -p tsconfig.check.json` — exit 0, no type errors.
- `pnpm exec biome check .` — exit 0; 687 files checked, 0 errors, 126 warnings and 31 infos,
  all reported in unrelated existing files (`plugin-admin-indicator`,
  `plugin-computer-use-recorder`) and not changed by this change.
- `node scripts/generate.ts --check` — 811 generated files match across 25 plugins.
- `node scripts/validate-repo.ts` — 1823 files scanned, 25 plugin packages, no problems.
- `git diff --exit-code -- packages/plugin-openspec/lib packages/setup` — clean after the build.

## Limits

- The full gate was run by the author (`lead`). The independent integration reviewer verifies the
  resulting tree and conformance matrix; the final review record follows this gate.
- This change modifies guidance, rulebook and tests only; no visible runtime behavior changes, so
  the GIF task records not-applicable status.
- Re-run after the integration-review repair (`92e6530fe`): all commands and counts above passed
  again; `git diff --exit-code -- packages/plugin-openspec/lib packages/setup` stayed clean.
