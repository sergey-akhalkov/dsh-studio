# Proposal

## Why

The shipped review instructions ask reviewers to find defects and suggest a minimal fix for each
one. They do not ask whether a simpler solution would eliminate the defect and the states that
make it possible. Successive fixes can therefore accumulate branches, guards, and special cases
without improving the underlying design.

The review contract also gives conflicting instructions. The shared rubric permits `PASS` with
scheduled P1 observations, while focused integration review rejects every remaining observation.
The operating guidance describes both a two-round working budget and a third-round threshold.
The working-principles skill recommends three rounds.

Review should establish that the simplest sufficient solution satisfies its approved requirements,
preserves strict contracts, and works reliably within its supported envelope. It should give the
implementation lead a clear stopping rule.

## What Changes

- Make simplicity, strictness, and reliability explicit review criteria in the bundled spec, task,
  and integration instructions. Keep optional simplification advice non-blocking.
- Require a concrete reproduction of an applicable P0 failure within the supported envelope before
  a finding blocks a review unit. Record P1 observations as scheduled work.
- Align full and focused review verdicts. A focused `PASS` requires every prior P0 closed and no
  new P0. Open and new P1 observations remain visible in the review record.
- Prefer removing unnecessary paths and states, tightening contracts, reusing existing mechanisms,
  and repairing shared causes before adding local guards.
- Set one working budget per review unit of an initial review plus one fix and re-review. A
  remaining P0 sends the work back to design or parks the change. The budget never grants approval.
- Align the workflow engine, bundled instructions, operating documentation, and on-demand
  working-principles guidance.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` (`openspec/specs/workflows/spec.md`) changes the review verdict contract, previous
  finding confirmations, focused integration acceptance, and severity calibration. It adds
  simplicity-first review and bounded repair guidance.

## Impact

- `packages/plugin-workflows/assets/reviews/` for the three bundled reviewer instructions.
- `packages/plugin-workflows/src/host/review.ts` for prompt rendering and focused verdict validation.
- `packages/plugin-workflows/src/host/` for the lead-facing `FINDINGS` settlement, recovery, readiness, and gate messages that direct P0 repair and P1 deferral.
- `packages/plugin-workflows/test/` for reviewer instructions, verdict parsing, and integration
  regression coverage.
- `packages/plugin-working-principles/assets/working-principles/SKILL.md` for the implementation
  lead's repair order and iteration budget.
- `docs/workflows.md`, `docs/contributing.md`, and `AGENTS.md` for consistent operating guidance.
- Generated plugin output and setup copies through the existing build and generation commands.

The always-on working contract and the `session-guidance` capability remain unchanged. The change
introduces no dependency, configuration option, reviewer, verdict field, persistent state, user
interface, or scheduler. Existing review records and portable approvals retain their formats.
