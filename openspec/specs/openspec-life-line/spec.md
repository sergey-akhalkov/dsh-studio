# openspec-life-line Specification

## Purpose

Presents OpenSpec work as a persistent session-scoped life line in the chat dock so a user can see
the current phase, status and next action from Explore through completion.

## Requirements

### Requirement: Life line appears with spec flow

The plugin SHALL contribute a session-scoped OpenSpec life line through the existing
`conversation.input.dock` slot above the composer and timeline. It SHALL appear as soon as the
session invokes Explore or another OpenSpec workflow and MUST remain hidden before spec flow starts
and in non-OpenSpec sessions; no new screen, route or slot is introduced.

#### Scenario: Explore starts without a change

- **WHEN** a session starts with `/openspec-explore` or loads the official Explore workflow
- **THEN** the life line appears in the chat dock before any change exists and shows Explore as the current phase

#### Scenario: Propose starts directly

- **WHEN** a session starts with `/openspec-propose` or the agent starts Propose without Explore
- **THEN** the life line appears with Explore marked skipped or done and Propose as the current phase

#### Scenario: Ordinary session stays clean

- **WHEN** a session never invokes an OpenSpec workflow
- **THEN** no OpenSpec life line is rendered in that session

#### Scenario: Existing dock placement

- **WHEN** the life line renders
- **THEN** it sits above the composer card and timeline in the session chat, using the existing dock slot rather than a new shell surface

#### Scenario: Explore dialogue stays open

- **WHEN** the session is in Explore before the user consents to create a change
- **THEN** the line shows Explore and the assistant can clarify the task normally without starting Propose or a reviewer

### Requirement: Seven official phases show progress

The life line SHALL show the seven official phase labels — Explore, Propose, Review, Apply,
Verify, Complete, Archive — and mark completed, active, warning and future phases. With a valid
`reviews/delivery.json` the milestones are: Explore done when Propose starts; Propose when the plan
PR opens; Review when it merges; Apply when the implementation PR opens; Verify when it merges;
Complete when all tasks are checked; Archive when archived and synced. The first incomplete
milestone is active.

#### Scenario: Explore hands off to Propose

- **WHEN** a session in Explore starts Propose
- **THEN** Explore is done and Propose is active until a plan PR is recorded open

#### Scenario: Plan PR opens Review

- **WHEN** a valid record has `planPr` `open` after current spec-review PASS
- **THEN** Propose is done, Review is active and Apply remains closed until the plan PR is merged

#### Scenario: Plan PR merge opens Apply

- **WHEN** a valid record has `planPr` `merged` with a merge commit matching current plan inputs
  and no implementation PR
- **THEN** Review is done and Apply is active until an implementation PR is recorded

#### Scenario: Plan edited after merge keeps Apply closed

- **WHEN** the plan changes after `planPr.mergeCommit` and spec review has fresh PASS
- **THEN** Propose and Review stay done, Apply stays active with an updated-plan warning, Apply
  actions and Host implementation writes stay closed until an updated/new plan PR is merged and
  recorded, then Apply opens

#### Scenario: Implementation PR opens Verify

- **WHEN** a valid record has a merged plan PR and `implementationPr` `open`
- **THEN** Apply is done and Verify is active until the implementation PR is merged

#### Scenario: Implementation PR merge opens Complete

- **WHEN** a valid record has `implementationPr` `merged` while tasks remain unchecked
- **THEN** Verify is done and Complete is active with the completed/total task counts

#### Scenario: All tasks close Complete

- **WHEN** the implementation PR is merged and every task is checked, including the PR-merged task
- **THEN** Complete is done and Archive is active until archive and sync are confirmed

#### Scenario: Archive requires archive and sync

- **WHEN** Complete is done but the change is not archived or `sync` is not true
- **THEN** Archive stays active with a warning and Done-Done is false; when both are confirmed Archive is done

#### Scenario: Confirmed PR milestones never revert

- **WHEN** a valid record confirms a PR milestone and later spec findings, stale review evidence or
  a release changes technical facts
- **THEN** the confirmed milestone stays done, the line continues from the first incomplete stage,
  and the technical fact is shown as a warning

#### Scenario: Missing record keeps legacy

- **WHEN** a change has no `reviews/delivery.json`
- **THEN** the existing local derivation from spec review, tasks, integration digest and archive flag
  is retained and Done-Done is not shown

