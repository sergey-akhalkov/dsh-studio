# Spec Delta

## ADDED Requirements

### Requirement: Spec-review gate in change detail

An active change detail SHALL show a spec-review gate using the canonical admission and session
overlay: review steps, locked plan before PASS, findings when present, and on current PASS the
readable artifact tabs and enabled Apply. Unavailable shows review not completed and a
draft-discussion action; stale or findings never show PASS or ready-to-apply.

#### Scenario: Gate is locked before PASS

- **WHEN** an active change has no current spec-review PASS
- **THEN** the detail shows the review steps, keeps artifact content locked, disables Apply, and states that independent review is required

#### Scenario: Findings stay visible and locked

- **WHEN** the review record verdict is FINDINGS
- **THEN** the gate shows the findings and a repair/re-review action while plan content and Apply stay closed

#### Scenario: PASS opens the plan

- **WHEN** the review is current PASS
- **THEN** the artifact tabs become readable, the gate shows PASS, and Apply is enabled for a non-complete change

#### Scenario: Unavailable offers draft discussion

- **WHEN** the requesting session overlay is unavailable
- **THEN** the gate shows review not completed and offers draft discussion while Apply remains disabled and inert

#### Scenario: Stale PASS relocks

- **WHEN** a plan input changes after PASS
- **THEN** the gate returns to a non-PASS state, locks artifact content and disables Apply

#### Scenario: Archived change is not gated

- **WHEN** an archived change has no recognized review record
- **THEN** its detail remains readable read-only and shows no active-change review gate

## MODIFIED Requirements

### Requirement: Artifact tabs

For an active change, a change tab SHALL offer proposal, design, delta specs, and tasks tabs and
render them only while canonical spec-review admission is PASS. Before PASS, active-change tabs
SHALL stay locked and explain that independent review is required, without revealing content.
Archived changes SHALL remain readable read-only regardless of review records. Missing kinds are
explained; several delta specs are selectable; keyboard behaviour follows the shipped control.

#### Scenario: Locked before PASS

- **WHEN** an active change lacks current spec-review PASS
- **THEN** each present artifact tab is locked, states that independent review is required, and reveals no artifact content

#### Scenario: Archived change remains readable

- **WHEN** an archived change has no recognized review record, including immediately after archiving
- **THEN** all present artifact tabs render read-only without requiring a review record

#### Scenario: Four artifact kinds

- **WHEN** a change has current PASS and carries a proposal, a design, one delta spec, and tasks
- **THEN** the tab offers those four kinds and renders each in its readable form

#### Scenario: Missing artifact is explained

- **WHEN** the change has no design document
- **THEN** the design tab is shown unavailable and states that the document is not written yet

#### Scenario: Several delta specs

- **WHEN** a change carries delta specs for two capabilities
- **THEN** the user can switch between them and the count is visible

#### Scenario: Progress stays visible on the tasks artifact

- **WHEN** the tasks artifact is selected with current PASS
- **THEN** the grouped checklist renders while the change's completed and total task counts and progress bar stay visible

#### Scenario: Keyboard operation

- **WHEN** focus is on the artifact tabs and the user presses Left, Right, Home, or End
- **THEN** selection moves within the tabs and only the selected tab is a tab stop

#### Scenario: Delta maps to the accepted capability

- **WHEN** a delta spec for `openspec-panel` renders and that capability is accepted
- **THEN** the delta carries its `ADDED`, `MODIFIED`, `REMOVED`, or `RENAMED` operation and an action that opens the accepted `openspec-panel` capability tab

#### Scenario: Renamed delta keeps its pair

- **WHEN** a delta renames a requirement from `Old name` to `New name` in a file that also carries added requirements
- **THEN** the delta shows the `RENAMED` operation with both names as a from/to pair and still renders the other requirements

### Requirement: Change status, summary, and provenance

Each active change row SHALL show a status (planning, ready to apply, applying, complete, or
archived), task counts, a two-line purpose and last-modified time. `ready-to-apply` MUST require a
current spec-review PASS. The planning status SHALL be a button that fills the finish-plan request
without submitting; other statuses are inert. The detail header SHALL show status, task counts,
purpose, last-modified time and last commit; active rows omit commit facts, archived rows keep
archive facts.

#### Scenario: Planning change

- **WHEN** a change has a proposal but no tasks
- **THEN** its status reads planning in the attention colour, its gutter states a dash, its facts say that tasks are not written yet, and clicking the status fills the composer with the finish-the-plan request

#### Scenario: Plan awaiting spec review

- **WHEN** a change has tasks but none is done and the spec-review admission is not current PASS
- **THEN** its status reads planning, its gutter states `0/14`, and clicking the status fills the composer with the finish-the-plan request

#### Scenario: Ready to apply

- **WHEN** a change has tasks, none is done, and the spec-review admission is current PASS
- **THEN** its status reads ready to apply in the informational colour and its gutter states `0/14`

#### Scenario: Applying

- **WHEN** a change has 4 of 12 tasks done and a current spec-review PASS
- **THEN** its status reads applying and its gutter states `4/12` with no progress bar

#### Scenario: Complete and archived

- **WHEN** a change has all tasks done, and separately when it is archived
- **THEN** the complete status uses the success colour and the archived status uses the neutral archived treatment with its archive date

#### Scenario: Provenance lives in the detail header

- **WHEN** a change was last touched by commit `a841fd33`
- **THEN** its active row shows no commit fact and its detail header shows `a841fd33`, the commit date and the subject on demand

#### Scenario: Narrow panel keeps the facts

- **WHEN** the row renders at the narrowest supported width
- **THEN** the gutter, the facts and the navigation row wrap or stack without horizontal scrolling and without losing a fact

### Requirement: Change-card actions

A change card for an active change SHALL render both actions the panel can perform — `Apply` and
`Archive` — and SHALL enable only the one matching the change's state: `Apply` only while the
change is not complete and its spec-review admission is current PASS, `Archive` once every task is
done. `Apply` before current PASS MUST be disabled and inert with the reason that spec review has
not passed; `Apply` on a complete change states that the change is complete; `Archive` on an
incomplete change states that every task must be complete before archiving. `Apply` SHALL only fill
the `/openspec-apply-change <name>` draft. `Archive` SHALL be the user's authorization: one archive
request, a busy state cleared after success or refusal, and the Host-reported archived address
opened only when one exists. Neither action MUST open the card. The change detail header keeps its
single state-dependent action.

#### Scenario: Apply on a non-complete change fills the draft

- **WHEN** an active change has 4 of 12 tasks done, a current spec-review PASS, and the user activates `Apply` on its card
- **THEN** the composer draft becomes `/openspec-apply-change <name>`, no message is sent, and the card's `Archive` is disabled

#### Scenario: Apply awaits spec review

- **WHEN** an active change has tasks and no current spec-review PASS and the user activates `Apply`
- **THEN** no draft is filled, no message is sent, the control is disabled, and its reason states that spec review has not passed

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
