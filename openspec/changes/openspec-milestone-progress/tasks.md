# Tasks

> Preconditions: implementation starts only after an independent spec-review PASS and the owner
> merges this change's plan-only PR. This change modifies the `openspec-life-line` capability
> added by active change `enforce-spec-review-admission`; archive that change first when syncing.

## 1. Plan and plan PR

- [ ] 1.1 Revise proposal, design, delta specs, approved status-model reference and tasks; obtain a fresh independent read-only spec-review PASS recorded in `openspec/changes/openspec-milestone-progress/reviews/spec-review.md`.
- [ ] 1.2 Open the plan-only PR from the planning branch with these artifacts and the spec-review record; record its URL/state in `reviews/delivery.json`; request the owner merge and do not start implementation before the owner confirms the merge.

## 2. Delivery record and milestone state

- [ ] 2.1 In `packages/plugin-openspec/test/delivery-record.test.ts`, add failing cases for the `reviews/delivery.json` schema: plan/implementation PR URL and `open|merged`, optional hex merge commits, release `released|not-required` with optional version, boolean sync, missing vs malformed record errors, and active/archived paths. Implement the pure parser/reader in `packages/plugin-openspec/src/host/delivery-record.ts`; confirm RED, implement, confirm GREEN, simplify bounded and rerun.
- [ ] 2.2 In `packages/plugin-openspec/test/change-list.test.ts`, add failing life-line route cases for active and archived changes with valid, missing and malformed delivery records; update the `life=1` Host route in `src/host/index.ts` to include parsed `delivery` facts without changing plan/integration digests. Confirm RED, implement, confirm GREEN, simplify bounded and rerun.
- [ ] 2.3 In `packages/plugin-openspec/test/life-line.test.ts` and `test/panel.test.ts`, add failing cases for the owner's milestone chain: plan PR open/merged, implementation PR open/merged, implementation-PR-merged with unchecked tasks, all tasks checked, archived with sync pending, archived+synced with release pending, Done-Done, later release not reopening Verify, technical review warnings, missing-record legacy fallback, malformed-record warning and no false Done-Done. Confirm RED; update `packages/plugin-openspec/src/client/index.tsx` state/marks/status/badge/actions/locale; confirm GREEN; simplify bounded and rerun both files.
- [ ] 2.4 In `packages/plugin-openspec/test/rulebook.test.ts`, `test/budget.test.ts` and affected skill tests, add failing assertions for the explicit delivery record lifecycle (plan/implementation PR open/merge, release, sync, owner confirmations, no invented facts, missing/invalid behavior). Update `assets/guidance/delivery-guidance.md` within 11264 bytes and `src/host/rulebook.ts`; confirm RED, implement, confirm GREEN, simplify bounded and rerun.
- [ ] 2.5 Lane review — a fresh independent read-only reviewer checks tasks 2.1–2.4 against the life-line and delivery-flow deltas, design decisions D1–D7, legacy/malformed edge cases, status/badge copy and guidance budget; record PASS or blockers in `openspec/changes/openspec-milestone-progress/reviews/lane-1.md`.

## 3. Final serial delivery group

- [ ] 3.1 Regenerate outputs with `node scripts/build.ts` and `node scripts/generate.ts`; run a bounded seam pass; add a delivery record for the current `enforce-spec-review-admission` change (PR #106 merged, release rc125, sync/archive pending) and capture final live life-line states showing Archive active, release-pending and Done-Done at desktop and narrow widths; update `reviews/ui/` comparison/evidence. Confirm the existing Goal/Timeline dock style change is included or its PR is linked; do not duplicate its CSS.
- [ ] 3.2 Full gate — run `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition` and `pnpm dogfood` on the final tree; fix failures and rerun affected checks; record exact results in `reviews/gate.md`.
- [ ] 3.3 Fresh independent integration review — check every requirement/scenario, design decision, live evidence, legacy fallback and gate record; record PASS or blockers in `reviews/integration-review.md`.
- [ ] 3.4 Implementation PR — fetch `origin/main`, merge or rebase, resolve conflicts, rerun affected checks and integration review if base changed, push the implementation branch, open the separate implementation PR with change/review/gate/evidence links and deferred findings, update `implementationPr` in the delivery record after the PR opens, confirm `gh` mergeability, and do not merge, auto-merge, release, sync or archive.
