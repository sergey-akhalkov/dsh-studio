# Proposal

## Why

The OpenSpec life line in the composer dock currently renders wider and visually heavier than the
Timeline dock directly above it. The owner's screenshot shows the Timeline bar using the shared
dock-column width and elevated menu surface, while the OpenSpec card extends wider, keeps a flat
`--dsw-alias-bg-layer-1` fill with a visible border and 12px type, and adds a bottom margin. The
owner asked for the OpenSpec block to match Timeline's style and width.

## What Changes

- Align `.dsh-openspec-lifeline` with the composer-dock geometry used by Timeline and the house dock
  cards: subtract four `--dsh-composer-dock-inset` values from both width and max-width, use
  `margin: 0 auto`, and inherit the composer stack gap instead of adding a bottom margin.
- Replace the flat bordered card surface with the shared elevated menu surface: no border,
  `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)`,
  `box-shadow: var(--dsw-elevation-panel)`, and a `::before` layer using
  `--dsw-specific-menu` and `--dsw-menu-backdrop-filter`.
- Match Timeline dock typography: 13px/20px text and a 500-weight brand label.
- No content, phase, action, state, routing, accessibility, or locale behavior changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is visual polish of the existing OpenSpec life-line surface with no new or changed
observable behavior contract; the change declares `skip_specs: true` and leaves the existing
life-line requirements authoritative.

## Impact

- `packages/plugin-openspec/src/client/index.tsx` CSS only;
  `packages/plugin-openspec/test/life-line.test.ts` CSS contract regression; generated
  `packages/plugin-openspec/lib/client.js` and
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/**`.
- No Host route, CLI, persisted state, configuration, dependency, or package manifest change.
