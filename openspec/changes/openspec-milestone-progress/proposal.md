# Proposal

## Why

The life line currently derives stage completion from task counts, canonical spec-review PASS and
whether the integration review still matches the current implementation-input digest. A release
or any later commit changes that digest. A fully delivered change with every task checked can
therefore remain stuck on `Verify` forever.

The owner defined the progress model they actually use: a stage is completed when its delivery
milestone happens — Propose starts, the plan PR opens, the plan PR merges, the implementation PR
opens, the implementation PR merges, all change tasks are checked, and the change is archived with
its specs synced. `Done-Done` additionally requires the change's release and both PR merges.

## What Changes

- Add an explicit, tracked delivery record under `reviews/delivery.json` for facts that cannot be
  proven from local OpenSpec files: the plan PR and implementation PR URLs/states and the release
  and sync confirmations. The record is evidence, not a GitHub API integration.
- Derive the seven life-line stages from those milestones and local facts:
  - Explore completes when Propose starts;
  - Propose completes when the plan PR opens after current spec-review PASS;
  - Review completes when the plan PR is merged;
  - Apply completes when the implementation PR opens;
  - Verify completes when the implementation PR is merged;
  - Complete completes when all tasks are checked, including the implementation-PR merge task;
  - Archive completes when the change is archived and its deltas are synced.
- Add a separate `Done-Done` outcome when all seven stages are complete, both PRs are merged,
  release is confirmed or marked not required, and sync/archive are confirmed.
- Keep technical review and integration findings as honest badges/status reasons under the active
  stage. A later release or merge must not reopen a completed milestone.
- Preserve legacy local progress for changes without a delivery record. An invalid record never
  advances a milestone and shows a correction warning.
- Update delivery guidance and the rulebook to write/update the record at each handoff and after
  owner confirmations.

The Goal/Timeline dock style alignment is already specified by the active change
`align-openspec-lifeline-dock` and is not duplicated here. This change coordinates with that CSS
work; it modifies only progress semantics, status copy, Host facts, tests and guidance.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-life-line` (stacked on the active `enforce-spec-review-admission` delta): milestone
  progress, Done-Done, honest technical warnings and legacy fallback.
- `openspec-delivery-flow`: explicit delivery milestone record and its lifecycle.

## Impact

- `packages/plugin-openspec` Host delivery-record reader and life-line route, Client life-line
  state/marks/status/badge/actions, locale, guidance, rulebook and tests.
- No new package, dependency, GitHub service, DSH pin change or CSS change in this change.
- Generated `lib/**` and vendored setup outputs are refreshed as usual.
- The change depends on the `openspec-life-line` capability added by the active
  `enforce-spec-review-admission` change; archive that change first so its spec is accepted before
  syncing this delta.
