# Integration Review — align-openspec-lifeline-dock

## Bounded simplification and seam pass (tasks 1.1 and 2.1)

- **Task 1.1 simplification pass result:** No safe simplification was available. The new
  `.dsh-openspec-lifeline` rule uses the exact composer-dock geometry and elevated menu-surface
  tokens of the shipped Timeline dock and house multi-row dock cards; the `::before` layer remains
  the minimal pseudo-element surface pattern used by Timeline/GoalBar/WorktreeProgress. No duplicate
  selectors, tokens, or helper rules were introduced, and all content/action/state descendant rules
  are unchanged except the specified brand `font-weight: 500`.
- **Task 2.1 seam pass over the merged diff (`origin/main..HEAD`):** Inspected
  `packages/plugin-openspec/src/client/index.tsx`, `test/life-line.test.ts`,
  `lib/client.js`, and the setup-vendored `lib/client.js`. The diff contains only the outer
  life-line rule, its `::before` surface, the brand weight declaration, the focused CSS contract
  test, generated bundle updates, and task checkboxes. No duplicate CSS/rules or redundant adapter
  exist to remove; removing the surface pseudo-element, dock-inset terms, or test assertions would
  diverge from the approved design/Timeline family. No seam-pass code changes were made.

## Generated outputs (task 1.2)

- `DSH_SKIP_UPDATE=1 node scripts/build.ts`: 27 workspace packages, 11 client bundles written, exit 0.
- `DSH_SKIP_UPDATE=1 pnpm gen`: 937 generated files (27 plugins, 1 library, 20 defaults, 908 vendored
  files), exit 0.
- `DSH_SKIP_UPDATE=1 pnpm gen:check`: 937 generated files match, exit 0.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo`: 2260 files scanned, 27 plugin packages, AGENTS.md 13275
  bytes, no problems, exit 0.
- `openspec validate align-openspec-lifeline-dock`: valid (`skip_specs: true`), exit 0.
- `packages/plugin-openspec/lib/client.js` and
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/lib/client.js` contain the updated
  life-line CSS (SHA-256 identical per lane review).

## Rendered evidence and conformance (tasks 2.2 and 2.3)

- Evidence was captured from implementation commit `f0b1baa05c9cfb384ef0723c5cd4f75544be2251` and committed as `263a556417134734cec672dd4e9928aca85959d8`. `reviews/ui/lifeline-dock.html` is a self-contained fixture embedding the exact production `PANEL_CSS` from `packages/plugin-openspec/src/client/index.tsx` and the exact Timeline/theme CSS from installed DSH `0.4.0-rc.2`; it renders the real Timeline bar markup styles next to the `OpenSpecLifeLine` markup with main-conversation dock variables. Captures used Edge headless at 1440×900 and 390×844 in dark and light themes. The composer area is a neutral context placeholder; no live profile or session data was used.
- Measured computed rectangles: `.timeline-dock-bar` and `.dsh-openspec-lifeline` have identical width/left/right (widthDelta=0, leftDelta=0, rightDelta=0) at both viewports — 656px at desktop (left 392, right 1048) and 326px at narrow (left 32, right 358). Computed card styles: 13px/20px type, brand weight 500, border 0, `::before` `position: absolute`, `content: ""`, `z-index: -1`, `border-radius: inherit`, `pointer-events: none`, elevated menu background with `blur(40px) saturate(1.5)`. No horizontal overflow (`scrollWidth === innerWidth`) in any capture.
- Six tracked captures: archived desktop dark/light, archived narrow dark/light, Apply desktop dark, Complete desktop dark; visual review found clean alignment, spacing, typography, legibility/contrast and no clipping or overlap. OpenSpec remains multi-row/taller than the single-line Timeline bar by design, preserving all phases/actions/copy.
- `reviews/conformance.md` maps every proposal goal, design decision D1–D3 and rendered state to code, tests and evidence; no gap rows.

## Base sync (task 2.7 prerequisite)

