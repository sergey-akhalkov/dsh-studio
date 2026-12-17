# Tasks

The lead commits the proposal, design, both delta specs, and the task plan before
dispatch. The two guidance lanes share the invocation and worktree rules defined in
the design and can proceed independently.

## 1. Always-on working contract (`packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/prompt.test.ts`, `packages/plugin-working-principles/test/budget.test.ts`, `docs/principles.md`)

- [x] 1.1 Add the one-call-per-wave instruction and the lane-worktree-before-merge instruction to the existing working contract. Tighten existing prose to recover the necessary bytes while retaining its current obligations, policy interpolation, and suspension behavior. Verify both tactics appear in the existing section without a new prompt contribution.
- [x] 1.2 Extend the assembled-prompt test to assert the exact `workflows(action: "start", all: true)` invocation, its session and workspace scope, and the task or section review worktree rule with no skill loaded and no active workflow required. Verify the existing `alwaysOn: false` coverage still passes.
- [x] 1.3 Extend the contract assertions in `budget.test.ts` and retain the existing 6,300-byte and 1,575-token ceilings. Measure all three policy renderings including the footer. Update `docs/principles.md` with the dispatch rule and measured maximum, then run `pnpm exec biome check --write docs/principles.md`.
- [x] 1.4 Run `pnpm exec vitest run packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts packages/plugin-working-principles/test/skill-provider.test.ts`. Verify the new assertions and all existing contract, policy, budget, and opt-out assertions pass.

## 2. OpenSpec apply guidance (`packages/plugin-openspec/assets/guidance/task-lanes.md`, `packages/plugin-openspec/test/skill-provider.test.ts`)

- [x] 2.1 Update the first-party task-lane addendum to start each due wave immediately with one selector-free `all: true` call per calling session and workspace. Retain the individual `task-review` examples for deliberate targeted starts and fresh rounds. Verify the guidance covers already-live and refused outcomes without prescribing duplicate starts.
- [x] 2.2 Direct the owning session to start each lane's task or section review in its own worktree before merge. Explain where to collect the local verdict, which portable approvals to commit, and why the combined revision still needs integration review. Retain snapshot overlap, live-input fallback, waiting-close, and user-stop rules.
- [x] 2.3 Extend `skill-provider.test.ts` to assert both tactics in the loaded propose, update-change, and apply-change bodies. Verify the other three skills retain their existing content boundaries, the addendum remains below 4,096 UTF-8 bytes with LF, and the pinned upstream assets and lock remain unchanged.
- [x] 2.4 Run `pnpm exec vitest run packages/plugin-openspec/test/skill-provider.test.ts`. Verify the dispatch, selector, approval, fallback, waiting-close, and delivery assertions pass together.

## 3. Packaging and verification (serial, `resource: integrated checkout`, owns `packages/setup/node_modules/@dsh-studio/plugin-working-principles/assets/working-principles/contract.md`, `packages/setup/node_modules/@dsh-studio/plugin-openspec/assets/guidance/task-lanes.md`)

- [x] 3.1 Run `openspec validate ship-review-dispatch-guidance --strict` and check both deltas against their accepted requirements. Verify the existing batch-start contract, provider configuration, `reviewAutostart: false`, and review gate semantics remain unchanged.
- [x] 3.2 Run `pnpm gen` and commit the generated setup copies. Verify each packaged guidance asset matches its source byte for byte, `pnpm gen:check` passes, and no unrelated generated differences are included.
- [x] 3.3 Verify the packaged setup in an isolated session with a throwaway `DSH_HOME` and a project without local guidance. Confirm the working contract contains both tactics before any skill loads and the loaded apply skill agrees. Check one workspace with several due units and separate lane worktrees against the existing batch and worktree behavior. Verify a current portable approval travels with its branch while the originating run remains local.
- [x] 3.4 After live reviews settle, run `pnpm validate:repo` and use the integration batch's single `pnpm check` on the pinned combined revision. Verify the checks pass and generated output remains clean. Record the tested revision and results.
  - Evidence recorded 2026-12-17 at `15e5cb007aa3ba75f8e111212efbbe231a3354d1` (`lead/dispatch`, non-full-gate checks only):
    `pnpm validate:repo` passed (2566 files scanned, 29 plugin packages, AGENTS.md 15996 bytes, no problems);
    `pnpm gen:check` passed (1068 generated files match, 29 plugins); `pnpm workflows:parity --check` passed
    (the tracked parity report matches the recomputed table); targeted `vitest run` passed (7 files, 77 tests:
    working-principles `prompt`/`budget`/`skill-provider`, openspec `skill-provider`/`budget`/`change-delegation`,
    workflows `assets`); `git status --short` clean. The integration batch's single `pnpm check` on the pinned
    combined revision remains pending at that revision.
  - Integration batch gate recorded 2026-12-18 at `572aa1eae`: `pnpm check` exit 0 (typecheck, lint,
    build; 395 test files, 8570 passed, 17 skipped); `pnpm validate:repo` passed (2569 files scanned,
    29 plugin packages, AGENTS.md 15996 bytes, no problems); `pnpm gen:check` passed (1068 generated
    files match, 29 plugins); `git diff --exit-code` reported no build drift.

### Workflow follow-up

- Start each due review wave from its owning workspace and collect the resulting records.
  Commit every checked task's current portable `PASS` before handoff.
- Obtain the required integration-review `PASS` on the combined revision.
- Run `pnpm reviews:check --change ship-review-dispatch-guidance`, sync both deltas into
  their main specifications, and archive through the normal workflow.
- Leave release and publication to the next authorized setup release.
