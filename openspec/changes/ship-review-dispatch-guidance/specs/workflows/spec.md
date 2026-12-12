# Spec Delta

## MODIFIED Requirements

### Requirement: Review overlap in the apply loop

The documented apply loop SHALL start a lane review when any task of the lane is checked
and SHALL start every due lane in parallel. For an explicit wave of due reviews, the
shipped task-lane guidance SHALL direct one
`workflows(action: "start", all: true)` call per calling session and workspace, without
`definitionId`, `change`, `task`, or `section`. It MUST NOT defer an eligible review to
accumulate a larger wave. It SHALL preserve the individual start form for a deliberately
targeted unit or fresh round.

The guidance SHALL direct a lane's task or section review to start from a session rooted
in that lane's own worktree before merge. It SHALL distinguish the originating worktree's
local run and review records from the engine-produced portable task approvals that MUST
be committed with the lane and carried through the merge. The integration review SHALL
remain an independent obligation on the combined revision.

The apply loop SHALL allow work on another lane while a review runs on a frozen snapshot.
When the run falls back to live worktree inputs, a write can invalidate the verdict, so
the guidance MUST require restoring snapshot support and re-running or deferring writes
until settlement without a blocking sleep. The waiting close SHALL end the turn for the
verdict. The record MUST be collected before the turn reaches final completion and before
archive, so a waiting close is the one intermediate close allowed while a review is live.

#### Scenario: Parallel lanes proceed

- **WHEN** several lanes have checked tasks without a current `PASS`
- **THEN** the guidance starts every lane review together and permits work on a lane whose review is not running

#### Scenario: A wave shares one calling workspace

- **WHEN** several review units are due for the calling session in one workspace
- **THEN** the guidance directs one `workflows(action: "start", all: true)` call with no definition, change, task, or section selector
- **AND** it directs inspection of the batch outcomes without restarting a unit reported `already live`

#### Scenario: A task becomes eligible before other lanes finish

- **WHEN** checking a task makes its lane due while other lanes still have unchecked work
- **THEN** the guidance directs immediate review dispatch without waiting for another lane to become due

#### Scenario: Separate lane worktrees have separate waves

- **WHEN** two lanes have due reviews in separate worktrees
- **THEN** the guidance directs each owning session to dispatch its own workspace's due wave
- **AND** neither lane waits for the other's verdict or relies on a single call from the integration workspace to cover both checkouts

#### Scenario: A targeted fresh round is needed

- **WHEN** the agent intentionally requests a new round for one task or section
- **THEN** the guidance retains the explicit `definitionId: "task-review"` start with its change and the appropriate task or section selector
- **AND** the targeted request omits `all: true`

#### Scenario: The integration checkout receives a merge during lane review

- **WHEN** a lane's task or section review starts from its own worktree and another branch merges into the integration checkout
- **THEN** the guidance identifies the lane's unmerged worktree as the reviewed input source
- **AND** a merge confined to the integration checkout does not change those lane inputs or cause `reviewed-inputs-changed` for that reason

#### Scenario: A lane hands off its approval

- **WHEN** the lane review publishes a current `PASS` for its covered checked tasks
- **THEN** the guidance directs collecting the verdict in the originating worktree and committing the engine-produced `openspec/changes/<change>/reviews/<taskId>.json` approvals before merge
- **AND** it leaves `.dsh/workflows/runs/` and `.dsh/workflows/records/` local to that worktree
- **AND** the combined revision still requires its applicable integration review

#### Scenario: Next task proceeds during a snapshot review

- **WHEN** the run reports a frozen snapshot and another lane does not depend on its verdict
- **THEN** the apply guidance permits implementing that lane while the review runs

#### Scenario: Live-worktree fallback

- **WHEN** the run falls back to the live worktree because a review snapshot cannot be built
- **THEN** the apply guidance requires restoring snapshot support and re-running or deferring writes until the run settles, and does not prescribe a blocking sleep
- **AND** a verdict discarded as `reviewed-inputs-changed` supplies no approval

#### Scenario: Guidance ships with the surviving skills

- **WHEN** the apply, propose, or update skill loads the shipped task-lane guidance
- **THEN** the guidance carries the lane-parallel review-at-tick, batched dispatch, lane worktree, approval handoff, and snapshot fallback instructions
- **AND** it names the `workflows` `note` action for a serial decision and omits the removed `task_progress` tool

#### Scenario: Waiting for a verdict preserves the review obligation

- **WHEN** every due review is live and the waiting close ends the turn
- **THEN** the guidance treats that close as an intermediate pause that approves nothing
- **AND** it requires collecting the settled record before final completion and archive
