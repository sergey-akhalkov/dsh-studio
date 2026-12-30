# Spec Delta

## MODIFIED Requirements

### Requirement: Read-only with one composer handoff

The panel SHALL be read-only. Every outward action SHALL place a command draft in the composer
without submitting: `/openspec-apply-change <name>` for an incomplete change,
`/openspec-archive-change <name>` for any active change, `/openspec-explore ` for exploration, and
`/openspec-propose ` for a new proposal. The panel MUST NOT sync, validate, tick a task, edit any
file, archive a change, or send a request that mutates project data.

#### Scenario: Apply fills the draft

- **WHEN** the user activates the apply action on a change that is not complete, named `add-auth`
- **THEN** the composer draft becomes `/openspec-apply-change add-auth` and no message is sent

#### Scenario: Archive fills the draft

- **WHEN** the user activates the archive action on an active change named `add-auth`, including
  when some tasks remain unchecked
- **THEN** the composer draft becomes `/openspec-archive-change add-auth`, no message is sent, and
  no archive request or project mutation occurs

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
- **AND** no Explore context state is written or synchronized into the workspace

#### Scenario: Nothing else mutates

- **WHEN** the user activates any panel action or browses changes, archived changes, capabilities, artifacts, and history
- **THEN** no workspace file changes and no OpenSpec command that writes is run

#### Scenario: Authorized completed-change Archive

- **WHEN** the user activates Archive for a completed active change
- **THEN** the panel only fills the archive command draft and does not request Host archive
  authorization or run an archive operation
- **AND** no project data changes

#### Scenario: Archive is ineligible

- **WHEN** a change is archived or a former direct archive request is sent
- **THEN** no archive action is offered, no archive route exists, and nothing is mutated

### Requirement: Change-card actions

A change card for an active change SHALL render `Apply` and `Archive` actions. `Apply` SHALL be
enabled only while the change is not complete and SHALL fill `/openspec-apply-change <name>`.
`Archive` SHALL be enabled for every active change and SHALL fill
`/openspec-archive-change <name>`. Both actions MUST only fill composer drafts without submitting
and MUST NOT open the card. A disabled action MUST be inert and state its reason: `Apply` on a
complete change states that the change is complete. The detail header SHALL render the same draft
actions for active changes; archived changes offer neither action.

#### Scenario: Apply on a non-complete change fills the draft

- **WHEN** an active change has 4 of 12 tasks done and the user activates `Apply` on its card
- **THEN** the composer draft becomes `/openspec-apply-change <name>`, no message is sent, and the
  card's `Archive` remains enabled as a draft action

#### Scenario: Archive on a complete change archives it

- **WHEN** an active change has every task done and the user activates `Archive` on its card or in
  its detail header
- **THEN** the composer draft becomes `/openspec-archive-change <name>`, no message is sent, and
  no archive operation runs

#### Scenario: Archive is not offered on an incomplete change

- **WHEN** an active change has pending tasks and the user activates `Archive` on its card
- **THEN** `Archive` is offered as a draft action and fills `/openspec-archive-change <name>`
- **AND** no archive request is sent, no busy state appears, and the change stays active

#### Scenario: Disabled action announces itself

- **WHEN** a card renders a disabled action
- **THEN** the control's accessible name or description states why it is unavailable for that card's state, and keyboard focus skips no enabled control

#### Scenario: Apply is not offered on a complete change

- **WHEN** an active change has every task done and the user activates `Apply` on its card
- **THEN** no draft is filled, the disabled control states that the change is complete, and
  `Archive` remains enabled as a draft action

#### Scenario: A refusal keeps the change active

- **WHEN** a user attempts an archive operation directly instead of sending the archive command
- **THEN** no archive request is sent, no refusal state is rendered by the panel, and the change
  remains active

#### Scenario: The click is the authorization

- **WHEN** the user activates an enabled `Archive`
- **THEN** the panel only fills the archive command draft without submitting it
- **AND** no Host authorization is recorded and no archive operation runs

