# Proposal

## Why

`openspec-update-change` already loads the plugin-owned delivery guidance and reviewer routing, but
the upstream skill only revises existing planning artifacts for coherence. A change created under
older customizations gets no explicit obligation to audit itself against the current plugin-owned
customizations and repair its plan accordingly. For example, a
`/openspec-update-change <name>` run may reconcile existing files without surfacing plan
obligations added since the change was authored.

## What Changes

- Ship a plugin-owned `assets/guidance/update-polish.md` asset and append it only to the loaded
  `openspec-update-change` body, after the delivery guidance and reviewer routing and before the
  adapter note.
- When `openspec-update-change` runs for a selected change, including
  `/openspec-update-change <name>`, require an audit before proposing edits. The audit SHALL derive
  its checklist from the current plugin-owned customization guidance loaded with the skill
  (delivery guidance and reviewer routing) instead of restating policy in the new asset. Resolve a
  target accepted spec to its related change without editing accepted specs. Report a gap matrix
  with `met`, `missing`, `stale`, `not applicable` or `blocked` statuses, citing the customization
  that requires each obligation.
- Allow the polish, after user confirmation, to repair planning artifacts one at a time, including
  missing required planning artifacts, an already-approved tracked reference and the independent
  spec-review record when the current customizations and active schema allow. Keep checked
  implementation history truthful.
- Keep polish plan-only: no code edits, implementation, execution reviews, evidence capture or
  fabricated verdicts. Missing execution work becomes unchecked tasks or findings handed to Apply
  or a verification pass.
- Require a fresh independent spec review after material edits, recorded with its true verdict in
  `reviews/spec-review.md`, and end with remaining gaps and the next action.
- Update the package manifest, tests and generated built/vendored outputs. No new skill, UI,
  configuration option, runtime behavior or duplicated policy in the new guidance asset.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-skills`: add the update-change polish guidance asset, its load order and exclusions,
  customization-driven audit rules, plan-only repair boundary and byte budget.

## Impact

- New guidance asset `packages/plugin-openspec/assets/guidance/update-polish.md`.
- Updated `packages/plugin-openspec/src/host/skills.ts`,
  `packages/plugin-openspec/package.json` and
  `packages/plugin-openspec/test/skill-provider.test.ts`.
- Regenerated `packages/plugin-openspec/lib/**` and
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/**`.
- The existing `delivery-guidance.md` stays within its 10,240-byte budget and its content is not
  changed. Verification limits: tests prove delivery of the procedure, not that a model obeys it.
