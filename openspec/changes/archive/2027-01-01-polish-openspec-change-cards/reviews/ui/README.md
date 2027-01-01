# Rendered card evidence

- **Change**: `polish-openspec-change-cards`
- **UI source reviewed**: commit `2cc42fa3d` plus the follow-up caption/nav tweak on the
  `polish-openspec-ui` branch
- **Scenario**: OpenSpec Changes list with active applying cards (`62%`, `88%`), a planning
  card (`—`, `tasks not written yet`, `Finish plan`), a complete card (`100%`, enabled Archive),
  and an archived card in the empty-state recent strip; percentages have no visible caption and
  the `tasks` navigation entries show their totals (`tasks 53`, `tasks 9`, `tasks 10`, `tasks 5`).
- **Viewports**: 692px wide (the right-sidebar width in the owner screenshot) and 360px narrow.
- **Themes**: dark and light.
- **Files**: `card-states.html` (sanitized fixture), `card-states-dark.png`,
  `card-states-light.png`, `card-states-narrow-360.png`, `card-states-focus.png`,
  `card-states-hover.gif` (default → hover on enabled Apply), and
  `narrow-layout-check.json` (360px geometry check).
- **Method**: `card-states.html` embeds the exact `PANEL_CSS` template from the reviewed
  `packages/plugin-openspec/src/client/index.tsx`, the same card DOM structure the component
  renders, the installed host's resolved light/dark design tokens and host `:focus-visible`
  rule, and the shipped `Button.module.css` rules (including its 14px/22px base and 12px/18px
  small type). It was rendered by Microsoft Edge headless through CDP with explicit 692×860
  and 360×900 viewports. The narrow check reports `innerWidth`, `clientWidth` and `scrollWidth`
  all 360, zero offscreen buttons, five rows, all percentage gutters, and the planning facts
  present, with no `gutter-label` element and task totals in navigation. The keyboard-focus
  capture tabs to the first change row and shows the host 2px
  outline (`rgb(122, 170, 255)` on dark). The live owner profile was not restarted or modified
  for this evidence. The fixture contains no secrets or unrelated session data.
