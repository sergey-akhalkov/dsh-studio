# Spec Delta

## ADDED Requirements

### Requirement: Tracked approved prototype reference

When a user approves a prototype or UX direction for a change, the lead SHALL copy the selected
original prototype, its required local assets and state captures into tracked
`openspec/changes/<name>/design/approved/` before spec review. `design.md` SHALL link that artifact
and record the approved states/flows, artifact revision and user approval. Scratch or ignored paths
SHALL NOT satisfy the requirement.

#### Scenario: Approved prototype baked into the change

- **WHEN** the user approves a prototype or UX direction
- **THEN** the selected original, required local assets and state captures are tracked under
  `openspec/changes/<name>/design/approved/`
- **AND** `design.md` links the artifact and records approved states/flows, artifact revision and
  user approval
- **AND** scratch or ignored paths are not the reference

#### Scenario: Spec review verifies the reference

- **WHEN** a plan with an approved prototype is reviewed
- **THEN** the reviewer verifies the tracked reference exists, is self-contained and matches the
  recorded approval
- **AND** a missing or mismatched reference blocks PASS

### Requirement: Approved reference validity

Direction selection SHALL NOT approve the complete plan or later material elaboration. Material
changes to the tracked reference, approved states/flows or approved UX SHALL require renewed user
approval and a new spec review; the prior spec PASS is stale.

#### Scenario: Reference or approved UX changes

- **WHEN** the tracked reference, approved states/flows or approved UX changes after a spec PASS
- **THEN** the prior PASS is stale
- **AND** renewed user approval and a new spec review are required

### Requirement: Final rendered comparison with the approved prototype

Conformance SHALL map every approved prototype state and flow to implementation and final
rendered/interaction evidence captured from the reviewed tree under `reviews/ui/`, naming the
implementation commit, viewport/theme and scenario. The independent, read-only integration reviewer
SHALL compare that evidence with the tracked approved reference and record the comparison matrix
and verdict in `reviews/integration-review.md`.

#### Scenario: Final visual comparison passes

- **WHEN** final rendered and interaction evidence matches every approved prototype state and flow,
  or documents a user-approved deviation in `design.md`
- **THEN** integration review records `met` for the visual comparison and may return PASS

### Requirement: Visual comparison gate

Missing evidence, unavailable visual inspection or any unexplained visual or interaction difference
SHALL block integration PASS unless the user explicitly approved the deviation in `design.md` and
the current spec review covers it.

#### Scenario: Missing or mismatched visual evidence

- **WHEN** final evidence is missing, cannot be visually inspected, or differs from the approved
  prototype without explicit user approval in `design.md`
- **THEN** integration review returns a blocking finding and no PASS is recorded

## MODIFIED Requirements

### Requirement: Durable review records and currentness

Spec, lane and integration reviews SHALL commit Markdown records under
`openspec/changes/<name>/reviews/` (`spec-review.md`, `lane-<N>.md`, `integration-review.md`) naming
reviewer, session, reviewed commit, verdict, findings and closure. Missing, non-PASS or stale
records stop the next gate. Checkbox, review-record and delivery-evidence changes do not stale a
record; reviewed code, requirements, design, tasks, test or visual evidence changes do. Workflows
records MUST NOT be used.

#### Scenario: Record contents

- **WHEN** a review settles
- **THEN** its committed record names the reviewer and session, reviewed commit, verdict and
  findings with their closure

#### Scenario: Record current

- **WHEN** the current artifacts and code match the reviewed commit and the record is PASS
- **THEN** the next phase may proceed

#### Scenario: Record stale

- **WHEN** the current artifacts or reviewed code differ from the reviewed commit
- **THEN** the record is stale and the associated gate stops until a new PASS is recorded

#### Scenario: Progress and evidence stay current

- **WHEN** only task checkboxes, a review record or delivery evidence changed after the reviewed
  commit
- **THEN** the record stays current for its gate

#### Scenario: Comparison evidence changes

- **WHEN** reviewed visual comparison evidence is replaced by contradictory evidence after the
  reviewed commit
- **THEN** the affected review is stale and reopens
- **AND** adding comparison evidence without changing reviewed inputs preserves the PASS
