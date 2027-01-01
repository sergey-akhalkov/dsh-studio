# openspec-panel Specification

## Purpose
Gives a workspace's OpenSpec work a native reading surface in the DSH right sidebar: the change list,
each change's planning artifacts, and the accepted capability specs, rendered in place instead of
hunted through a file tree.

## Requirements

### Requirement: Native right-sidebar tab

The plugin SHALL contribute one tab type to the DSH right sidebar through the host's own tab registry and SHALL let the host own the whole frame: chips, docking, split panes, floating windows, fullscreen, close, and refresh. The panel MUST NOT ship its own window, dock, tab strip, or popup, and MUST NOT define a colour, type size, spacing, or control where the shipped component library already provides one. Panel integration MUST NOT contribute a separate client workflow command.

#### Scenario: Contributed as a host tab type

- **WHEN** the Web client loads the plugin and the right-sidebar services exist
- **THEN** the panel opens like a shipped tab, with the host's chip, dock, split, fullscreen, and close

#### Scenario: Inert without the right sidebar

- **WHEN** the host provides no right-sidebar services
- **THEN** no panel is registered and no panel error reaches the user
- **AND** runtime management and optional Host context synchronization remain independent of the Web panel

#### Scenario: House chrome only

- **WHEN** the panel is docked, split, floated, or fullscreened
- **THEN** every frame, control, and focus ring comes from the host, not from the panel

#### Scenario: Discoverable from the Start page

- **WHEN** the right sidebar shows its Start page
- **THEN** an OpenSpec entry there opens the panel in one activation

### Requirement: Change list is the default view

Opening the panel SHALL show the requesting session's workspace header with Explore and Propose
actions and counted Changes, Specs and Archive segments. Changes SHALL be selected on first open and
list every CLI-reported active change, unfinished first. Active rows SHALL appear as soon as ready.
Missing Specs and Archive totals SHALL load independently and display `…` until known.

#### Scenario: Default view lists changes

- **WHEN** the workspace reports three active changes and the panel opens
- **THEN** three rows appear in the Changes segment with no click before them

#### Scenario: Header offers the next step

- **WHEN** the root view renders
- **THEN** the header shows Explore and Propose actions beside the workspace summary, and each one fills the composer draft without submitting

#### Scenario: Row carries the decision facts

- **WHEN** an active change has 4 of 12 tasks done and carries a proposal and a design
- **THEN** its row shows the name, `33%` in its numeric gutter, the artifact navigation, a two-line purpose, when it was last modified, and no commit fact or status label

#### Scenario: Unfinished first

- **WHEN** the workspace reports one complete and two unfinished changes
- **THEN** the two unfinished rows come first

#### Scenario: Empty change list still answers

- **WHEN** the workspace reports no active changes
- **THEN** the segment shows both next-step actions and loads the archived-change and capability totals and the three most recently archived changes, or all available if fewer than three exist

#### Scenario: Counted segments

- **WHEN** the workspace reports two active changes, nineteen capabilities and thirty-four archived changes
- **THEN** the segments read Changes 2, Specs 19 and Archive 34

#### Scenario: Totals arrive with the first list

- **WHEN** Changes opens and the active rows are ready
- **THEN** the rows, workspace summary and known totals appear immediately, with `…` for each unknown total
- **AND** missing totals resolve without opening Specs or Archive, and a confirmed empty family displays `0`

#### Scenario: Cold Changes reads only the active family before paint

- **WHEN** Changes opens without a reusable snapshot
- **THEN** one `openspec list --json` supplies active membership, status and task counts, and only active rows need file facts before paint
- **AND** the first active rows do not wait for `list --all`, `list --specs`, a Git log or an archive walk

#### Scenario: An archive count does not load archive cards

- **WHEN** a nonempty Changes view needs the Archive total
- **THEN** the archived rows reported by `list --all --json` supply the count without loading their cards
- **AND** opening Archive loads the cards for those rows

### Requirement: Capability inventory

A Specs segment of the root view SHALL list the capability specs `openspec list --specs` reports for
the session workspace, each with its requirement count, and choosing one SHALL render that capability's
accepted spec.