#### Scenario: An open run or missing approvals does not refuse the click

- **WHEN** no Workflows review run or portable task approval exists for the change
- **THEN** the Archive draft action remains available and no archive request is sent

#### Scenario: Archived change appears in Archive

- **WHEN** an archive PR is merged by the owner and the change is archived
- **THEN** the next change-list read no longer lists the change under `Changes` and the `Archive`
  segment lists it

#### Scenario: The Host cannot name the archived row

- **WHEN** an archived change cannot be identified in the list response
- **THEN** the panel opens no address, renders no archive busy state, and the refreshed list shows
  the change in `Archive`

#### Scenario: Two cards archive one after another

- **WHEN** the user activates `Archive` on one active card and then on a second active card
- **THEN** each activation fills the archive command draft in turn, with no archive request or
  busy state blocking the second action

#### Scenario: Archive fills the draft with pending tasks

- **WHEN** an active change has 9 of 12 tasks done and the user activates `Archive` on its card or
  in its detail header
- **THEN** the composer draft becomes `/openspec-archive-change <name>`, no message is sent, and
  the change stays active

#### Scenario: Complete change disables Apply but keeps Archive draft

- **WHEN** an active change has every task done
- **THEN** `Apply` is disabled and states that the change is complete, while `Archive` remains
  enabled and fills the archive command draft

#### Scenario: Neither action opens the card

- **WHEN** the user activates `Apply` or `Archive` on a card
- **THEN** only the matching composer draft changes and the card is not opened

#### Scenario: Archived change offers no actions

- **WHEN** a change is archived
- **THEN** neither its card nor its detail header offers Apply or Archive actions

### Requirement: Compatible host routes and archive safeguards

The retained `changes`, `change`, and `specs` routes SHALL preserve authorization, session-derived
workspaces, containment, bounded execution, and response compatibility. The former direct `archive`
route and its CLI mutation are removed; the panel SHALL have no project-write route. Runtime,
workflow, and context metadata MUST be additive, and removing former workflow integration MUST NOT
weaken review or archive gates.

#### Scenario: Existing panel client

- **WHEN** a client ignores newly added runtime, workflow, or context metadata
- **THEN** existing successful route fields remain usable

#### Scenario: Unauthorized archive

- **WHEN** an archive request lacks required authorization, completion, review, or safety conditions
- **THEN** no archive route is registered, no archive command runs, and no project data changes
  regardless of runtime availability

#### Scenario: Archive route is removed

- **WHEN** a client requests the former Archive route
- **THEN** the route is not registered, no archive CLI command runs, and no project data changes

#### Scenario: Panel actions never mutate

- **WHEN** any card or detail draft action is activated
- **THEN** only the composer draft changes and no archive request or project-writing CLI call is
  made

#### Scenario: Workspace membership or containment fails

- **WHEN** a requested item is not a member of the confirmed workspace and requested family or resolves outside its authorized root
- **THEN** the Host rejects access before reading or mutating that item

#### Scenario: Independent sessions

- **WHEN** sessions browse different workspaces
- **THEN** their data, authorization, workflow availability, and context status remain bound to their respective workspaces
- **AND** shared runtime availability does not grant cross-workspace access

## ADDED Requirements

### Requirement: Three-PR lifecycle copy

The OpenSpec life line SHALL describe archive completion as the command-driven third PR and MUST
NOT present Archive as an available direct panel mutation. Its Done-Done status SHALL state that
all three PRs are merged, release is confirmed, specs are synced and the change is archived.

#### Scenario: Done-Done wording names all three PRs

- **WHEN** the life line renders the Done-Done status
- **THEN** the status names all three merged PRs, confirmed release, synced specs and archived
  change

#### Scenario: Archive guidance replaces panel mutation wording

- **WHEN** the life line explains the remaining archive step for an active change
- **THEN** it refers to the archive command and third PR, not to a direct panel Archive write
