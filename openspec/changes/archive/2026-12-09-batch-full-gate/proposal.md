# Proposal

## Why

A full gate at each shared-code handoff repeats repository-wide work before the changes are combined. Individual full-gate jobs in this workspace reached 38–47 minutes. The owner wants to close 3–5 changes a day while preserving scoped feedback and a complete check of integrated work.

## What Changes

- Intermediate commits and lane handoffs SHALL use scoped checks covering their revision.
- Each integration batch SHALL receive one local full gate on the pinned combined revision of `main`.
- A failed batch SHALL remain unverified. A merge after the cutoff SHALL require coverage in the next batch.
- For an authorized release closing the batch, the `pnpm check` inside `pnpm validate` SHALL supply the full gate on the prepared release tree.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance` changes “Verification cost per round” to assign the local full gate to the integration batch.

## Impact

The change updates `AGENTS.md`, the contributing and release guides, the shipped working-principles contract, its two existing prompt tests, and its generated setup copy. Each OpenSpec change retains its own review and archive evidence. `speed-up-check-gate` independently owns the cost of executing a gate.