#### Scenario: Inventory available from the root view

- **WHEN** the workspace reports nineteen capability specs
- **THEN** the segment lists nineteen entries with requirement counts

#### Scenario: A capability renders

- **WHEN** the user chooses one capability
- **THEN** its accepted spec renders in a capability tab

#### Scenario: No capabilities

- **WHEN** the workspace reports no capability specs
- **THEN** the segment shows an empty state naming the next action

#### Scenario: Rows state purpose and provenance

- **WHEN** a capability row renders and an archived change last touched that capability
- **THEN** the row shows the capability name, its purpose in one line, its requirement count, the archived change name with its archive date and task completion, and the spec file's last commit when available

#### Scenario: Inventory is filterable

- **WHEN** the user types into the Specs filter
- **THEN** only capabilities whose name or purpose contains the text remain, and an empty match states that

### Requirement: One tab per change

Choosing a change row SHALL open that change in its own right-sidebar tab titled with the change name,
and SHALL focus an already open tab for the same change instead of opening a duplicate. Two different
changes MUST be openable at the same time, including side by side in split panes. An archived change
SHALL open the same way from the Archive segment or a capability's History.

#### Scenario: A change opens

- **WHEN** the user chooses the change `add-auth`
- **THEN** a tab titled `add-auth` opens and shows that change

#### Scenario: No duplicate tab

- **WHEN** the user chooses `add-auth` while its tab is already open
- **THEN** the existing tab is focused and no second tab appears

#### Scenario: Two changes at once

- **WHEN** the user opens a second change beside the first
- **THEN** both tabs stay open with their own artifact selection

#### Scenario: An archived change opens

- **WHEN** the user chooses `2026-10-27-add-admin-indicator` from Archive or from a capability's History
- **THEN** one tab titled with that archived name opens read-only, and choosing it again focuses that tab

#### Scenario: Same name in both places

- **WHEN** an active change and an archived change report the same name
- **THEN** each opens its own tab with its own content and neither focuses the other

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

### Requirement: Workspace-scoped reads

Every panel read SHALL resolve the workspace from the session, and no request MUST carry a filesystem
path. Artifact reads MUST stay inside the session workspace's own `openspec/` root and MUST refuse an
active or archived change, a capability, or a history entry the CLI did not report for that workspace.

#### Scenario: Sessions stay scoped

- **WHEN** two sessions live in different workspaces
- **THEN** each panel reads only its own workspace's changes, archived changes, capabilities, and history

#### Scenario: No path from the request

- **WHEN** a request names anything other than a reported change, archived change, or capability and the session
- **THEN** the plugin reads only that session's workspace

#### Scenario: Unreported item refused

- **WHEN** a request names a change or capability the CLI does not report for that workspace
- **THEN** the plugin refuses it instead of reading a file by that name

#### Scenario: Archived and history reads stay inside the root

- **WHEN** the panel reads an archived change or scans archived delta specs for a capability's history
- **THEN** every resolved path stays under the workspace's own `openspec/` root and a symlink escape is refused

#### Scenario: Workspace without a local root

- **WHEN** the workspace has no `openspec/` root of its own
- **THEN** the panel reports that and offers no rows

### Requirement: Designed states and recovery

Every read SHALL distinguish loading, empty, unavailable prerequisites, error, and success. Runtime installation in progress, unavailable selected runtime, runtime or project-configuration error, missing official workflow skill, higher-precedence local override, context conflict or unavailability, missing local root, timeout, and unreadable CLI output MUST have distinguishable causes and guidance rather than being represented as an empty result.

A failure MUST identify its cause and next action and offer Retry. Retry SHALL reobserve or reread the affected state within its existing read bounds without implicitly synchronizing context, initializing a project, installing skills, or authorizing a project write. Any explicit runtime recovery request MUST follow the runtime capability's opt-out and override rules.

A recoverable background failure SHALL retain and mark the last successful content for the confirmed workspace. Loss of access or a root change MUST clear that content immediately.

