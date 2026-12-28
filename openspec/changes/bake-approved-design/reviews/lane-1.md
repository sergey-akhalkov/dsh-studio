# Lane 1 Review

- **Change**: `bake-approved-design`
- **Lane**: 1 — guidance, rulebook and tests (task 1.1)
- **Reviewers**: fresh read-only `subagent_codex` sessions `lane-reviewer-approved-design`
  (initial) and `lane-checker-approved-design` (focused re-review); author is `lead`
- **Base**: `e7e2072c9` (planning and spec-review record)
- **Reviewed commit**: `30c4012a3c8a5df6f428565a322273df37dcd0af`
- **Initial reviewed commit**: `092216eaa`
- **Verdict**: PASS

## Findings and closure

The initial review at `092216eaa` found two blocking inconsistencies in
`delivery-guidance.md`: the approved reference was still covered by the “Material edits” clause
despite the unconditional renewal rule, and the general “GIF-evidence changes” exemption could
exclude authoritative comparison evidence. Commit `30c4012a3` separates reference/states/flows/UX
changes from material plan edits, restricts the exemption to GIF-delivery bookkeeping, and makes
changed comparison evidence or newly added contradictory evidence invalidate PASS and reopen the
review regardless of format. `skill-provider.test.ts` now protects both rules.

The focused re-review returned PASS, confirmed the guidance matches the delta specs and design,
checked 20 assertions against the current guidance (six fail when the relevant guidance is
reverted), measured 10,211/10,240 UTF-8 bytes, and confirmed LF endings and a clean whitespace
check. The author ran `pnpm exec vitest run packages/plugin-openspec/test/skill-provider.test.ts
packages/plugin-openspec/test/explore-guidance.test.ts packages/plugin-openspec/test/rulebook.test.ts`
with 3 files and 30 tests passing; the reviewer inspected but did not rerun the tests.

No unrelated edits were found. Task 1.2 is checked on this PASS; lane 2 proceeds after it.
