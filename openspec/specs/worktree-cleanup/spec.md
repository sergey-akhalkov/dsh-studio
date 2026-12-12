# worktree-cleanup Specification

## Purpose
Reclaims disk space across every registered workspace and gives the owner one place to see each
worktree's size, merge and working-tree state, review bounded diffs, and safely or explicitly
force-remove checkouts while preserving branches.

## Requirements

### Requirement: Worktree inventory

The Host SHALL list every linked Git worktree of the session workspace with its branch, creation
time, last activity, merge state into the base branch, uncommitted file count, derived status, and the
reason for that status. A detached checkout SHALL be listed with the `detached` status and its
commits. When neither `main` nor a branch of the primary checkout resolves, every worktree SHALL be
listed as `unknown-base` with ancestry unavailable. The primary checkout SHALL NOT be offered as a
removable worktree.

#### Scenario: Inventory names every linked worktree

- **WHEN** the panel opens for a workspace with linked worktrees
- **THEN** each linked worktree appears once with branch, creation time, last activity, and status,
  and the primary checkout is not offered for removal

#### Scenario: No base branch resolves

- **WHEN** the primary checkout is detached and the repository has no `main` branch
- **THEN** the inventory lists every worktree as `unknown-base`, and ancestry-dependent removals are
  refused with that reason

### Requirement: Worktree disk usage

The Host SHALL report a disk size and measurement time for every linked worktree and SHALL NOT report
a partial or failed scan as zero. The panel SHALL aggregate linked sizes per workspace, show the
primary checkout separately, and offer a rescan that retains the last measured value until the new
scan completes. A parent scan SHALL stop at another registered checkout root so every file has one
owner, and a rescan request SHALL start a new measurement for the requested workspace scope.

#### Scenario: Size is measured and timed

- **WHEN** the panel reads a workspace with linked worktrees
- **THEN** each linked row has a size and a measurement time, and the workspace has a linked total

#### Scenario: Scan is incomplete

- **WHEN** a size scan stops at a limit, a permission error, or a protected path
- **THEN** the result is marked partial with the reason, never zero, and the last complete value
  remains visible

#### Scenario: Sizes are aggregated

- **WHEN** the overview opens with several workspaces
- **THEN** each workspace shows its own linked total, and the primary checkout is not included in a
  reclaimable total

#### Scenario: Rescan retains the last value

- **WHEN** the owner starts `Rescan sizes`
- **THEN** the previous sizes remain visible until the new measurement replaces them, and a scan
  starts even when the cache is still fresh

#### Scenario: Nested checkouts are counted once

- **WHEN** one linked checkout contains another registered checkout
- **THEN** the parent scan stops at the child root and the linked total counts each file once

### Requirement: Workspace overview

The panel SHALL show a vertical Workspaces overview for every workspace known to the Host, current
workspace first, with each workspace's linked size and safe/review/in-use counts. The overview SHALL
offer a per-workspace cleanup action and a global review action, and SHALL NOT use horizontal
workspace tabs. The Host SHALL return a Host-issued workspace identifier for each row; opening,
reviewing, and cleaning a retained workspace SHALL use that identifier after its last session ends,
and an unknown identifier SHALL be refused.

#### Scenario: Current workspace is first

- **WHEN** the owner opens `All workspaces`
- **THEN** the current workspace is the first row and every other known workspace follows

#### Scenario: Per-workspace totals

- **WHEN** the overview lists a workspace
- **THEN** its row shows the linked size, linked count, and safe/review/in-use counts

#### Scenario: Many workspaces can be narrowed

- **WHEN** the overview holds more than eight workspaces
- **THEN** a workspace filter is available and the current workspace stays first

#### Scenario: Overview offers both cleanup scopes

- **WHEN** the owner reviews the overview
- **THEN** each workspace row offers `Clean up…` and the header offers a global `Review all…`

#### Scenario: Retained workspace stays addressable

- **WHEN** a workspace's last session ends but the Host retains it
- **THEN** its Host-issued identifier still opens, reviews, and cleans that workspace, while an
  unknown identifier is refused

### Requirement: Safe automatic removal

A sweep SHALL remove a linked worktree only when every commit of its branch is reachable from the base
branch and the checkout has no uncommitted or untracked files. The cleanliness read SHALL request
every untracked path explicitly, so a repository setting such as `status.showUntrackedFiles=no`
cannot hide one, and a timed-out or truncated read SHALL make the worktree unsafe. A populated
submodule SHALL be treated as unsafe, because the top-level status does not expose its contents. A
tracked file marked `assume-unchanged` or `skip-worktree` SHALL be verified against the index before
the read counts as complete; when its content cannot be verified, the worktree is unsafe. The sweep
SHALL re-check every condition immediately before each removal, MUST NOT pass `--force`, and MUST
leave the branch and its commits in place.

#### Scenario: Merged and clean