#### Scenario: Loading

- **WHEN** the selected segment has no available successful snapshot and its first read has not settled
- **THEN** the panel shows that segment's loading state without a flash of empty content or another segment's rows

#### Scenario: Runtime installation is pending

- **WHEN** the runtime manager has no usable selected executable and installation is in progress
- **THEN** the panel identifies installation progress rather than showing an empty project
- **AND** it reports workflow-skill and context availability independently

#### Scenario: CLI absent

- **WHEN** no usable OpenSpec runtime is selected
- **THEN** the panel names the runtime prerequisite and its recovery guidance
- **AND** it does not silently run an ambient global CLI or show another workspace's content

#### Scenario: Runtime or configuration failure

- **WHEN** the selected runtime is unavailable or runtime or project configuration is invalid
- **THEN** the panel identifies the relevant cause, next action, and Retry
- **AND** it does not silently execute an ambient global CLI

#### Scenario: Local root is missing

- **WHEN** the confirmed workspace has no local OpenSpec root
- **THEN** the panel reports the missing root and explicit initialization guidance
- **AND** it does not create the root or show another workspace's data

#### Scenario: Workflow skill is missing

- **WHEN** an official workflow skill is absent from the effective catalog
- **THEN** the panel identifies the affected workflow beside its action
- **AND** it does not represent that absence as runtime failure or an empty change list

#### Scenario: Context conflict or unavailability

- **WHEN** observed context status reports a manual conflict, unsupported configuration, or unavailable synchronization service
- **THEN** the panel identifies the context-specific cause, next action, and Retry
- **AND** it does not overwrite the configuration or claim that the official skill is absent solely because synchronization failed

#### Scenario: Timeout or unreadable output

- **WHEN** a read times out or the selected CLI returns unreadable output
- **THEN** the panel distinguishes the timeout from the output failure and provides the corresponding recovery action and Retry

#### Scenario: Retry after the cause is fixed

- **WHEN** the user retries after repairing the relevant prerequisite
- **THEN** the panel rereads or reobserves the affected state without being reopened
- **AND** context observation remains read-only

#### Scenario: Narrow panel

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** rows, tabs, and rendered Markdown remain readable without horizontal scrolling of the panel

#### Scenario: First read fails

- **WHEN** the first read fails and the view has no authorized successful content to show
- **THEN** a full error card identifies the cause, gives the next action, and offers Retry

#### Scenario: Background verification fails

- **WHEN** a background read fails for a view that still has authorized content
- **THEN** the panel retains its rows or artifact, filter, and scroll position
- **AND** it marks the content as last known and shows the cause and Retry
- **AND** a successful later read clears the error and confirms or replaces the content

#### Scenario: Access or root changes

- **WHEN** the session loses workspace access or its root changes
- **THEN** the panel immediately clears the prior workspace's content and associated workflow and context status
- **AND** a late response for the old binding cannot restore them

### Requirement: Live artifact updates

An open change or capability view SHALL update the affected artifact and dependent progress when its files change. Updates MUST use shipped Host observation, stop with the view, and avoid rereading unrelated changes. Where native directory events are available, the view SHALL discover added and removed delta files. Artifact observation MUST use no polling timer, heartbeat or plugin-owned filesystem watcher.

#### Scenario: The change view observes its artifacts

- **WHEN** `proposal.md`, `design.md`, `tasks.md`, or any delta `specs/<capability>/spec.md` of an open change changes on disk
- **THEN** the shown artifact and the completed/total counts update without reopening the tab

#### Scenario: A delta spec edit updates its artifact

- **WHEN** `openspec/changes/<change>/specs/<capability>/spec.md` changes while that change is open
- **THEN** the Specs artifact shows the new body when that capability is selected

#### Scenario: A capability spec edit updates its tab

- **WHEN** `openspec/specs/<capability>/spec.md` changes while its tab is open
- **THEN** the rendered spec body updates

#### Scenario: No timer when nothing changes

- **WHEN** a view is open and no file changes
- **THEN** no polling request runs for artifacts and no panel-owned watcher is open

