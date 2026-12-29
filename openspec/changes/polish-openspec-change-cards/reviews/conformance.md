# Conformance

- **Change**: `polish-openspec-change-cards`
- **Reviewed tree**: `2366af19d` (UI source `2cc42fa3d`, generated bundle `f73cc36d6`, test and
  evidence repairs `2366af19d`) plus this review-record update
- **UI source commit**: `2cc42fa3d`
- **Seam pass**: completed before this record; the shared `ChangeGutter` helper removed duplicated
  active/archived gutter markup, unused `phaseTone`/`phaseDot` helpers and unused status label
  keys were deleted, and no further safe simplification was found. No code changed during the
  seam pass.
- **Rendered evidence**: `reviews/ui/card-states-dark.png`, `card-states-light.png`,
  `card-states-narrow-360.png`, `card-states-focus.png`, `card-states-hover.gif`,
  `narrow-layout-check.json`, and `card-states.html` at 692px and 360px, dark and light themes,
  showing applying (62%, 88%), planning (dash + Finish plan), complete (100% + enabled Archive),
  and archived cards with no status rows. The fixture embeds the reviewed `PANEL_CSS`, exact
  installed host theme tokens/focus rule, and exact shipped Button CSS; the owner-managed live
  profile was not restarted or modified.
- **Follow-up tweak**: after `11.0.0-rc100` the owner asked to remove the visible `TASKS` caption
  under percentages and restore total task counts in the `tasks` navigation entry. `ChangeGutter`
  now renders no caption, `changeNav` shows `tasks N`, tests/evidence were refreshed, and the
  integrated tree passed `pnpm check` with 277 passed / 1 skipped files and 3648 passed / 5 skipped
  tests.

## Delta requirement and scenario matrix

| Requirement | Scenario | Evidence |
| --- | --- | --- |
| Change list is the default view | Default view lists changes | Existing `panel.test.ts` root view tests pass (3648 tests total). |
| Change list is the default view | Header offers the next step | Existing Explore/Propose action tests pass. |
| Change list is the default view | Row carries the decision facts | Updated `renders the change card decision facts` asserts `33%` gutter without a caption, `tasks 12` navigation, name, purpose, artifacts, updated time, no commit/status label; `card-states-dark.png`. |
| Change list is the default view | Unfinished first | Existing `groups unfinished changes before complete ones` passes. |
| Change list is the default view | Empty change list still answers | Existing empty-state and recent-archive tests pass. |
| Change list is the default view | Counted segments | Existing segment-count tests pass. |
| Change list is the default view | Totals arrive with the first list | Existing totals-arrival tests pass. |
| Change list is the default view | Cold Changes reads only the active family before paint | Existing cold-list tests pass. |
| Change list is the default view | An archive count does not load archive cards | Existing archive-count tests pass. |
| Change status, summary, and provenance | Planning change | `offers Finish plan as a repair action beside tasks not written yet`; planning card in `card-states-dark.png`. |
| Change status, summary, and provenance | Ready to apply | `renders planning repair and complete or archived cards without status labels` and percentage cases assert `0%` with no status word/dot. |
| Change status, summary, and provenance | Applying | Decision-facts test asserts `33%`, `4/12 tasks` title + sr text, no status label/dot, no progress bar; `omits derived status tags from an active detail header`. |
| Change status, summary, and provenance | Complete and archived | Percentage cases assert `100%` success state; archived layout test asserts no archived row/status and keeps date/commit; archived detail test keeps archived tag/date. |
| Change status, summary, and provenance | Provenance lives in the detail header | Existing active-row/commit tests pass; changed card keeps commit absent and detail keeps commit. |
| Change status, summary, and provenance | Narrow panel keeps the facts | `keeps the row focusable and wraps facts...` asserts wrap/min-width CSS rules; `card-states-narrow-360.png` and `narrow-layout-check.json` at 360px show `innerWidth`/`clientWidth`/`scrollWidth` 360, five rows, zero offscreen buttons, all gutters and planning facts present. |
| Change card gutter | Counts lead the row | `renders a completion-percentage gutter...` asserts `66%` with no gutter-label element, `6/9 tasks` title + hidden count, and `tasks 9` navigation; `card-states-dark.png`. |
| Change card gutter | No tasks written | Percentage cases assert dash/empty state; planning repair test asserts note + Finish plan. |
| Change card gutter | Readiness from two counts | Decision-facts and percentage tests assert 33%, 66%, exact titles and no review count. |
| Change card gutter | Rounding never reports completion | `floors task percentages and caps counts at the total` asserts integer floor regressions (including 29/50→58, 29/100→29, 57/100→57, 58/100→58) and 199/200→99. |
| Change card gutter | Fully implemented and reviewed | Percentage cases assert 9/9 and 100/100→100% in complete state, no reviewed-by-AI line. |
| Change card gutter | Readiness is not archive eligibility | Existing disabled Archive gate test asserts `Archive` title `every task must be complete before archiving`; `card-states-dark.png` shows the complete card with enabled `Archive` and disabled `Apply` titled `the change is complete`. |
| Change card gutter | No task-review state | Legacy-review active and archived tests assert only percentage and no review status. |
| Change card gutter | Uniform facts spacing | CSS contract asserts `.dsh-openspec-change-facts { gap: 2px 12px }`. |
| Change card gutter | Counts track task changes | Live observation/snapshot tests now assert visible `100%`, `0%`, `66%` updates and that a stale `33%` reply cannot replace the newer row. |
| Change card gutter | No review state | Archived and active legacy review tests assert no review UI and completion percentage only. |
| Change card body | Purpose stays short | Existing two-line purpose clamp test passes; card fixture shows clamped purpose. |
| Change card body | Navigation row | Navigation tests assert artifacts, the tasks entry with its total (`tasks 12`, `tasks 5`), stop propagation, and callbacks; visual contract test asserts ordered button list (`tasks 9`) and disabled-action titles. |
| Change card body | Archived row keeps its history layout | Archived layout/link tests assert shared gutter/navigation, commit tail, no status row, no actions; light/dark fixtures show archived card. |
| Visual hierarchy and theme conformance | Status colours carry meaning | Percentage cases assert `data-state` empty/progress/complete; CSS uses business/success/tertiary tokens; token-only CSS test passes. |
| Visual hierarchy and theme conformance | Cards separate dense content | Existing card surface/CSS tests pass; rendered fixtures show hairline cards and section labels. |
| Visual hierarchy and theme conformance | Progress is a count, not a bar | Visual contract asserts no `role="progressbar"` and no tracking bar; gutter percentage tests pass. |
| Visual hierarchy and theme conformance | Narrow width stays readable | `keeps the row focusable and wraps facts...` asserts wrap/min-width rules; `card-states-narrow-360.png` and `narrow-layout-check.json` verify 360px width, zero horizontal overflow and zero offscreen controls. |
| Visual hierarchy and theme conformance | Theme changes adapt | Dark and light fixture screenshots inspected; CSS token test finds no literal colors. |
| Visual hierarchy and theme conformance | Keyboard focus stays visible | `keeps the row focusable...` asserts `role="button"`, `tabIndex=0`, and no `outline: none` suppression; `card-states-focus.png` shows the host 2px focus outline after Tab; existing Enter/Space activation test passes. |

