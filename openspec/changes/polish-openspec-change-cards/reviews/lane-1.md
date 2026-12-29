# Lane 1 Review

- **Change**: `polish-openspec-change-cards`
- **Task**: 1.1 (test-first implementation and polish)
- **Reviewer**: fresh independent read-only `subagent` session `lane-reviewer-polish-cards`
- **Initial reviewed commit**: `808590f62`
- **Repaired reviewed commit**: `2cc42fa3d`
- **Verdict**: PASS

## Findings and closure

The initial review at `808590f62` returned one blocking finding: `Math.floor((done / total) * 100)`
understated some percentages because of binary floating-point division (`29/50` became `57%`,
`29/100` became `28%`, `57/100` became `56%`, `58/100` became `57%`).

The repair at `2cc42fa3d` switched `taskPercent` to integer arithmetic
`Math.floor((done * 100) / row.totalTasks)` and added regression assertions for `29/50 → 58`,
`29/100 → 29`, `57/100 → 57`, `58/100 → 58`, keeping `199/200 → 99`, `9/9 → 100`, `12/9 → 100`,
and `totalTasks = 0 → null`. The reviewer verified all ratios from 1 to 300 and reported PASS with
no remaining blocker.

The lane review confirmed the gutter, accessible exact counts, removal of status labels/dots and
active-detail status tag, `Finish plan` repair action, archived layout, action placement and
disabled reasons, token-only CSS, and the bounded simplification result. Author-reported narrow
checks after the repair: `vitest run packages/plugin-openspec/test/panel.test.ts` 231/231 passed;
`tsc -p tsconfig.check.json --noEmit` passed. The reviewer remained read-only and did not rerun
Vitest/tsc or rendered visual evidence.