- **WHEN** a lane worktree is merged into the base branch and `git status` reports nothing
- **THEN** the scheduled sweep removes the checkout and the branch remains

#### Scenario: Unmerged or dirty

- **WHEN** a worktree has commits outside the base branch or any uncommitted file
- **THEN** the sweep keeps it and records the reason in the report

#### Scenario: Repository setting hides untracked files

- **WHEN** the repository sets `status.showUntrackedFiles=no` and the checkout holds an untracked file
- **THEN** the sweep still sees the file, keeps the worktree, and the confirmation names it

#### Scenario: Incomplete status read

- **WHEN** the status command times out or its output is truncated
- **THEN** the worktree is kept and the report names the incomplete read

#### Scenario: Populated submodule

- **WHEN** a merged and clean checkout contains a populated submodule
- **THEN** the sweep keeps it, and a forced delete is refused unless the submodule's files are
  recursively inventoried and fingerprinted

#### Scenario: Flagged tracked file edited

- **WHEN** a tracked file marked `assume-unchanged` differs from the index and its content cannot be
  verified
- **THEN** the worktree is kept and a forced delete is refused

### Requirement: Bounded automatic scope

Automatic removal SHALL be limited to lane worktrees, identified by the `lane-` branch prefix, by
default. The configuration SHALL accept `managed`, `all`, and `off`: `all` also permits manual
worktrees, and `off` disables automatic removal.

#### Scenario: Manual worktree kept by default

- **WHEN** a user-created worktree is merged and clean under the default `managed` scope
- **THEN** the sweep keeps it and the panel offers manual deletion instead

#### Scenario: Owner widens the scope

- **WHEN** the configuration sets `autoRemove` to `all`
- **THEN** any merged and clean linked worktree becomes eligible for automatic removal

#### Scenario: Owner disables automatic removal

- **WHEN** the configuration sets `autoRemove` to `off` and a merged and clean lane worktree exists
- **THEN** the startup and scheduled sweeps keep it, the report names the disabled scope, and no
  `git worktree remove` runs

### Requirement: Idle escalation

The Host SHALL derive last activity from the newest of the branch's last commit and the modification
times of the worktree's changed paths. A worktree that is not safely removable and has no activity for
`staleDays` days SHALL be marked stalled. A sweep MUST NOT remove a stalled worktree; only an explicit
owner action through the panel may delete it. The `minIdleMinutes` window compares the checkout's
creation time with last activity, so a freshly created checkout at an old commit stays advisory-
protected for the window.

#### Scenario: Stalled worktree is reported

- **WHEN** an unmerged worktree has no activity for the configured stale period
- **THEN** it is listed as stalled, the scheduled sweep keeps it, and the report names the stalled
  reason

#### Scenario: Stalled worktree is never deleted automatically

- **WHEN** a scheduled sweep runs while a stalled worktree exists
- **THEN** the worktree remains and the panel offers manual deletion only

### Requirement: Unsafe deletion confirmation

Deleting a worktree that is not safely removable SHALL require explicit confirmation bound to a
Host-computed fingerprint of its head, its branch or detached state, its commits outside the base
branch, and content digests of every changed, staged, and untracked file, computed from a complete
status read. The confirmation SHALL name those commits and files. A confirmed request with a stale
fingerprint SHALL be refused with refreshed details, and only a confirmed unsafe deletion MAY pass
`--force` while the branch MUST remain.

#### Scenario: Unconfirmed unsafe delete refused

- **WHEN** a delete request for an unmerged or dirty worktree has no confirmation
- **THEN** nothing is removed and the refusal names the commits and files that would be lost

#### Scenario: Worktree changed after the confirmation

- **WHEN** a confirmed deletion arrives after the worktree gained another uncommitted file
- **THEN** the Host refuses it, refreshes the confirmation payload, and removes nothing

#### Scenario: Existing file edited after the confirmation

- **WHEN** a confirmed deletion arrives after a file already listed as modified changed content again
  without a new path or commit
- **THEN** the Host refuses it, refreshes the confirmation payload with the new content digest, and
  removes nothing

#### Scenario: Detached after the confirmation

- **WHEN** a confirmed deletion arrives after the checkout detached at the same commit and its branch
  was removed
- **THEN** the Host refuses it, refreshes the confirmation payload, and removes nothing

### Requirement: Persistent sweep report

Every sweep SHALL attempt one report write under the machine-local Host state directory
`~/.dsh-setup/worktree-reports/<stable repository id>/` recording its trigger, time, and the removed,
kept, and failed worktrees with the reason for each, using a Windows-safe timestamp filename. One
store per enrolled Git common directory SHALL be keyed by the canonical common directory and its
filesystem identity, independent of session order and without requiring an OpenSpec ancestor. The
Host SHALL write no report files into a checkout, so no checkout path, junction, or replacement can
redirect publication, pruning, or History reads. It SHALL write and prune only inside that Host-owned
directory after resolving it outside every checkout, refusing an override or junction that lands
inside one, SHALL prune only recognized regular files, and SHALL retain the last 14 reports across
restarts. It SHALL read legacy checkout-local reports read-only without writing or pruning them.
When the repository identity cannot be established, the Host SHALL write and prune nothing
and SHALL expose the report-write failure. A failed write SHALL be logged, SHALL NOT change a removal
decision, and the Host SHALL keep the latest failure in memory for the Host lifetime and expose it
through the `reports` route.

