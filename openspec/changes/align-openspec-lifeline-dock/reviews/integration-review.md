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

## Rendered evidence, conformance, full gate, integration review, GIF, PR

Pending the remaining tasks 2.2–2.7.
