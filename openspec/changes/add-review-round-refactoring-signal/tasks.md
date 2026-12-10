## 1. Update the packaged method and its content tests

- [x] 1.1 Extend the existing audit-source, ROI, selection, and audit A sections in `packages/plugin-refactoring/assets/refactoring/SKILL.md`. Cover D and A evidence, the default and host thresholds, distinct rounds with fresh reproductions for one area and class, incomplete records, and priority over score and previous-area exclusion. Extend `packages/plugin-refactoring/test/skill-content.test.ts` in the same change. Verify the assertions cover the third qualifying round, a four-round host policy, duplicate reports, multiple findings in one round, and mixed classes or areas. Keep the existing method headings and section-name list.
- [x] 1.2 Extend the A templates in `packages/plugin-refactoring/assets/refactoring/templates.md` and test the fields within their respective template blocks in `skill-content.test.ts`. Verify that `audit.md` captures raw review history, `findings/P-<n>.md` carries `Review signal` and `Class removal` with the round evidence and proposed target, and A's `design.md` records the effective threshold, its source, and the selection decision before path approval.
- [x] 1.3 Extend the existing refactor B and verification sections in `SKILL.md`, B's design and verification/ratchet templates in `templates.md`, and their content assertions in `skill-content.test.ts`. Verify that the approved target removes the decision through one invariant, state model, or structured input, that a guard leaving the decision open is rejected, and that B records the class-specific failure on the old structure and pass on the target. Cover the missing-proof case and retain the existing assertions for ROI, both approval gates, the four safety-net proofs, and ratchets. Run `pnpm exec vitest run packages/plugin-refactoring/test/skill-content.test.ts` and confirm it passes.

## 2. Integrate and validate

Start group 2 only after group 1 is complete because `pnpm gen` copies the edited method files into the shipped package.

- [x] 2.1 Run `pnpm gen` to refresh the vendored copies. Inspect the generated diff to confirm it reflects the edited refactoring assets, then run `pnpm gen:check` and confirm it reports no drift.
- [ ] 2.2 Run `pnpm validate:repo` and `openspec validate add-review-round-refactoring-signal --strict`. Confirm both pass with the delta targeting the existing `refactoring` capability.

## Workflow follow-up

- Before archive, run `pnpm reviews:check --change add-review-round-refactoring-signal` and confirm the checked tasks have current review approval.
- Sync the accepted delta into `openspec/specs/refactoring/spec.md` and archive the reviewed change.
