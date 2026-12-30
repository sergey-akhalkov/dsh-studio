# Mandatory replacement research review record

- Change: `redesign-dependencies-automation` follow-up
- Branch: `dependencies-replacement-research`, base `origin/main` `b1c394214`
- Reviewed commit: `311571109` — `fix(dependencies): require replacement research in every run`
- Reviewer: independent read-only Codex session `codex-repl-research`
- Redaction: request contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS — blocking findings: none.

## Verified

- `maintenance.md` now requires a dedicated replacement review of the repository's own code in every maintenance run (not only dependency manifests), with third-party alternatives judged by popular/widely adopted, actively maintained, well-tested criteria and current adoption/maintenance evidence.
- Credible candidates require an issue with the `dependencies` label containing affected files, proposed alternative and evidence, upstream coverage, remaining gaps, integration cost, and acceptance criteria; automatic removal is prohibited; no-candidate runs record the conclusion and create no empty issue.
- Spec requirement, `Replacement review runs every time` scenario, design D5, README, and conformance matrix agree with the prompt; previous replacement-issue and publication-dedup requirements remain intact.
- Prompt tests assert the new mandatory wording and retain existing checks; generated setup vendor matches the asset source.

## Checks

- Reviewer: `pnpm exec vitest run packages/plugin-dependencies/test/assets/prompts.test.ts packages/plugin-dependencies/test/host/admission.test.ts` — 28/28 passed; `pnpm exec tsc -p tsconfig.check.json --noEmit`; `node scripts/generate.ts --check` (928 files match); `node scripts/validate-repo.ts` (2230 files, no problems); `git diff --check`.
- Author: full `packages/plugin-dependencies/test` — 164 tests passed across 14 files.

## Non-blocking risks

- Regex tests pin prompt wording, not the quality of the model's research.
- The no-candidate conclusion wording is not asserted separately by a test.
- `popular|widely adopted` does not require every listed descriptor in the same candidate, though the prompt lists all criteria.
