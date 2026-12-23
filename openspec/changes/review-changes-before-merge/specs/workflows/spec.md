## MODIFIED Requirements

### Requirement: Whole-scope review snapshot

A `spec-review` and `integration-review` SHALL review a frozen snapshot of their inputs. A spec review
SHALL bind only the change artifacts it read, with `tasks.md` checkbox state normalized, and MUST NOT
bind the worktree. An integration review SHALL bind the reviewed inputs captured in the change's
own worktree at snapshot time. A scoped integration record SHALL bind the change artifacts and
the union of the plan's owned paths. A record without scoped evidence SHALL retain the full
reviewed-input comparison. Work outside the reviewed scope MUST NOT discard the verdict or
invalidate the record. Only a changed reviewed plan SHALL require a new whole-spec round in
the same thread. An unresolved Git conflict MUST prevent integration review from starting,
including through a live-worktree fallback.

#### Scenario: Write during a whole-spec review

- **WHEN** the agent edits a reviewed change artifact while a whole-spec review runs
- **THEN** the review publishes its verdict for the snapshot, writes no input-change `ERROR`, and its record is stale against the edited artifacts

#### Scenario: Parallel worktree work does not invalidate the spec review

- **WHEN** another worktree path is written during or after a whole-spec review
- **THEN** the verdict is published and the spec `PASS` stays current, with no input-change `ERROR` and no new round

#### Scenario: Stale record needs a new round

- **WHEN** the reviewed plan artifacts change after a whole-spec `PASS`
- **THEN** the step stays open, the unit is due, and the next close starts a round on the same thread

#### Scenario: Task ticks do not invalidate

- **WHEN** tasks are ticked after a whole-spec `PASS`
- **THEN** the normalized artifact digest is unchanged and the `PASS` stays current for the archive

#### Scenario: Integration review uses the snapshot

- **WHEN** an integration review starts after the change meets its integration readiness conditions
- **THEN** it reads the frozen snapshot of the assembled change worktree and binds the reviewed inputs captured at snapshot time

#### Scenario: Unrelated change does not invalidate scoped evidence

- **WHEN** an independent change updates a path outside the reviewed change's artifacts and owned paths
- **THEN** the scoped integration `PASS` stays current and no integration round starts for that update

#### Scenario: Older evidence retains its original coverage

- **WHEN** an integration record has no scoped evidence and a reviewed input changes without a verified clean integration transition
- **THEN** the full reviewed-input comparison applies and the record is stale

#### Scenario: Implementation changes after the snapshot

- **WHEN** a reviewed implementation input changes after the integration snapshot was captured
- **THEN** the verdict describes only the snapshot and cannot authorize the edited implementation

#### Scenario: Unmerged index prevents review

- **WHEN** Git still reports unresolved entries in the change worktree
- **THEN** no integration reviewer starts and the refusal requires completing or aborting the unresolved merge

### Requirement: Required integration review

`integration-review` SHALL be a required review for one OpenSpec change assembled in its own
branch and worktree. It MUST NOT be `nonCritical`, MUST NOT settle `completed-soft`, and MUST
iterate until a current `PASS` like the other reviews. The first exit round SHALL review the
complete assembled change. The agent archive path SHALL refuse while the current `PASS` is
missing, stale, or superseded by an unresolved review obligation when the plan is complete and
non-empty. The review and archive SHALL run in the change worktree. The user-clicked archive
remains the explicit human archive override and MUST NOT grant managed merge authorization.

#### Scenario: Integration FINDINGS loops

- **WHEN** the integration review returns `FINDINGS`
- **THEN** the change stays incomplete and the next round re-asks the same integration thread

#### Scenario: Archive requires integration PASS

- **WHEN** the task list is complete and non-empty and the current integration `PASS` is missing or stale
- **THEN** the agent's `openspec archive` call is refused and names the missing integration review

#### Scenario: User click overrides

