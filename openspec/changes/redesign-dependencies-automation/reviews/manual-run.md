# Manual Run now review record

- Change: `redesign-dependencies-automation` follow-up
- Branch: `dependencies-manual-run`, base `origin/main` `60f150663`
- Reviewed commit: `5b74217f6` — `fix(dependencies): allow explicit manual Run now`
- Reviewer: independent read-only Codex session `codex-manual-run-review`
- Redaction: request contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS — blocking findings: none.

## Verified

- A Schedule delivery that does not match the binding's scheduled rule is admitted as an explicit manual occurrence under its own `repoId|manual|<instant>` journal key with `trigger: "manual"` and `manual: true` in the result; it returns the full maintenance prompt.
- Replaying the same manual delivery is refused as `already-recorded`; the 15-minute window, `now < scheduled`, placement authorization, and single-start journal checks remain in force.
- A manual run does not consume, move, satisfy, skip, or escalate a scheduled occurrence; a subsequent scheduled delivery in the same window is still admitted under its normal key.
- Scheduled late-delivery, `not-started`/missed-run, escalation, finish, and interruption behavior is unchanged.
- Spec/design/README/conformance/tasks/evidence wording is aligned with the new behavior; generated `lib` and setup vendor match sources.

## Checks

- Reviewer: `pnpm exec vitest run packages/plugin-dependencies/test/host/admission.test.ts packages/plugin-dependencies/test/host/review-round2.test.ts packages/plugin-dependencies/test/host/lifecycle.test.ts packages/plugin-dependencies/test/host/incidents.test.ts` — 4 files, 72 tests passed; `pnpm exec tsc -p tsconfig.check.json --noEmit`; `node scripts/generate.ts --check` (928 files match); `git diff --check` — all passed.
- Author: full `pnpm exec vitest run` alone — 295 passed / 1 skipped files, 3770 passed / 5 skipped tests; targeted 54 tests passed before commit.

## Non-blocking risks

- Manual vs scheduled is inferred from whether the delivery instant matches the binding rule; a manual click at the exact scheduled rule instant is treated as the scheduled occurrence (still admitted, deduplicated by its key).
- The regression test covers a manual run inside the scheduled window; reconciliation of a manual occurrence outside that window is covered by the shared occurrence handling rather than a dedicated test.
