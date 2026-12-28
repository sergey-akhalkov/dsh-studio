# Full Gate

- **Change**: `add-green-refactor-pass`
- **Tree**: final integrated worktree at `2cf329c32` (base
  `914b4a005a6ad66f9e101bd7e48a409cfc407108`)
- **Result**: PASS

## Commands and results

| Check | Result |
| --- | --- |
| `pnpm check` | exit 0 on the repaired tree: typecheck, lint, build and tests passed (228 test files passed, 1 skipped; 3285 tests passed, 5 skipped; 76.83s) |
| `pnpm gen:check` | exit 0: 811 generated files match (25 plugins) |
| `pnpm validate:repo` | exit 0: 1823 files scanned, 25 plugin packages, no problems |
| `pnpm validate:composition` | exit 0: setup bundle composes on DSH `@deepseek-ai/dsh@0.4.0-rc.1` |
| `openspec validate add-green-refactor-pass --strict --no-interactive` | exit 0: change is valid |
| `git diff --exit-code` after the build | exit 0: no drift |

The pnpm run emitted a non-failing Node engine warning (`wanted >=24.22.3 <25`, current
`v26.15.1`); all commands exited 0. This gate was rerun after the integration-review repair
(restored environment isolation and Git-diff currentness text, regenerated vendored guidance).
