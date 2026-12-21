# Tasks

## 1. Contract and rationale (owns `packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/assets/working-principles/SKILL.md`, `packages/plugin-working-principles/test/budget.test.ts`, `packages/plugin-working-principles/test/prompt.test.ts`, `packages/plugin-working-principles/test/skill-provider.test.ts`)

- [x] 1.1 Add the laser focus and spare-capacity sentences to `packages/plugin-working-principles/assets/working-principles/contract.md`, and the rationale for both principles, avoidable idle time, narrow restrictions and review-capacity guidance to `packages/plugin-working-principles/assets/working-principles/SKILL.md`. Verify: the existing delegation, review, checkpoint and gate phrases remain, and the contract stays within the enforced section budget.
- [x] 1.2 Add assertions in `packages/plugin-working-principles/test/budget.test.ts`, `test/prompt.test.ts`, and `test/skill-provider.test.ts` for both contract clauses, the assembled prompt without loading the skill, rationale, avoidable idle time, narrow restrictions, first safe handoff excluding active reviews, justified waiting, and preserved review obligation. Verify: `pnpm exec vitest run packages/plugin-working-principles/test` passes.

## 2. Repository guidance and specification (owns `docs/principles.md`, `docs/workflows.md`, `AGENTS.md`, `openspec/changes/add-laser-focus-guidance/design.md`, `openspec/changes/add-laser-focus-guidance/specs/session-guidance/spec.md`, `openspec/changes/add-laser-focus-guidance/tasks.md`)

- [x] 2.1 Update `docs/principles.md` with the laser focus and full-utilization rationale, avoidable-idle-time anti-pattern, narrow restrictions, review-dispatch interpretation, and measured prompt cost; update `docs/workflows.md` with capacity reassessment, justified waiting and compatible-check guidance, and `AGENTS.md` to reassign spare capacity while keeping the selected set. Verify: `pnpm exec biome check --write` passes on the touched Markdown files and the guidance keeps existing gates and authorization intact.
- [x] 2.2 Keep the `session-guidance` delta and design aligned with the wording. Verify: `pnpm exec openspec validate add-laser-focus-guidance --strict` passes.

## 3. Generated setup and verification (serial, `resource:setup-generation`, owns `packages/setup/**`, `packages/plugin-working-principles/lib/**`)

- [x] 3.1 Run `pnpm gen` and verify `pnpm gen:check`, `pnpm validate:repo`, and the touched-file checks pass; commit the generated setup copy with the source change.