- **WHEN** the user clicks archive while the integration record is stale
- **THEN** the click service still authorizes the archive as the explicit human override

#### Scenario: One full exit round covers the assembled change

- **WHEN** the change first becomes ready for integration review and no previous integration round covers it
- **THEN** one full review examines the combined implementation, plan, and completed task coverage in the change worktree

#### Scenario: A current exit PASS is reused

- **WHEN** an already reviewed change remains current and has no outstanding conflict obligation
- **THEN** another close, explicit start, or readiness evaluation reuses the `PASS` without starting another reviewer

#### Scenario: Independent exit reviews overlap

- **WHEN** two independent changes in separate worktrees become eligible for integration review at the same time
- **THEN** both reviews can run concurrently without either waiting for the other change to merge or archive

#### Scenario: Archive and merge have separate authorization

- **WHEN** a human authorizes an archive without a current integration `PASS`
- **THEN** the archive override grants no permission to perform a managed merge of that change

#### Scenario: Pending conflict review blocks the agent archive

- **WHEN** the task list is complete and a recorded conflict resolution has no covering integration `PASS`
- **THEN** the agent archive is refused even if the previous integration digest matches the current content

### Requirement: Review round settlement

A review verdict SHALL settle its unit at the digest and coverage it reviewed. The publishing
run records the verdict on its review step, and the engine MUST NOT start another reviewer for
that unit while its reviewed digest and coverage still match the verdict's, except for one
explicitly owner-authorized fresh round for a unit settled on `FINDINGS` or a terminal `ERROR`.
For task and section units, coverage includes the covered checked-task set. For integration
units, coverage includes the latest conflict resolution requiring review. A matching `PASS`
MUST NOT be re-reviewed. A settled verdict is not liveness.

#### Scenario: A lane verdict is historical

- **WHEN** a later write changes the worktree after a task or section verdict was published
- **THEN** the verdict still settles the unit at the digest its publishing run recorded, and only a changed covered checked-task set, a changed task text, or an explicit fresh round makes the unit due again

#### Scenario: Verdict settles its unit

- **WHEN** a review returns `FINDINGS` for the unit's current digest
- **THEN** the run records the verdict with its record path and digest, and no ordinary reviewer starts for that unit while the digest and its coverage are unchanged and no owner-authorized exception is recorded; one recorded owner-authorized exception permits one fresh round and the following ordinary start starts nothing

#### Scenario: Matching PASS is not re-reviewed

- **WHEN** the unit's current digest and coverage carry a `PASS` record that the step's contract accepts
- **THEN** the step settles from that record and no reviewer starts

#### Scenario: Section PASS reuses its covered approvals

- **WHEN** a section `PASS` record covers the unit's checked tasks and every covered task's committed portable approval matches
- **THEN** the step settles from the record without a new reviewer, and the check never requires an approval keyed by the section record id

#### Scenario: A settled verdict covers every session

- **WHEN** the settled verdict was published by another session's run
- **THEN** it settles the unit in the same way and no session starts a second reviewer for it

#### Scenario: A fallback record settles its run

- **WHEN** snapshot creation failed and the run published a `FINDINGS` or `PASS` record at its fallback digest
- **THEN** the next close settles the step from that record and starts no reviewer while the recorded digest and coverage are unchanged

#### Scenario: A later write keeps a task PASS historical

- **WHEN** a later task changes the worktree after an earlier task's `PASS`
- **THEN** the earlier `PASS` stays accepted as historical coverage, starts no round on its own, and the required integration review covers the current worktree

#### Scenario: An earlier PASS does not cover a later conflict

- **WHEN** a merge needs conflict resolution after an integration `PASS` and the resolution reproduces the reviewed content
- **THEN** the earlier `PASS` does not settle the new integration obligation and the resolved change requires a fresh verdict

#### Scenario: A later resolution supersedes an in-flight round

