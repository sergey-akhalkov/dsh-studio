# Design

## Context

`focusedAttempt` currently admits only task scope, and `priorFindingsOf` accepts only `FINDINGS`. Removing the scope guard alone would miss the owner’s main case, a small fix after `PASS`. The engine already writes `reviewedTree` when it reviews a frozen integration snapshot. Its whole-worktree verdict digest binds both that tree and the change-artifact digest.

Two existing rules need to distinguish integration from `spec-review`. The focused-context rule keeps spec reviews full, and the thread-continuity rule currently calls every whole-scope re-review full. The bundled integration instruction repeats the latter rule.

## Goals / Non-Goals

- A small code-only fix after a settled integration verdict should receive a fresh review of the diff and its integration effects. The reviewer can follow changed behavior into unchanged callers, configuration, or tests in the frozen checkout.
- The first integration review and any round without a complete comparison cover the full integration scope. Plan-only `spec-review` continues to read the whole plan. Task and section reviews retain their existing eligibility, diff fallback, and verdict behavior.
- Scheduling, reviewer selection, gate freshness, the human archive override, and portable task approvals are outside this change. The existing run records suffice to assess timing.

## Decisions

1. **Select the baseline from the unit’s authoritative record.** Apply the new branch only to the whole-scope `integration-review` rule in the integration phase, after the existing logic has determined a round is due. Reuse the workspace-contained read and record validation in `priorFindingsFor`. Check rule, change, scope, and phase before using either the tree or the findings. Accept the latest valid `PASS` or `FINDINGS` at a different digest. A clean `PASS` supplies an empty inventory. A `PASS` carrying P1 observations supplies those observations. An absent, invalid, foreign, or `ERROR` record leads to a full round. Looking back past it would substitute a different baseline.

2. **Prove that the tree diff accounts for the change.** The active change artifacts are frozen separately and are outside the Git tree diff. Recompute the existing whole-review digest using the *current* frozen plan digest and the *prior* `reviewedTree`. It must reproduce the prior record’s digest. A mismatch requires a full review, including when a changed requirement affects code with no textual diff. This check needs no new stored field.

3. **Use the existing diff and its truncation flags.** Call `changesSince` with the prior tree and the prepared frozen tree. Focus only when it returns changes with both `pathsTruncated` and `patchTruncated` false. The existing bounds are 200 paths, 400 patch lines, and 32 KiB of patch. A missing or pruned object, a live-worktree fallback, a Git failure, or either truncation flag selects the ordinary full integration prompt. Task reviews keep their findings-only fallback and bounded patch behavior.

4. **Make the verdict contract explicit in the prompt and executor.** Reuse the changed-path, patch, and prior-finding renderers. Direct the reviewer to read the frozen plan, inspect the diff and affected behavior, and return `previous`, including `[]` for an empty inventory. Validate every prior ID exactly once. The shared parser currently permits `PASS` with P1 observations, including an explicitly open P1. Enforce the documented all-closed, zero-findings contract specifically for focused integration before publication, and make the focused prompt agree with that check. An invalid verdict or an inventory exceeding the existing 256 KiB safety limit produces `ERROR` and no `PASS`.

5. **Publish through the existing whole-scope path.** A focused verdict binds the new snapshot digest and records its tree, which can become the next baseline. A write after capture can make that verdict stale. The normal close and agent archive gates still require current evidence. Both focused and full rounds use the same integration unit key and normal reviewer-thread recovery. Only task approval publication writes `reviews/<taskId>.json`.

## Risks / Trade-offs

- A small patch can change a widely used interface. The focused prompt must ask the reviewer to inspect affected consumers in the snapshot. The path list identifies where to start reading.
- Older records and Git object pruning will reduce the number of eligible rounds. Full review keeps those installations usable without migration or retaining snapshot directories.
- The report’s repeated-PASS counts cover all review types. Evaluate the 3–5 minute estimate using settled, small-diff integration rounds when such runs are available. Elapsed time is not a verdict criterion.
