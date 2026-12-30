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
- **THEN** the life line appears with Explore marked skipped or done and Plan as the current phase

#### Scenario: Ordinary session stays clean

- **WHEN** a session never invokes an OpenSpec workflow
- **THEN** no OpenSpec life line is rendered in that session

#### Scenario: Existing dock placement

- **WHEN** the life line renders
- **THEN** it sits above the composer card and timeline in the session chat, using the existing dock slot rather than a new shell surface

#### Scenario: Explore dialogue stays open

- **WHEN** the session is in Explore before the user consents to create a change
- **THEN** the line shows Explore and the assistant can clarify the task normally without starting a plan or reviewer

### Requirement: Six phases show progress

The life line SHALL show six phases — Explore, Plan, Review, Implementation, Verification and Done,
using the plugin locale labels — and mark completed, active, warning and future phases. It SHALL
show the current phase, status and next action without opening the OpenSpec panel, using the same
canonical admission and session overlay as the panel.

#### Scenario: Explore and planning

- **WHEN** a session is exploring before a change exists, then starts Propose
- **THEN** Explore is active first, then completed/skipped with Plan active while the full plan is assembled

#### Scenario: Review and findings

- **WHEN** independent spec review runs, returns FINDINGS, or is unavailable for the session
- **THEN** Review is active, in FINDINGS or in warning state respectively and the plan is not shown as ready

#### Scenario: PASS enables implementation

- **WHEN** canonical admission is current PASS
- **THEN** Review is complete, Implementation is the next active phase, and the plan can be opened in the panel

#### Scenario: Implementation progress

- **WHEN** canonical admission is current PASS and between one and all-but-one tasks are checked
- **THEN** Implementation is active and the status includes the completed and total task counts

#### Scenario: Verification before done

- **WHEN** all tasks are checked but the committed integration review is missing, unreadable, non-PASS or stale
- **THEN** Verification is active and Done is not shown

#### Scenario: Done requires both

- **WHEN** all tasks are checked and the committed integration review is current PASS, or the change is archived
- **THEN** Done is shown as complete

#### Scenario: Checked code edit returns to verification

- **WHEN** a reviewed implementation file changes while all task checkboxes and the old integration PASS record stay unchanged
- **THEN** Verification becomes active again and Done is not shown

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
- **THEN** the line states completion and offers no plan handoff or implementation action before the required review evidence

### Requirement: Honest pending and unavailable states

Missing, unreadable or stale artifacts and review records SHALL show the corresponding incomplete,
pending, stale or verification state and never PASS or Done. A session overlay `unavailable` SHALL
show review not completed while the canonical admission and other sessions remain unchanged.

#### Scenario: Pending plan

- **WHEN** a complete plan has no usable review record
- **THEN** Review remains pending and the line never shows PASS or Done

#### Scenario: Stale plan

- **WHEN** a plan input changes after PASS
- **THEN** the line returns to Review pending/stale and does not offer Apply as ready

#### Scenario: Unreadable verification evidence

- **WHEN** the integration review record is missing, unreadable or stale with all tasks checked
- **THEN** Verification stays active and Done is not shown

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

- **WHEN** the plugin reloads while a session is in Explore, Plan or Review
- **THEN** the line is rebuilt with the same phase and status from durable state

#### Scenario: Unload releases the dock

- **WHEN** the plugin unloads or the session view unmounts
- **THEN** the dock contribution is removed and no subscription or stale update remains
