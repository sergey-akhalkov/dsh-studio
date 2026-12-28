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

Direction selection SHALL NOT approve the complete plan or later material elaboration. Changes to
the tracked reference, approved states/flows or approved UX SHALL require renewed user approval and
a new spec review; the prior spec PASS is stale.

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
`openspec/changes/<name>/reviews/` (`spec-review.md`, `lane-<N>.md`, `integration-review.md`).
Missing, non-PASS or stale records stop the next gate. Checkbox, review-record and GIF-delivery
changes do not stale a record; reviewed code, requirements, design, tasks, tests or visual evidence
changes do; consistent supplementary evidence leaving inputs unchanged does not. Workflows records
MUST NOT be used.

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

- **WHEN** only task checkboxes, a review record or GIF-delivery evidence changed after the reviewed
  commit
- **THEN** the record stays current for its gate

#### Scenario: Comparison evidence changes

- **WHEN** reviewed visual comparison evidence changes, or newly added evidence contradicts the
  reviewed result
- **THEN** the affected review is stale and reopens
- **AND** consistent supplementary evidence that leaves reviewed inputs unchanged preserves PASS

### Requirement: Spec review precedes the human handoff

`openspec-propose` SHALL obtain an independent model spec-review PASS before presenting the plan
to the user as ready. `openspec-update-change` SHALL invalidate the PASS on material content edits
and obtain a new review. `openspec-apply-change` MUST refuse code edits while the record is
missing, stale or not a PASS.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** `openspec-propose` finishes the artifacts and the spec review returns PASS
- **THEN** the plan is presented to the user with the reviewed commit and review record

#### Scenario: Plan edit after PASS

- **WHEN** proposal, design, delta specs, tasks or the approved prototype reference change after a
  spec-review PASS
- **THEN** the prior PASS is stale, `update` requests a new spec review, and `apply` refuses to edit
  code until the new PASS is recorded

#### Scenario: Checkbox-only progress does not stale the plan

- **WHEN** only task checkbox state, review records or GIF-delivery evidence change after a spec
  PASS
- **THEN** the spec-review PASS remains current for the implementation gate
- **AND** consistent supplementary comparison evidence leaving reviewed inputs unchanged does not
  stale it
- **AND** contradictory added or changed comparison evidence reopens the affected review

#### Scenario: Spec-less change

- **WHEN** a change declares `skip_specs: true`
- **THEN** the reviewer still reviews proposal, design and tasks as a complete plan

#### Scenario: Review criteria

- **WHEN** the reviewer checks a plan
- **THEN** it independently checks outcome and non-goals, observable requirements and failure
  paths, traceability, interfaces and values, feasibility of every essential platform assumption
  against the real source and contracts of the pinned/installed target version and allowed scope,
  lane shape, final conformance and review tasks, relevant data, security, compatibility and
  migration risks, and that any approved prototype reference exists, is self-contained and matches
  recorded approval
- **AND** a missing capability, unresolved mandatory prerequisite or unapproved/unavailable
  external change blocks PASS even when recorded as an upstream task or prerequisite

#### Scenario: No runtime reproduction required

- **WHEN** the reviewed behavior does not exist yet
- **THEN** the spec reviewer judges feasibility from the artifacts and existing contracts without
  requiring a runtime reproduction of the new behavior
- **AND** it still verifies the existing contracts the plan relies on
