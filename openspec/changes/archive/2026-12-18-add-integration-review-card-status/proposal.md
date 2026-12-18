# Proposal

## Why

The OpenSpec change card shows the settled whole-spec review state (`AI spec review passed`, `not run`, ...) but shows the integration review only while it runs. Once the task list is complete and non-empty, the agent archive requires a current integration-review `PASS`, so the card omits a state the archive gate enforces. The owner asked for the integration review status on the card, analogous to the whole-spec status.

## What Changes

- The workflows review summary of an active change gains an optional `integration` review unit: verdict, currentness, time, findings count, reviewer, and model, read from the integration record and judged current by the archive gate's shared integration coverage check (reviewer binding, scoped or full digest, a verified clean base update, and any outstanding conflict-resolution obligation), plus a card-only current worktree and change-artifact digest comparison after a clean base update; an uncommitted self edit the commit-bound shared check accepts makes the card outdated.
- When that record names a `reviewedHead`, the summary applies the archive gate's committed-revision check as well, so a committed implementation edit after the PASS keeps the unit outdated even when the worktree matches.
- The change card renders that unit after the whole-spec unit: `AI integration review passed`, `AI integration review not run`, `AI integration review outdated`, `AI integration review failed`, or `AI integration review: N findings`, with the same dot grammar and composer-repair clicks; a passed unit is not a button.
- The unit appears only while the change's task list is non-empty and fully checked and the workspace's `integration-review` definition is installed and owned — the moment the obligation the archive gate enforces exists. A reopened plan or a disabled definition omits it.
- The live integration unit keeps its current label and replacement rule; the settled unit replaces only its own unit.
- The summary field and the client field are optional and additive; a malformed unit drops the field, never the row.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-panel`: the "Review state on a change row" requirement gains the settled integration unit, its labels, its trigger condition, its repair clicks, its ordering, and the committed-revision currentness rule for a `reviewedHead`.

## Impact

- `packages/plugin-workflows/src/host/review-status.ts`, `packages/plugin-workflows/src/host/index.ts` — summary read of the integration record and the service wiring that resolves the installed, owned definition.
- `packages/plugin-openspec/src/client/panel.ts`, `packages/plugin-openspec/src/client/index.tsx` — decode, labels, drafts, ordering.
- `packages/plugin-openspec/test/panel.test.ts`, `packages/plugin-workflows/test/review-status.test.ts`.
- Generated `lib/**` and `packages/setup/**` through `pnpm build` and `pnpm gen`.
- No wire break: the added field is optional.