## Proposal and design decisions

- D1 percentage gutter floor, title and visually hidden counts: `taskPercent` integer arithmetic test,
  `ChangeGutter` markup tests, and rendered fixtures.
- D2 remove derived card status labels/dots: active/archived card tests and CSS contract.
- D3 active detail header drops derived tag, archived keeps tag/date: detail test and existing
  archived detail test.
- D4 `Finish plan` repairs planning without a status word: planning repair test and fixture.
- D5 token-only polish, 72px centred gutter without a visible caption, shipped `--dsw-font-m-18`
  token (16px/28px in the installed host), shipped Buttons, tasks navigation keeping its total:
  CSS contract, navigation/action tests, fixtures.
- D6 shared gutter helper and removed phase helpers/labels: seams pass and static checks.

## Full gate

Run on the integrated tree after the seam pass:

- `pnpm check` — exit 0 (`typecheck → lint → build → test`; 277 passed, 1 skipped test files;
  3648 passed, 5 skipped tests).
- `pnpm exec tsc -p tsconfig.check.json --noEmit` — exit 0.
- `pnpm exec biome check .` — exit 0 (806 files checked; existing warnings/information diagnostics
  only, no errors).
- `node scripts/build.ts` — exit 0 (26 workspace packages, 10 client bundles).
- `node scripts/generate.ts --check` — exit 0 (`893 generated files match`).
- `pnpm gen:check` — exit 0 (`893 generated files match`).
- `node scripts/validate-repo.ts` — exit 0 (2095 files, 26 plugin packages, no problems).
- `pnpm exec vitest run --reporter=dot` — exit 0 (277 passed, 1 skipped test files; 3648 passed,
  5 skipped tests).
- `openspec validate polish-openspec-change-cards --strict --no-interactive` — exit 0, valid.
- `git diff --exit-code` after the rebuild — exit 0 (no generated drift).

The owner authorized a direct release: task 2.6 GIF is stored under `reviews/ui/` and task 2.7
release completed as recorded in `reviews/release.md`. Spec sync and archive remain owner-owned
and were not performed.