#### Scenario: Report survives a restart

- **WHEN** the Host restarts after a sweep removed a worktree
- **THEN** History still shows that sweep and its reason from the machine-local store

#### Scenario: Repository replaced at the same path

- **WHEN** a different repository occupies the enrolled primary path
- **THEN** the Host refuses that repository's reports and writes or prunes nothing in its store

#### Scenario: Repository identity unavailable

- **WHEN** the Host cannot establish the enrolled common directory's filesystem identity
- **THEN** it writes and prunes no report and surfaces the report-write failure

#### Scenario: Report write fails

- **WHEN** a background sweep's report write fails and an eligible worktree exists
- **THEN** the removal still happens, the failure is logged, and opening the panel later shows the
  failure through the in-memory record

### Requirement: Protected worktrees

Permanent protections MUST refuse every removal, including a confirmed manual delete: the primary
checkout, a checkout under `.agents/worktrees/`, a Git-locked worktree, a workflow review snapshot
under `.dsh/workflows/snapshots/` (detached ones included), a worktree whose canonical directory
contains any other registered worktree or any Git checkout of another repository, protected or not,
including one under an ignored directory, and a worktree in a workspace where an agent is running a
turn in this Host. A turn that starts after a confirmation is issued also refuses the removal. A
containment check that cannot finish SHALL keep the worktree. Advisory protections SHALL block
automatic removal only, leaving the explicit manual path with its confirmation: a checkout inside
the `minIdleMinutes` window and a detached checkout. The sweep SHALL re-evaluate every protection
immediately before each removal. The live-agent signal is the sweeping Host's own view; a turn that
runs in a different Host process is not visible, so a multi-Host setup does not coordinate automatic
removal.

#### Scenario: Live agent protects its workspace

- **WHEN** an agent is running a turn in the workspace and a lane worktree is merged and clean
- **THEN** the sweep keeps it and names the live agent as the reason, and a direct remove request is
  refused even with a confirmation

#### Scenario: Session starts using a planned worktree

- **WHEN** a session starts using a planned worktree after the sweep planned its removal
- **THEN** the removal is skipped and the report names the live session

#### Scenario: Snapshot nested inside a lane worktree

- **WHEN** a merged and clean lane worktree contains a review snapshot under its ignored `.dsh/` tree
- **THEN** the sweep keeps the lane worktree and the report names the contained protected checkout

#### Scenario: Ordinary dirty checkout nested inside a parent

- **WHEN** a merged and clean parent contains an older dirty ordinary linked checkout under an ignored
  directory and `autoRemove` is `all`
- **THEN** the sweep keeps the parent, the child's edited file survives, and a confirmed delete of the
  parent is refused

#### Scenario: Another repository nested under an ignored directory

- **WHEN** a merged and clean parent contains an independent repository's dirty working tree under an
  ignored directory
- **THEN** the sweep keeps the parent, the child's edited file survives, and a confirmed delete of the
  parent is refused

#### Scenario: Confirmation cannot override a permanent protection

- **WHEN** a confirmed delete names a workflow review snapshot, including a detached one
- **THEN** the Host refuses it even with a matching confirmation and removes nothing

#### Scenario: Detached checkout

- **WHEN** a detached checkout has no branch that preserves its commits
- **THEN** a sweep keeps it, and a manual delete requires the unsafe confirmation

### Requirement: Worktrees panel

The plugin SHALL register one right-sidebar tab with a Start-page guide entry and SHALL open it on the
current workspace's Worktrees view by default. The header SHALL expose `All workspaces` and `History`;
the Worktrees view SHALL NOT contain a peer `Report` segment or horizontal workspace tabs. The
primary checkout SHALL be shown as permanently protected.

#### Scenario: Default is the current workspace

- **WHEN** the owner opens the Worktrees tab
- **THEN** the current workspace's cleanup view is shown without a workspace tab strip

#### Scenario: Header navigation

- **WHEN** the owner opens the header
- **THEN** `All workspaces` opens the overview and `History` opens the sweep log

#### Scenario: Primary checkout is protected

- **WHEN** the panel lists the primary checkout
- **THEN** it is visibly protected and has no removal action

### Requirement: Worktree row facts

Each linked worktree row SHALL show its disk size, creation time, merge state, and changed or
untracked file count. A row with commits outside the base branch or changed files SHALL offer
`View changes`; a clean merged row SHALL NOT. An in-use row SHALL be marked and SHALL NOT be
selectable for removal.

