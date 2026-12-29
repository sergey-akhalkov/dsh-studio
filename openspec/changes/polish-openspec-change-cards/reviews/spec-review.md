# Spec Review

- **Change**: `polish-openspec-change-cards`
- **Reviewer**: fresh read-only `subagent` session `spec-reviewer-polish-cards` (author is `lead`)
- **Base**: `53dfb32e0`
- **Reviewed commit**: `2366af19d` (initial plan `77d64c9ee`, repaired at `f97b8a5bc`,
  wording refreshed at `2366af19d`)
- **Verdict**: PASS

## Findings and closure

The initial review at `77d64c9ee` returned three blocking findings:

1. The task plan split RED, implementation, polish, and simplification into separate checkboxes,
   leaving the polish without a bounded simplification pass before lane review. Closed: tasks
   1.1–1.3 were merged into one test-first deliverable (RED→GREEN→polish→simplification) followed
   by lane review 1.2.
2. Final delivery tasks did not require a sanitized GIF attached to the PR, full-gate and
   review renewal after rebase/base changes, or mergeability confirmation, and did not state PASS
   invalidation. Closed: tasks 2.5–2.7 now state invalidation, GIF storage/attachment, PR
   rebase/full-gate/lane+integration refresh and mergeability, with merge, spec sync and archive
   left to the owner.
3. Exact task counts were only in the non-focusable gutter `title`, losing them for keyboard and
   screen-reader users. Closed: design D1, the gutter requirement and its scenario now require
   the exact counts in both `title` and visually hidden assistive-technology text while the
   visible percentage and label are `aria-hidden`.

The fresh re-review at `f97b8a5bc` returned PASS with no remaining blockers and confirmed
`openspec validate polish-openspec-change-cards --strict --json` reported `valid: true`. The
reviewer did not modify files.

At `2366af19d` the same fresh reviewer checked the plan-wording refresh: design D5 and task 1.1
now name `--dsw-font-m-18` and its actual installed-host value `16px/28px` instead of calling it
18px; the delta spec was unchanged. The reviewer confirmed PASS remains valid at `2366af19d`
and `openspec validate --strict --json` reported `valid: true`.

At `b5095d380` the same fresh reviewer checked the follow-up tweak: the gutter has no visible
caption, exact counts remain in the title and visually hidden text, and the `tasks` navigation
entry shows `tasks N` again. The proposal, design D1/D5, delta requirements/scenarios and task
wording were updated consistently; `openspec validate --strict --json` reported `valid: true`
and PASS remains valid.

Spec review is a precondition for implementation and is not a checkbox in `tasks.md`.
