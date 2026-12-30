# Conformance matrix — align-openspec-lifeline-dock

- **Change**: `align-openspec-lifeline-dock`
- **Implementation commit**: `f0b1baa05c9cfb384ef0723c5cd4f75544be2251`
- **Evidence commit context**: `60a5dd420e61e39985dad035045b3fd40b7e2db6` plus this evidence/docs work
- **Plan**: `proposal.md`, `design.md` (including `design/approved/owner-request.png`), `tasks.md`, `reviews/spec-review.md` PASS.

No gap rows: every proposal goal, design decision, and rendered state maps to code, tests, and evidence.

## Proposal goals and design decisions

| Item | Code / test mapping | Evidence |
| --- | --- | --- |
| Proposal goal: match Timeline composer-dock width and max-width including composer dock insets | `.dsh-openspec-lifeline` in `packages/plugin-openspec/src/client/index.tsx` sets `width: calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset))`, `max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset))`, `margin: 0 auto`; CSS contract test `matches the Timeline composer dock width and elevated surface` in `packages/plugin-openspec/test/life-line.test.ts` asserts exact formulas | `lifeline-dock-1440-dark/light.png`, `lifeline-dock-390-dark/light.png`, `lifeline-dock-apply-dark.png`, `lifeline-dock-complete-dark.png`; computed metrics: width/left/right deltas vs Timeline are 0 at 656px (desktop) and 326px (narrow) |
| Proposal goal: replace flat bordered card with elevated menu surface | `.dsh-openspec-lifeline` sets `position: relative; isolation: isolate`, `border: 0`, `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`, `border-radius: var(--dsw-radius-md)`, `box-shadow: var(--dsw-elevation-panel)`; `.dsh-openspec-lifeline::before` sets `position: absolute; z-index: -1; inset: 0; border-radius: inherit; background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); content: ''; pointer-events: none`; test asserts all declarations and absence of `var(--dsw-alias-bg-layer-1)` / `border: 1px solid` | All six captured states; computed `::before` background `rgba(48,49,54,0.64)` dark / `rgba(252,253,254,0.7)` light, backdrop `blur(40px) saturate(1.5)`, border-top 0px |
| Proposal goal: match Timeline dock typography (13px/20px, brand weight 500) | `.dsh-openspec-lifeline` `font-size: 13px; line-height: 20px`; `.dsh-openspec-lifeline-brand` `font-weight: 500`; test asserts both | All six captured states; computed font-size 13px, line-height 20px, brand weight 500 |
| Proposal goal: no content, phase, action, state, routing or locale behavior change | Diff `f0b1baa05` touches only `.dsh-openspec-lifeline` CSS block, new `::before`, brand `font-weight`, test, generated bundle/vendor, task checkboxes; no Host/client TS logic changed | Source diff inspection and lane review `reviews/lane-1.md`; existing life-line suite 20/20 green; `Apply`/`Complete` states render existing phases/actions/copy |
| Design D1: exact Timeline dock geometry and margin | Same as width row; `margin: 0 auto` removes previous extra bottom margin, relying on the existing 6px composer stack gap | Width metrics delta 0; desktop and narrow screenshots show stack gaps consistent with Timeline; no overlap |
| Design D2: elevated menu surface and dock typography | Same as surface and typography rows; pseudo-element declarations include `position: absolute` and `content: ''` from the repaired plan | Computed styles and screenshots dark/light; `reviews/spec-review.md` round 3 PASS |
| Design D3: keep content layout and spacing, only brand weight exception | Existing `display: flex; flex-direction: column; gap: 6px; padding: 8px 12px` and all other `.dsh-openspec-lifeline-*` rules remain unchanged; only brand `font-weight` 600 → 500 changes; lane review verified source diff | `Apply` and `Complete` screenshots preserve multi-row layout and actions; narrow screenshot wraps cleanly with no clipping |

## Rendered states and evidence

| State / viewport / theme | Evidence file | Result |
| --- | --- | --- |
| Archived / 1440×900 / dark | `reviews/ui/lifeline-dock-1440-dark.png` | Width 656px matches Timeline exactly; elevated surface, 13px/20px type, readable contrast, seven done phases, Archive badge, Open plan action |
| Archived / 1440×900 / light | `reviews/ui/lifeline-dock-1440-light.png` | Width 656px matches; light elevated menu surface, readable contrast, no clipping |
| Archived / 390×844 / dark | `reviews/ui/lifeline-dock-390-dark.png` | Width 326px matches; phases wrap to two lines; no overlap; `scrollWidth = 390` |
| Archived / 390×844 / light | `reviews/ui/lifeline-dock-390-light.png` | Width 326px matches; light contrast and wrapping clean; no overflow |
| Apply / 1440×900 / dark | `reviews/ui/lifeline-dock-1440-apply-dark.png` | Active Apply phase, PASS badge, `Apply in progress. 2 / 5`, Open plan / Open tasks actions; width matches Timeline |
| Complete / 1440×900 / dark | `reviews/ui/lifeline-dock-1440-complete-dark.png` | Active Complete phase, Complete badge, completion copy, Open plan action; width matches Timeline |

Evidence method, fixture sources, exact computed-style assertions, and the screenshot comparison are recorded in `reviews/ui/README.md`. The fixture embeds the real production `PANEL_CSS` and the exact DSH `0.4.0-rc.2` Timeline/theme CSS; it was captured with Edge headless at native viewport sizes.

## Tests and generated outputs

- Failing test confirmed RED against old CSS (`width: calc( 100% - var(--dsh-composer-side-clearance, 16px) ...)`), then GREEN after CSS change: `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/life-line.test.ts --retry=0` → 20/20 passed.
- `DSH_SKIP_UPDATE=1 node scripts/build.ts` → 27 packages, 11 client bundles; `pnpm gen` → 937 files; `pnpm gen:check` → 937 match; `pnpm validate:repo` → 2260 files no problems; `openspec validate align-openspec-lifeline-dock` → valid.
- Lane review PASS: `reviews/lane-1.md` (fresh read-only Codex session `01a2c7b1-5fc8-7291-82fc-7365bdc99cd6` at `3cc26c32`; round 1 finding about missing simplification record closed).
- Full gate, integration review, GIF and PR handoff are recorded in `reviews/integration-review.md` as they complete.