- **WHEN** another conflict requiring review is recorded after an integration reviewer captured its inputs
- **THEN** that review cannot settle the later conflict obligation even if both snapshots have the same digest

### Requirement: Review round restart eligibility

A fresh review round SHALL be eligible only when a reviewed unit's live reviewed inputs changed relative to the settled verdict, including a whole-scope digest or covered source/task inputs for a task or section settled on `FINDINGS` or terminal `ERROR`, its covered checked-task set or task text changed, a resolved merge conflict is outside the integration verdict's coverage, or a `workflows start` explicitly requests that unit together with one of those changed conditions or a recorded owner-authorized exception. A historical `PASS` MUST remain settled at its reviewed inputs; an unchanged settled `FINDINGS` or terminal `ERROR` MUST remain settled until its reviewed inputs change, a new uncovered conflict resolution exists, or an owner-authorized exception is recorded. An integration round MUST also satisfy integration readiness.
A historical task or section `PASS` MUST NOT become due because a later write changed the worktree.
An attempt that ended without a verdict — interrupted by a host restart, cancelled, or a failed
start — MUST NOT count as a settled round. The next start for that unit SHALL resume the
interrupted verdict-less run when it is resumable and covers the current obligation. Otherwise
the next eligible close starts one fresh round and supersedes the predecessor. A published round
is never resumed as verdict-less, even when the crash left the run file unstamped.

When `reviewAutostart` is false, eligibility still follows the digest and coverage above, but the
engine starts no round automatically. The due unit is reported with its explicit start command.

#### Scenario: Changed whole-scope digest starts one round

- **WHEN** a whole-scope unit's reviewed worktree or change artifacts change after a settled verdict, the unit is eligible, and `reviewAutostart` is true
- **THEN** the next close starts exactly one round for the unit at the new digest

#### Scenario: Changed coverage starts one round

- **WHEN** a checked task is added to a section unit after its settled verdict without changing the change-artifact digest and `reviewAutostart` is true
- **THEN** the unit is reviewed again because its covered task set changed

#### Scenario: Explicit start begins a fresh round

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR`
- **AND** its reviewed digest or coverage changed, a new conflict resolution is outside coverage, or an owner-authorized exception is recorded
- **THEN** one eligible round starts for that unit and no automatic path is required
- **AND** a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it

#### Scenario: Explicit start does not re-review unchanged findings

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR` with unchanged reviewed digest and coverage, no new conflict resolution, and no owner-authorized exception
- **THEN** no new reviewer starts for that unit

#### Scenario: An explicit start settles after its verdict

- **WHEN** an explicit `workflows start` publishes its verdict and the turn closes again without another explicit request
- **THEN** the normal settlement applies, no reviewer starts, and a non-`PASS` verdict refuses the close with its diagnostic

#### Scenario: Verdict-less attempt is not settled

- **WHEN** a review run was interrupted, cancelled, or failed to start before any verdict and `reviewAutostart` is true
- **THEN** its unit stays eligible, the next start resumes it when resumable, otherwise the next eligible close starts one fresh round and supersedes the predecessor, and when `reviewAutostart` is false the unit stays due and the close names its explicit start

#### Scenario: Verdict-less run resumes in place

- **WHEN** the next start targets the unit of a resumable interrupted verdict-less run covering the current obligation
- **THEN** the run continues at its pending review step with the same id and uses the prior thread when a valid entry exists and the provider accepts it, otherwise a fresh thread

#### Scenario: Published round is not resumed

- **WHEN** an interrupted run's unit record names it as the publisher and its step still carries that verdict
- **THEN** the candidate is not resumed, the recovery classes apply, a PASS approves its covered unit, a settling non-PASS holds it without approval, a retryable ERROR stays eligible, and a changed digest, uncovered conflict resolution, or explicit fresh round starts a new eligible round

#### Scenario: Resolved conflict with unchanged content