#### Scenario: Host without file observation

- **WHEN** the host provides no file resource provider
- **THEN** the view still renders, and the native refresh and the hidden-to-visible re-read still update it

#### Scenario: A delta file appears or disappears

- **WHEN** a native directory event reports creation or deletion of a nested delta in the open change
- **THEN** the available deltas and their observation update, the selected delta shows its current body or missing state, and unrelated changes' files are not reread

#### Scenario: The open task file uses a schema-defined path

- **WHEN** a task file identified by the change's CLI status is saved while its tasks are open
- **THEN** the new text can render before exact progress arrives, and the row and detail share one active CLI list read to confirm the counts

#### Scenario: Leaving the artifact releases observation

- **WHEN** the artifact view is left or unmounted
- **THEN** its subscriptions are released and later events cannot update the departed view

### Requirement: Last-updated fact

Each change and capability view SHALL state when the files it shows were last modified, and that statement MUST stay consistent with the content it shows.

#### Scenario: Last updated follows the content

- **WHEN** a change or capability view renders, and later its content changes on disk
- **THEN** it states when the shown files were last modified, and that statement advances with the content

#### Scenario: Verification does not change the displayed file time

- **WHEN** the view reopens on a snapshot, background verification fails, or an older response arrives after a newer file version
- **THEN** the modification time stays with the displayed file version, and neither the verification time nor an obsolete modification time replaces it

### Requirement: Bundle integration

The panel SHALL ship inside the existing `@dsh-studio/plugin-openspec` package and its single bundle row, with no new package, row, market entry, or install script. Runtime-management and context-management dependencies MAY ship in that package. The DSH client component library MUST be consumed as a host-provided external module. Generated setup files MUST carry the panel, and browsing MUST add no prompt text or model tokens.

#### Scenario: One package and row

- **WHEN** the repository is validated
- **THEN** the panel still mounts through its existing package and single bundle row
- **AND** required runtime-management and context-management dependencies are declared and included in generated setup delivery

#### Scenario: One row, no new runtime dependency

- **WHEN** the repository is validated
- **THEN** the package still mounts through its single row and adds no new package, row, market entry, or install script

#### Scenario: Generated setup carries the panel

- **WHEN** the setup bundle is regenerated
- **THEN** the vendored package includes the panel and generated-file consistency checks pass

#### Scenario: No model surface

- **WHEN** the user browses changes, capabilities, artifacts, or diagnostic status
- **THEN** no message, prompt text, or model token is produced
- **AND** browsing does not load guidance into a model prompt

#### Scenario: Plugin settings rulebook preserves the sidebar

- **WHEN** the user opens the OpenSpec plugin row's configure page
- **THEN** the existing package renders the rulebook defined by `openspec-skills` without replacing or changing the right-sidebar panel
- **AND** the settings page adds no package, bundle row, install script, or model prompt text and cannot invoke panel draft or Archive actions

### Requirement: Remembered root segment

After the user views a root segment other than Changes, leaving a change or capability tab and
returning to the OpenSpec root SHALL restore that segment for the same session. A first open in a
fresh session SHALL start on Changes.

#### Scenario: Return from a capability restores Specs

- **WHEN** the user opens a capability from Specs and then returns to the OpenSpec root
- **THEN** the Specs segment is shown, not Changes

#### Scenario: Return from an archived change restores Archive

- **WHEN** the user opens an archived change from Archive and then returns to the OpenSpec root
- **THEN** the Archive segment is shown, not Changes

#### Scenario: Fresh session starts on Changes

- **WHEN** the panel opens in a session that has not viewed the panel
- **THEN** the Changes segment is selected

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

### Requirement: Archived changes are browsable

The Archive segment SHALL list archived changes newest first with archive date, task completion, a
one-line purpose, and the last commit when available, SHALL offer a text filter, and SHALL open an
archived change in its own read-only tab. A workspace with no archived changes MUST show an empty
state.

#### Scenario: Archive lists closed work

- **WHEN** the workspace reports thirty-four archived changes
- **THEN** the segment lists them newest first with date, task completion, purpose and commit

