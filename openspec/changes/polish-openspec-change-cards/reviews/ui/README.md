# Rendered card evidence

- **Change**: `polish-openspec-change-cards`
- **UI source reviewed**: commit `2cc42fa3d`
- **Scenario**: OpenSpec Changes list with active applying cards (`62%`, `88%`), a planning
  card (`—`, `tasks not written yet`, `Finish plan`), a complete card (`100%`, enabled Archive),
  and an archived card in the empty-state recent strip.
- **Viewport**: 692px wide (the right-sidebar width in the owner screenshot).
- **Themes**: dark and light.
- **Files**: `card-states.html` (sanitized fixture), `card-states-dark.png`,
  `card-states-light.png`, `card-states-hover.gif` (default → hover on enabled Apply).
- **Method**: `card-states.html` embeds the exact `PANEL_CSS` template from the reviewed
  `packages/plugin-openspec/src/client/index.tsx`, the same card DOM structure the component
  renders, and the shipped `Button.module.css` action rules with token values; it was rendered
  by Microsoft Edge headless (`--headless=new --window-size=692,860`). The live owner profile
  was not restarted or modified for this evidence. The fixture contains no secrets or
  unrelated session data.