- **WHEN** an integration unit becomes ready after conflict resolution, its prior verdict does not cover that resolution, its digest is unchanged, and `reviewAutostart` is true
- **THEN** the next evaluation starts exactly one fresh integration round for that resolution

#### Scenario: Conflict review respects disabled autostart

- **WHEN** a resolved conflict requires integration review and `reviewAutostart` is false
- **THEN** the obligation stays due with the explicit integration start command and no automatic reviewer starts

#### Scenario: Clean merge does not restart review

- **WHEN** a clean automatic merge preserves the reviewed implementation and there is no outstanding conflict obligation
- **THEN** the merge alone starts no integration round

### Requirement: Focused integration re-review

A due `integration-review` SHALL use a focused prompt when its latest authoritative `PASS` or
`FINDINGS` is at a different digest or predates a resolution requiring review, covers the same
frozen plan, and yields a complete diff from its reviewed tree to the current frozen tree within
all existing bounds. A verified empty diff is eligible for a required post-conflict round.
Otherwise the round SHALL be full. The prior verdict supplies context only. A focused `PASS` MUST bind the current digest and any reviewed resolution, confirm all prior IDs, close every prior P0, contain no new P0, and carry a complete conformance table with every prior requirement met and no confirmed scenario violation or gap. Only non-blocking P1 observations with no conformance violation SHALL be permitted and recorded; a confirmed scenario violation SHALL produce `FINDINGS` regardless of severity, and a missing or invalid prior conformance table SHALL require a full round.

#### Scenario: Small edit after a clean PASS

- **WHEN** a code edit makes a clean integration `PASS` stale and its tree-to-tree diff fits all bounds
- **THEN** the reviewer receives both tree IDs, all changed paths, the complete patch, the new digest, and an empty prior inventory
- **AND** the gate still requires the reviewer’s verdict for the new digest, including `previous: []` for a focused `PASS`

#### Scenario: Stored findings are confirmed in full

- **WHEN** the eligible integration record contains findings, including observations attached to a prior `PASS`
- **THEN** the prompt lists every prior ID, severity, title, evidence, and fix, and directs the reviewer to examine the diff, the frozen plan, and affected behavior
- **AND** an inventory exceeding the existing hard limit settles as `ERROR` without dropping findings or writing `PASS`

#### Scenario: An open or new finding prevents focused PASS

- **WHEN** a focused integration verdict claims `PASS` with an unresolved prior P0 or any new P0
- **THEN** the executor rejects the verdict as invalid output and writes no `PASS`

#### Scenario: First round or unusable baseline receives a full review

- **WHEN** there is no prior record, its latest verdict is `ERROR`, its identity or contents fail validation, either frozen tree is unavailable, or Git cannot read the comparison
- **THEN** the reviewer receives the ordinary full integration prompt without focused sections or a partial patch

#### Scenario: Large diff receives a full review

- **WHEN** the changed-path list would exceed 200 paths or the patch would exceed 400 lines or 32 KiB
- **THEN** the reviewer receives the full integration prompt even if the bounded portion could be rendered

#### Scenario: A plan edit changes the review scope

- **WHEN** the current frozen plan digest combined with the prior reviewed tree does not reproduce the prior verdict digest
- **THEN** the reviewer receives the full integration prompt, including when the worktree patch is empty

#### Scenario: A later edit makes the focused verdict stale

- **WHEN** another reviewed input changes after the focused integration snapshot was captured
- **THEN** the verdict binds only the captured digest, and a stale `PASS` cannot satisfy the agent archive gate for a complete, non-empty plan or authorize a managed merge

#### Scenario: Open and new P1 observations permit focused PASS

- **WHEN** every prior P0 is closed, a prior P1 is correctly confirmed and repeated, the reviewer identifies a new non-blocking P1 with no conformance violation or gap, and the complete conformance table marks every prior requirement met
- **THEN** the executor accepts `PASS` for the current digest and retains both P1 observations in the local record
- **AND** neither observation requires another integration round

