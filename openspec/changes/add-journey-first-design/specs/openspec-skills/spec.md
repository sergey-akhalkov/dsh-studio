# Spec Delta

## MODIFIED Requirements

### Requirement: Delivery guidance addendum

The bundle SHALL ship `assets/guidance/delivery-guidance.md` outside vendored upstream skill assets
and append it to the loaded bodies of the materialized `openspec-propose`,
`openspec-update-change`, and `openspec-apply-change` skills before the adapter note. The asset
SHALL own the complete plugin execution policy, contain no Workflows reference, be listed in the
manifest, and stay within 11,264 UTF-8 bytes. It SHALL require the PR branch-freshness and
mergeability rule below.

#### Scenario: Three skills load the delivery guidance

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body starts with the materialized upstream body, then the delivery guidance,
  and ends with the adapter note

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-explore`, `openspec-sync-specs` or `openspec-archive-change`
- **THEN** its body contains no delivery guidance

#### Scenario: Idle prompt stays clean

- **WHEN** the skill catalog is listed or the idle prompt is assembled
- **THEN** neither contains the delivery guidance body

#### Scenario: Runtime update does not stale guidance

- **WHEN** the managed CLI version updates and a skill body is reloaded
- **THEN** the guidance body is the current plugin asset and is appended to the new upstream body

#### Scenario: Delivery guidance budget

- **WHEN** the delivery guidance asset is measured
- **THEN** it is at most 11,264 UTF-8 bytes and contains no Workflows instruction

#### Scenario: PR branch freshness rule

- **WHEN** the delivery guidance is read
- **THEN** it requires fetching the target branch, merging or rebasing it, resolving conflicts,
  rerunning required checks when code or the base changed, and verifying the PR is mergeable with no
  merge conflicts
- **AND** it requires the final tasks serial group of future changes to include that update and
  mergeability check
