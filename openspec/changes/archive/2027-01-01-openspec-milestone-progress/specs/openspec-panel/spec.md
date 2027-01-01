# Spec Delta

## ADDED Requirements

### Requirement: Milestone phase follows delivery record

With `reviews/delivery.json`, the active change phase SHALL be `ready-to-apply` only with a valid
record whose plan PR is merged and matches the current plan inputs, plus current spec-review PASS;
`applying` only under the same admission while tasks progress. `complete` SHALL require a valid
record with a merged implementation PR and every task checked and MUST NOT be revoked by later
stale/findings spec or integration evidence. Invalid records, an open plan PR, a plan changed
after its recorded merge or non-PASS review MUST not show ready or applying; a missing record
keeps legacy derivation.

#### Scenario: Plan PR open keeps planning

- **WHEN** a change has tasks, canonical PASS and a valid record with `planPr` open
- **THEN** its phase stays planning and its Apply action is disabled with the unmerged plan PR reason

#### Scenario: Plan PR merged enables ready

- **WHEN** a change has tasks, none done, canonical PASS and a valid record with `planPr` merged
  whose merge commit matches the current plan inputs
- **THEN** its phase is ready-to-apply and its Apply action can fill the draft

#### Scenario: Applying after plan merge

- **WHEN** a change has 4 of 12 tasks done, canonical PASS and a valid record whose merged plan PR
  matches the current plan inputs
- **THEN** its phase is applying

#### Scenario: Plan changed after merge keeps planning

- **WHEN** the plan inputs changed after the recorded plan PR merge and spec review has fresh PASS
- **THEN** its phase is not ready or applying, Apply is disabled with the updated-plan-PR reason and
  the Host denies managed implementation writes until an updated/new plan PR is merged and recorded

#### Scenario: Invalid record stays out of ready and complete

- **WHEN** a change has a valid task count and canonical PASS but its delivery record is invalid
- **THEN** its phase stays planning, Apply and Archive are disabled with the record reason and the
  Host archive route refuses

#### Scenario: Stale review after plan merge

- **WHEN** a valid record has `planPr` merged and spec review is stale, findings or not PASS
- **THEN** its phase is not ready or applying and Apply is disabled with the spec-review reason

#### Scenario: Complete requires merged implementation and checked tasks

- **WHEN** every task is checked but `implementationPr` is `open`, versus merged with every task checked
- **THEN** the first is not complete and Archive is disabled with the unmerged implementation PR
  reason; the second is complete and Archive is available

#### Scenario: Complete survives later technical warnings

- **WHEN** the implementation PR is merged and every task is checked, and spec or integration review
  later becomes stale or has findings
- **THEN** the phase stays complete and Archive stays available, with the warning shown separately
  in the life line; no milestone or Done-Done is revoked by the warning

#### Scenario: Archived stays archived

- **WHEN** the change is in the archive folder
- **THEN** its phase is archived as before, regardless of the record

#### Scenario: Missing record keeps legacy phase

- **WHEN** a change has no delivery record
- **THEN** the existing task and spec-review phase derivation applies

### Requirement: Milestone Apply and Archive actions follow record

In milestone mode Apply SHALL require a valid record, a merged plan PR whose merge commit matches
the current plan inputs, an unmerged implementation PR, current canonical spec-review PASS and an
incomplete change; otherwise it is disabled, inert and names the unmet reason. Archive SHALL
require a valid record, a merged implementation PR and every task checked. The Host archive route
MUST refuse invalid or unmerged-delivery records; a missing record keeps legacy archiving. Apply
only fills the draft.

#### Scenario: Apply disabled while plan PR open

- **WHEN** the plan PR is open and the user activates Apply on the card or detail header
- **THEN** no draft is filled, no message is sent, the control is disabled and its reason names the
  unmerged plan PR

#### Scenario: Apply disabled when the merged plan is outdated

- **WHEN** the record has a merged plan PR but the plan changed after that merge and spec review is
  fresh PASS
- **THEN** Apply is disabled and inert with the updated-plan-PR reason and the Host denies managed
  implementation writes

#### Scenario: Apply disabled on invalid record

- **WHEN** the delivery record is invalid and the user activates Apply
- **THEN** the control is disabled with the record error as its reason and no draft or message is
  produced

#### Scenario: Apply disabled after implementation merge with tasks remaining

- **WHEN** the implementation PR is merged and unchecked tasks remain
- **THEN** Apply is disabled with a reason naming the remaining tasks and the merged implementation
  PR, and no draft is filled

#### Scenario: Apply enabled after plan merge

- **WHEN** the record is valid with merged plan PR matching current plan inputs, implementation PR
  not merged, canonical review PASS and the change is not complete
- **THEN** activating Apply fills `/openspec-apply-change <name>` without sending a message

#### Scenario: Apply disabled on stale review

- **WHEN** the record is valid with merged plan PR and canonical review is stale, findings,
  unavailable, draft or cancelled
- **THEN** Apply is disabled and inert with the spec-review reason

#### Scenario: Archive disabled while delivery is open

- **WHEN** every task is checked but a valid record has `implementationPr` absent or open
- **THEN** Archive is disabled with a reason naming the unmerged implementation PR, the Host archive
  route refuses with 409 and the change stays active

#### Scenario: Archive disabled on invalid record

- **WHEN** the record is invalid and the user activates Archive
- **THEN** the control is disabled with the record reason, the Host archive route refuses with 409
  and the change stays active

#### Scenario: Archive enabled on milestone complete

- **WHEN** the record is valid with merged implementation PR, every task is checked and the change
  is active, even if later technical warnings exist
- **THEN** Archive is enabled and one click sends one archive request as before

#### Scenario: Host archive keeps legacy without a record

- **WHEN** the change has no delivery record and every task is checked
- **THEN** the Host archive route uses the existing task-complete authorization

#### Scenario: Detail header follows milestone actions

- **WHEN** the detail view renders an active milestone change
- **THEN** its single state-dependent action follows the same enabled and disabled reasons as the
  card, keeping disabled controls inert and keyboard reachable

#### Scenario: Disabled action announces its reason

- **WHEN** a milestone action is disabled on a card or detail header
- **THEN** its accessible name or description states the unmet reason and no click handler runs
