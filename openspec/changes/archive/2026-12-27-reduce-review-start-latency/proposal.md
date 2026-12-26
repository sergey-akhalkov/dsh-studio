# Proposal

## Why

Completed task reviews have a measured median lifetime of 51.8 minutes, although the median time from run creation to a stored verdict is 7.0 minutes. Expensive admission, frequent snapshot failures, and completion that waits for another model turn leave the owner waiting for evidence that the reviewer has already produced.

## What Changes

- Record bounded review-cycle timestamps and expose measured phase durations through `workflows status` and the existing read-only Workflows surface. Report unavailable measurements as unknown.
- Show whether a review is using a frozen snapshot or live inputs as soon as preparation finishes. Record one stable fallback category, identify the dominant failing stage, and correct it in the shared snapshot builder.
- Skip the generic run-limit store read for a single review start. Move measured preparation outside workspace admission while preserving the authoritative coverage check, deduplication, and atomic reservation.
- Settle the deterministic `complete-review` step from current portable approval evidence without waiting for another model turn. Target P95 of at most five seconds from publication of the last required current approval to settlement.
- Reconcile authoritative verdicts and current coverage before activating a reviewer after a Host restart.
- Preserve the independent reviewer requirement, reviewed-input mutation guard, user Stop priority, waiting close, and existing gate ownership.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` — [openspec/specs/workflows/spec.md](../../specs/workflows/spec.md) — review start cost, review-cycle measurements, snapshot fallback diagnostics, deterministic completion, and evidence-first restart reconciliation.
- `workflow-observability` — [openspec/specs/workflow-observability/spec.md](../../specs/workflow-observability/spec.md) — bounded read-only projection of review mode, fallback category, and phase durations in the existing Workflows surface.

## Impact

- **Workflows Host** — `packages/plugin-workflows/src/host/`, including tool admission, authenticated run persistence, snapshot preparation, reviewer activation, verdict publication, evidence verification, and recovery.
- **Workflows Client** — existing run detail and review panel under `packages/plugin-workflows/src/client/`.
- **Contracts** — additive optional fields on review steps and their read-only projections. Existing start arguments, verdicts, portable approval files, receipts, and gate contracts remain compatible.
- **Verification** — regression coverage under `packages/plugin-workflows/test/`, isolated acceptance measurements, and updated operating guidance in `docs/workflows.md`.
- **Delivery** — repository-wide through the ordinary generated plugin and setup bundles. No new dependency, configuration option, profile default, scheduler, monitoring service, or UI page.

The repository approval boundary in `openspec/specs/review-approval/spec.md` remains unchanged. The engine consumes the existing portable evidence under the existing approval rules.
