# Spec Delta

## MODIFIED Requirements

### Requirement: Change list is the default view

Opening the panel SHALL show the requesting session's workspace header with Explore and Propose actions and counted Changes, Specs and Archive segments. Changes SHALL be selected on first open and list every CLI-reported active change, unfinished first. Active rows SHALL appear as soon as ready. Missing Specs and Archive totals SHALL load independently and display `…` until known.

#### Scenario: Default view lists changes

- **WHEN** the workspace reports three active changes and the panel opens
- **THEN** three rows appear in the Changes segment with no click before them

#### Scenario: Header offers the next step

- **WHEN** the root view renders
- **THEN** the header shows Explore and Propose actions beside the workspace summary, and each one fills the composer draft without submitting

#### Scenario: Row carries the decision facts

- **WHEN** an active change has 4 of 12 tasks done and carries a proposal and a design
- **THEN** its row shows the name, the in-progress status, `4/12` in its numeric gutter, the artifact navigation, a two-line purpose, when it was last modified, and no commit fact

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

### Requirement: Designed states and recovery

Every read SHALL distinguish loading, empty, unavailable prerequisite, error and success. A failure MUST identify the cause and next action and offer Retry. Missing CLI, missing local root, timeout and unreadable CLI output MUST be distinguishable. A recoverable background failure SHALL retain and mark the last successful content for the confirmed workspace. Loss of access or a root change MUST clear that content immediately.

#### Scenario: Loading

- **WHEN** the selected segment has no available successful snapshot and its first read has not settled
- **THEN** the panel shows that segment's loading state without a flash of empty content or another segment's rows

#### Scenario: CLI absent

- **WHEN** `openspec` is not on `PATH`
- **THEN** the panel names the prerequisite and how to install it, and the six skills stay available

#### Scenario: Retry after the cause is fixed

- **WHEN** the user retries after installing the CLI or initialising the root
- **THEN** the panel loads content without being reopened

#### Scenario: Narrow panel

- **WHEN** the right sidebar is at its narrowest supported width
- **THEN** rows, tabs, and rendered Markdown remain readable without horizontal scrolling of the panel

#### Scenario: First read fails

- **WHEN** the first read fails and the view has no authorized successful content to show
- **THEN** a full error card identifies the cause, gives the next action and offers Retry

#### Scenario: Background verification fails

- **WHEN** a background read fails for a view that still has authorized content
- **THEN** the panel retains its rows or artifact, filter and scroll position, marks the content as last known, and shows the cause and Retry
- **AND** Retry checks the selected view against its source and clears the error after success

#### Scenario: Access or root changes

- **WHEN** the session loses workspace access or its root changes
- **THEN** the panel immediately clears the prior workspace's content and a late response for the old binding cannot restore it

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

### Requirement: Snapshot paint

After the Host confirms the live session's workspace and root, the panel SHALL paint available successful data for that workspace and view with a refreshing indicator. Readers SHALL share current results and in-flight work for the same version. Writes MUST invalidate affected data. Obsolete responses MUST NOT enter the cache or overwrite a newer display. A retained snapshot alone MUST NOT authorize a named path.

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

- **WHEN** an authorized archive POST succeeds after fresh completion and authorization checks
- **THEN** affected Changes, Archive, Specs and history data are invalidated across sessions of that workspace
- **AND** a pre-archive response cannot restore the removed active row or overwrite the new archive state

#### Scenario: A second session opens on a warm workspace

- **WHEN** a second session opens the same view and its connection confirms the same workspace identity
- **THEN** it can paint that workspace's last successful rows from page memory, including a snapshot older than five seconds
- **AND** before confirmation it shows no cached rows, even for one frame, and its actions and tab addresses belong to the second session

#### Scenario: The page reloads while the Host is warm

- **WHEN** page memory is empty after a reload and the Host has a successful snapshot for the confirmed workspace
- **THEN** the first authorized Host response can supply the rows for paint while their currency is checked

#### Scenario: A second write arrives during verification

- **WHEN** a second write affects the same data while the read for the first write is running
- **THEN** verification covers the second write, and the first read cannot publish an obsolete result to the shared cache or the display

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
