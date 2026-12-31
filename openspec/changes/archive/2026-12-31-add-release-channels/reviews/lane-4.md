# Lane 4 Review — release rules, packaged guidance and fallback contract

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only session
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent session (no UUID exposed)
- **Reviewed commit**: 6585867b6
- **Verdict**: PASS
- **Findings**: none (must-fix or optional)

## Verification evidence

- `AGENTS.md` §8, §10 and §11 now define alpha/RC agent authority, owner-requested stable with `--from-rc`, channel gates, prerelease flags, no closeout on prerelease, stable-from-RC content policy, legacy migration to `11.1.0-alpha.1`, and no stale RC-only Vitest skip.
- Packaged `delivery-guidance.md` and `archive-guidance.md` defer to the project's documented release policy; alpha/RC are routine under that policy, stable/merge/auto-merge/sync/archive remain owner-owned, prereleases do not count as delivery release, and no policy-free project receives autonomous release authority. Archive procedure remains intact.
- `rulebook.ts` summaries and notes match the policy; `contract.md` carves documented release flow out of external publication approval.
- Budgets updated with measured sizes: delivery 11543 <= 11776 bytes; archive 2824 <= 4096 bytes; contract 1928 <= 2048 bytes.
- Narrow tests: `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/rulebook.test.ts packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/budget.test.ts packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts` — 48 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo` — passed; `git diff --check` passed.

## Verdict

**PASS** (commit 6585867b6). Tasks 4.1 and 4.2 are implemented and verified; task 4.3 is checked after this record.
