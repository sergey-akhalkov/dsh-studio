# Proposal

## Why

Working on too many open changes at once spreads agents, reviewers and verification across work
that cannot ship yet. In a recent run, 32 section reviews were started across eight active changes
and then cancelled; none of those changes reached delivery. The owner wants the working principles
to make frequent, verified releases the outcome: size work in progress to available capacity and
keep the same selected set focused until delivery.

## What Changes

- The always-on working contract SHALL establish laser focus as a capacity-aware scheduling
  preference that keeps the selected set of changes stable through delivery and concentrates
  useful resources on completing that set.
- The working-principles skill SHALL explain the rationale, stable membership, prompt release of
  independently ready results, temporary assignments of spare capacity, and safe return when the
  selected set can use that capacity again.
- Repository guidance SHALL choose the smallest stable set and split independent lanes within it
  rather than rotating through unfinished changes merely for parallelism.
- Require productive use of all compatible capacity, including temporary assignments outside the
  selected set and prompt return when selected work becomes runnable again.
- Explicitly classify avoidable idle time as an anti-pattern across all compatible resources,
  regardless of the cause of waiting.
- Existing review, verification, integration and publication obligations SHALL remain unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance` adds the `Laser focus`, `Productive use of available capacity`, and
  `Avoidable idle time` requirements for the existing always-on working contract.

## Impact

Updates the working contract, its rationale skill, prompt tests, `docs/principles.md`,
`docs/workflows.md`, `AGENTS.md`, and the generated setup copy. Host scheduler behavior
(`continuousExecution`) and release authorization are unchanged.
