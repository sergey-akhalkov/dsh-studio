# Rendered UI evidence — align-openspec-lifeline-dock

- **Code commit**: `f0b1baa05c9cfb384ef0723c5cd4f75544be2251` (life-line CSS + test + generated bundles); evidence fixture/docs captured from that tree.
- **Scope**: isolated rendered component fixture, not a live-profile capture. Live DSH profile and `~/.dsh` were not modified.
- **Reference CSS**: the fixture embeds the exact `PANEL_CSS` extracted from `packages/plugin-openspec/src/client/index.tsx`, the exact Timeline `timeline.css` and DSH `0.4.0-rc.2` theme token sheets (`base.css`, `design-platform.css`, `gradient-shadow-text.css`) read from the installed DSH app. `lifeline-dock.html` is self-contained and tracked here.
- **Browser**: Microsoft Edge headless (`--headless=new`) with CDP screenshots at native viewport size; no credentials, tokens, cookies, live sessions, or machine paths appear in the images.
- **Fixture geometry**: the main-conversation composer dock variables from DSH ConversationRoot: `--dsh-composer-side-clearance: 16px`, `--dsh-composer-dock-inset: 8px`, `--dsh-composer-card-max-width: 712px` (chat content 680 + 32), stack gap 6px; conversation column 720px on desktop and 390px at narrow viewport. The Timeline bar DOM follows TaskDock/Progress markup and the OpenSpec life line DOM follows `OpenSpecLifeLine`; the composer below is a neutral placeholder for dock context only.

## Scenarios and captures

| Scenario | File | Viewport / theme | Observed result |
| --- | --- | --- | --- |
| Archived life line next to Timeline, desktop dark | `lifeline-dock-1440-dark.png` | 1440×900 dark | Timeline bar and OpenSpec card have identical left/right edges and width (`656px`, left `392`, right `1048`); elevated menu surface and 13px/20px dock typography match; all seven phases done; `Archive` badge; read-only status; `Open plan` action. |
| Archived life line next to Timeline, desktop light | `lifeline-dock-1440-light.png` | 1440×900 light | Same geometry (`656px`), elevated light menu surface (`rgba(252, 253, 254, 0.7)` + `blur(40px) saturate(1.5)`); readable contrast, no clipping. |
| Archived life line, narrow dark | `lifeline-dock-390-dark.png` | 390×844 dark | Both docks `326px` wide (left `32`, right `358`, deltas 0); phase steps wrap cleanly to two lines; status text wraps without overlap; no horizontal overflow (`scrollWidth = viewport = 390`). |
| Archived life line, narrow light | `lifeline-dock-390-light.png` | 390×844 light | Same `326px` geometry, light surface and readable contrast; no clipping or horizontal overflow. |
| Apply state next to Timeline, desktop dark | `lifeline-dock-apply-dark.png` | 1440×900 dark | Apply active, PASS badge, `Apply in progress. 2 / 5`, Open plan / Open tasks actions; geometry `656px` matches Timeline. |
| Complete state next to Timeline, desktop dark | `lifeline-dock-complete-dark.png` | 1440×900 dark | Complete active, Complete badge, completion copy and Open plan action; geometry `656px` matches Timeline. |

## Computed-style and geometry checks

Assertions in the capture run verified for every scenario:

- Timeline `.timeline-dock-bar` and `.dsh-openspec-lifeline` rectangles: `widthDelta = 0`, `leftDelta = 0`, `rightDelta = 0` at both `1440×900` and `390×844`.
- `.dsh-openspec-lifeline`: `font-size: 13px`, `line-height: 20px`, `border-top-width: 0px`, `box-shadow: var(--dsw-elevation-panel)` resolves, brand `font-weight: 500`.
- `::before`: `position: absolute`, `content: ""`, `z-index: -1`, `border-radius: inherit`, `pointer-events: none`, menu background `rgba(48, 49, 54, 0.64)` dark / `rgba(252, 253, 254, 0.7)` light, backdrop `blur(40px) saturate(1.5)`.
- `document.documentElement.scrollWidth === window.innerWidth` for every capture (no horizontal overflow).
- OpenSpec block height is 96px at desktop for archived/apply/complete and 134px for wrapped narrow content; Timeline bar remains its shipped 36px bar height.

## Comparison with Timeline and legibility/contrast

The OpenSpec card now uses the same outer width and max-width math as Timeline (including the four composer dock insets), the same `margin: 0 auto`, the same elevated menu surface and border treatment, and the same 13px/20px dock typography. The visual review found no alignment, spacing, typography, copy, contrast, or overflow defects in dark or light themes at desktop or narrow viewports. The OpenSpec card remains intentionally multi-row/taller than the single-line Timeline bar because it retains all seven phases, status, badge and contextual actions; no content or behavior changed.

The fixture and screenshots were produced by `.tmp/make-fixture.mjs` and `.tmp/capture-fixture.mjs` (scratch only) from commit `f0b1baa05`; the tracked HTML and PNGs are the reproducible evidence.

## GIF pass (task 2.6)

- **Artifact**: `lifeline-dock-states.gif` (720×280, focused crop around the Timeline bar + OpenSpec life line + composer edge; composer placeholder remains neutral context).
- **Properties**: 4 frames, loop forever, frame durations 1800 / 1800 / 2200 / 2600 ms (8.4 s total), 50,827 bytes, SHA-256 `598110700EAE53365B77D30359B91BE5A2B3E0D9EBDB4366B77D4F22BCDE5370`.
- **Frame sequence**: `lifeline-dock-complete-dark.png` → `lifeline-dock-apply-dark.png` → `lifeline-dock-1440-dark.png` (archived) → `lifeline-dock-1440-light.png` (archived light).
- **Inspection**: at the cropped desktop size the two docks align to the same left/right edges; complete/apply/archive phases, badges, status copy and actions are readable and distinct; dark and light menu surfaces preserve contrast; waits allow each state to be read; no clipping, overlap, secrets, tokens, or unrelated data. No defects found; no code changed after capture.
