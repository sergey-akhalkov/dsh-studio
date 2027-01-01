# Proposal

## Why

Explore already renders HTML through `answer-me-with-html`, but it has no plugin-owned recipe for the native diagrams the owner approved. Reports can therefore pick arbitrary diagram types, lose the red/blue/green change semantics and fail to reproduce the multi-level C4-like walkthrough. The approved examples show that the installed renderer is sufficient; the missing pieces are consistent guidance and the `Design diff` theme that makes changed elements blue.

## What Changes

- Extend Explore guidance with a native `answer-me-with-html` design-document convention for relevant architecture and design investigations: use `explorer` for C4-like levels, `flow` with groups and `steps` for boundaries, roles and technologies, and `+`, `~` and `-` markers for new, changed and removed elements. Use `state` and `er` where their change markers work; keep `class` and `sequence` neutral. Do not claim typed C4, a blue changed link, or change markers on unsupported diagrams.
- Ship the approved `Design diff` theme JSON with the OpenSpec plugin and append its runtime asset path to the delivered Explore guidance. Before rendering a report with change markers, copy the asset into `<workspace>/.tmp/answers/.am/themes/design-diff.json` and select `theme: design-diff`. If the theme cannot be installed, use the default theme and state the palette limitation; never present it as the approved colors.
- Keep the existing report lifecycle and scratch confinement in `.tmp/answers/`, and keep the existing approved-prototype handoff, Propose/Apply flow, `answer-me-with-html` version and renderer unchanged.
- Extend the guidance, skill-delivery and theme-asset tests, then regenerate the compiled and setup-vendored outputs.
- No BREAKING changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-explore`: add the native `answer-me-with-html` design-document convention, the `Design diff` theme asset path in delivered guidance and the confined theme installation before rendering.

## Impact

- `packages/plugin-openspec/assets/guidance/explore-context.md`, a new `packages/plugin-openspec/assets/themes/design-diff.json`, the Explore guidance loader and the delivered skill body.
- `packages/plugin-openspec/package.json`, `packages/plugin-openspec/test/explore-guidance.test.ts`, `packages/plugin-openspec/test/skill-provider.test.ts`, and a new theme-asset test.
- Regenerated `packages/plugin-openspec/lib/**` and `packages/setup/**` vendored output.
- No upstream `answer-me-with-html` change, renderer dependency, new command, configuration option or storage path.
