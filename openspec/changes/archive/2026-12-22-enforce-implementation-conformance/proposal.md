# Proposal

## Why

OpenSpec changes receive repeated review while being written, but final acceptance does not enforce
that the delivered implementation matches the whole approved change. `integration-review` already
runs at the right point and its full prompt asks about spec/design/code agreement, yet a
demonstrated mismatch with an approved requirement can be recorded as P1 and still receive `PASS`;
focused rounds only inspect the latest diff, and the verdict contains no requirement-level coverage
evidence.

## What Changes

- Require every planned change to include a final serial task where the implementer checks the
  delivered implementation against proposal goals, design decisions, and every delta-spec
  requirement and scenario, attaches code and test/check evidence, and fixes discrepancies.
- Add that rule to the packaged OpenSpec task-lane guidance (appended to propose, update-change,
  and apply-change in every installed workspace) and to the automated `change-intake` spec prompt.
- Make the shipped whole-spec plan review reject a plan that lacks the final conformance task.
- Extend `integration-review` with a required, digest-bound conformance ledger for every
  requirement and scenario in the change's delta specs. Each row needs concrete implementation and
  test/check evidence; any `gap` blocks `PASS` regardless of its general P0/P1 severity.
- Require focused integration re-review to re-emit the complete ledger, re-verifying affected rows
  and retaining evidence for unaffected ones instead of reviewing only the diff.
- Extend the existing workflows archive refusal for a complete, non-empty plan: it already requires
  a current integration `PASS` independently of `openspec/review-approval.json`; it will additionally
  require a complete all-`met` conformance ledger for the current plan and worktree. The explicit
  user-click archive override remains.
- **BREAKING**: active changes whose current integration record predates the conformance ledger
  need one fresh integration review before an agent archive.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: integration review verdict and blocking rules, focused re-review coverage, whole-spec
  plan review of the mandatory final task, and default archive gating of incomplete conformance.
- `openspec-skills`: packaged task-lane guidance requires the final implementation-conformance task.
- `openspec-workflows`: automated change-intake requires the final implementation-conformance task
  in its generated plan.

## Impact

- `packages/plugin-workflows`: integration review prompt/schema/validation, focused-review prompt
  inputs, spec-review instruction, integration records, archive gate behavior, tests, docs, and
  generated setup/vendor files.
- `packages/plugin-openspec`: task-lane guidance asset and `change-intake` definition, tests, docs,
  and generated setup/vendor files.
- Existing workspaces using the packaged skills and workflows engine receive the behavior after
  installation or update; no project-local OpenSpec config edit is required.
- No new dependencies and no new review stage.
