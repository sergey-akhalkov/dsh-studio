## ADDED Requirements

### Requirement: Final implementation-conformance task in packaged guidance

The task-lane guidance appended to `openspec-propose`, `openspec-update-change`, and
`openspec-apply-change` SHALL require every change plan to end with a serial task that checks the
delivered implementation against proposal goals, design decisions, and every delta-spec
requirement and scenario, records concrete code and test/check evidence, and fixes discrepancies
before the task closes.

#### Scenario: Loaded task skills require the final task

- **WHEN** the model or a user loads `openspec-propose`, `openspec-update-change`, or
  `openspec-apply-change`
- **THEN** the loaded plugin guidance requires a final serial conformance task covering proposal
  goals, design decisions, every delta-spec requirement and scenario, code and test/check evidence,
  and repair of every discrepancy

### Requirement: Packaged conformance rule is portable

The conformance rule MUST remain in the plugin-owned task-lane guidance asset outside
`assets/openspec` and MUST NOT require a project-local `openspec/config.yaml` entry. A pinned
OpenSpec asset update MUST preserve the rule while keeping vendored bytes matched to the lock.

#### Scenario: Works without project-local config

- **WHEN** a workspace has no custom rule in `openspec/config.yaml` for implementation conformance
- **THEN** the packaged guidance still states the mandatory final task

#### Scenario: Pinned refresh preserves the rule

- **WHEN** the pinned OpenSpec update step regenerates the vendored assets and the lock
- **THEN** the task-lane guidance asset remains outside `assets/openspec`, keeps the conformance
  rule, and the vendored bytes still match the lock
