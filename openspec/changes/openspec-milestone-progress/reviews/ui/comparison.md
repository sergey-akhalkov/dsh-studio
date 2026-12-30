# Milestone Life Line — Live Evidence Comparison

- **Change**: `openspec-milestone-progress`
- **Approved reference**: `design/approved/status-model.html` and the owner's approved direction A
  (seven official milestones + explicit delivery record + separate Done-Done). The existing approved
  E layout is retained; Goal/Timeline dock styling is owned by merged change
  `align-openspec-lifeline-dock` (PR #118) and was not duplicated here.
- **Live tree**: commit `fa0168df8` (built outputs regenerated; implementation commits
  `5bf644715`, `bd5dde1d5`, `264fb137f`, `e3f8b3506`, `d6339b56e`). The capture run used the built
  `packages/plugin-openspec/lib/client.js` through the linked dev profile.
- **Evidence**: captures in `captures/`; desktop-wide captures are 1426×993, narrow captures are
  1080×1000, saved from Microsoft Edge's window screenshots (browser chrome only, no token or
  credential values are visible).

## Live audit setup

The audit ran in an isolated dev host with throwaway `DSH_HOME` and `DSH_DEV_HOME` under `%TEMP%`,
the cached `@deepseek-ai/dsh` `0.4.0-rc.2` CLI, and a temporary Git workspace under `%TEMP%` with
fixture changes `plan-open`, `plan-changed`, `release-pending` and `done-done`. Fixture plans were
committed, `plan-changed` was edited after the recorded plan merge commit, and review/delivery
records were committed afterward. The model credential was absent, so each turn shows the
environment's `MISSING_CREDENTIAL` card; the Host still bound each session and rendered every
OpenSpec state from real `life=1` Host routes and real panel actions. Microsoft Edge was the only
browser used.

| State / capture | What it shows | Live result |
| --- | --- | --- |
| Plan PR open — [plan-open.png](captures/plan-open.png) | `planPr` open with current spec PASS: Explore and Propose done, Review active, Apply closed, status "Plan PR awaits the owner to merge it; Review completes when merged." Badge "Awaiting plan merge"; Open plan offered. | PASS — Apply is a future/closed step and the life line names the next owner action. |
| Plan edited after merge with fresh PASS — [plan-changed.png](captures/plan-changed.png), [plan-changed-1440.png](captures/plan-changed-1440.png) | Recorded `planPr.mergeCommit` no longer matches current plan inputs even though spec review is fresh PASS: Explore/Propose/Review done, Apply active with `!`, badge "Plan PR update needed", status explains the plan changed and to merge/record an updated plan PR, task counts `0 / 2`. | PASS — Apply remains closed with the updated-plan reason at both widths; the wide capture also shows the OpenSpec card directly ABOVE the Goal bar. |
| Archive active — [archive-active.png](captures/archive-active.png) | `release-pending` with both PRs merged, all tasks checked, `sync: true`, release absent: Explore through Complete done, Archive active, badge "Archive pending", status "All tasks are checked; sync the delta specs and archive the change." | PASS — Complete is done, Archive is not yet done, and Done-Done is absent. Clicking Archive in the opened OpenSpec panel moved the change to `2026-12-30-release-pending`. |
| Release pending after archive — [release-pending.png](captures/release-pending.png) | Archived `release-pending`: all seven stages done, badge "Release pending", status "All seven stages are done; release is pending.", warning "Integration review is stale; refresh it before the PR merges." | PASS — all seven milestones done, no Done-Done because release is unconfirmed; the stale warning is honest (the archive CLI changed `openspec/specs/`, an implementation input outside the reviewed commit) and does not revoke completed stages. |
| Full Done-Done — [done-done.png](captures/done-done.png) | Archived `done-done` with both PRs merged, all tasks checked, `release: released`, `sync: true`: all seven stages green, badge "Done-Done", status "Done-Done: both PRs are merged, release is confirmed, specs synced and the change archived.", with the same stale-integration warning visible. | PASS — Done-Done is shown and survives the technical warning. Clicking Archive in the panel ran the normal archive flow; the archived change opened read-only in the panel. |
| Invalid record — [invalid-record.png](captures/invalid-record.png), [invalid-record-1440.png](captures/invalid-record-1440.png) | Malformed `reviews/delivery.json` for `plan-open`: Explore done, Propose `!`, badge "Record invalid", status names the file and JSON parser error with the fix hint and `0 / 2` tasks; Review/Apply/Verify/Complete/Archive are not granted; integration warning is visible. | PASS — no milestone after Explore is granted, Apply and Archive are closed, local task/review facts remain visible, and the wide capture shows the OpenSpec card directly above the Goal bar. |
| Above-Goal dock order — [dock-order.png](captures/dock-order.png) | OpenSpec life line directly above the Goal bar in the composer dock (Goal bar "Inactive Goal" below OpenSpec). | PASS — registration `order: 5` (OpenSpec) is above Goal `10`, Timeline `20`, Todo `0`; verified by `test/panel.test.ts` and `test/life-line.test.ts`. |

## Honest note on warnings

After archiving, the OpenSpec archive action also wrote the synced capability into
`openspec/specs/`. That path is an implementation input outside the reviewed commit, so the archived
integration review correctly reports `stale` while Done-Done remains shown. The captures were taken
at `fa0168df8`; after the integration review's wording finding, the merged-implementation states
use post-merge warning wording (`life.integrationStaleMergedStatus`,
`life.integrationFindingsMergedStatus`, `life.integrationPendingMergedStatus`) verified by
`test/life-line.test.ts`; archived invalid records also show the archived-folder warning
`life.recordArchivedHint`. The milestone marks, badges, Done-Done state and warning precedence shown
in the captures are unchanged: confirmed milestones and Done-Done survive later technical warnings.