#### Scenario: A clean baseline permits a new P1

- **WHEN** a focused integration review has an empty prior inventory, carries a valid complete all-met conformance table, and identifies only a new non-blocking P1 with no conformance violation or gap
- **THEN** the executor accepts a matching `PASS` with `previous: []` and the new P1 finding

#### Scenario: A confirmed scenario violation remains FINDINGS regardless of severity

- **WHEN** a focused integration review finds a confirmed violation of an approved requirement or scenario, even when recorded with severity P1, or its conformance table has an unmet requirement or gap
- **THEN** the reviewer MUST return `FINDINGS`
- **AND** if the reviewer instead returns `PASS`, the executor preserves the existing invalid-output validation, records `ERROR` without publishing `PASS`, and requires a full round

#### Scenario: Missing or invalid prior conformance table receives a full review

- **WHEN** a focused integration candidate has no valid complete prior conformance table
- **THEN** the reviewer receives the ordinary full integration prompt and the verdict must carry the complete conformance table

#### Scenario: Focused integration preserves severity across intermediate findings

- **WHEN** a focused integration `FINDINGS` carries an unresolved prior P0 alongside another defect
- **THEN** the same authoritative severity validation applies as for focused task and section reviews
- **AND** an attempted downgrade cannot supply a valid baseline for a later integration `PASS`

#### Scenario: Small conflict resolution receives focused review

- **WHEN** the resolved change has an eligible prior integration verdict, the same frozen plan, and a complete non-binary comparison within 200 paths, 400 lines, and 32 KiB
- **THEN** the reviewer receives the complete comparison, prior inventory, and identification of the conflict resolution requiring a new verdict

#### Scenario: Conflict resolution reproduces the previous tree

- **WHEN** a conflict was resolved, both frozen trees are available, the plan is unchanged, and their complete comparison is empty
- **THEN** the reviewer receives the verified empty comparison and the outstanding conflict obligation
- **AND** the previous `PASS` cannot satisfy that obligation without a fresh verdict

#### Scenario: Unusable conflict comparison receives full review

- **WHEN** the resolution comparison is binary, truncated, unavailable, outside any bound, or based on a live-worktree fallback
- **THEN** the reviewer receives a full integration review and the conflict obligation stays open until a current `PASS`

## ADDED Requirements

### Requirement: Integration review readiness

An integration review SHALL become eligible only in the change worktree with a non-empty fully checked plan, current committed PASS coverage for every task, all task reviews settled successfully, a current whole-spec PASS, every dispatched lane merged, and no unresolved Git conflict. Automatic and explicit starts, status, recovery, the agent archive gate, and backlog automation MUST agree on readiness.

#### Scenario: Last task review is still live

- **WHEN** every task is checked but a task or section review for the change is starting, running, or waiting on another live review
- **THEN** integration review does not start even if an earlier portable approval exists for each task

#### Scenario: Task approval is missing or unsuccessful

- **WHEN** a checked task lacks a matching committed portable `PASS` or its current required review has settled with `FINDINGS` or `ERROR`
- **THEN** integration review remains ineligible and the missing or unsuccessful task review is identified

#### Scenario: Whole-spec approval is stale

- **WHEN** every task is approved but the whole-spec `PASS` is missing or stale
- **THEN** integration review cannot start and the current plan requires whole-spec approval

#### Scenario: A lane has not merged

- **WHEN** a dispatched lane has completed its task reviews but its delivered implementation has not joined the change branch
- **THEN** the assembled change is not ready for integration review

#### Scenario: Empty or reopened plan

- **WHEN** the plan has no numbered tasks or a previously completed task is unchecked
- **THEN** the completion-triggered integration review is not due and no integration reviewer starts for that completion

#### Scenario: Last prerequisite settles

- **WHEN** all integration prerequisites become satisfied, no current integration verdict covers the obligation, and automatic review starts are enabled
- **THEN** one integration round starts in the change worktree and duplicate observations reuse that run

