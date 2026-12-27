# Spec Delta

## REMOVED Requirements

### Requirement: Review state on a change row

**Reason**: The Workflows review record provider, its digests and its review states are removed; the panel no longer shows review status.

**Migration**: Change rows show task completion and phase only. Review evidence lives in `openspec/changes/<name>/reviews/` and the PR.

### Requirement: Live review on a change row

**Reason**: There is no Workflows review runtime to observe.

**Migration**: No replacement live-review state; models run reviews through their own sessions and write the committed Markdown records.

### Requirement: Review state is additive to the row

**Reason**: No review field remains in the change-list response.

**Migration**: Clients render the current task and phase facts without review fields.

## MODIFIED Requirements

### Requirement: Read-only with one composer handoff

The panel SHALL read only, with one exception: the `Archive` action on a completed change is an
authorized write that archives that change after the Host verifies the user-clicked authorization
and that the change's tasks are complete. The click is the final authorization. Every other
outward action SHALL place a command draft in the composer without submitting:
`/openspec-apply-change <name>` for a change that is not complete, `/openspec-explore ` for
exploration, and `/openspec-propose ` for a new proposal. The panel MUST NOT sync, validate, tick
a task, edit any file, or archive a change that is not complete.

#### Scenario: Apply fills the draft

- **WHEN** the user activates the apply action on a change that is not complete, named `add-auth`
- **THEN** the composer draft becomes `/openspec-apply-change add-auth` and no message is sent

#### Scenario: Explore fills the draft

- **WHEN** the user activates Explore
- **THEN** the composer draft becomes `/openspec-explore ` and no message is sent

#### Scenario: Propose fills the draft

- **WHEN** the user activates Propose, including from the empty change list
- **THEN** the composer draft becomes `/openspec-propose ` and no message is sent

#### Scenario: Empty state offers the next step

- **WHEN** the workspace reports no changes
- **THEN** the empty state offers the Explore and Propose actions, both of which fill their composer draft without submitting

#### Scenario: Browsing has no write side effects

- **WHEN** the user browses changes, archives, capabilities, artifacts, and history or closes the panel
- **THEN** no workspace file changes and no CLI command that writes project data is run
- **AND** observing context status does not invoke context validation or synchronization

#### Scenario: Nothing else mutates

- **WHEN** the user browses changes, archived changes, capabilities, and history, and closes the panel
- **THEN** no workspace file changes and no OpenSpec command that writes is run

#### Scenario: Authorized completed-change Archive

- **WHEN** the user clicks Archive for a completed change and the Host confirms authorization,
  current artifacts, and the retained safety conditions
- **THEN** the guarded archive operation may execute once
- **AND** the panel invalidates affected workspace data after success

#### Scenario: Archive is ineligible

- **WHEN** a change is incomplete or its required authorization, artifacts, or safety conditions are missing
- **THEN** the Host rejects the archive request before the write command runs

### Requirement: Change-card actions

A change card for an active change SHALL render both actions the panel can perform — `Apply` and
`Archive` — and SHALL enable only the one matching the change's task completion: `Apply` while the
change is not complete, `Archive` once every task is done. The disabled action MUST be inert:
activating it sends no request and opens nothing. The disabled control SHALL state the reason for
its own state: `Archive` on an incomplete change states that every task must be complete before
archiving, and `Apply` on a complete change states that the change is complete. `Apply` SHALL only
fill the `/openspec-apply-change <name>` draft. `Archive` SHALL be the user's authorization: one
archive request, a busy state cleared after success or refusal, and the Host-reported archived
address opened only when one exists. Neither action MUST open the card. The change detail header
keeps its single state-dependent action.

#### Scenario: Apply on a non-complete change fills the draft

- **WHEN** an active change has 4 of 12 tasks done and the user activates `Apply` on its card
- **THEN** the composer draft becomes `/openspec-apply-change <name>`, no message is sent, and the card's `Archive` is disabled

#### Scenario: Archive on a complete change archives it

- **WHEN** an active change has every task done and the user activates `Archive` on its card or in its detail header
- **THEN** one archive request is made, the change is archived, and its archived view opens