#### Scenario: Risky row offers review

- **WHEN** a row has commits outside the base branch or changed files
- **THEN** the row shows those counts and offers `View changes`

#### Scenario: Clean row stays quiet

- **WHEN** a row is merged and clean
- **THEN** it shows the merge and clean facts without a changes action

#### Scenario: In-use row is locked

- **WHEN** an agent is running a turn in the workspace
- **THEN** the row is marked in use, cannot be selected, and has no removal action

### Requirement: Changes review

`View changes` SHALL open a read-only review of the worktree's commits outside the base branch and
its working-tree changes. The review SHALL list files and unified diffs, distinguish staged from
unstaged changes when they differ, cap bytes, lines, and files with a truncation marker, resolve the
path against a fresh inventory, and never write to the checkout. Every filesystem read used for the
review or its fingerprint SHALL stay inside the checkout, including intermediate path components;
an escaping symlink or junction SHALL be refused. The review SHALL return reviewable content even
when no deletion fingerprint can be issued (unknown base, over-limit loss set, or an unverifiable
file) and SHALL mark force delete unavailable in that state. When the complete loss set is verified,
the review SHALL return its fingerprint; a force confirmation SHALL carry that fingerprint, and a
checkout changed since the review SHALL be refused with refreshed details. Fingerprinting SHALL
enforce an input budget before allocating whole files, or stream hashes with bounded concurrency;
when verification cannot finish within that budget, the review SHALL remain readable and force
delete SHALL be disabled.

#### Scenario: Unmerged commit review

- **WHEN** the owner opens the changes of a worktree with commits outside the base branch
- **THEN** the review lists the commits, files, stats, and a unified diff

#### Scenario: Working-tree review

- **WHEN** the worktree has changed or untracked files
- **THEN** the working-tree view lists them and shows their diff, separating staged and unstaged
  content when both exist

#### Scenario: Diff changed after review

- **WHEN** a file changes after the diff is displayed but before the force confirmation
- **THEN** the Host refuses the force request, returns the new fingerprint, and requires a new review

#### Scenario: Large review is bounded

- **WHEN** the diff exceeds the configured limits
- **THEN** the review marks the output truncated and keeps the available content readable

#### Scenario: Stale path is refused

- **WHEN** the requested path is not a linked worktree in a fresh inventory
- **THEN** the Host returns an error and shows no diff

#### Scenario: Detached review is explicit

- **WHEN** the worktree is detached
- **THEN** the review shows its commits and states that no branch preserves them

#### Scenario: Review without a deletion fingerprint

- **WHEN** the base is unknown, the loss set exceeds the fingerprint limit, or a file is unverifiable
- **THEN** the review still shows bounded content, marks force delete unavailable, and issues no
  fingerprint

#### Scenario: Intermediate link is refused

- **WHEN** a changed path reaches outside the checkout through an intermediate symlink or junction
- **THEN** the review reads no external file and reports the path as not reviewable

#### Scenario: Fingerprint budget is exceeded

- **WHEN** changed or untracked binary files exceed the fingerprint input budget while the displayed
  diff remains small
- **THEN** the review stays readable, issues no fingerprint, and marks force delete unavailable

### Requirement: Force delete

From the changes review or a cleanup preview, the owner SHALL be able to force-delete a worktree with
uncommitted changes or commits outside the base branch. The confirmation SHALL name the commits and
files that will be lost and what remains, require an explicit acknowledgement, keep the branch, and
be refused for an in-use worktree. It SHALL state that ignored files are omitted from the listed
loss and will also be deleted. The request SHALL carry the fingerprint returned by the review
when the review issued one; without that fingerprint, force delete SHALL be unavailable, and the Host
SHALL re-read the fingerprint before `--force`.

#### Scenario: Force delete after review

- **WHEN** the owner has reviewed an unsafe worktree, acknowledged the loss, and confirmed
- **THEN** the checkout is removed with `--force` and the branch remains

#### Scenario: In-use force delete is refused

- **WHEN** an agent is running a turn in the workspace
- **THEN** the force action is unavailable and no removal request is sent

#### Scenario: Detached loss is named

- **WHEN** a detached checkout is force-deleted
- **THEN** the confirmation states that no branch keeps its commits

#### Scenario: Ignored files are named

- **WHEN** a manual worktree is force-deleted under the default `managed` scope
- **THEN** the confirmation states that ignored files are omitted from the list and will also be
  deleted

#### Scenario: Fingerprint changed

- **WHEN** the worktree changed after the review
- **THEN** the Host refuses the force request and returns the refreshed commits and files

### Requirement: History

The sweep log SHALL be reachable as `History` in the Worktrees header and SHALL NOT be a peer
segment. History SHALL list recent sweeps with trigger, time, base, and removed/kept/failed reasons,
and SHALL host the `Sweep now` action. A report-write failure SHALL be visible there. History and
`Sweep now` SHALL carry the selected workspace's Host-issued identifier into the `reports` and
`sweep` routes so a retained workspace remains the subject after its last session ends; an unknown
identifier SHALL be refused.

