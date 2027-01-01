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

- **WHEN** the user activates Archive for an active change, including a completed change
- **THEN** the panel only fills `/openspec-archive-change <name>` in the composer without
  submitting it, and does not request Host archive authorization or run an archive operation
- **AND** no project data changes

#### Scenario: Archive is ineligible

- **WHEN** a change is archived or a former direct archive request is sent
- **THEN** no archive action is offered, no archive route exists, and nothing is mutated

#### Scenario: Archive fills the draft

- **WHEN** the user activates the archive action on an active change named `add-auth`, including
  when some tasks remain unchecked
- **THEN** the composer draft becomes `/openspec-archive-change add-auth`, no message is sent, and
  no archive request or project mutation occurs

### Requirement: Change-card actions

A change card for an active change SHALL render `Apply` and `Archive` actions. `Apply` SHALL be
enabled only while the change is not complete and its spec-review admission is current PASS, and
SHALL fill `/openspec-apply-change <name>`.
`Archive` SHALL be enabled for every active change and SHALL fill
`/openspec-archive-change <name>`. Both actions MUST only fill composer drafts without submitting
and MUST NOT open the card. A disabled action MUST be inert and state its reason: `Apply` on a
complete change states that the change is complete. The detail header SHALL render the same draft
actions for active changes; archived changes offer neither action.

#### Scenario: Apply on a non-complete change fills the draft

- **WHEN** an active change has 4 of 12 tasks done with current spec-review PASS and the user activates `Apply` on its card
- **THEN** the composer draft becomes `/openspec-apply-change <name>`, no message is sent, and the
  card's `Archive` remains enabled as a draft action

#### Scenario: Apply awaits spec review

- **WHEN** an active change has tasks and no current spec-review PASS and the user activates `Apply`
- **THEN** no draft is filled, no message is sent, the control is disabled, and its reason states that spec review has not passed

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
- **THEN** the next change-list read no longer lists the change under `Changes` and the
  `Archive` segment lists it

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

### Requirement: Snapshot paint

After the Host confirms the live session's workspace and root, the panel SHALL paint successful
data with a refreshing indicator. Readers SHALL share current results and in-flight work per
version. Obsolete responses MUST NOT enter the cache or overwrite newer display, and a retained
snapshot MUST NOT authorize a path. External file changes appear through fresh reads on
observation, open, Refresh or Retry.

#### Scenario: Reopening the panel paints at once

- **WHEN** the panel reopens with a successful snapshot for its confirmed workspace and view
- **THEN** the rows are usable with the refreshing indicator before verification finishes, and the indicator clears when the displayed version is confirmed or replaced

#### Scenario: A fresh view has nothing to paint

- **WHEN** neither page memory nor the first authorized Host response has a successful snapshot for the selected view
- **THEN** the panel shows its loading line until the first read settles

#### Scenario: A watched file change reads fresh

- **WHEN** an observed proposal, design, tasks, or delta spec file of an active row changes
- **THEN** the list and detail may share one read started after that write, and a result from before the write cannot satisfy verification

#### Scenario: A router read inside the window reuses the last result

- **WHEN** a second authorized reader requests the same data while its version is verified current
- **THEN** the Host serves the successful result or joins the read for that version without starting another OpenSpec CLI call

#### Scenario: The archive action clears the snapshot

- **WHEN** an archive PR is merged outside the panel or files change on disk and the workspace version advances
- **THEN** affected Changes, Archive, Specs and history data use the new version across sessions of that workspace
- **AND** a response started before the change cannot restore the removed active row or overwrite the new archive state

#### Scenario: A second session opens on a warm workspace

- **WHEN** a second session opens the same view and its connection confirms the same workspace identity
- **THEN** it can paint that workspace's last successful rows from page memory, including a snapshot older than five seconds
- **AND** before confirmation it shows no cached rows, even for one frame, and its actions and tab addresses belong to the second session

#### Scenario: The page reloads while the Host is warm

- **WHEN** page memory is empty after a reload and the Host has a successful snapshot for the confirmed workspace
- **THEN** the first authorized Host response can supply the rows for paint while their currency is checked

#### Scenario: A second write arrives during verification

- **WHEN** a second external file change affects the same data while the read for the first change is running
- **THEN** verification covers the second change, and the first read cannot publish an obsolete result to the shared cache or the display

#### Scenario: A background read fails

- **WHEN** verification of a painted snapshot fails while the workspace binding remains valid
- **THEN** the failure is not stored as a successful snapshot, the last successful content remains marked with the cause and Retry, and a later verification can replace it

#### Scenario: Observation starts or resumes

- **WHEN** subscriptions become ready after the initial read and the provider cannot prove continuity
- **THEN** one reconciliation covers writes in the gap
- **AND** a later return with continuous observation and matching versions starts no CLI call, while a return after lost observation rechecks the affected source and family membership

