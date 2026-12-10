## Why

The five review rounds for `harden-goal-assumption-contract` reported 9 → 10 → 5 → 6 → 9 findings. Fixes handled earlier examples, but fresh reproductions exposed the same weakness in how the code inferred intent from prose. The refactoring method scores defect history and architecture drag, yet gives auditors no rule for recognizing when successive fixes leave the same decision open.

## What Changes

- Use the host project's review records in the read-only audit. Cite what each fresh reproduction shows about defect history and which structural decision allowed the failure to recur.
- Treat fresh reproductions reopening the same P0 class in the same area in three or more distinct review rounds as a hard override. Use the host project's non-convergence threshold when it defines one. A qualifying path takes priority over score-based candidates, including when it repeats the previous area. The user still approves or replaces the path.
- Require the proposed target to name one invariant, state model, or structured input that removes the decision responsible for the class. For an approved path, require an automated ratchet that reproduces the original P0 class, fails on the old structure, and passes on the target.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `refactoring` — Extend the evidence-based audit, selection rules, audit record, refactor target, and verification contract to cover recurring P0 classes across review rounds.

## Impact

The handwritten changes are confined to `packages/plugin-refactoring/assets/refactoring/SKILL.md`, `packages/plugin-refactoring/assets/refactoring/templates.md`, and `packages/plugin-refactoring/test/skill-content.test.ts`. Applying the change refreshes the vendored assets through `pnpm gen`. The change affects instructions for the opt-in refactoring method and its content test. Runtime code, dependencies, product behavior, reviewer prompts, and the in-flight review loop are outside its scope.
