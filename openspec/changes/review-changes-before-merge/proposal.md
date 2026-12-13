# Proposal

## Why

Integration review can start while task reviews are still running, and its workspace-local PASS does not currently authorize the merge that delivers the change. Independent changes should complete their integration reviews concurrently in their own worktrees, with another round required only when conflict resolution or a subsequent implementation edit introduces work that needs review.

## What Changes

- Make one OpenSpec change the integration unit. Each change has its own branch and worktree, collects its completed lanes there, and runs its integration review and archive there before merging into the target branch.
- Require one full exit integration review after every task is checked, every checked task has a current committed task-review PASS, all task reviews have settled successfully, the whole-spec PASS is current, every lane has merged, and Git has no unresolved conflicts.
- Apply the same readiness decision to automatic and explicit starts, review status, restart recovery, the agent archive gate, and backlog automation.
- Allow independent changes to run their integration reviews concurrently under the existing review admission rules.
- Preserve the integration PASS across a verified clean merge, a clean base update, and the archive operation when they introduce no unreviewed implementation changes.
- Record a merge conflict durably and require a fresh integration round on the resolved change, even when its content digest matches the previous PASS. Use the existing focused review when the complete comparison fits its bounds.
- Continue to invalidate the integration PASS when the reviewed implementation changes independently of a merge.
- **BREAKING** Require agents and backlog automation to obtain merge authorization immediately before integrating a change, against the exact branch and base heads. Missing, stale, unreadable, or ambiguous evidence refuses the managed merge.
- Keep portable task approvals, workspace-local integration evidence, the human archive override, and the existing owner approval and CI requirements.
- Update the operating guide and contributor, workflow, approval, and backlog documentation with the change-worktree lifecycle and its enforcement boundary.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` — Define change-level integration readiness, concurrent exit reviews, clean-merge evidence continuity, durable conflict obligations, focused re-review, and immediate managed merge authorization.
- `review-approval` — Distinguish committed task approval from workspace-local integration evidence and require complete portable task coverage before integration review.

## Impact

The change touches the workflows review engine (definition, condition context, readiness, review lifecycle, evidence, archive gate, a new merge authorization service), the OpenSpec plugin's archive path, the backlog automation monitor, and the documentation and operating guide that describe the review lifecycle.
