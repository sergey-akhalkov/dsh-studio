## ADDED Requirements

### Requirement: Conformance task in the change-intake spec step

The contributed `change-intake` `spec` step SHALL require `tasks.md` to include a final serial task
that checks the delivered implementation against proposal goals, design decisions, and every
delta-spec requirement and scenario, records code and test/check evidence, and fixes every
discrepancy before closing. The definition MUST remain a read-only seven-step plugin asset and
MUST NOT require a project-local OpenSpec config rule.

#### Scenario: Intake prompt requires the final task

- **WHEN** the change-intake `spec` step prompt is read
- **THEN** it requires the final serial conformance task with the approved-change scope, concrete
  code and test/check evidence, and repair of discrepancies

#### Scenario: Spec-less change still requires the task

- **WHEN** a change sets `skip_specs: true` and has no delta spec
- **THEN** the spec step still requires the final conformance task and the existing spec-less
  intake path remains accepted

#### Scenario: No project-local config dependency

- **WHEN** a workspace has no project-local OpenSpec rule for implementation conformance
- **THEN** the contributed intake prompt still requires the final task

#### Scenario: Existing intake shape is preserved

- **WHEN** the contributed definition is inspected
- **THEN** it keeps the requirements, architecture, interface, create-change, spec, spec-review,
  and approval steps, and the spec-review step stays owned by the review executor