#### Scenario: Archive is filterable

- **WHEN** the user types into the Archive filter
- **THEN** only changes whose name or purpose contains the text remain

#### Scenario: Archived change opens read-only

- **WHEN** the user chooses an archived change
- **THEN** its proposal, design, delta specs and tasks are readable and no action edits or reopens it

#### Scenario: Empty archive

- **WHEN** the workspace reports no archived changes
- **THEN** the segment explains that archiving a completed change makes it appear there

### Requirement: Specification history

A capability view SHALL offer a History tab listing, newest first, every archived change whose delta
specs include that capability, each row stating the archive date, the change's task completion and its
last commit. Choosing a row SHALL open that archived change in its own tab. A capability with no
archived producer MUST show an empty history state naming that.

#### Scenario: History lists producing changes

- **WHEN** three archived changes carried a delta spec for `admin-indicator`
- **THEN** History lists those three newest first with date, `5/5` tasks, and commit

#### Scenario: History row opens the change

- **WHEN** the user chooses the `2026-10-27-add-admin-indicator` history row
- **THEN** that archived change opens in its own tab with its proposal, design, delta spec and tasks

#### Scenario: No history

- **WHEN** a capability was synced without an archived change
- **THEN** History states that no archived change produced it

### Requirement: Structured requirement rendering

Capability and delta requirement lists SHALL render one card per requirement from the CLI's structured
requirement data, with the requirement name, its text with `SHALL` and `MUST` visually marked, and one
labelled block per scenario with its `WHEN` and `THEN` steps marked. Inline code MUST remain code. A
specification with more than twelve requirements SHALL offer a text filter.

#### Scenario: One card per requirement

- **WHEN** a capability reports ten requirements
- **THEN** ten separated cards render, each headed by its requirement name

#### Scenario: Normative keywords stand out

- **WHEN** a requirement text contains `SHALL`, `MUST`, or `MUST NOT`
- **THEN** those words are visually marked without changing their text or meaning

#### Scenario: Scenario steps are labelled

- **WHEN** a requirement carries a scenario written as WHEN/THEN bullets
- **THEN** the scenario renders as one block with its conditions and outcomes distinctly marked

#### Scenario: Inline code survives

- **WHEN** requirement text contains backticked code such as `administrator`
- **THEN** the code renders as code, not as literal backticks

#### Scenario: Long specifications can be filtered

- **WHEN** a specification has more than twelve requirements
- **THEN** a filter narrows the cards by requirement name or text and states when nothing matches

### Requirement: Task checklist rendering

The Tasks artifact of an active or archived change SHALL render a checklist grouped by the tasks
file's sections, marking done and pending tasks, with per-group completed and total counts and the
overall progress, instead of the raw Markdown file.

#### Scenario: Tasks are grouped

- **WHEN** `tasks.md` has three sections of tasks
- **THEN** the checklist renders three labelled groups with their tasks

#### Scenario: Group progress

- **WHEN** the second group has three of four tasks done
- **THEN** that group's header states `3/4` and marks the pending task as not done

#### Scenario: Counts match the CLI

- **WHEN** a tasks file contains `* [x] done`, `1. [ ] pending`, and `- [X] also done`
- **THEN** the checklist marks exactly two of three tasks done and the overall progress says `2/3`, matching `openspec list`

#### Scenario: No tasks written

- **WHEN** the change has no tasks file
- **THEN** the Tasks tab states that tasks are not written yet

### Requirement: Commit provenance facts

For a change directory or a capability spec file the panel SHALL show the last commit's short hash,
date, and subject when the workspace is a git repository and git is available. When git or the
repository is absent the panel MUST omit commit facts and keep every other view working; it MUST NOT
block a read on git.

#### Scenario: Commit facts appear

- **WHEN** a capability spec file was last changed in commit `7e87448`
- **THEN** its row and detail state `7e87448`, the commit date, and the subject on demand

#### Scenario: No repository

- **WHEN** the workspace is not a git repository
- **THEN** rows and details render without commit facts and no error is shown

