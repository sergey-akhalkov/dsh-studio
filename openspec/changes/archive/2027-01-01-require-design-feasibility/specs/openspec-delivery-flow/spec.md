# Spec Delta

## ADDED Requirements

### Requirement: Verified design feasibility before options

The delivery guidance SHALL require the lead to verify each essential mechanism before offering
options or showing prototypes, including direct Propose or Update without Explore. Designs SHALL
use actual source and contracts of the pinned/installed target version and allowed repositories;
in-scope tasks SHALL themselves have verified feasibility. `design.md` SHALL record the target
base, allowed boundaries and checked evidence.

#### Scenario: Option recorded with evidence

- **WHEN** a plan offers an option for UI, API, tool or skill behavior
- **THEN** `design.md` records the pinned/installed target base, allowed change boundaries, the
  mechanism and its checked evidence, dependencies and unresolved assumptions

#### Scenario: Direct Propose shows no unverified prototype

- **WHEN** Propose or Update has had no preceding Explore and presents options or prototypes
- **THEN** the lead verifies each essential mechanism before showing them
- **AND** interactions with unresolved critical assumptions are excluded from selectable or
  demonstrated behavior
- **AND** an in-scope task has verified feasibility rather than an unchecked assumption

#### Scenario: Out-of-scope or unavailable dependency

- **WHEN** an option requires an unapproved change to another repository or product, an
  unreleased API or unavailable source
- **THEN** it is recorded as a blocker and is not offered as a selectable implementation option
- **AND** approving a prototype does not authorize that change or waiting for its release

### Requirement: Prototype mapping and feasibility reassessment

Approving a prototype MUST NOT authorize changes outside the allowed scope. Approved prototype
interactions SHALL map to verified existing mechanisms or verified in-scope tasks. A changed
pinned/installed platform base, allowed change boundary or approved UX SHALL require reassessment
of the affected feasibility evidence before the plan remains ready.

#### Scenario: Approved prototype maps to mechanisms

- **WHEN** a prototype or UX direction is approved
- **THEN** every demonstrated interaction maps to a verified existing mechanism or verified
  in-scope task
- **AND** approval does not authorize changes outside the allowed scope

#### Scenario: Platform base or scope changes

- **WHEN** the pinned/installed platform base, allowed change boundaries or approved UX change
- **THEN** the affected feasibility evidence and review are reassessed before the plan remains
  ready

## MODIFIED Requirements

### Requirement: Spec review precedes the human handoff

`openspec-propose` SHALL obtain an independent model spec-review PASS before presenting the plan
to the user as ready. `openspec-update-change` SHALL invalidate the PASS on material content edits
and obtain a new review. `openspec-apply-change` MUST refuse code edits while the record is
missing, stale or not a PASS.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** `openspec-propose` finishes the artifacts and the spec review returns PASS
- **THEN** the plan is presented to the user with the reviewed commit and review record

#### Scenario: Plan edit after PASS

- **WHEN** proposal, design, delta specs or tasks change after a spec-review PASS
- **THEN** the prior PASS is stale, `update` requests a new spec review, and `apply` refuses to edit
  code until the new PASS is recorded

#### Scenario: Checkbox-only progress does not stale the plan

- **WHEN** only task checkbox state, review records or delivery evidence change after a spec PASS
- **THEN** the spec-review PASS remains current for the purpose of the implementation gate

#### Scenario: Spec-less change

- **WHEN** a change declares `skip_specs: true`
- **THEN** the reviewer still reviews proposal, design and tasks as a complete plan

#### Scenario: Review criteria

- **WHEN** the reviewer checks a plan
- **THEN** it independently checks outcome and non-goals, observable requirements and failure
  paths, traceability, interfaces and values, feasibility of every essential platform assumption
  against the real source and contracts of the pinned/installed target version and allowed scope,
  lane shape, final conformance and review tasks, and relevant data, security, compatibility and
  migration risks
- **AND** a missing capability, unresolved mandatory prerequisite or unapproved/unavailable
  external change blocks PASS even when recorded as an upstream task or prerequisite

#### Scenario: No runtime reproduction required

- **WHEN** the reviewed behavior does not exist yet
- **THEN** the spec reviewer judges feasibility from the artifacts and existing contracts without
  requiring a runtime reproduction of the new behavior
- **AND** it still verifies the existing contracts the plan relies on
