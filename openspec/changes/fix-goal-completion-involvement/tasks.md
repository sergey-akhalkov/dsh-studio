# Tasks

## 1. Scope the guard and reproduce the refusal (owns `packages/plugin-workflows/src/host/engine-gates.ts`, its guard tests, `docs/workflows.md`, and the change artifacts)

- [x] 1.1 Complete the regression fixture in `packages/plugin-workflows/test/owned-gates.test.ts`. Give two temporary changes one checked task each, attribute only the first change to the session, and expect the refusal to name only that change. In the same fixture, write a portable PASS for the first task and expect completion to proceed with the second task still unapproved. Run both assertions against the pre-fix guard in an isolated baseline checkout and capture the unexpected unrelated change in the refusal.
- [x] 1.2 Verify the working-tree change to `GoalGuardInput` and `goalCompletionRefusal` in `packages/plugin-workflows/src/host/engine-gates.ts`. Resolve the supplied set only after the tool, action, and definition checks. Iterate only that set and retain the existing unreadable-plan refusal and `taskReviewCoverage` diagnostics. Rerun the exact regression from 1.1 and record both passing outcomes.
- [x] 1.3 Verify the remaining guard cases in `owned-gates.test.ts`. Cover an involved plan with no checked tasks, empty involvement, and the same missing `tasks.md` outside and inside the involved set. Use a resolver that throws if called to verify that another tool, a non-complete action, and an absent `task-review` definition all bypass the lookup. Retain the malformed checked-task regression.
- [x] 1.4 Update **Goal complete** under **Gates** in `docs/workflows.md`. Check its wording against the delta scenarios for portable approval, unreadable involved plans, empty involvement, and an unreadable involvement record or active-change directory with its retry. Run the repository's Biome formatter on the touched Markdown.

## 2. Verify session attribution at the host boundary (owns `packages/plugin-workflows/src/host/index.ts`, `involvement.ts`, and the host-wiring tests)

- [x] 2.1 Verify the callback in `packages/plugin-workflows/src/host/index.ts` calls `involvedChangesOf(workspace, sessionId, turns.get(sessionId))` using the host session. Adapt the existing completion test in `packages/plugin-workflows/test/host-wiring.test.ts` to assert that the call reaches `next` before attribution, is denied after a successful write by that session, and reaches `next` again after the involved task receives a portable PASS.
- [ ] 2.2 With no live review running, run `pnpm build` to generate `packages/plugin-workflows/lib`. Run `pnpm exec vitest run packages/plugin-workflows/test/owned-gates.test.ts packages/plugin-workflows/test/host-wiring.test.ts` and `pnpm test:runtime packages/plugin-workflows/test/host-wiring.test.ts`. Record the suite results and compare the two fixture outcomes with the baseline from 1.1.

## 3. Regenerate the setup bundle and verify the change (serial, follows the plugin build in 2.2; owns generated output)

- [x] 3.1 Run `pnpm gen` to refresh `packages/setup/node_modules/@dsh-studio/plugin-workflows`. Inspect the generated diff and verify it matches the built plugin.
- [x] 3.2 Run `openspec validate fix-goal-completion-involvement` and `openspec validate fix-goal-completion-involvement --strict`. Verify both accept the added requirement and its scenarios.
- [x] 3.3 Run `pnpm check`, `pnpm gen:check`, and `pnpm validate:repo`. Record the results with the before-and-after evidence and identify any check that could not run.

## Workflow follow-up

- Reviews and the archive stay with the owner: the owner deferred every task-review start, so tasks stay unchecked and no review record is fabricated.
- No release is part of this change.
