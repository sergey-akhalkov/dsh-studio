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
- Guidance byte budgets measured: delivery **11656/11776**, archive **2957/4096**, contract **1956/2048**, AGENTS.md **15026/16000**.
- `pnpm gen:check`: 1001 generated files match; vendored copies and lib/rulebook.js verified by reviewer.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-prepare.test.ts`: 39 tests passed after the final boundary fix.
- `DSH_SKIP_UPDATE=1 pnpm exec vitest run` for rulebook, skill-provider, budget and working-principles tests: 58 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo`: 2479 files scanned, AGENTS.md 15026/16000 bytes, no problems.
- `DSH_SKIP_UPDATE=1 pnpm verify:changed`: 73 test files passed; 1411 tests passed, 3 skipped.
- `openspec validate add-release-channels --strict`: valid.

## Follow-up plan review: archive/stable ordering

Fresh spec review rounds found and closed the ordering gap between archiving after a verified RC and a later owner-requested stable:

- `dd85d7b49`: stable pre/post checks preserve archive-only `openspec/` records alongside release notes, with an archive-before-stable test; plan and design updated.
- `7bed1044d`: `AGENTS.md` §8, task 4.1 and conformance aligned with the preserved-records exception.
- `6b37ae326`: exception narrowed from all of `openspec/` to verified archive changes (`archiveOnlyChange`): specs/archive additions or edits and active-change deletions matched in the archive; negative `openspec/config.yaml` test added.
- `148e5a670`: archived counterpart must use an exact `YYYY-MM-DD-<name>` archive folder name; negative suffix-match regression added.
- Fresh spec review round 11 at `148e5a670`: **PASS**, no must-fix findings (recorded in `spec-review.md`). Both orders — RC → archive → stable and RC → stable → archive — are allowed with separate owner commands and owner PR merges; product source, vendored runtime, lockfile beyond version transforms and DSH pins remain refused.