#### Scenario: Git is unavailable

- **WHEN** git is not installed or the git call fails
- **THEN** the panel renders the same rows and details without commit facts

### Requirement: Visual hierarchy and theme conformance

The panel SHALL separate content into visually distinct tiers using the shipped primitives and design
tokens: a page title, grouped section labels, a card surface with a hairline edge for each change and
requirement, semantic progress colours, completion percentages in a numeric gutter on change rows,
and commit icons. It MUST NOT introduce a literal colour, font size, or
spacing value where a design token exists, and every interactive row MUST keep the host focus ring.

#### Scenario: Status colours carry meaning

- **WHEN** a gutter renders an in-progress, complete, or task-less change
- **THEN** its percentage uses the informational, success, or tertiary label token respectively

#### Scenario: Cards separate dense content

- **WHEN** a change list, requirement list, or task list renders
- **THEN** each item is a separate hairline card with its own padding and a heading tier above its supporting facts

#### Scenario: Progress is a count, not a bar

- **WHEN** a change row renders task progress
- **THEN** it states the floored percentage in the gutter and draws no tracking bar on the row

#### Scenario: Narrow width stays readable

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** a card, its metadata and its controls stay inside the panel without horizontal scrolling

#### Scenario: Theme changes adapt

- **WHEN** the host switches between light and dark appearance
- **THEN** every panel surface, label, edge, and progress colour follows the theme without a panel-specific colour value

#### Scenario: Keyboard focus stays visible

- **WHEN** the user reaches a row or action by keyboard
- **THEN** the host focus ring is visible and the row activates with Enter or Space

### Requirement: Live change list

The visible Changes segment SHALL use shipped Host observation to update affected active rows and discover membership changes where native directory events are available. It MUST stop its subscriptions on leave or unmount and MUST NOT observe archived rows, poll the list or install a filesystem watcher. The separate review-liveness timer MUST stop when hidden or unmounted. A settled review MAY trigger one debounced read of the affected row.

#### Scenario: The change list observes its rows

- **WHEN** `proposal.md`, `design.md`, `tasks.md`, or any delta `specs/<capability>/spec.md` of an active change changes on disk while the Changes segment is shown
- **THEN** that row's status, completed and total task counts, purpose, requirement count, and last-modified fact reflect the change without reopening the tab or rereading unrelated rows' files

#### Scenario: A delta spec edit reaches its row

- **WHEN** a delta spec of an active change changes while the Changes segment is shown
- **THEN** one debounced update refreshes that row's delta and requirement facts

#### Scenario: Archived rows are not observed

- **WHEN** any file of an archived change changes on disk
- **THEN** the Changes segment opens no watch for that row and schedules no re-read from it

#### Scenario: An archived change leaves the list

- **WHEN** an active change is moved into the archive and native directory events cover the move
- **THEN** the visible Changes segment reconciles active CLI membership and removes the row without a manual refresh

#### Scenario: A new change needs a refresh

- **WHEN** a change is created while Changes is shown and the Host cannot deliver directory membership events
- **THEN** the change appears after native Refresh or a hidden-to-visible source check confirms its name

#### Scenario: No timer while the list is idle

- **WHEN** the Changes segment is open and no observed file changes
- **THEN** no change-list polling request runs and no panel-owned watcher is open

#### Scenario: Review liveness may poll

- **WHEN** the Changes segment or a change view is open and a review of one of its changes is live
- **THEN** the separate four-second review-liveness read runs while visible, and the timer itself does not reread the change list

#### Scenario: A settled verdict refreshes once

- **WHEN** a previously observed live review settles and no artifact file changed
- **THEN** the panel performs one debounced change-list read scoped to the affected row and shows the settled verdict without a manual refresh

#### Scenario: Host without file observation

- **WHEN** the host provides no file resource provider
- **THEN** the list still renders, and the native refresh and the hidden-to-visible re-read still update it

#### Scenario: Both sessions discover a change or rename