#### Scenario: Invalid record grants no delivery milestone

- **WHEN** `reviews/delivery.json` exists but fails validation
- **THEN** Explore is done when Propose has started, no later stage is marked done, Propose is
  active with the correction warning, and Done-Done is false

#### Scenario: Explore and Propose

- **WHEN** a session is exploring before a change exists, then starts Propose
- **THEN** Explore is active first, then completed/skipped with Propose active while the full plan is assembled

#### Scenario: Review and findings

- **WHEN** independent spec review runs, returns FINDINGS, or is unavailable for the session
- **THEN** Review is active, in FINDINGS or in warning state respectively and the plan is not shown as ready

#### Scenario: PASS enables Apply

- **WHEN** canonical admission is current PASS
- **THEN** Review is complete, Apply is the next active phase, and the plan can be opened in the panel

#### Scenario: Apply progress

- **WHEN** canonical admission is current PASS and between one and all-but-one tasks are checked
- **THEN** Apply is active and the status includes the completed and total task counts

#### Scenario: Verify before Complete

- **WHEN** all tasks are checked but the committed integration review is missing, unreadable, non-PASS or stale
- **THEN** Verify is active and Complete is not shown

#### Scenario: Complete requires tasks and integration PASS

- **WHEN** all tasks are checked and the committed integration review is current PASS while the change is not archived
- **THEN** Verify is done, Complete is active, Archive is future and the status says Archive is available

#### Scenario: Archive completes the final phase

- **WHEN** the change is archived
- **THEN** all seven phases are done, including Archive, and the change opens read-only

#### Scenario: Checked code edit returns to Verify

- **WHEN** a reviewed implementation file changes while all task checkboxes and the old integration PASS record stay unchanged
- **THEN** Verify becomes active again and Complete is not shown

### Requirement: Status and next action are explicit

The status row SHALL name the active milestone and next action, using delivery facts and existing
review facts, with contextual review and plan/tasks actions and no plan content without PASS. It
SHALL say when a plan or implementation PR awaits the owner's merge. The final badge/status SHALL
say Done-Done only when all seven stages are done, both PRs merged, all tasks checked, release is
`released`, sync is true and the change is archived.

#### Scenario: Plan PR waiting

- **WHEN** `planPr` is open with current spec-review PASS
- **THEN** Review is active and the status says the plan PR waits for the owner to merge it

#### Scenario: Implementation PR waiting

- **WHEN** `implementationPr` is open with current integration PASS
- **THEN** Verify is active and the status says the implementation PR waits for the owner to merge it

#### Scenario: Tasks remain after merge

- **WHEN** `implementationPr` is merged with unchecked tasks
- **THEN** Complete is active and the status names the completed/total task counts

#### Scenario: Archive ready

- **WHEN** the implementation PR is merged, all tasks are checked and the change is not archived
- **THEN** Complete is done, Archive is active and the status says to sync the delta specs and
  archive the change

#### Scenario: Release pending

- **WHEN** all seven stages are done but release is not `released`
- **THEN** the status names release as pending and no Done-Done badge is shown

#### Scenario: Done-Done

- **WHEN** all seven stages are done, both PRs are merged, all tasks are checked, release is
  `released`, sync is true and the change is archived
- **THEN** the final badge and status say Done-Done

#### Scenario: Review actions stay available

- **WHEN** findings, stale, pending, unavailable, draft or cancelled review facts exist
- **THEN** the status shows the corresponding warning and keeps the existing cancel, view findings,
  repair, draft discussion or retry actions while plan content stays locked without PASS

#### Scenario: Invalid record correction

- **WHEN** the delivery record is invalid
- **THEN** the status names the record file, parser reason and how to fix it; Apply and Archive stay
  unavailable and Done-Done is false

#### Scenario: Review running

- **WHEN** the session overlay is `reviewing`
- **THEN** the line states that the independent reviewer is checking the plan and offers cancel

#### Scenario: Findings

- **WHEN** canonical admission is `findings`
- **THEN** the line states that the plan is closed and offers viewing findings and repairing or re-reviewing

#### Scenario: Reviewed plan

- **WHEN** canonical admission is current PASS
- **THEN** the line offers opening the reviewed plan or tasks and never duplicates plan content in the strip

#### Scenario: Unavailable draft

