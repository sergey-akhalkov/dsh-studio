# Spec Delta

## MODIFIED Requirements

### Requirement: Seven official phases show progress

The life line SHALL show the seven official phases — Explore, Propose, Review, Apply, Verify,
Complete and Archive — as delivery milestones. For a change with a valid
`reviews/delivery.json`, it SHALL mark a stage complete only when its delivery milestone is
confirmed:

- Explore is complete when Propose starts; Propose is active until the plan PR opens.
- Propose is complete when `planPr` is recorded `open` or `merged`; the plan PR opens only after a
  current independent spec-review PASS. Before that, technical review findings, pending, stale,
  reviewing, unavailable, draft and cancelled facts stay badges/reasons under the active Propose
  stage and do not create a new phase.
- Review is complete when `planPr.state` is `merged`; while it is open, Review is active.
- Apply is complete when `implementationPr` is recorded `open` or `merged`; after the plan PR merges
  and before the implementation PR exists, Apply is active.
- Verify is complete when `implementationPr.state` is `merged`; while it is open, Verify is active
  and a stale or missing integration PASS is a warning, not a reopened milestone.
- Complete is complete when Verify is complete and every task is checked, including the task that
  certifies the implementation PR merge; Complete is active while the implementation PR is merged
  and tasks remain unchecked.
- Archive is complete only when Complete is complete, the change is archived and `sync` is true;
  Archive is active while archive or sync is pending.

A stage already completed by a confirmed milestone MUST NOT revert because a later release or
merge changes the integration-review digest. A change with no delivery record SHALL keep the
legacy local derivation (spec review, tasks, integration digest and archive flag) and MUST NOT
show Done-Done. A malformed record SHALL NOT advance a milestone and SHALL show an honest delivery
record error.

#### Scenario: Explore hands off to Propose

- **WHEN** a session in Explore starts Propose
- **THEN** Explore is marked done and Propose is active until a plan PR is recorded open

#### Scenario: Plan PR opens Review

- **WHEN** the complete plan has current spec-review PASS and `planPr` is recorded `open`
- **THEN** Propose is done, Review is active and Apply remains closed until the plan PR is merged

#### Scenario: Plan PR merge opens Apply

- **WHEN** `planPr.state` is recorded `merged`
- **THEN** Review is done and Apply is active until an implementation PR is recorded

#### Scenario: Implementation PR opens Verify

- **WHEN** `implementationPr` is recorded `open`
- **THEN** Apply is done and Verify is active; a stale integration review is shown as a warning

#### Scenario: Implementation PR merge opens Complete

- **WHEN** `implementationPr.state` is recorded `merged` while tasks remain unchecked
- **THEN** Verify is done and Complete is active with the completed/total task counts

#### Scenario: All tasks close Complete

- **WHEN** Verify is complete and every task is checked, including the PR-merged task
- **THEN** Complete is done and Archive is active until archive and sync are confirmed

#### Scenario: Archive requires archive and sync

- **WHEN** the change is archived but `sync` is not confirmed
- **THEN** Archive stays active/warning and Done-Done is false; once both are confirmed Archive is done

#### Scenario: Later release does not reopen Verify

- **WHEN** a change has a confirmed implementation-PR merge and a later release commit makes the
  integration-review digest stale
- **THEN** Verify remains done and the line continues from Complete or later

### Requirement: Status and next action are explicit

The status row SHALL describe the current milestone and the next action, using the delivery record
for PR/release/sync facts and existing review facts for blockers. It SHALL offer the existing
contextual review actions (cancel, view findings, repair, draft discussion, retry/restart), open
plan/tasks actions, and honest pending/invalid-record guidance without exposing plan content
without PASS. A completion badge SHALL identify `Done-Done` only when all seven stages, both PR
merges, release and sync/archive are confirmed.

#### Scenario: Plan PR waiting

- **WHEN** the plan PR is open and spec review is current PASS
- **THEN** the status says the plan PR is waiting for the owner to merge it and Review is active

#### Scenario: Implementation PR waiting

- **WHEN** the implementation PR is open and integration PASS is current
- **THEN** the status says the implementation PR is waiting for the owner to merge it and Verify
  is active

#### Scenario: Tasks remain after merge

- **WHEN** the implementation PR is merged with unchecked tasks
- **THEN** the status names the completed/total task counts and Complete is active

#### Scenario: Archive ready

- **WHEN** all tasks are checked and the change is not archived
- **THEN** the status says to sync delta specs and archive the change; Archive is active

#### Scenario: Done-Done

- **WHEN** all seven stages are done, both PRs are merged, release is released or not-required,
  sync is true and the change is archived
- **THEN** the line shows Done-Done; if release is unconfirmed, it shows release pending instead

### Requirement: Honest pending and unavailable states

Missing, malformed, unreadable or stale plan and integration facts SHALL be shown honestly and
MUST NOT advance a milestone or grant Done-Done. Pending, findings, stale, unavailable, draft and
cancelled review facts SHALL remain visible under the active stage; a malformed delivery record
SHALL name the record error and offer correction, while a missing record uses legacy progress and
never claims Done-Done.

#### Scenario: Pending plan review

- **WHEN** a complete plan has no usable review record
- **THEN** Propose stays active, the plan stays closed and no Apply is offered

#### Scenario: Findings or unavailable review

- **WHEN** the spec reviewer returns FINDINGS or the session has an unavailable/draft/cancelled
  overlay
- **THEN** the current stage shows the corresponding warning/action and does not advance

#### Scenario: Malformed delivery record

- **WHEN** `reviews/delivery.json` exists but fails validation
- **THEN** milestones beyond the last locally confirmed fact are not granted, the status names the
  record error and Done-Done remains false

#### Scenario: Legacy change

- **WHEN** a change has no delivery record
- **THEN** the existing local derivation is retained and Done-Done is not shown

### Requirement: Done-Done is a separate outcome

Done-Done SHALL NOT be an eighth phase label. It SHALL be a final status/badge shown only when all
seven stages are complete, the plan and implementation PRs are merged, release is confirmed as
`released` or `not-required`, `sync` is true and the change is archived.

#### Scenario: Archive complete but release pending

- **WHEN** all seven stages are done and archive/sync are confirmed but release is absent
- **THEN** the line shows Archive done with a release-pending status and no Done-Done badge

#### Scenario: Full Done-Done

- **WHEN** every Done-Done condition is confirmed
- **THEN** all seven stages are done and the final badge/status is Done-Done
