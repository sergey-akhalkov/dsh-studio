# Proposal

## Why

The plugin now delivers update-polish guidance for `/openspec-update-change <name>`: the skill
audits a change's planning artifacts against the current loaded customizations and polishes them
without executing implementation, reviews or GIF work. The read-only OpenSpec rulebook in the
plugin settings page and the row summary still mention only Explore, Propose, Apply and Archive.
A user opening OpenSpec settings therefore cannot discover or verify the Update workflow, its
command or its plugin-managed rules.

## What Changes

- Add an Update workflow entry to the OpenSpec rulebook between Propose and Apply: id `update`,
  label `Update`, skill `openspec-update-change`, command text
  `/openspec-update-change <name>`, `custom: true`, a summary of the delivered guidance,
  reviewer routing and update-polish procedure, and notes describing load order, the
  customization-derived audit checklist, accepted-spec mapping, the absence of a panel button and
  the plan-only handoff to Apply.
- Widen the host and client rulebook workflow id types with `update`.
- Update the plugin row summary to list Explore, Propose, Update, Apply and Archive.
- Extend the rulebook and panel tests for the new entry, rendered command and summary copy, and
  regenerate built and setup-vendored outputs.
- No new panel button or action, no change to skill delivery, runtime, configuration, reviewer
  routing or archive behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-skills`: the plugin settings rulebook and row summary include the Update workflow with
  its command and plugin-managed update-polish rules.

## Impact

- `packages/plugin-openspec/src/host/rulebook.ts`
- `packages/plugin-openspec/src/client/panel.ts`
- `packages/plugin-openspec/src/client/index.tsx`
- `packages/plugin-openspec/test/rulebook.test.ts`
- `packages/plugin-openspec/test/panel.test.ts`
- Generated `packages/plugin-openspec/lib/**` and
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/**`.
- Verification limits: tests and rendered settings evidence prove discovery and display of the
  rulebook entry; they do not change or prove model behavior of the Update skill.