- Merged `origin/main` `1e108743e46443d3486fcc5b03a5863d9174c87d` (`release: v11.0.0-rc126`, including PR #117) into the implementation branch in merge commit `a1bb1463df92cbd6026445d4ad4982686c8789b8`; the merge had no conflicts.
- Ran `DSH_SKIP_UPDATE=1 pnpm install --frozen-lockfile` (exit 0), `node scripts/build.ts` (27 packages, 11 client bundles), `pnpm gen` (937 files), and `pnpm gen:check` (937 match) on the merged tree. The PR diff against `origin/main` contains only our change files (life-line CSS/test/generated bundles and change evidence/docs); feature source/test content is unchanged from the lane-reviewed implementation. Because the base changed, the full gate and integration review were rerun on the merged tree below.

## Full gate (task 2.4)

Run on merged tree `a1bb1463df92cbd6026445d4ad4982686c8789b8` with `DSH_SKIP_UPDATE=1`; DSH pin `0.4.0-rc.2` (an earlier gate on pre-sync tree `263a5564` also passed; results below supersede it):

| Command | Result | Observed output |
| --- | --- | --- |
| `pnpm check` | exit 0 | typecheck, lint (877 files, 0 errors), build (27 packages, 11 client bundles), tests (305 files passed / 1 skipped, 3990 tests passed / 5 skipped). |
| `pnpm gen:check` | exit 0 | 937 generated files match (27 plugins, 1 library). |
| `pnpm validate:repo` | exit 0 | 2261 files scanned, 27 plugin packages, AGENTS.md 13275 bytes, no problems. |
| `pnpm verify:changed` | exit 0 | static checks + changed-module Vitest (19 files passed, 588 tests passed). |
| `git diff --exit-code` | exit 0 | clean tree after build/gen/checks. |
| `openspec validate --specs` | exit 0 | 32 passed, 0 failed. |

## Independent integration review (task 2.5)

- **Round 1** (`620e46726e977854f60c13aa8c59b87bbdd15c09`): fresh read-only Codex CLI session `01a2c7bc-09a4-7432-bc7d-34fe216daa71` returned FINDINGS: `conformance.md` and `reviews/ui/README.md` named two nonexistent captures (`lifeline-dock-1440-apply-dark.png` / `lifeline-dock-1440-complete-dark.png`; actual files `lifeline-dock-apply-dark.png` / `lifeline-dock-complete-dark.png`), and task 2.4 remained unchecked despite the recorded gate. No code or design defects were found.
- **Round 2** (`7d432ca6505c26cb1463498af447d1feb8424a18`): same reviewer confirmed both filenames corrected in both records, task 2.4 checked, only the two records and checkbox changed, and returned **PASS** with no remaining must-fix findings.
- Reviewer inspected all six attached PNG captures. Assessment: CSS and contract test cover D1–D3 parity (Timeline width/max-width formulas, elevated surface/`::before`, 13px/20px typography, brand weight 500, no invented tokens); only the outer life-line block, its pseudo-element and brand weight changed; generated client and setup-vendored copy match; no Host/API/locale/manifest change; the fixture with neutral composer placeholder is adequate evidence for task 2.2 with its documented limitation that it is not a live-app capture; computed metrics are recorded (not rerun by reviewer); gate/records are honest. Reviewer did not run tests/build/install and edited no files.
- **Round 3 (base-sync re-review)**: fresh read-only Codex CLI review of `124bef2afd1ecea888e6bf247e25ef1090235aa0` (merged tree code `a1bb1463d` plus docs commit) returned **PASS** with no must-fix findings. Reviewer confirmed the source/test content is unchanged since the lane-reviewed implementation, the generated client reflects the CSS change, the setup-vendored copy is byte-identical, the PR diff against `origin/main` contains only intended change artifacts, the merge has no conflict-resolution changes, all six PNG captures align at desktop and narrow widths with legible content in both themes, the fixture/evidence records and computed widths are consistent (fixture limitation documented), the GIF exists with recorded dimensions/frames/size/SHA-256 (individual GIF frames not independently re-viewed by this reviewer), the full-gate record for `a1bb1463d` contains the required results (reviewed as records, not independently rerun), and task checkboxes honestly leave PR handoff pending. No files edited, no install/build/tests/network run.

## GIF pass (task 2.6)

- **Artifact**: `reviews/ui/lifeline-dock-states.gif` (720×280 crop of the rendered dock fixture).
- **Properties**: 4 frames, loop forever, durations 1800 / 1800 / 2200 / 2600 ms (8.4 s total), 50,827 bytes, SHA-256 `598110700EAE53365B77D30359B91BE5A2B3E0D9EBDB4366B77D4F22BCDE5370`.
- **Sequence**: `Complete` (desktop dark) → `Apply` (desktop dark) → `Archived` (desktop dark) → `Archived` (desktop light).
- **Inspection**: alignment and width match Timeline in every frame; type/copy readable; Complete/Apply phase marks and actions are distinct; dark and light surfaces legible; no clipping, overlap, secrets, tokens, or unrelated data. No code changed after the rendered pass, so no repeat gate/review was triggered by the GIF.

## PR handoff (task 2.7)

- Base synced with `origin/main` `1e108743e46443d3486fcc5b03a5863d9174c87d` (`v11.0.0-rc126`) in `a1bb1463d`; `git merge-base --is-ancestor origin/main HEAD` confirmed main is an ancestor at handoff.
- Pushed branch `implement-lifeline-dock`; opened implementation PR [#118](https://github.com/sergey-akhalkov/dsh-studio/pull/118) against `main` with the change link, lane/integration review records, merged-tree gate results, rendered UI/GIF evidence and deferred findings in the body.
- `gh pr view 118 --json mergeable,mergeStateStatus,state,autoMergeRequest` reported `state: OPEN`, `mergeable: MERGEABLE`, `autoMergeRequest: null`; `mergeStateStatus: UNSTABLE` while the `versions` CI check was in progress. No merge conflicts.
- No merge, auto-merge, release, or deploy performed by the agent. Release after owner merge remains pending owner action.
