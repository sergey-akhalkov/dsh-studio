# Final rendered evidence

- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660`
- **Code tree checked**: that commit, which includes the fallback-text repair made after the first
  integration review; rendering assets are unchanged from `9c8b81d3d`. Later commits before this
  evidence only record reviews and checkbox progress. Base `main` was merged at `c5d695b97`
  (`origin/main` `f6d9707f3`).
- **Renderer**: installed `answer-me-with-html` 0.6.6 with `AM_HOME` in the worktree scratch
  `.tmp/answers/.am` and `AM_NO_UPDATE_CHECK=1`.
- **Theme**: `Design diff`; the asset was copied from the final vendored plugin output
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/assets/themes/design-diff.json`.
  Its SHA-256 `168264c7598db0e9db3200301fb64d1daa6ebe71b773b7e70a62852d3b8457b1`
  equals the approved `design/approved/design-diff.json`.
- **Viewport/browser**: 1440 × 1000 CSS px, device scale 1, headless Google Chrome, 2026-12-29.
- **Inputs**: the two approved example drafts re-rendered into new HTML after installing the theme
  from the final built/vendored package; the approved reference was not edited.

## Rendered files

- [c4.html](c4.html) — C4-like `explorer` page with Context, Internet-shop containers and
  Online-payment components.
- [uml.html](uml.html) — `class`, `sequence`, `state`, `er` and the warning-token callout.

## Screen evidence and checks

| Scenario | Evidence | Result |
|---|---|---|
| C4 initial Context level | [c4-context.png](c4-context.png) | Tabs A/B/C visible; blue changed system; no page overflow or clipping |
| C4 containers, Changes | [c4-containers-changes.png](c4-containers-changes.png) | Blue changed order container, green new container and links, red old link |
| C4 containers, Before | [c4-containers-before.png](c4-containers-before.png) | Shows the old direct integration and hides the new container |
| C4 containers, After | [c4-containers-after.png](c4-containers-after.png) | Shows the new container/path and hides the removed direct integration |
| C4 components via node drill-down | [c4-components-changes.png](c4-components-changes.png) | Double-click on `Онлайн-оплата` opened level C (`#C`); blue changed controller, green new gateway, red old call, reused ledger |
| Return to Context | [c4-return-context.png](c4-return-context.png) | Tab A returned to level A (`#A`) |
| UML class and sequence | [uml-class-sequence.png](uml-class-sequence.png) | Both render; zero delta-marked nodes in these two diagrams; neutral structure only |
| UML state and ER, Changes | [uml-state-er-warning.png](uml-state-er-warning.png) | State/ER markers and colors render; warning callout is blue |
| State Before / After / Changes | [uml-state-before.png](uml-state-before.png), [uml-state-after.png](uml-state-after.png), [uml-state-changes.png](uml-state-changes.png) | All three views switched and rendered without clipping |
| ER Before / After / Changes | [uml-er-before.png](uml-er-before.png), [uml-er-after.png](uml-er-after.png), [uml-er-changes.png](uml-er-changes.png) | All three views switched and rendered without clipping |

Automated checks during capture: no runtime exception or console error was recorded; both pages
reported no document-level horizontal overflow at 1440 px; class and sequence had zero
`data-delta` elements; the warning callout computed border color was blue
`rgb(29, 95, 191)`. Visual inspection of the screenshots confirmed readable labels, no clipped
containers/components and no overlapping diagram content at the recorded viewport. The explorer
retains its native pan/zoom controls and all three levels fit at this viewport.

## Limits

This is manual evidence from the final built output, not an automated visual regression suite,
and it does not prove future model compliance with the guidance. The blue warning callout in
`uml.html` is intentional evidence of the shared `--warn` token collision documented in the
guidance and design. Explorer screenshots include the native theme/controls; the evidence is
bounded to the listed scenarios and viewport.