#### Scenario: History shows decisions

- **WHEN** the owner opens History
- **THEN** recent sweeps list their removed, kept, and failed worktrees with the reason for each

#### Scenario: History hosts the manual sweep

- **WHEN** the owner opens History
- **THEN** `Sweep now` is available there and runs the same sweep as the schedule

#### Scenario: History follows the selected workspace

- **WHEN** the owner opens History after selecting a retained workspace
- **THEN** recent reports and `Sweep now` use that workspace's Host-issued identifier, and another
  workspace's checkout is not affected

#### Scenario: Empty or failed history

- **WHEN** no report exists or the latest report write failed
- **THEN** History shows the empty state or the failure without hiding the rest of the panel

### Requirement: Cleanup preview

The panel SHALL present a cleanup preview that selects safe rows by default, leaves review rows
unselected until an explicit action, and disables in-use rows. Selection and selected-size totals
SHALL be based on Host removal eligibility; permanently protected or unverifiable rows SHALL be
disabled even when merged and clean. The preview SHALL state the selected count and total size, name
the loss for review rows, and the Host SHALL re-validate each row and report per-row outcomes.

#### Scenario: Safe rows are preselected

- **WHEN** the owner opens a workspace cleanup preview
- **THEN** merged and clean rows are selected and review rows are not

#### Scenario: Select all removable

- **WHEN** the owner chooses `Select all removable`
- **THEN** review rows are added, the loss is named, and the final action becomes a force delete

#### Scenario: In-use rows are skipped

- **WHEN** the preview contains an in-use row
- **THEN** it cannot be selected and is reported as skipped

#### Scenario: Permanently protected row is disabled

- **WHEN** a merged and clean row is Git-locked or otherwise permanently protected
- **THEN** it cannot be selected, is excluded from the selected size, and is reported as protected

#### Scenario: Bulk removal is partial

- **WHEN** a selected row fails re-validation during a bulk removal
- **THEN** the other rows are still attempted and each outcome is reported

### Requirement: Delete re-validation

A delete request SHALL be checked against a freshly read inventory. The Host MUST apply every
permanent protection before it evaluates any confirmation, MUST refuse an unknown path, a permanently
protected worktree, an ancestry-dependent worktree whose base is unavailable, and an unsafe worktree
without explicit confirmation, and MUST NOT remove any path that is not a linked worktree in that
fresh inventory.

#### Scenario: Unknown path refused

- **WHEN** a delete request names a path that is not a linked worktree in the current inventory
- **THEN** the Host refuses it and removes nothing

#### Scenario: Base unavailable refuses ancestry deletion

- **WHEN** the primary checkout is detached, no base resolves, and a delete needs the commits outside
  the base branch
- **THEN** the Host refuses it and explains that ancestry is unavailable

### Requirement: Configurable sweep schedule

The plugin SHALL register its routes and schedule when the required Host services become available,
not only when the row mounts, and SHALL enumerate the live agents once at mount. A workspace becomes a
sweep target when a live agent first identifies it and SHALL stay a target for the Host lifetime after
that agent ends; a workspace never identified is not swept, and an on-demand sweep for such a
workspace SHALL run once without enrolling it in the automatic schedule. It SHALL sweep at the configured local
time (default 04:00), once shortly after a workspace becomes a target, and on demand from the panel.
Session directories that share a Git common directory SHALL be one sweep with one machine-local
report store per Git common directory, independent of session order. After
each sweep it SHALL recompute the next local calendar occurrence of `sweepAt`, not use a fixed
interval. A
nonexistent local time SHALL move to the first valid local minute after it that day; a repeated local
time SHALL use its first occurrence. Configuration: `staleDays` (default 7), `sweepAt` (default
04:00), `autoRemove` (default `managed`), `minIdleMinutes` (default 15).

#### Scenario: Startup catch-up

- **WHEN** the Host starts after the scheduled time has passed
- **THEN** one sweep runs and its report records the startup trigger

#### Scenario: Startup without a live agent

- **WHEN** the Host starts and a workspace has never been identified by a live agent
- **THEN** no sweep runs for it, and its catch-up runs when the first agent identifies it

#### Scenario: Target persists after the agent ends

- **WHEN** the last agent in a workspace ends and the scheduled time arrives
- **THEN** the sweep still runs for that workspace, so a merged and clean lane can be removed

#### Scenario: Services arrive after mount

- **WHEN** a Web host provides `connection`, `agents`, or `workingDirectory` after the plugin row mounts
- **THEN** the routes and the schedule register once, and the first-session catch-up runs exactly once

#### Scenario: Nonexistent local time

- **WHEN** the local timezone skips the `sweepAt` hour on the next local day
- **THEN** the sweep runs at the first valid local minute after `sweepAt` on that day