- **WHEN** the session overlay is `unavailable`
- **THEN** the line states that review is not completed and offers draft discussion and retry while Apply stays closed

#### Scenario: Completed

- **WHEN** the change is done
- **THEN** the line shows Complete with Archive available, states that all tasks and checks are complete, and offers no plan handoff or Apply action without current review evidence

### Requirement: Honest pending and unavailable states

Missing or stale review facts SHALL be shown honestly. Initial handoff requires current evidence:
spec PASS for the plan PR and Apply, integration PASS for the implementation PR. Once a valid PR
milestone is recorded, later findings, stale integration and session overlays SHALL be warnings
only and MUST NOT revert that milestone or Done-Done. Missing records keep legacy progress; invalid
records show their error and grant no delivery milestone.

#### Scenario: Pending plan review

- **WHEN** a complete plan has no usable spec-review record and no plan PR is recorded
- **THEN** Propose stays active, the plan stays closed and no plan PR handoff or Apply is offered

#### Scenario: Stale plan after plan PR opens

- **WHEN** `planPr` is open and spec review later becomes stale or returns findings
- **THEN** Propose stays done, Review stays active with the warning and existing review actions,
  and Apply stays closed until current spec PASS and the merged plan PR

#### Scenario: Stale plan during Apply

- **WHEN** `planPr` is merged and spec review is stale, findings or otherwise not PASS
- **THEN** Review stays done, Apply stays active with the warning, and the Apply action and managed
  implementation writes stay closed until a fresh spec PASS

#### Scenario: Stale integration while implementation PR is open

- **WHEN** `implementationPr` is open and integration evidence is missing, stale or non-PASS
- **THEN** Apply stays done, Verify stays active with a warning, and Verify is not complete until the
  implementation PR is merged

#### Scenario: Stale integration after implementation PR merge

- **WHEN** `implementationPr` is merged and a later release or commit stales the integration digest
- **THEN** Verify stays done, Complete or Archive progress continues, the warning remains visible,
  and Done-Done is unaffected when its conditions are met

#### Scenario: One session unavailable

- **WHEN** one session has an unavailable, draft, cancelled or reviewing overlay and another can
  review or is bound to the same change
- **THEN** only that session's contextual review actions change; canonical admission, milestones and
  the other session's line do not change

#### Scenario: Malformed delivery record

- **WHEN** `reviews/delivery.json` exists but fails JSON, schema or sequence validation
- **THEN** no stage after Explore is granted, local review, task and archived facts remain visible as
  warnings, Apply and Archive are closed, the error names the file and reason, and Done-Done is false

#### Scenario: Legacy change

- **WHEN** a change has no delivery record
- **THEN** the existing local derivation is retained and Done-Done is not shown

#### Scenario: Pending plan

- **WHEN** a complete plan has no usable review record
- **THEN** Review remains pending and the line never shows PASS, Complete or Archive

#### Scenario: Stale plan

- **WHEN** a plan input changes after PASS
- **THEN** the line returns to Review pending/stale and does not offer Apply as ready

#### Scenario: Unreadable verification evidence

- **WHEN** the integration review record is missing, unreadable or stale with all tasks checked
- **THEN** Verify stays active and Complete is not shown

### Requirement: Life line isolation and lifecycle

The life line SHALL be scoped to its session, update from Host state without polling other
sessions, survive plugin reload by reconstructing state from the session log and admission, and
release subscriptions on unmount or unload. It MUST NOT leak plan content or another session's
state.

#### Scenario: Two sessions show different phases

- **WHEN** one session is exploring while another is implementing a reviewed change
- **THEN** each chat shows only its own phase and status

#### Scenario: Reload preserves the line

- **WHEN** the plugin reloads while a session is in Explore, Propose or Review
- **THEN** the line is rebuilt with the same phase and status from durable state

#### Scenario: Unload releases the dock

- **WHEN** the plugin unloads or the session view unmounts
- **THEN** the dock contribution is removed and no subscription or stale update remains

### Requirement: Milestone warning precedence and handoff gates

Handoff gates SHALL block without current evidence, while confirmed milestones SHALL take
precedence over later technical warnings. In a valid record, canonical spec findings, stale or
pending review, integration findings, stale or missing integration evidence and session overlays
SHALL show as warnings with existing actions; they MUST NOT reopen a completed PR milestone, rename
a stage or revoke Done-Done. A not-yet-open Apply stays closed until current spec PASS and the
merged plan PR.