#### Scenario: Explicit start before readiness

- **WHEN** an agent requests integration review before all prerequisites are satisfied
- **THEN** the request starts no reviewer and names the outstanding prerequisite and its remedy

#### Scenario: Restart evaluates the same readiness

- **WHEN** the host restarts before the last task review settles or before a lane joins the change branch
- **THEN** recovery and the review status keep integration ineligible until the same prerequisites are satisfied

#### Scenario: Prerequisite evidence cannot be read

- **WHEN** the engine cannot establish task coverage, review settlement, lane inclusion, or Git index state
- **THEN** integration readiness is not granted and a bounded diagnostic identifies the unavailable evidence

### Requirement: Clean integration preserves reviewed evidence

A verified clean automatic merge, clean base update, or archive transition SHALL preserve the integration PASS when it introduces no unreviewed implementation or plan edit. An independent implementation edit MUST invalidate the PASS. A moved base alone MUST NOT create a conflict-review obligation. A transition whose effect cannot be verified MUST NOT establish review coverage.

#### Scenario: Clean merge into the target

- **WHEN** the reviewed change merges automatically into its target without conflicts or additional implementation edits
- **THEN** the existing integration `PASS` remains sufficient and no additional integration round is required

#### Scenario: Clean base update

- **WHEN** the target advances and its exact changes merge automatically into the reviewed branch
- **THEN** the verified base update preserves the integration `PASS` without requiring another round

#### Scenario: No-op base update

- **WHEN** the branch already contains the current base and updating it changes no head
- **THEN** the existing `PASS` and conflict state remain unchanged and no review starts

#### Scenario: Archive follows a reviewed implementation

- **WHEN** the standard archive moves the reviewed change and synchronizes its delta specs without introducing another implementation or plan edit
- **THEN** the integration `PASS` continues to cover the archived implementation in the same worktree

#### Scenario: An edit is hidden in an archive commit

- **WHEN** the archive commit also contains an independent implementation edit
- **THEN** the previous integration `PASS` is insufficient and the managed merge is refused

#### Scenario: Implementation changes after approval

- **WHEN** the reviewed implementation changes after a `PASS`, including through a remark fix or generated-output edit
- **THEN** the integration evidence becomes stale and the edited change requires a current integration `PASS`

### Requirement: Durable conflict review obligation

A managed merge that needs conflict resolution SHALL record a durable `review-required` obligation for the change and the attempted heads. The failed automatic merge MUST leave the branch unchanged. The obligation MUST survive restart, resume, abort, and clean retries. Only a fresh current integration PASS covering the resolved revision and the latest conflict SHALL clear it.

#### Scenario: Automatic merge encounters a conflict

- **WHEN** a managed merge of the base into the change branch encounters a conflict
- **THEN** the automatic attempt is aborted without advancing the branch, the conflict is retained as `review-required`, and no target merge is authorized

#### Scenario: Conflict survives a host restart

- **WHEN** the host restarts or the session resumes after a conflict was recorded
- **THEN** status still reports `review-required` and the earlier integration `PASS` cannot authorize a merge

#### Scenario: Conflict affects no owned path

- **WHEN** resolving the recorded conflict changes only paths outside the change's owned scope
- **THEN** a fresh integration round is still required even if the scoped digest is unchanged

#### Scenario: Conflict has not been resolved

- **WHEN** the original branch head is restored by aborting the merge and no completed resolution covers the conflicting base
- **THEN** the old `PASS` cannot clear the obligation and the engine requires resolution before its review

#### Scenario: A fresh review clears the obligation

- **WHEN** the conflict has been resolved on the change branch and a fresh integration round returns a current `PASS` covering that resolution
- **THEN** the merge state becomes `ready` and the managed merge can proceed to its final authorization check

#### Scenario: An unsuccessful round leaves the obligation open