#### Scenario: Repeated local time

- **WHEN** the local timezone repeats the `sweepAt` hour on the next local day
- **THEN** the sweep runs at the first occurrence and the following sweep still starts at `sweepAt`

### Requirement: Cached inventory reads

The Host SHALL answer the Worktrees list and the workspace overview from a per-workspace cache of a
display snapshot and a deep snapshot, each with the instant it was produced and at most one refresh in
flight. A request SHALL answer from the newest snapshot, and SHALL start one background refresh when
that snapshot is older than its interval or missing, without waiting for it. A failed refresh SHALL keep
the previous snapshot and SHALL NOT become a route error.

#### Scenario: Warm list answers without a read

- **WHEN** the panel opens a second time for the same workspace
- **THEN** the payload arrives from the stored snapshot and no inventory read runs

#### Scenario: Cold list fills the cache

- **WHEN** no snapshot exists for the workspace
- **THEN** the request performs one display read, answers with `state: cold`, stores the snapshot, and
  starts the first deep refresh

#### Scenario: Stale snapshot refreshes in the background

- **WHEN** the newest display snapshot is 30 s old and the deep snapshot is 5 min old
- **THEN** the request answers from them at once and starts one refresh per stale snapshot

#### Scenario: Background refresh fails

- **WHEN** the deep refresh cannot read the repository
- **THEN** the previous snapshot stays served, the failure is logged, and no route error is returned

### Requirement: Cache state in the list payload

The list payload SHALL report the cache state as `cold`, `fresh`, or `refreshing`, together with the
instant of the display snapshot and of the deep snapshot, the latter being null before the first deep
refresh lands.

#### Scenario: Refreshing is reported

- **WHEN** a request answers from a stale snapshot and starts a background refresh
- **THEN** the payload reports `refreshing` with both snapshot instants

### Requirement: Own registration read for every deep refresh

Every deep refresh SHALL take its own fresh registration read and SHALL re-prove the workspace's
repository identity before reading any checkout facts; a snapshot whose identity changed SHALL be
discarded instead of served.

#### Scenario: Moved checkout is not walked

- **WHEN** a registered checkout moved before a deep refresh and an ordinary directory sits at its old
  path, including when another still-registered checkout contains that old path
- **THEN** the refresh reads no facts, runs no nested walk, and opens no directory at that old path; a
  checkout containing it keeps `deep: false`

#### Scenario: Display refresh lands during the deep identity check

- **WHEN** both snapshots are stale, the request starts both refreshes, and the display refresh
  publishes the new registration while the deep refresh's identity check is delayed
- **THEN** the deep refresh still excludes the old path, opens no directory there, and the containing
  checkout carries `deep: false`

#### Scenario: Only the list snapshot refreshed first

- **WHEN** the list snapshot replaced the registration before the request and the deep snapshot expires
  later, so no current list snapshot names the old path
- **THEN** the deep refresh still excludes that old path, opens no directory there, and the containing
  checkout carries `deep: false`

### Requirement: Inventory cache reuse

`/sizes` and `/overview` SHALL take the checkout list from the cached display snapshot and SHALL NOT
repeat an inventory read for it. `/sizes` SHALL verify each path against a fresh registration read and
SHALL NOT walk a path that is no longer registered. A size measurement SHALL be scoped to the
repository, so the same pathname in another repository neither serves nor retires it.

#### Scenario: Sizes reuse the inventory

- **WHEN** the panel requests sizes for a workspace with a cached display snapshot
- **THEN** the checkout list comes from that snapshot and no second inventory read runs

#### Scenario: Overview reuses the inventories

- **WHEN** the owner opens `All workspaces`
- **THEN** each known workspace's counts come from its cached snapshot and no workspace is read twice

#### Scenario: Moved checkout is dropped

- **WHEN** a cached checkout path is no longer a registered worktree of the repository, including when
  that path is nested inside a checkout the size scan still measures
- **THEN** the size scan does not walk that path nor descend into it from the parent checkout

#### Scenario: Registration changes between the size request's reads

- **WHEN** the size request's first registration read still lists a checkout whose registration changes
  before the walk starts
- **THEN** the walk and its exclusions come from the last verified registration read, so the old path
  is neither measured nor opened

#### Scenario: Two measurements without a list

- **WHEN** a nested path first appears in the size request's verified registration list — registered or
  `prunable` — and its registration then vanishes before the next ordinary measurement, with no list
  snapshot or registration reconciliation naming the old path
- **THEN** both measurements exclude the old path, opening no directory there and counting the same
  parent bytes

#### Scenario: Background reconciliation changes the walk bounds

- **WHEN** the background deep refresh reconciles a changed registration and an ordinary size request
  follows
- **THEN** only the measurements whose walk bounds changed are re-measured, so the parent counts only
  its own files

#### Scenario: Last known only in one record

- **WHEN** a nested path is known only by the last size-verified list, or only by the deep snapshot, and
  its registration then vanishes
