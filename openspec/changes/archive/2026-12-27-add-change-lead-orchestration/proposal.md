# Proposal

## Why

A single root session currently coordinates implementation lanes, reviews, repairs, dependencies,
integration and completion across many concurrent OpenSpec changes. As the number of changes grows,
the root repeatedly reconstructs intermediate state and becomes responsible for decisions that
belong to individual changes.

The existing execution scheduler, change-worktree lifecycle and merge authorization provide most
of the necessary mechanisms. The missing layer is an accountable Change Lead that can independently
deliver one complete change while the root coordinates shared resources and integration.

## What Changes

- Assign one accountable Change Lead to each authorized OpenSpec change, with its own canonical
  branch and worktree.
- Allow Change Leads to coordinate subordinate implementation workers and independent reviewers
  within their delegated change scope.
- Give each Change Lead responsibility for task completion, committed approvals, review handoffs,
  integration review, specification synchronization and archive.
- Allocate shared runtime and repository writing capacity across all participating changes,
  preserving capacity for reviews, assessment and recovery.
- Schedule independent changes concurrently and defer only work that requires unresolved
  dependencies.
- Preserve Change Lead identity, assignments, progress and outstanding obligations across pauses,
  restarts, context exhaustion and child loss.
- Maintain a root-owned integration queue that groups compatible prepared revisions for one full
  verification run per frozen integration batch.
- Verify completed changes against authoritative Workflows and Git evidence before authorizing
  their exact branch-to-base merges. Return conflicts and failed verification to the responsible
  Change Lead.
- Expose bounded change-level progress, readiness, dependencies and actionable blockers through
  existing execution status and checkpoint surfaces.

## Capabilities

### New Capabilities

- `change-lead-orchestration` — hierarchical ownership and concurrent delivery of multiple OpenSpec
  changes through delegated Change Leads, shared capacity, dependency-aware scheduling, durable
  recovery and root-owned integration.

### Modified Capabilities

None.

## Impact

- `@dsh-studio/plugin-workflows` — reuse the execution scheduler, assignment registry, continuation
  mechanism, review authority, integration readiness evaluator and merge authorization service.
- Existing OpenSpec change worktrees and portable approval records remain the delivery boundary.
- Existing execution status and checkpoint projections expose change-level orchestration progress.
- Setup configuration, operating guidance and isolated acceptance tests cover nested delegation,
  shared resources, recovery and integration.
- Existing review severity, archive requirements, approval formats, release authorization and
  human decision boundaries remain unchanged.