- **WHEN** a resolution review returns `FINDINGS` or `ERROR`, is cancelled, or publishes a stale verdict
- **THEN** the merge state remains `review-required`

#### Scenario: Clean retry cannot erase a conflict

- **WHEN** a later merge check is clean but no current integration `PASS` covers the recorded resolution
- **THEN** the prior conflict obligation still refuses the merge

### Requirement: Managed change merge authorization

The engine SHALL authorize an agent or automated change merge immediately before execution in the reviewed change worktree. Authorization MUST require current integration evidence covering the branch implementation, no outstanding conflict review, and the exact branch and base heads checked for the merge. Missing, unreadable, foreign, ambiguous, or changed inputs MUST refuse the merge with a bounded remedy.

#### Scenario: Reviewed pair is authorized

- **WHEN** a current integration `PASS` covers the change, no conflict review is outstanding, and both heads still match the clean merge check
- **THEN** the managed merge is authorized for that pair

#### Scenario: Base advances after the clean check

- **WHEN** the base head changes between the clean merge check and the final authorization
- **THEN** the merge is refused before execution and the remedy requires checking the new pair
- **AND** the base advance alone does not require another integration round

#### Scenario: Branch advances after the clean check

- **WHEN** the branch head changes between the clean merge check and the final authorization
- **THEN** the merge is refused and the new head must establish current review coverage before another attempt

#### Scenario: Missing or stale integration evidence

- **WHEN** the integration record is missing, unsuccessful, stale, or belongs to another change or worktree
- **THEN** the merge is refused and the remedy names `workflows(action: "start", definitionId: "integration-review", change: "<change>")`

#### Scenario: Merge inputs cannot be verified

- **WHEN** the base reference is missing, Git state or review evidence cannot be read, or a managed merge command cannot be parsed safely
- **THEN** the merge is refused without modifying either branch

#### Scenario: Archive permission cannot substitute for review

- **WHEN** the change has an adoption receipt, portable task approvals, or human archive authorization but lacks a covering integration `PASS`
- **THEN** none of those permissions authorizes the managed merge

#### Scenario: Workspace-local authorization

- **WHEN** another checkout contains the reviewed branch and its portable task approvals but lacks the originating worktree's integration evidence
- **THEN** that checkout cannot authorize the managed merge from the portable task approvals alone

### Requirement: Backlog implementation merge policy

Backlog automation SHALL use the same integration readiness, conflict obligations, and final merge authorization as agent-managed implementation changes. It MUST preserve the owner's standing H1 approval across the verified archive-only successor without requesting a separate archive-head approval, together with receipt checks, green checks, and the ordinary push policy. A clean base update alone MUST NOT request another integration round.

#### Scenario: Approved implementation becomes ready

- **WHEN** the owner has approved the implementation head H1 and all integration prerequisites are satisfied
- **THEN** the monitor requests the missing integration review in that change's worktree and waits for its current `PASS` before archive

#### Scenario: H1 cannot bypass readiness

- **WHEN** H1 is approved while a task review is live or a lane remains unmerged
- **THEN** the monitor waits for the outstanding prerequisite and requests no premature integration review

#### Scenario: Clean update preserves review

- **WHEN** the implementation branch receives a verified clean base update
- **THEN** the monitor requests no integration re-review solely because of that update and obtains any owner approval and checks required for the new head

#### Scenario: Conflict requires another round

- **WHEN** an automatic base update conflicts and the conflict is subsequently resolved on the implementation branch
- **THEN** the monitor retains the conflict obligation through the failed attempt and requests a fresh integration round on the resolved revision before allowing the merge

#### Scenario: Archived implementation needs resolution

- **WHEN** a conflict or an implementation edit after H2 requires a new integration review
- **THEN** the monitor restores an active reviewable change, preserves the conflict obligation, and repeats the applicable review, archive, and owner approval sequence

#### Scenario: Final merge checks the current pair