- **THEN** reconciliation compares every saved record and the other scanner excludes the old path,
  opening no directory there

#### Scenario: Identity check named a tree the final listing dropped

- **WHEN** the size request's identity check lists a nested tree that the final registration no longer
  has
- **THEN** the size walk and the parent's deep read open no directory there, and the containing tree
  keeps `deep: false`

#### Scenario: Prunable record outlives the deep snapshot

- **WHEN** a registration is prunable, the deep snapshot drops its row, and Git later drops the
  registration entirely
- **THEN** the next walk still excludes the old directory, and `/list` keeps the row hidden until a
  newer registration lists the tree as a working tree

#### Scenario: A detached display row

- **WHEN** the display snapshot of a detached checkout is planned for removal review
- **THEN** the row keeps `detached` with `deep: false` and neither safe nor eligible

#### Scenario: Refreshed confirmation after a turn started

- **WHEN** a refreshed confirmation (or its nested detail) is built and a turn starts during its
  last read
- **THEN** the response drops the confirmation and reports the live-turn refusal

#### Scenario: Late measurement result

- **WHEN** the walk-bounds version changes while a size walk is running
- **THEN** that walk's result is not written to the cache and not served

#### Scenario: Id-addressed size request

- **WHEN** `/sizes` addresses the workspace by its Host-issued id and that check's listing names a nested
  tree the final registration no longer has
- **THEN** the walk opens no directory there and the parent counts only its own files

#### Scenario: A tree moved during the deep read

- **WHEN** the identity check lists a nested tree the deep read's final registration no longer has
- **THEN** the deep read saves it as vanished before publishing, and the next size walk opens no
  directory there

#### Scenario: A queued size walk after a move

- **WHEN** one size request is still walking while another confirms a root vanished
- **THEN** the vanished root's bounds version is invalidated, so the queued walk neither starts that
  root nor writes its result

#### Scenario: lstat cannot confirm absence

- **WHEN** the deep read cannot inspect an excluded path for a reason other than absence
- **THEN** it keeps the exclusion and the containing tree stays `deep: false`

#### Scenario: Prunable first seen by the deep read

- **WHEN** a nested path first becomes `prunable` in the deep read and Git later drops the registration,
  with no size request in between
- **THEN** the record keeps the path and the next walk opens no directory there

#### Scenario: Deep read over a live nested checkout or an absent path

- **WHEN** an exclusion names another repository's currently registered nested checkout, or a path that
  no longer exists on disk
- **THEN** it does not withhold the containing tree's deep facts

#### Scenario: Stale neighbor display read lands during a request

- **WHEN** another repository's display read started before its nested tree moved away, and it completes
  while the parent's size request is between the confirmed exclusion and its walk
- **THEN** the display snapshot does not clear that exclusion, and the request opens no directory there

#### Scenario: Move visible at the final registration check

- **WHEN** the registration changes exactly when the size request proves the repository identity
- **THEN** the walk's roots come from the same final listing the identity proof read, so the old path is
  neither measured nor opened

#### Scenario: Checkout moved into the parent between the reads

- **WHEN** a checkout is registered inside the parent after the request's earlier registration read
- **THEN** the parent's size walk excludes that checkout's root and counts its files once

#### Scenario: List snapshot reset by another removal

- **WHEN** a successful removal of another worktree clears the list snapshot while a moved checkout's
  old path is still only known to that snapshot
- **THEN** the next size walk and deep refresh still exclude the old path and open no directory there

#### Scenario: Final registration marks a path prunable

- **WHEN** a nested path first appears in the size request's final registration already `prunable`
- **THEN** the path is never a walk root and the parent walk never opens or counts its old directory

#### Scenario: Another repository's nested checkout moves away

- **WHEN** a checkout of another saved repository nested inside the measured parent moves to a new path
  and only that repository's list snapshot saw the old one
- **THEN** the parent's size walk excludes the old path before that repository's next list, and after
  the list publishes the new path the parent's deep refresh excludes it too, opening no directory there

#### Scenario: Checkout appears after its target was enrolled

- **WHEN** a repository's checkout is registered after the Host enrolled its target, so only the saved
  display snapshot names it, and it then moves away
- **THEN** reconciling that registration records the old path from the display snapshot, and a parent's
  size walk opens no directory there

#### Scenario: Enrolled repository without a list read

- **WHEN** a repository is enrolled but its list is never opened, a checkout appears nested inside the
  measured parent, and its registration then moves away
- **THEN** reconciling that registration creates the repository's cache record and records the old
  path, so the parent's size walk opens no directory there

#### Scenario: Another repository moves before the parent deep read

- **WHEN** another saved repository's nested checkout moves away and the next request is the parent's
  list, with no size request or list read in between
- **THEN** the parent's deep refresh reconciles that repository's registration first, excludes the old
  path, and the parent row carries `deep: false`

