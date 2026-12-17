# Tasks

## 1. Contract and rationale

- [ ] 1.1 Add the laser focus sentence to `packages/plugin-working-principles/assets/working-principles/contract.md` and the rationale plus review-capacity guidance to `packages/plugin-working-principles/assets/working-principles/SKILL.md`. Verify: the existing delegation, review, checkpoint and gate phrases remain, and the contract stays within the enforced section budget.
- [ ] 1.2 Add assertions in `packages/plugin-working-principles/test/budget.test.ts`, `test/prompt.test.ts`, and `test/skill-provider.test.ts` for the contract clause, assembled prompt, rationale, and preserved review obligation. Verify: `pnpm exec vitest run packages/plugin-working-principles/test` passes.

## 2. Repository guidance and specification

- [ ] 2.1 Update `docs/principles.md` with the laser focus rationale, review-dispatch interpretation, and measured prompt cost; update `docs/workflows.md` to choose the smallest stable change set and split lanes within it, and `AGENTS.md` to keep the chosen set stable through delivery. Verify: `pnpm exec biome check --write` passes on the touched Markdown files and the guidance keeps existing gates and authorization intact.
- [ ] 2.2 Keep the `session-guidance` delta and design aligned with the wording. Verify: `pnpm exec openspec validate add-laser-focus-guidance --strict` passes.

## 3. Generated setup and verification

- [ ] 3.1 Run `pnpm gen` and verify `pnpm gen:check`, `pnpm validate:repo`, and the touched-file checks pass; commit the generated setup copy with the source change.
