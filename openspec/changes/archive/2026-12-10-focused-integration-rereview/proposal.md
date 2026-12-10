# Proposal

## Why

A one-line fix can make an integration `PASS` stale. The next reviewer then reads the entire worktree again, even when the previous verdict identifies the exact Git tree it reviewed.

The diagnosis counted 1,209 review runs across 198 units, including 358 `integration-review` runs. Of 423 settled reviews, the median duration was 17 minutes. Across all review types, 45 units reached `PASS` more than once, one reached it 37 times, and 84 needed at least three rounds. The report estimates that reviewing a small fix against its baseline could bring a repeated round from 15–20 minutes to 3–5 minutes. That estimate has yet to be measured for integration reviews.

## What Changes

- Give a due integration reviewer the changed paths and patch from its own last reviewed tree to the new frozen tree when the entire diff fits the existing limits. Both a stale `PASS` and a prior `FINDINGS` can supply the baseline.
- Include every finding from that record. A focused integration `PASS` requires a fresh verdict for the new digest, every prior finding closed, and zero new findings.
- Run a full integration review on the first round, when the baseline cannot account for all current inputs, or when either the path list or patch would be truncated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows` permits a focused integration round and defines its baseline, fallback, verdict, and thread behavior.

## Impact

The change affects the review executor in `packages/plugin-workflows/src/host/review.ts`, the bundled `review-integration.md` instruction, the review tests, and `docs/workflows.md`. It uses the existing Git runner, record paths, diff limits, and shipped `integration-review` definition. It requires no dependency, configuration option, record migration, or `review-approval` delta.