#### Scenario: Manual Refresh forces verification

- **WHEN** the user invokes native Refresh or Retry on a view with cached data
- **THEN** the selected view is checked against its source even if the cached version was previously current

#### Scenario: Detail membership belongs to a workspace and family

- **WHEN** an active or archived detail opens
- **THEN** it reuses current CLI membership for its confirmed workspace and requested family, or obtains it from `list --json` for active changes or `list --all --json` for archived changes
- **AND** it refuses an unreported name, a name reported only in the other family, or an escaping path before reading the item

#### Scenario: The requested detail renders before unrelated work

- **WHEN** membership and containment are confirmed and the header and requested artifact are ready
- **THEN** the panel renders them without waiting for unrelated artifacts, structured deltas, task-path discovery or Git provenance

#### Scenario: Accepted spec text is independent of history

- **WHEN** a user opens a capability reported by the current Specs inventory
- **THEN** its count, inventory entry and name check reuse the same CLI inventory, and the accepted text can render before its archive history is loaded

### Requirement: Selected runtime for every CLI operation

Every panel CLI read operation SHALL acquire and use one immutable selection of the runtime
manager's absolute executable, including membership, status, spec and detail reads. Successful
selection changes MUST invalidate affected CLI verification. Responses from an obsolete runtime
generation MUST NOT become current cached results or verify the new generation. The panel
launches no project-writing CLI operation.

#### Scenario: Global npm copy coexists

- **WHEN** the global npm OpenSpec 1.15.0 installation coexists with a usable private managed runtime
- **THEN** panel reads use the selected absolute executable
- **AND** external command resolution and npm files remain unchanged

#### Scenario: DSH shell resolves another copy

- **WHEN** an existing or customized DSH shell resolves a different OpenSpec command
- **THEN** panel operations continue to use their selected absolute executable independently of that shell's PATH

#### Scenario: Runtime changes during a read

- **WHEN** a new validated executable replaces the selection while an earlier read is in flight
- **THEN** the earlier result cannot mark the new runtime generation verified
- **AND** affected views reconcile using the new selection

#### Scenario: Runtime changes during Archive

- **WHEN** runtime selection changes while the panel is idle or a read is pending
- **THEN** no project-writing CLI command is started or duplicated
- **AND** only read verification is invalidated

### Requirement: Preserved browsing and snapshot behavior

The panel SHALL preserve segment browsing, artifact and task views, review presentation, history,
provenance, live updates, visual language, and workspace-confirmed snapshots. Readers SHALL share
current results per workspace, view, source version, and runtime generation; obsolete or unstored
responses MUST NOT restore cleared or newer content. The panel has no project-write operations;
external archive and spec updates appear through fresh reads and observation.

#### Scenario: Reopening with confirmed content

- **WHEN** the panel reopens with a successful snapshot for its confirmed workspace and view
- **THEN** it can paint that content with a refreshing indicator while currency is checked
- **AND** unrelated views and workspaces contribute no rows

#### Scenario: Access has not been confirmed

- **WHEN** a session has not yet confirmed its workspace and root
- **THEN** the panel shows no cached workspace content, even briefly

#### Scenario: Recoverable background read failure

- **WHEN** verification fails while the workspace binding remains valid
- **THEN** the last successful content stays visible and marked as last known
- **AND** the failure is not stored as a successful snapshot

#### Scenario: Authorized Archive invalidates snapshots

- **WHEN** an archive PR merge or spec sync changes files outside the panel and the affected view is reopened, focused, refreshed, or covered by live observation
- **THEN** reads use the new workspace version and update Changes, Archive, Specs, and history data
- **AND** a pre-change response cannot restore the removed active row or overwrite newer state

#### Scenario: Root changes with a read in flight

- **WHEN** the workspace root changes while an earlier read is pending
- **THEN** prior content is cleared immediately
- **AND** the late result cannot repopulate the display or authorize an old path

## ADDED Requirements

### Requirement: Three-PR lifecycle copy

The OpenSpec life line SHALL describe archive completion as the command-driven third PR and MUST
NOT present Archive as an available direct panel mutation. Its Done-Done status SHALL state
confirmed schema-1 facts without asserting a specific PR count, so historical two-PR records remain
truthful.

#### Scenario: Done-Done wording names confirmed facts

- **WHEN** the life line renders the Done-Done status
- **THEN** the status states implementation merged, release confirmed, specs synced and archived
  change, without claiming a specific number of PRs

#### Scenario: Historical two-PR record stays truthful

- **WHEN** an archived change with a schema-1 record from the previous two-PR cycle renders the
  Done-Done status
- **THEN** it shows the neutral confirmed-facts copy without a false three-PR claim

#### Scenario: Archive guidance replaces panel mutation wording

- **WHEN** the life line explains the remaining archive step for an active change
- **THEN** it refers to the archive command and third PR, not to a direct panel Archive write
