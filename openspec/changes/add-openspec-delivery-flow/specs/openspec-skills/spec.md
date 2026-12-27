# Spec Delta

## REMOVED Requirements

### Requirement: Task-lane guidance addendum

**Reason**: The task-lane addendum names the removed Workflows review engine and covers only lanes, while the accepted delivery guidance owns the complete OpenSpec execution flow.

**Migration**: Load `assets/guidance/delivery-guidance.md` with `openspec-propose`, `openspec-update-change` and `openspec-apply-change`; apply its lane and review-task rules.

### Requirement: Final implementation-conformance task in packaged guidance

**Reason**: The final conformance task is now part of the single delivery guidance and the `openspec-delivery-flow` capability.

**Migration**: Use the final serial conformance, integration-review, GIF and PR tasks specified by the delivery guidance.

### Requirement: Packaged conformance rule is portable

**Reason**: The rule now lives in the single delivery-guidance asset and is covered by the general plugin-owned-asset requirement.

**Migration**: Keep `assets/guidance/delivery-guidance.md` outside `assets/openspec` so pinned refreshes preserve it.

## ADDED Requirements

### Requirement: Delivery guidance addendum

The bundle SHALL ship `assets/guidance/delivery-guidance.md` outside `assets/openspec` and append
it to the loaded bodies of `openspec-propose`, `openspec-update-change` and
`openspec-apply-change`, after the vendored body and before the adapter note. The asset SHALL own
the complete plugin execution policy, contain no Workflows reference, be listed in the manifest,
survive pinned updates and stay within 8,192 UTF-8 bytes.

#### Scenario: Three skills load the delivery guidance

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body starts with the upstream body, then the delivery guidance, and ends with
  the adapter note

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-explore`, `openspec-sync-specs` or
  `openspec-archive-change`
- **THEN** its body contains no delivery guidance

#### Scenario: Idle prompt stays clean

- **WHEN** the skill catalog is listed or the idle prompt is assembled
- **THEN** neither contains the delivery guidance body

#### Scenario: Pinned refresh preserves the addendum

- **WHEN** `pnpm openspec:update` regenerates the pinned assets and lock
- **THEN** the delivery guidance remains in the package outside the regenerated directory and the
  vendored bytes still match the lock

#### Scenario: Vendored bytes stay unchanged

- **WHEN** the delivery guidance is added or changed
- **THEN** the upstream skill bytes, lock and shipped catalog descriptions do not change

#### Scenario: No removed Workflows instruction

- **WHEN** the delivery guidance is read
- **THEN** it contains no removed Workflows call, review unit, portable approval or archive gate
