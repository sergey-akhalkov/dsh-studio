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

## Full gate (task 2.4)

Run on tree `263a556417134734cec672dd4e9928aca85959d8` with `DSH_SKIP_UPDATE=1`; DSH pin `0.4.0-rc.2`:

| Command | Result | Observed output |
| --- | --- | --- |
| `pnpm check` | exit 0 | typecheck, lint (876 files, 0 errors), build (27 packages, 11 client bundles), tests (304 files passed / 1 skipped, 3946 tests passed / 5 skipped). |
| `pnpm gen:check` | exit 0 | 937 generated files match (27 plugins, 1 library). |
| `pnpm validate:repo` | exit 0 | 2260 files scanned, 27 plugin packages, AGENTS.md 13275 bytes, no problems. |
| `pnpm verify:changed` | exit 0 | static checks + changed-module Vitest (304 files passed / 1 skipped, 3946 tests passed / 5 skipped). |
| `git diff --exit-code` | exit 0 | clean tree after build/gen/checks. |
| `openspec validate --specs` | exit 0 | 32 passed, 0 failed. |

## Independent integration review (task 2.5)

Pending fresh read-only Codex integration review of the final tree after gate, rendered evidence and conformance matrix.

## GIF pass (task 2.6)

Pending final GIF inspection and record after integration review.

## PR handoff (task 2.7)

Pending base sync, push, implementation PR creation and mergeability check.
