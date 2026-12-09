# Design

## Decisions

**Gate the integrated revision on `main`.** A batch is the work merged after the last passing batch through the commit selected for this run. The integrator SHALL pin that commit when the planned work is in or the current integration session is ready to hand off. One change is sufficient. The gate checkout SHALL stay fixed while other sessions continue to merge.

**Keep early feedback local to the change.** Intermediate commits and handoffs SHALL use checks for their touched paths and affected callers. Shared-code and plugin-only lanes follow the same rule. A verdict-only round reuses current evidence. A subsequent code or shipped-asset edit requires a fresh check at the applicable boundary.

**Bind the result to what ran.** The handoff SHALL identify the commit, command, and outcome. A green run verifies that commit. A later merge remains pending even if it landed before the green result arrived. Where a release closes the batch, validation SHALL cover the prepared tree that becomes the release commit. The existing release procedure supplies the full gate and its additional checks.

## Alternatives considered

A long-lived RC branch would expose integration failures before promotion, at the cost of maintaining the branch and verifying the promoted revision. Keeping a full gate per change would simplify attribution for isolated failures, at the cost of repeated long runs and a separate need to test interactions. Gating on `main` accepts a temporarily unverified head and gives the owner a specific passing revision to use.

## Failure attribution

On failure, the integrator SHALL identify the failing step on the pinned revision and compare its affected paths with the changes since the last passing batch. Use the failing test or the narrowest applicable check to distinguish an individual regression from an interaction. Until reproduced or otherwise established, attribute the failure to the batch. Merge the reviewed correction, repeat its scoped check as needed, and run one full gate on the corrected candidate before declaring the batch verified.

## Non-goals

This change defines local cadence only. Gate internals, CI and branch protection, review execution, archive approvals, and release authorization retain their existing owners. No batching tool, new command, persistent batch record, configuration key, or code enforcement is required.
