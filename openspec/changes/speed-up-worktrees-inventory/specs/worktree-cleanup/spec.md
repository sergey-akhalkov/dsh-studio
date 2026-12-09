## ADDED Requirements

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

A response SHALL merge the newest deep facts onto one registration version. A checkout the deep snapshot
does not cover SHALL be shown with `deep: false`, and `/list` and `/overview` SHALL return the same set.
A prunable registration SHALL be a sweep-plan row only: `/list` and `/overview` SHALL NOT publish a
checkout whose path is no longer a working tree in any cache state, and a deep row without deep facts
SHALL NOT replace the display row it does not cover. A display snapshot newer than the deep snapshot
SHALL contribute its status inventory, so a detected edit is not hidden by older deep facts.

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