- **WHEN** two sessions show Changes for one workspace and a native directory event reports a change created or renamed there
- **THEN** both lists reflect the current CLI-confirmed names, and neither uses a new directory name to construct an item path before confirmation

#### Scenario: A new delta reaches its row

- **WHEN** native directory observation reports a delta added to or removed from an active change
- **THEN** the owning row updates its delta and requirement facts and its known file subscriptions without scanning neighboring changes

#### Scenario: A burst of writes reconciles the affected rows

- **WHEN** several observed files are saved before reconciliation starts
- **THEN** one debounced reconciliation covers the affected changes and shares any required active CLI list read with an open detail

#### Scenario: Leaving Changes releases its subscriptions

- **WHEN** the user leaves Changes or unmounts its body
- **THEN** that view releases its subscriptions and stops scheduling row reads, and another session's visible view continues observing independently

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

### Requirement: Change card gutter

A change card SHALL render a fixed-width completion gutter separated from the body by a hairline.
The gutter SHALL state the floored percentage of completed tasks without a visible label, or a
dash when no tasks are written; it SHALL expose exact completed/total counts to hover and
assistive technology, with the visible percentage hidden from assistive technology. It MUST NOT
render a review count, badge, status dot or tracking bar; it states task completion, not archive
eligibility.

#### Scenario: Counts lead the row

- **WHEN** an active change reports 3 of 12 tasks done
- **THEN** its gutter states `25%` without a visible label, its title and screen-reader text name `3/12 tasks`, and the body states the name, purpose and navigation

#### Scenario: No tasks written

- **WHEN** an active change has a proposal but no tasks file
- **THEN** the gutter states a dash and the facts row states that no tasks are written beside `Finish plan`

#### Scenario: Readiness from two counts

- **WHEN** an active change has 9 tasks and 6 are checked
- **THEN** the gutter reads `66%` with `6/9 tasks` in its title and shows no review count

#### Scenario: Rounding never reports completion

- **WHEN** a change has 199 of 200 tasks done
- **THEN** its gutter states `99%`, never `100%` before every task is checked

#### Scenario: Fully implemented and reviewed

- **WHEN** every task in a 9-task change is checked
- **THEN** the gutter states `100%` in the success colour and shows no reviewed-by-AI line

#### Scenario: Readiness is not archive eligibility

- **WHEN** every task is checked
- **THEN** the gutter shows `100%`, while archive still requires the ordinary completed-task and Host checks

#### Scenario: No task-review state

- **WHEN** no Workflows review state exists for the change
- **THEN** the gutter always shows the completion percentage without a review status

#### Scenario: Uniform facts spacing

- **WHEN** two cards render different task percentages and actions
- **THEN** the gap between any two facts is the same, because no item reserves a fixed column

#### Scenario: Counts track task changes

- **WHEN** a task checkbox changes in `tasks.md`
- **THEN** the gutter shows the new completion percentage without a review status

#### Scenario: No review state

- **WHEN** a change has committed review records under `openspec/changes/<name>/reviews/`
- **THEN** the gutter still shows only the completion percentage and no review status

### Requirement: Change card body

The body of an active change card SHALL state, in order, the name with its last-modified time, the
proposal's Why purpose clamped to two lines, an optional repair row only while tasks are not
written, and one navigation row with artifact entries beside the actions. It MUST NOT render a
status row or dot, and the `tasks` entry SHALL show the total task count when tasks exist. An
archived card SHALL state the name, time, purpose, artifacts and last commit, with no status row
and no actions.

#### Scenario: Purpose stays short

- **WHEN** a proposal's Why runs longer than two lines of the body at the current width
- **THEN** the purpose shows two lines with a trailing ellipsis and the full text on demand

#### Scenario: Navigation row

- **WHEN** an active change carries a proposal, a design, delta spec requirements and tasks
- **THEN** one navigation row lists those artifacts beside the card's actions, the tasks entry shows `tasks N`, and choosing an entry opens that artifact

#### Scenario: Archived row keeps its history layout

- **WHEN** a card renders an archived change in the `Archive` segment or in the empty-state recents
- **THEN** it uses the same gutter and navigation rows, shows its last commit where the actions sit, renders no status row, and offers no action and no review state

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

