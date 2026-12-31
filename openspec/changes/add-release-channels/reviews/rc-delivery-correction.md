# Correction review — optional alpha and RC completion

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Reviewed commit**: `a79baa8ae` (fix applied on top of `e20092bd9`)
- **Verdict**: PASS after one must-fix closure
- **Findings**: none remaining (must-fix or optional)

## Round 1

Reviewed `e20092bd9`. One must-fix finding: RC→RC computed the next number only from local tags, so HEAD `11.1.0-rc.3` with missing or incomplete tags could accept `11.1.0-rc.1`/`11.1.0-rc.2` and reject `11.1.0-rc.4`.

## Closure and Round 2

`a79baa8ae` computes `max(committed HEAD RC number, local RC tags) + 1` and adds regression coverage for missing/incomplete local tags (rc.3→rc.2 refused, rc.3→rc.4 accepted; rc.1→rc.2 retained). Round 2 confirmed the fix and that the rest of the policy correction remains consistent. Reviewer returned **PASS** with no must-fix findings; optional note only for additional parametrization of the new test.

## Evidence

- Owner-requested policy correction: alpha is optional internal agent testing; a verified RC ends agent delivery and counts as delivery release; stable and archiving remain owner commands.
- Guidance byte budgets measured: delivery **11656/11776**, archive **2957/4096**, contract **1956/2048**, AGENTS.md **14805/16000**.
- `pnpm gen:check`: 1001 generated files match; vendored copies and lib/rulebook.js verified by reviewer.
- `DSH_SKIP_UPDATE=1 pnpm verify:changed`: 342 files passed, 1 skipped; 4353 tests passed, 5 skipped.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-prepare.test.ts`: 36 tests passed after the must-fix.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run` for rulebook, skill-provider, budget and working-principles tests: 58 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo`: 2479 files scanned, AGENTS.md 14805/16000 bytes, no problems.
- `openspec validate add-release-channels --strict`: valid.