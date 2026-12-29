# Spec Delta

## ADDED Requirements

### Requirement: Update-change polish guidance

The bundle SHALL ship `assets/guidance/update-polish.md` outside vendored upstream skill assets
and append it only to the loaded `openspec-update-change` body, after the delivery guidance and
reviewer routing and before the adapter note. The asset SHALL stay within 4,096 UTF-8 bytes and
reference the generic delivery policy without duplicating it.

#### Scenario: Update loads polish guidance

- **WHEN** the model or user loads `openspec-update-change`
- **THEN** the loaded body starts with the materialized upstream body, then the delivery guidance,
  the generated reviewer routing and the update polish guidance, and ends with the adapter note
- **AND** the cached upstream `SKILL.md` remains unchanged

#### Scenario: Other skills stay separate

- **WHEN** the model loads `openspec-propose`, `openspec-apply-change`, `openspec-explore`,
  `openspec-sync-specs` or `openspec-archive-change`
- **THEN** its body contains no update polish guidance

#### Scenario: Polish guidance budget

- **WHEN** the update polish guidance asset is measured
- **THEN** it is at most 4,096 UTF-8 bytes and contains no carriage returns

### Requirement: Delivery-policy audit before update polish edits

When `openspec-update-change` runs for a selected change, including
`/openspec-update-change <name>`, the delivered guidance SHALL require an audit against the
current delivery policy before proposing edits. A named accepted spec MUST resolve to its related
change without editing accepted specs. The audit SHALL report each obligation as `met`, `missing`,
`stale`, `not applicable` or `blocked`.

#### Scenario: Target change is audited on invocation

- **WHEN** the user invokes `/openspec-update-change <name>` or selects a change for update
- **THEN** the guidance requires an audit of the whole change against the current delivery policy
  before artifact edits, not only internal coherence
- **AND** the audit covers proposal, design feasibility evidence, approved reference, delta specs,
  lane tasks and reviews, the final serial group, review-record validity and implementation state

#### Scenario: Accepted spec is named

- **WHEN** the user names an accepted spec under `openspec/specs/` as the target
- **THEN** the guidance requires resolving it to the related active change first and never
  silently editing accepted specs
- **AND** an ambiguous or missing target leads to a clarifying question

#### Scenario: Gap matrix is reported

- **WHEN** the audit finds unmet obligations
- **THEN** the guidance requires reporting each gap with `met`, `missing`, `stale`,
  `not applicable` or `blocked` status before proposing edits

### Requirement: Plan-only update polish and handoff

After user confirmation, update polish SHALL edit planning artifacts one at a time. It may create
missing required planning artifacts, an already-approved tracked reference and the spec-review
record when the schema allows. It MUST NOT edit code, run implementation or lane/integration
reviews, capture GIF or fabricate PASS or evidence. It SHALL obtain and truthfully record a fresh
independent spec review after material edits and leave execution work to Apply.

#### Scenario: Missing execution work is not fabricated

- **WHEN** the audit finds missing lane reviews, integration review, GIF evidence or code changes
- **THEN** the guidance requires recording them as unchecked tasks or findings and handing them to
  Apply or a verification pass
- **AND** it forbids editing code, running implementation, marking lane or integration PASS or
  capturing GIF during Update
- **AND** only the actual verdict of the independent spec review required after material plan edits
  may be recorded

#### Scenario: Missing plan artifact or review record

- **WHEN** a required planning artifact, an already-approved tracked reference or the spec-review
  record is missing and the active schema allows it
- **THEN** the guidance permits creating or updating it after user confirmation without inventing
  approval and leaves `skipped` artifacts untouched
- **AND** checked implementation history stays truthful

#### Scenario: Fresh review after material edits

- **WHEN** polish changes proposal, design, delta specs or tasks materially
- **THEN** the guidance requires a fresh independent spec review and recording its true verdict in
  `reviews/spec-review.md`
- **AND** findings require repair and re-review before the plan is presented as ready
