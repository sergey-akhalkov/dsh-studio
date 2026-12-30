# Proposal

## Why

The life line currently derives stage completion from task counts, canonical spec-review PASS and
whether the integration review still matches the current implementation-input digest. A release
or any later commit changes that digest. A fully delivered change with every task checked can
therefore remain stuck on `Verify` forever.

The owner defined the progress model they actually use: a stage is completed when its delivery
milestone happens — Propose starts, the plan PR opens, the plan PR merges, the implementation PR
opens, the implementation PR merges, all change tasks are checked, and the change is archived with
its specs synced. `Done-Done` additionally requires the change to be released, synced and archived.

## What Changes

- Add an explicit, tracked delivery record at `openspec/changes/<name>/reviews/delivery.json`:
  schema `1` with optional `planPr`/`implementationPr` (`url`, `state: open|merged`, required hex
  `mergeCommit` when merged and forbidden when open), optional `release` (`state: released`,
  optional `version`) and optional boolean `sync`. Archive state is derived from the change folder,
  never stored.
- Bind a merged plan PR confirmation to the current plan inputs. The Host verifies that
  `planPr.mergeCommit` contains the same plan-input digest as the working tree using the existing
  allowlist and checkbox normalization. A plan edited after merge, even with a fresh spec-review
  PASS, keeps Apply and managed implementation writes closed while `planPr.mergeCommit` names the
  earlier plan; an updated or new plan PR must be merged and recorded before Apply resumes.
- Reject an invalid record as a whole, including impossible sequences: `mergeCommit` on an open PR,
  `implementationPr` without a merged `planPr`, `release` or `sync: true` before implementation
  merge, duplicate PR URLs unless both are merged, unknown fields or malformed JSON. An invalid
  record grants no delivery milestone, keeps local review/task/archive facts visible as warnings,
  closes Apply and Archive and never claims Done-Done; a missing record keeps legacy progress.
- Derive the seven life-line stages from those milestones and local facts:
  - Explore completes when Propose starts;
  - Propose completes when the plan PR opens after current spec-review PASS;
  - Review completes when the plan PR merges;
  - Apply completes when the implementation PR opens after the plan merge and current integration
    PASS;
  - Verify completes when the implementation PR merges;
  - Complete completes when Verify is complete and all tasks are checked, including the
    implementation-PR-merge task;
  - Archive completes when Complete is complete, the change is archived and `sync` is true.
- Separate initial handoff gates from later warnings. Current spec review PASS is required for the
  plan PR handoff and Apply; current integration PASS is required for the implementation PR
  handoff. Once a valid record confirms a PR milestone, later spec findings/stale, stale or missing
  integration evidence and session overlays are honest warnings with their existing actions; they
  never rename a stage, reopen a confirmed milestone or revoke Done-Done.
- Add an explicit `Done-Done` outcome only when all seven stages are complete, both PRs are merged,
  all tasks are checked, release is `released` (there is no `not-required` exception), `sync` is
  true and the change is archived. Archived with release unconfirmed shows all seven stages done,
  a release-pending status and no Done-Done.
- Wire the milestones into the Host and panel admission:
  - in milestone mode, Apply and managed implementation mutations require a valid record with a
    merged plan PR whose merge commit matches current plan inputs, plus current canonical
    spec-review PASS;
  - Apply is closed when the record is invalid, the plan PR is absent/open, the plan changed after
    the confirmed merge (including after a fresh PASS), the merge commit cannot be verified or
    review is not PASS;
  - Archive and the Host archive route require a valid record with a merged implementation PR and
    every task checked;
  - a missing record preserves the legacy PASS-only Apply admission and task-complete Archive;
  - planning-directory and `reviews/` edits remain allowed so the plan/record can be repaired.
- Update delivery guidance and the rulebook to write, commit and push the record at each handoff
  and after owner confirmations. Tasks for this change carry their own record through plan PR open,
  plan merge (before Apply), implementation PR open, owner-confirmed implementation merge and a
  records-only completion handoff so the change reaches Complete.
- Place the life line directly above Goal by changing its existing `conversation.input.dock`
  registration `order` from `30` to `5` (Goal is `10`, Timeline `20`, Todo `0`); no CSS or shell
  change.
- The Goal/Timeline dock style alignment was delivered separately by merged PR #118
  (`align-openspec-lifeline-dock`) and is not duplicated here. This change refreshes its base onto
  that merged style and verifies final statuses and dock appearance together.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-life-line` (stacked on the active `enforce-spec-review-admission` delta): milestone
  progress, warning precedence, Done-Done, honest states and legacy fallback.
- `openspec-delivery-flow`: explicit delivery milestone record, interfield validation, handoff
  confirmation and delivery rules.
- `openspec-panel` (stacked on the active `enforce-spec-review-admission` delta): milestone phase
  and Apply/Archive action gating in the panel and Host archive route.
- `openspec-review-admission` (stacked on the active `enforce-spec-review-admission` delta):
  milestone Apply admission at the Host managed-mutation boundary.

## Impact

- `packages/plugin-openspec` Host delivery-record reader, `life=1` route and active row/detail
  facts, `ReviewGate` implementation guard, Host `changePhase` and archive route; Client life-line
  state/marks/status/badge/actions, panel phase/action enablement and locale; guidance, rulebook
  and tests.
- A migration delivery record for `enforce-spec-review-admission` (PR #106 merged, release
  `v11.0.0-rc125`, sync/archive pending).
- No new package, dependency, GitHub service, DSH pin change or CSS change in this change.
- Generated `lib/**` and vendored setup outputs are refreshed as usual.
- The change depends on the `openspec-life-line`, `openspec-panel` and
  `openspec-review-admission` capabilities added by the active `enforce-spec-review-admission`
  change; archive that change first so its specs are accepted before syncing this delta.