### Requirement: Official workflow availability guidance

The panel SHALL observationally report the effective provenance of official `openspec-explore`, `openspec-propose`, and `openspec-apply-change`, distinguishing available, missing, and locally overridden workflows without changing resolution. Missing-skill guidance SHALL explain explicit upstream setup; runtime, skill, and context states remain independent.

#### Scenario: Official skills available

- **WHEN** effective resolution selects the official Explore, Propose, or Apply skill
- **THEN** the panel reports the corresponding workflow as available
- **AND** it preserves that workflow's literal composer draft

#### Scenario: Official skill absent

- **WHEN** a required workflow skill is absent from the effective catalog
- **THEN** the panel explains the upstream setup requirement beside the relevant action
- **AND** browsing and otherwise eligible guarded Archive remain available

#### Scenario: Higher-precedence local override

- **WHEN** a local skill overrides an official workflow
- **THEN** the panel identifies the override and its effective provenance
- **AND** it neither changes precedence nor claims that the official workflow policy controls the override

#### Scenario: Draft inserted without setup

- **WHEN** the user activates a workflow draft action while its official skill is missing or overridden
- **THEN** the documented literal draft can be inserted without submission
- **AND** the panel performs no project setup, skill installation, or context synchronization

#### Scenario: Explore handoff remains consistent

- **WHEN** the panel offers Explore alongside the dependency dashboard's existing Explore handoff
- **THEN** both entry points retain `/openspec-explore`
- **AND** this panel change does not alter the dashboard's prompt-handoff behavior

### Requirement: Observational runtime and context diagnostics

The panel SHALL display the selected runtime's identity, availability, lifecycle, and recovery or exposure warnings, and separately the workspace context status `not-checked`, `updated`, `unchanged`, `skipped`, `error`, or `unavailable`. Observation and Retry MUST NOT trigger context validation or writes.

#### Scenario: Context has not been checked

- **WHEN** the current workspace has no synchronization result
- **THEN** the panel displays `not-checked`
- **AND** opening the panel does not initiate synchronization

#### Scenario: Context status changes independently

- **WHEN** an eligible Host pre-step completes context synchronization
- **THEN** the panel can display the resulting status on its next observation
- **AND** receiving that status does not trigger another synchronization

#### Scenario: Manual conflict is reported

- **WHEN** context metadata reports a manually edited or unowned managed block
- **THEN** the panel identifies the conflict and its next action
- **AND** neither browsing nor Retry overwrites the configuration

#### Scenario: Runtime and context outcomes differ

- **WHEN** the runtime is unavailable but context synchronization succeeded, or the runtime is usable but context synchronization failed
- **THEN** the panel presents both outcomes independently
- **AND** it does not collapse them into one success or failure state

### Requirement: Runtime warning does not erase usable content

The panel SHALL distinguish failed background runtime updates and DSH child-environment exposure warnings from failure of its selected absolute executable. A usable runtime MUST continue serving reads while warnings identify the cause and recovery action. A different external CLI version alone MUST NOT be presented as a runtime failure.

#### Scenario: Update failure with last-good executable

- **WHEN** runtime refresh fails but the selected executable still serves valid reads
- **THEN** the panel keeps its successful content available and reports the update warning without presenting total CLI unavailability

#### Scenario: DSH command exposure warning

- **WHEN** the selected executable serves valid reads but managed command exposure to a DSH launcher fails
- **THEN** the panel keeps its usable content and distinguishes the launcher limitation from panel runtime availability

#### Scenario: Existing shell retains an older version

- **WHEN** a DSH terminal predates runtime readiness or a successful runtime update
- **THEN** guidance explains that newly launched DSH children inherit the current Host-process PATH contribution
- **AND** it does not claim that the existing shell's environment changed

#### Scenario: External version differs

- **WHEN** an external terminal still resolves the existing npm CLI while the panel uses the private runtime
- **THEN** that expected coexistence does not produce an installation failure or require persistent PATH or shell-profile changes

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