#### Scenario: Another repository's registration is unconfirmed

- **WHEN** another saved repository's nested path is `prunable`, or its registration read fails, before
  the parent's deep refresh
- **THEN** the deep read excludes the whole last known set — including a path named only by that
  repository's display snapshot — and the parent row carries `deep: false` until the check succeeds

#### Scenario: Deep row from another base

- **WHEN** the deep snapshot was measured against a different base commit than the display snapshot
- **THEN** its facts are not merged onto the displayed rows

#### Scenario: Manual sweep resets the list snapshot

- **WHEN** a manual sweep runs after a nested checkout moved and leaves an ordinary directory at its
  old path
- **THEN** the reset keeps the cleared snapshot's paths, and the next size walk excludes the old path

### Requirement: One registration version per response

A response SHALL merge the newest deep facts onto one registration version and show a checkout the deep
snapshot does not cover with `deep: false`, with `/list` and `/overview` returning the same set. A prunable
registration SHALL be a sweep-plan row only: neither route publishes a checkout whose path is no longer a
working tree, and a deep row SHALL NOT replace a display row it does not cover. A newer display snapshot
SHALL contribute its status inventory, so an edit is not hidden.

#### Scenario: New registration during a refresh

- **WHEN** a display snapshot published after a new registration is served while an older deep read is
  still running
- **THEN** the response lists the new checkout with `deep: false`, the overview counts it in the same
  category as the list, and both keep that row after the older deep read lands

### Requirement: Deferred deep inventory reads

The list route SHALL perform only the display read: registration, creation time, branch commit time,
ancestry, the commits outside the base branch, the status inventory, and changed-path activity. It MUST
NOT read flagged files, the submodule index, or the ignored-file listing, and MUST NOT walk the
checkout for nested checkouts. The Host SHALL perform that deep read in the background and inside every
removal decision.

#### Scenario: Display read issues no deep command

- **WHEN** the list route reads a workspace with linked worktrees
- **THEN** no `ls-files -v`, `ls-files -s`, `ls-tree -r -d`, or `ls-files --others --ignored` runs per
  row and no nested-checkout walk runs per row

#### Scenario: Deep snapshot lands

- **WHEN** the background deep read finishes
- **THEN** the next list request returns the same rows with deep facts and the exact safe, review, and
  in-use buckets

### Requirement: Advisory list, authoritative removal

A row without deep facts SHALL carry a flag that distinguishes it and SHALL NOT be reported as safe,
eligible, or confirmable; its reason SHALL name the deferred deep read. Every route that can remove a
checkout SHALL read that checkout completely before acting. An addressed removal request SHALL reach at
most one distinct checkout, while a sweep SHALL re-verify each candidate separately.

#### Scenario: Unverified row is not safe

- **WHEN** a merged and clean checkout has no deep facts yet
- **THEN** its row is not safe, eligible, or confirmable, its reason names the deferred deep read, and
  the row is selectable but never preselected

#### Scenario: Removal reads completely

- **WHEN** the owner removes a row whose facts carry no deep read, or whose deep snapshot is stale
- **THEN** the removal route reads that checkout completely; without a valid confirmation it refuses a
  checkout that is not clean, and a confirmed request is still refused when the fresh read makes the
  checkout unsafe or its fingerprint moved

#### Scenario: Candidate becomes prunable at the final read

- **WHEN** the addressed registration becomes prunable at the last registration read before the removal
  decision
- **THEN** the route refuses it and runs no later command in the old directory

#### Scenario: Turn starts during the fingerprint

- **WHEN** an agent starts a turn while the removal route calculates the candidate fingerprint
- **THEN** the route withholds the confirmation and reports the live-turn refusal

### Requirement: Preview resolves covered rows before the action

The cleanup preview SHALL read every covered row without deep facts completely before the removal action
covers it. A row that read proves safe SHALL stay selected and SHALL be removed without a confirmation
only through the owner's removal action.

#### Scenario: Preview resolves the row first

- **WHEN** the preview covers a row whose facts carry no deep read
- **THEN** the Host reads that row completely, the row stays selected, and no removal runs before the
  owner's action

#### Scenario: Unresolved row stays unselected

- **WHEN** the complete read of a covered row fails
- **THEN** the row is deselected and is not part of the removal request

#### Scenario: Proven-safe row skips the confirmation

- **WHEN** the owner's removal action covers a row whose complete read reports `safe`
- **THEN** the removal runs without a confirmation and no fingerprint, while a clean merged row outside
  the managed scope keeps the confirmation path

### Requirement: Overview classification matches the list

The overview SHALL classify a row without deep facts by the same precedence as the list: a known
permanent protection, an unknown base, or a live turn first, then the review category.

#### Scenario: Overview counts match the list

- **WHEN** the overview lists a workspace whose rows carry no deep facts
- **THEN** a protected or live-blocked row is counted in use and an ordinary merged row in review, as
  the list buckets show them