#### Scenario: Archive is not offered on an incomplete change

- **WHEN** an active change has pending tasks and the user activates `Archive` on its card
- **THEN** no archive request is sent, no busy state appears, the change stays active, the disabled control states that every task must be complete, and neither its card nor its detail header offers a usable `Archive`

#### Scenario: Disabled action announces itself

- **WHEN** a card renders a disabled action
- **THEN** the control's accessible name or description states why it is unavailable for that card's state, and keyboard focus skips no enabled control

#### Scenario: Apply is not offered on a complete change

- **WHEN** an active change has every task done and the user activates `Apply` on its card
- **THEN** no draft is filled, and the disabled control states that the change is complete

#### Scenario: A refusal keeps the change active

- **WHEN** the Host refuses archive because the change is no longer complete or the OpenSpec CLI fails
- **THEN** the bounded reason is shown inline, the change stays active, and the list is not told that it was archived

#### Scenario: The click is the authorization

- **WHEN** the user activates an enabled `Archive`
- **THEN** no separate question, dialog, or chat command is required, and the Host records the click as the authorization for that archive

#### Scenario: An open run or missing approvals does not refuse the click

- **WHEN** no Workflows review run or portable task approval exists for the change
- **THEN** archive depends only on completed tasks and the ordinary Host checks, and the click is authorized

#### Scenario: Archived change appears in Archive

- **WHEN** the archive request succeeds
- **THEN** the next change-list read no longer lists the change under `Changes` and the `Archive` segment lists it

#### Scenario: The Host cannot name the archived row

- **WHEN** the archive succeeds but the Host reports no archived name for the new row
- **THEN** the panel opens no address, clears the busy state, and the refreshed list shows the change in `Archive`

#### Scenario: Two cards archive one after another

- **WHEN** the user archives one complete card and then a second complete card
- **THEN** both requests are sent, and the first success does not leave the second action busy or blocked

### Requirement: Change card gutter

A change card for an active change in the `Changes` list SHALL render a fixed-width task-count
gutter, separated from the card body by a hairline. The gutter SHALL state the completed and total
task counts over a `tasks` label, or a dash when no tasks are written. It MUST NOT render a
readiness percentage, a reviewed-by-AI count, a review badge or a tracking bar. The gutter states
task completion, not archive eligibility.

#### Scenario: Counts lead the row

- **WHEN** an active change reports 3 of 12 tasks done
- **THEN** its gutter states `3/12` above `tasks`, and the body states the name, purpose, facts and navigation

#### Scenario: No tasks written

- **WHEN** an active change has a proposal but no tasks file
- **THEN** the gutter states a dash instead of a fraction and the facts row states that no tasks are written yet

#### Scenario: Readiness from two counts

- **WHEN** an active change has 9 tasks and 6 are checked
- **THEN** the gutter reads `6/9` over `tasks` and shows no review count or percentage

#### Scenario: Fully implemented and reviewed

- **WHEN** every task in a 9-task change is checked
- **THEN** the gutter reads `9/9` over `tasks` with the success dot for completed tasks and no reviewed-by-AI line

#### Scenario: Rounding never reports completion

- **WHEN** a 100-task change has every task checked
- **THEN** the gutter shows `100/100` over `tasks`, not a percentage or review-derived readiness

#### Scenario: Readiness is not archive eligibility

- **WHEN** every task is checked
- **THEN** the gutter shows full task completion, while archive still requires the ordinary completed-task and Host checks

#### Scenario: No task-review state

- **WHEN** no Workflows review state exists for the change
- **THEN** the gutter always shows plain completed and total counts over `tasks`

#### Scenario: Uniform facts spacing

- **WHEN** two cards render phases of different label length
- **THEN** the gap between any two facts is the same, because no item reserves a fixed column

#### Scenario: Counts track task changes

- **WHEN** a task checkbox changes in `tasks.md`
- **THEN** the gutter shows the new completed and total counts without a review percentage

#### Scenario: No review state

- **WHEN** a change has committed review records under `openspec/changes/<name>/reviews/`
- **THEN** the gutter still shows only task counts and no review status
