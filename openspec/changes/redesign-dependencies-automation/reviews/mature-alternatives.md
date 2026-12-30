# Mature replacement alternatives review record

- Change: `redesign-dependencies-automation` follow-up
- Branch: `dependencies-mature-policy`, base `origin/main` `8ce205b74`
- Reviewed commit: `7a9287b10` — `fix(dependencies): require mature and actively maintained replacements`
- Reviewer: independent read-only Codex session `codex-mature-alt-rereview`; first round `codex-mature-alt-review` returned BLOCKED on one spec-scenario wording issue.
- Redaction: requests contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS — blocking findings: none.

## Blocking finding and closure

- The `Dormant or stale alternative is rejected` spec scenario required saying no credible candidate exists when rejecting one stale candidate, even if another eligible candidate exists. Fixed: rejection of a specific candidate is recorded separately, and the no-candidate conclusion is required only when no eligible alternative remains. Regression wording is also covered by the existing prompt policy test; reviewer confirmed closed.

## Verified

- `maintenance.md` requires mature, living projects: development and releases within the last 12 months, multiple active contributors (not a single dormant maintainer), recent issue/PR activity and responsiveness, stable, well-tested, documented APIs with a clear release/security policy, and established real-world adoption.
- Stars are explicitly a weak signal: low stars alone do not disqualify, while high stars or old popularity do not compensate for stale releases, abandoned maintenance, or inactive contributors.
- Archived, dormant, unmaintained, single-maintainer hobby, or years-stale candidates are rejected; issue entries require dated adoption/maintenance evidence (last release/commit dates, contributor/maintainer activity, issue/PR responsiveness, documentation/tests/security policy, concrete usage/adoption data) plus upstream coverage, gaps, integration cost, and acceptance criteria.
- Spec, design D5, README, conformance, prompt tests, and generated setup vendor are consistent; mandatory per-run review, dedup, no empty issue, and no automatic removal remain intact.

## Checks

- Reviewer: `pnpm exec vitest run packages/plugin-dependencies/test/assets/prompts.test.ts packages/plugin-dependencies/test/host/admission.test.ts` — 28/28 passed; `pnpm exec tsc -p tsconfig.check.json --noEmit`; `node scripts/generate.ts --check` (928 files match); `node scripts/validate-repo.ts`; `git diff --check`.
- Author: `packages/plugin-dependencies/test` — 164 tests passed across 14 files; build and vendor generation verified after rebase onto fresh main.

## Non-blocking risks

- Regex tests pin prompt policy text, not the quality of the model's actual research.
- There is no dedicated test for the case where one candidate is rejected while another eligible candidate is accepted; the scenario wording covers it.
