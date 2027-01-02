# Proposal

## Why

`@dsh-studio/plugin-issue-triage` ships an opt-in `issue-triage` skill with a Host entry, bundled
prompt asset, locale, icon, tests, and setup row. The owner wants this plugin removed completely
instead of maintained in the setup.

## What Changes

- **BREAKING** Remove `@dsh-studio/plugin-issue-triage` completely, including its package source,
  built output, bundled skill asset, locale, icon, tests and fixtures, composition fragment, bundle
  patch, vendored setup copy, setup dependency and row, TypeScript project reference, desktop
  selection snapshot entry, and lockfile entries.
- Remove the `issue-triage` capability and its active requirements through the delta; main-spec
  sync and archive follow the owner's post-merge archive step.
- Update live consumers: the `session-retro` skill no longer points to the removed `issue-triage`
  skill, the design mockup checker drops the removed `.dsh/issue-triage/drafts` draft record, and
  composition validation asserts the removed row is absent instead of present.
- Remove the plugin row from the README plugin table.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-triage`: removed in full with the plugin.

## Impact

- Workspace and setup: `packages/plugin-issue-triage/**`, `tsconfig.json`, `pnpm-lock.yaml`,
  `packages/setup/**`, `profiles/desktop.plugins.json`.
- Consumers: `packages/plugin-session-retro/assets/session-retro/SKILL.md`,
  `scripts/lib/design-mockups.ts`, `scripts/test/design-mockups.test.ts`,
  `scripts/validate-composition.ts`.
- Documentation and specs: `README.md`, `openspec/specs/issue-triage/spec.md`.

Historical OpenSpec archives and release notes are not rewritten.
