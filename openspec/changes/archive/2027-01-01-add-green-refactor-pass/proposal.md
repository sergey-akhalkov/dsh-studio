# Proposal

## Why

The delivery flow requires RED then GREEN, but never requires the refactor step of TDD:
simplifying the working solution. Integration review checks conformance and explicitly treats
optional simplification as non-blocking, so change-introduced duplication, state and dead paths
accumulate; every extra concept costs context and tokens on later reads. Repo-wide refactoring is
an opt-in, heavyweight method and does not fit every change.

## What Changes

- Require every behavior-changing implementation task to include a bounded, behavior-preserving
  simplification pass after GREEN and before lane review, scoped to the task and its direct
  dependencies. It keeps behavior, public contracts and tests unchanged, may conclude that no safe
  simplification exists, and adds no artifact, checkbox or review.
- Require a bounded change-scoped seam pass over the merged diff before conformance and the full
  gate. It looks for duplicate mechanisms, state or rules and unnecessary adapters introduced by
  the change, keeps behavior, contracts and tests green, refreshes affected lane reviews and
  reruns affected checks when it changes code, and leaves repo-wide or architectural
  restructuring to a separate change.
- Update the `openspec-delivery-flow` requirements for the TDD task shape and the final serial
  group; record the new wording in the plugin-owned delivery guidance within its 10,240-byte
  budget; update rulebook summaries and tests; regenerate built and setup-vendored outputs.
- Add no skill, reviewer, artifact, user approval gate or dependency. Style and optional
  simplification suggestions remain non-blocking, and line count is not a target.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-delivery-flow`: the TDD task shape includes a bounded post-GREEN simplification pass
  before lane review, and the final serial group includes a change-scoped seam pass before
  conformance and the full gate.

## Impact

`packages/plugin-openspec/assets/guidance/delivery-guidance.md`,
`packages/plugin-openspec/src/host/rulebook.ts`,
`packages/plugin-openspec/test/skill-provider.test.ts`,
`packages/plugin-openspec/test/rulebook.test.ts`, generated
`packages/plugin-openspec/lib/**` and
`packages/setup/node_modules/@dsh-studio/plugin-openspec/**`, and this change's artifacts. No
runtime, API, dependency or compatibility change.