#### Scenario: Plan handoff requires current spec PASS

- **WHEN** the plan is pending, has findings, is stale or its review is unavailable
- **THEN** no plan PR is recorded open, Propose stays active, the plan stays closed and Apply is not
  offered

#### Scenario: Implementation PR handoff requires merged plan and integration PASS

- **WHEN** the plan PR is not merged or the integration review is not current PASS
- **THEN** the workflow does not open or record the implementation PR; Apply stays active until the
  handoff conditions are met

#### Scenario: Spec findings after plan PR opens

- **WHEN** a valid `planPr` is open and canonical spec review returns findings or becomes stale
- **THEN** Propose stays done and Review stays active with the findings/stale warning and repair or
  re-review actions, while the Host Apply gate denies implementation writes until fresh PASS and a
  merged plan PR

#### Scenario: Stale spec after plan merge

- **WHEN** a valid `planPr` is merged and spec review becomes stale or returns findings
- **THEN** Review stays done, Apply stays active with the warning, the existing review actions stay
  available, and Apply stays disabled until fresh spec PASS

#### Scenario: Integration stale after implementation PR opens

- **WHEN** a valid `implementationPr` is open and integration review becomes stale or missing
- **THEN** Apply stays done, Verify stays active with the warning until the implementation PR is
  merged, and no milestone reverts

#### Scenario: Integration stale after implementation PR merges

- **WHEN** a valid `implementationPr` is merged and a release or other commit makes integration
  evidence stale
- **THEN** Verify and later confirmed stages stay done, the warning is shown, and Done-Done is not
  revoked by the stale digest

#### Scenario: Overlay never changes milestones

- **WHEN** a session has an unavailable, draft, cancelled or reviewing overlay while the canonical
  record confirms a milestone
- **THEN** the overlay shows only that session's warning and actions, canonical state and confirmed
  milestones stay unchanged, and no overlay is treated as PASS

#### Scenario: Done-Done survives technical warnings

- **WHEN** a valid record meets every Done-Done condition and spec or integration technical state is
  stale or has findings
- **THEN** Done-Done stays true and any technical warning is shown without revoking it

#### Scenario: Apply stays closed before plan merge

- **WHEN** the plan PR is not merged or canonical spec review is not PASS
- **THEN** Apply stays closed in the panel and Host even if a task count or an overlay suggests
  readiness

### Requirement: Life line sits directly above Goal

The life line SHALL register in `conversation.input.dock` with an `order` lower than Goal's `10`
so it renders directly above Goal in the shared composer dock stack. It SHALL NOT change Goal,
Todo or Timeline registrations, CSS or the existing dock styling; only OpenSpec's order entry
changes from `30` to `5`.

#### Scenario: Dock order with Goal active

- **WHEN** an OpenSpec flow and an unfinished Goal are both visible in the same session
- **THEN** the composer dock lists Todo (0), OpenSpec (5), Goal (10), Timeline (20) from top to
  bottom and the OpenSpec life line appears directly above the Goal bar

#### Scenario: Registration contract

- **WHEN** the OpenSpec client registers its dock entry
- **THEN** its slot name is `conversation.input.dock`, its id is unchanged and its order is `5`,
  covered by the panel registration test

### Requirement: Done-Done is a separate outcome

Done-Done SHALL NOT be an eighth phase. It SHALL be a final status/badge shown only when a valid
record confirms both PRs merged, all seven milestones are complete (including all tasks checked
and sync true), release is `released` and the change is archived. `not-required` is not a valid
release state; absent or non-released release keeps Done-Done false even when all seven stages are
done.

#### Scenario: Archive complete but release pending

- **WHEN** all seven stages are done and archive/sync are confirmed but release is absent
- **THEN** the line shows Archive done with a release-pending status and no Done-Done badge

#### Scenario: Release exception is rejected

- **WHEN** a record uses a release state other than `released`
- **THEN** the record is invalid, the correction warning is shown, no delivery milestone is
  granted and Done-Done is false

#### Scenario: Full Done-Done

- **WHEN** every Done-Done condition is confirmed
- **THEN** all seven stages are done and the final badge and status say Done-Done

#### Scenario: Missing or invalid record never Done-Done

- **WHEN** a change has no delivery record or its record fails validation
- **THEN** Done-Done is not shown regardless of task counts, archive folder or release version
