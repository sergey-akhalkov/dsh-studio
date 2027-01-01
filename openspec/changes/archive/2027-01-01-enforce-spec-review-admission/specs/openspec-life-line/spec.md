# Spec Delta

## Purpose

Presents OpenSpec work as a persistent session-scoped life line in the chat dock so a user can see
the current phase, status and next action from Explore through completion.

## ADDED Requirements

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

The life line SHALL show the seven official OpenSpec phases — Explore, Propose, Review, Apply,
Verify, Complete and Archive — using those exact names as the plugin locale labels, and mark
completed, active, warning and future phases. It SHALL show the current phase, status and next
action without opening the OpenSpec panel, using the same canonical admission and session overlay
as the panel.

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

The status row SHALL state what is happening and what comes next, and SHALL offer the contextual
action needed at that point: cancel review, view findings or repair, open the reviewed plan, open
tasks, discuss the draft while unavailable, or restart after cancellation. Actions MUST reuse
existing panel or chat operations where available and MUST NOT expose plan content or enable Apply
without canonical PASS.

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

Missing, unreadable or stale artifacts and review records SHALL show the corresponding incomplete,
pending, stale or Verify state and never PASS, Complete or Archive. A session overlay `unavailable`
SHALL show review not completed while the canonical admission and other sessions remain unchanged.

#### Scenario: Pending plan

- **WHEN** a complete plan has no usable review record
- **THEN** Review remains pending and the line never shows PASS, Complete or Archive

#### Scenario: Stale plan

- **WHEN** a plan input changes after PASS
- **THEN** the line returns to Review pending/stale and does not offer Apply as ready

#### Scenario: Unreadable verification evidence

- **WHEN** the integration review record is missing, unreadable or stale with all tasks checked
- **THEN** Verify stays active and Complete is not shown

#### Scenario: One session unavailable

- **WHEN** one session cannot call a reviewer while another session can
- **THEN** only that session's line shows review unavailable; the other line and canonical admission do not change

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
