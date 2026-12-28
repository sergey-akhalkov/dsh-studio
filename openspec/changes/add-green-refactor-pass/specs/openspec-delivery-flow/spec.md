# Spec Delta

## ADDED Requirements

### Requirement: Change-scoped seam simplification before conformance

Before conformance and the full gate, the final serial group SHALL include a bounded
behavior-preserving seam pass over the merged change diff. It SHALL look for duplicate mechanisms
for one responsibility, duplicate state or rules, and unnecessary adapters introduced by the
change, keep behavior, public contracts and tests green, and remain within the approved change
scope. When the pass changes code, affected lane reviews SHALL be refreshed and affected checks
rerun before conformance. The pass MAY conclude that no safe simplification exists and MUST NOT add
a separate artifact or user approval gate. Repo-wide or architectural restructuring MUST remain a
separate change.

#### Scenario: Seam pass before conformance

- **WHEN** all lanes are merged and the change enters the final serial group
- **THEN** a change-scoped seam pass runs over the merged diff before conformance and the full gate

#### Scenario: Seam edits refresh lane review

- **WHEN** the seam pass changes code in a lane
- **THEN** the affected lane review is refreshed and affected checks are rerun before conformance

#### Scenario: No safe seam simplification

- **WHEN** the merged diff has no safe change-scoped seam simplification
- **THEN** the pass records that result and conformance proceeds

#### Scenario: Large architectural change

- **WHEN** the seam pass would change behavior or require a repo-wide or architectural restructure
- **THEN** the pass stops and the work belongs to a separate change

## MODIFIED Requirements

### Requirement: TDD and executable task shape

Each behavior-changing implementation task SHALL state the failing test first, expected RED,
minimal implementation and verification command with expected result. After GREEN, the task SHALL
include a bounded behavior-preserving simplification pass before lane review: remove removable
code paths, state, transformations or duplicate definitions of one rule within the task and its
direct dependencies, and keep behavior, public contracts and tests green. The pass MAY conclude
that no safe simplification exists. It MUST NOT add a separate artifact, checkbox or review, or
start a repo-wide or architectural refactor. Bug tasks SHALL name a regression of the original
trigger. Refactoring tasks SHALL keep tests green; non-behavioral tasks SHALL name a lint, build
or schema check. Separate test or commit checkboxes MUST NOT be required.

#### Scenario: Behavior task

- **WHEN** a task adds or changes behavior
- **THEN** its text names the failing test first, the expected RED, the post-GREEN simplification
  pass before lane review and the post-fix verification

#### Scenario: Post-GREEN simplification

- **WHEN** the minimal implementation makes the task tests pass
- **THEN** before lane review the author checks task-scoped code for removable paths, state,
  transformations or duplicate definitions and keeps behavior, contracts and tests unchanged

#### Scenario: No safe task simplification

- **WHEN** no safe task-scoped simplification exists
- **THEN** the task records that result and proceeds without adding an artifact or review

#### Scenario: Task simplification leaves scope

- **WHEN** a simplification would change behavior or a contract, or require a repo-wide or
  architectural refactor
- **THEN** it is not part of the task pass and belongs to a separate change

#### Scenario: Non-behavioral task

- **WHEN** a task changes only documentation, configuration or generated output
- **THEN** its text names the applicable static or schema check and does not pretend a RED test exists

#### Scenario: Refactor task

- **WHEN** a task only changes structure without changing behavior
- **THEN** its text requires the existing tests to be green before and after

### Requirement: Final serial task group and conformance

The final serial task group SHALL end with conformance, full-gate, integration-review, conditional
GIF and PR tasks. Before the conformance task it SHALL include a bounded change-scoped seam
simplification pass; when that pass changes code, affected lane reviews and checks SHALL be
refreshed before conformance and the full gate. The conformance task SHALL map every delta
requirement and scenario, proposal goal and design decision to concrete code and test/check
evidence. It MUST be complete before integration review.

#### Scenario: All lanes ready

- **WHEN** all implementation tasks and lane reviews are complete on the merged tree
- **THEN** the seam pass, conformance, full gate, integration review, GIF and PR tasks run in the
  final serial group

#### Scenario: Conformance coverage

- **WHEN** the conformance task is checked
- **THEN** every requirement, scenario, proposal goal and design decision has code and test/check
  evidence