- **WHEN** the verified archive-only successor H2 stands under the owner's H1 approval and its green checks
- **THEN** the monitor obtains merge authorization for the live implementation and base heads immediately before issuing the merge
- **AND** a denial or unavailable authorization service prevents the merge

#### Scenario: Proposal approval remains independent

- **WHEN** the monitor processes a proposal pull request without an implementation
- **THEN** its existing proposal approval, whole-spec evidence, receipt, and green-check requirements remain in effect without an implementation integration review

#### Scenario: Distinct archive heads are verified

- **WHEN** the archive record has identical H1 and H2, or an unverified legacy record has no confirmed original H1 approval
- **THEN** the archive merge is refused without calling `gh pr merge`
- **AND** a distinct verified H2 merges under the standing H1 approval without requesting a second owner approval

#### Scenario: Direct apply uses a dedicated worktree

- **WHEN** a direct `openspec-apply` plan is prepared and a second change is later selected after a review-time lock release
- **THEN** the plan lives in its dedicated implementation worktree, the shared root is never accepted as that worktree, and selection of the second change leaves the first worktree intact

#### Scenario: Missing worktree isolates one change

- **WHEN** one open implementation pull request belongs to a foreign account or its owned change has no dedicated worktree
- **THEN** the foreign PR is ignored before workspace resolution, the owned missing-worktree change returns a refusal decision, and the remaining pull requests still produce decisions

#### Scenario: Archive commit outlives the active directory

- **WHEN** the active change directory has already moved during `openspec archive` and a saved preparation binding matches the request
- **THEN** `commit-archive` completes using the saved H1, receipt, owner, and archive-transition checks without requiring active-change integration readiness

#### Scenario: Archived head change restores the active change

- **WHEN** a clean base update or local implementation commit moves an archived head
- **THEN** `branchHead` is not recorded, the revision is never classified as a clean successor, and the next decision restores the active change with `unarchive` even when a completed local resolution is unpublished, preserving any outstanding conflict-review obligation until the restored branch is published

#### Scenario: Clean archive, base update, and unarchive chain preserves integration PASS

- **WHEN** an implementation has a current integration `PASS` at H1, the standard archive creates H2, a clean automatic base update introduces no implementation or plan edit, and mandatory unarchive restores the active change without implementation changes
- **THEN** the verified exact chain preserves the standing integration `PASS`
- **AND** the monitor requests its mandatory fresh owner approval but zero additional integration rounds
- **AND** an implementation edit or resolved conflict still requires a fresh integration review and approval

#### Scenario: Conflict precedes checks and remarks

- **WHEN** an implementation head conflicts with its base while its presentation is stale, checks are empty, or an owner remark is outstanding
- **THEN** the monitor handles the conflict before waiting for checks or updating for the remark, preserves the remark, and escalates at most once

#### Scenario: Completed local resolution schedules publication

- **WHEN** an active change's recorded conflict obligation has a confirmed completed local resolution that is not published yet
- **THEN** the scheduler returns `update`, the ordinary push publishes it without force, and a fresh integration review is still required

#### Scenario: Completed local resolution of archived change restores first

- **WHEN** an archived change's recorded conflict obligation has a confirmed completed local resolution that is not published yet
- **THEN** the scheduler returns `unarchive` before any `update`, preserves the fresh review obligation, and the ordinary update publishes the restored branch without force

#### Scenario: Restoration preserves an independent sibling scenario

- **WHEN** the archived change modified one scenario of a requirement while the base independently edited another scenario in that same requirement
- **THEN** restoration reverses only the exact H1–H2 spec transition, preserves the independent scenario edit before commit and on resume, and records the restored head

#### Scenario: Proposal update stays independent of the merge gate

- **WHEN** a proposal pull request conflicts with its base and the implementation merge gate service is unavailable
- **THEN** the monitor updates the proposal through its ordinary base merge without requiring the implementation merge gate service
