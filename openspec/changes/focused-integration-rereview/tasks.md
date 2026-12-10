# Tasks

## 1. Integration review execution and prompt (`packages/plugin-workflows`)

- [ ] 1.1 Extend the authoritative record lookup and `focusedAttempt` in `src/host/review.ts`. In `test/review.test.ts`, verify that a small edit after either `PASS` or `FINDINGS` selects the latest matching integration record and diffs its `reviewedTree` against the new frozen tree.
- [ ] 1.2 Add the plan-digest comparison and use the existing diff truncation flags. Verify with table-driven cases that a fitting diff focuses, each path, line, or byte overflow selects full review, and a changed plan, missing tree, Git failure, first round, `ERROR`, or foreign record also selects full review.
- [ ] 1.3 Update `assets/reviews/review-integration.md` and the focused prompt and verdict handling together. Verify that a clean baseline expects `previous: []`, a nonempty inventory preserves every ID, an oversized inventory fails visibly, and a focused `PASS` with an open ID or any new finding is rejected. Include a P1 case to exercise the distinction from the shared parser.
- [ ] 1.4 Exercise the shipped integration definition through `runReviewStep`. Verify that a valid focused verdict records the new digest and tree, a later edit makes it stale, and integration writes no portable task approval. Run `pnpm exec vitest run packages/plugin-workflows/test/review.test.ts packages/plugin-workflows/test/review-definitions.test.ts` and confirm the existing task, section, spec, and required-integration cases pass.

## 2. Document and verify the shipped behavior (`docs/workflows.md`)

- [ ] 2.1 Update the focused-review and snapshot paragraphs in `docs/workflows.md`. Check them against the bundled prompt for the stale-`PASS` case, the three diff bounds, the full fallback, and the current-digest archive requirement. Format touched Markdown with Biome and verify `openspec validate focused-integration-rereview --strict` passes.
- [ ] 2.2 Once live reviews have settled, run `pnpm build` followed by `pnpm gen` to refresh shipped output. Verify `pnpm gen:check` and `pnpm validate:repo` pass and the diff contains only the intended sources, tests, documentation, planning files, and generated counterparts, with LF line endings.

## Workflow Follow-up

- Obtain the current whole-spec `PASS`, committed task-review `PASS` approvals for every checked task, and the current integration `PASS` for the completed plan. Run `pnpm reviews:check --change focused-integration-rereview`.
- Sync the workflows delta into `openspec/specs/workflows/spec.md`, then archive through `openspec archive focused-integration-rereview` with current gate evidence. If syncing makes the integration verdict stale, obtain the fresh verdict before archiving.
- In the archive summary, report observed repeat-round durations if available. Until measured, 3–5 minutes remains the diagnosis report’s estimate.
