# Spec Delta

## ADDED Requirements

### Requirement: Delivery milestone record

The workflow SHALL keep an explicit `openspec/changes/<name>/reviews/delivery.json` record for
delivery facts: the plan PR URL and state, the implementation PR URL and state, optional merge
commits, the release state/version and the spec-sync confirmation. Archive state is derived from
the change folder. The record lives under `reviews/` and SHALL be excluded from plan and
integration digests so adding or updating it never stales a review PASS.

#### Scenario: Plan PR handoff

- **WHEN** the complete plan has current independent spec-review PASS and the plan PR opens
- **THEN** the record contains `planPr` with its URL and `state: open`

#### Scenario: Plan PR merge

- **WHEN** the owner confirms that the plan PR was merged
- **THEN** the record is updated to `planPr.state: merged` (with an optional merge commit) before
  Apply starts from the refreshed target

#### Scenario: Implementation PR handoff

- **WHEN** Apply/Verify has a current integration PASS and the implementation PR opens
- **THEN** the record contains `implementationPr` with its URL and `state: open`

#### Scenario: Implementation PR merge

- **WHEN** the owner confirms that the implementation PR was merged
- **THEN** the record is updated to `implementationPr.state: merged`; the change's PR-merged task
  remains for the Complete stage

#### Scenario: Release and sync confirmation

- **WHEN** the release is published (or the owner marks it not required) or delta specs are synced
- **THEN** the record records `release.state`/`version` and/or `sync: true` only from that confirmed
  fact; archive is not duplicated in the record

#### Scenario: Record excluded from review digests

- **WHEN** `reviews/delivery.json` is added or updated
- **THEN** the plan-input and implementation-input digests remain unchanged and existing review
  PASS records stay current

### Requirement: Delivery facts are confirmed, never invented

An agent SHALL write or update a delivery fact only at the corresponding handoff or after the
owner confirms the merge, release or sync. The workflow MUST NOT infer a merge, release or sync
from a branch name, task count, version bump or local git state alone. A missing record uses legacy
local progress and never grants Done-Done; a malformed record shows a correction error and never
advances a milestone.

#### Scenario: Owner confirmation before merge state

- **WHEN** a PR has been opened but the owner has not confirmed its merge
- **THEN** the record stays `state: open` (or has no PR entry) and never records `merged`

#### Scenario: Missing record

- **WHEN** a change has no `reviews/delivery.json`
- **THEN** the workflow uses legacy local progress and does not claim Done-Done

#### Scenario: Invalid record

- **WHEN** `reviews/delivery.json` exists but fails validation
- **THEN** no milestone beyond locally confirmed facts is granted, the error is shown and Done-Done
  remains false
