# Spec Delta

## Purpose

Run a configurable registry of backlog jobs through a GitHub App identity that authors the issues and pull
requests, with the owner's standard GitHub review as the approval, and one monitor that merges both stages only
after that review and green checks.

## ADDED Requirements

### Requirement: Job registry

The configuration SHALL define every job by a kind (`proposal`, `discovery`, `implementation`, or `monitor`),
an enabled flag, a cadence, and its caps. The monitor SHALL be one registry entry of kind `monitor`. A new job
SHALL require one configuration entry and one skill; the scheduler, publisher, and monitor MUST NOT change per
job.

#### Scenario: A new discovery job is a configuration entry

- **WHEN** the owner adds a discovery job with its skill and cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: An unknown kind is refused

- **WHEN** the configuration names a kind outside the four
- **THEN** the loader stops with the key and the accepted kinds

#### Scenario: A disabled job creates no task and removes its old task

- **WHEN** a job is disabled before the bootstrap, or disabled before a sync with a task already present
- **THEN** no task runs for it and the sync removes or disables its old task

### Requirement: Scheduled task creation

The setup SHALL ship the bundle row disabled and create no Harness task at install. A bootstrap command SHALL
create exactly one task per enabled job and exactly one monitor task when the monitor is enabled, all with
`target: new` and an rrule from the registry; a sync command SHALL update or remove them after a configuration
edit. A missing `gh`, GitHub App installation or token, OpenSpec root, label, or required retro row SHALL stop
the run with one remedy line.

#### Scenario: Installation schedules nothing

- **WHEN** the bundle is installed and the row stays disabled
- **THEN** no task exists and no job runs

#### Scenario: Bootstrap creates the tasks

- **WHEN** the owner runs the bootstrap with the proposal, discovery, implementation, and monitor jobs enabled
- **THEN** one task per enabled job and exactly one monitor task exist with their configured rrules

#### Scenario: A cadence edit takes effect after sync

- **WHEN** the owner edits a job interval and runs the sync
- **THEN** the task's rrule changes and no second task is created

#### Scenario: Disabling the monitor removes its task

- **WHEN** the monitor is disabled and the sync runs
- **THEN** its task is removed or disabled and no monitor run starts

#### Scenario: A missing prerequisite stops the run

- **WHEN** `gh auth status` fails, the app is not installed, the OpenSpec root is absent, or an enabled retro
  job lacks the retro row
- **THEN** the job stops and one line names the remedy

### Requirement: GitHub App identity

The automation SHALL write through a GitHub App installation token. The app SHALL author the issues, pull
requests, comments, labels, and branches; the owner's user account SHALL remain the reviewer and approver. The
app's private key SHALL stay outside the repository, and the installation token SHALL be minted for each run.
The automation MUST NOT use the owner's credentials for its writes and MUST NOT approve its own pull request.

#### Scenario: The app authors the public records

- **WHEN** a job files an issue or opens a pull request
- **THEN** the app's bot account is the author and the owner's account authors no automation write

#### Scenario: The owner approves with a standard review

- **WHEN** the owner submits a GitHub review on an app-authored pull request
- **THEN** the review belongs to the owner's account and the app cannot submit that approval itself

#### Scenario: The private key is not in the repository

- **WHEN** the repository is inspected
- **THEN** no app private key or installation token is tracked, and the key is read from a profile secret

#### Scenario: The token is minted per run

- **WHEN** a scheduled session starts
- **THEN** it mints a new installation token and no long-lived app token is stored in the checkout

### Requirement: Automation workspace

The automation SHALL run in one dedicated clean checkout shared by the proposal, implementation, and monitor
sessions. The bootstrap SHALL create or reuse it and SHALL switch the creating session to it to create the
tasks, so they capture that checkout; a first install from the main checkout SHALL work. The shared checkout's
`.dsh` SHALL hold the review records, receipts, and backlog state; the retro job's evidence and progress stay
with the main checkout. The main checkout SHALL stay untouched.

#### Scenario: The bootstrap runs from the main checkout

- **WHEN** the owner runs the bootstrap on a first install with no automation checkout
- **THEN** the bootstrap creates the checkout, the tasks capture it, and the main checkout is unchanged

#### Scenario: The implementation job sees the proposal's PASS and receipt

- **WHEN** the proposal review and receipt were recorded in the automation checkout and the change merged
- **THEN** the implementation job reads the same PASS and receipt and can select the change

#### Scenario: The retro job keeps the owner's state

- **WHEN** the retro job runs
- **THEN** its evidence and publisher progress stay in the main checkout while the backlog state stays in the
  automation checkout

#### Scenario: The main checkout stays clean

- **WHEN** any job runs
- **THEN** the main checkout's working tree and index are unchanged

### Requirement: Automation checkout lock

The Host SHALL serialize the HEAD and index operations of the proposal, implementation, and monitor sessions
with one checkout lock. A waiting job SHALL check the expected branch after it acquires the lock. The lane
worktrees SHALL stay independent of the checkout lock.

#### Scenario: The implementation waits for the shared checkout

- **WHEN** the proposal job holds the lock on `automation/change/A` and the implementation job wants the
  target branch in the same checkout
- **THEN** the implementation waits and finds the expected branch unchanged after it acquires the lock

#### Scenario: A branch switch waits for the lock

- **WHEN** the proposal job holds the lock on `automation/change/A` and the monitor wants `automation/impl/B`
- **THEN** the monitor waits and finds the expected branch unchanged after it acquires the lock

#### Scenario: Lane workers are independent

- **WHEN** a lane worktree is active
- **THEN** its writes do not require the checkout lock and do not change the shared checkout's HEAD or index

### Requirement: Approved-only change selection

The triage job SHALL select only open issues that carry the configured approval label (`approved for work` by
default), SHALL exclude an issue owned by an active change's `Fixes #<n>` on the target branch, an open
proposal, or an archived change whose release has not closed it, and SHALL cap the changes per run. It SHALL
report every skipped approved issue and MUST NOT set the approval label itself.

#### Scenario: An approved issue becomes a candidate

- **WHEN** an open issue carries `approved for work` and no active change, open proposal, or archived change
  owns it
- **THEN** the issue enters the triage candidate set

#### Scenario: An unapproved issue waits

- **WHEN** an open issue lacks the approval label
- **THEN** the job creates no change for it and reports that it waits for the owner

#### Scenario: An active change owns the issue

- **WHEN** the issue is named by an active change's `Fixes #<n>` on the target branch
- **THEN** the job skips it and names the active change as the reason

#### Scenario: A live proposal is skipped

- **WHEN** an approved issue is already named by an open proposal pull request
- **THEN** the job skips it without opening a second pull request

#### Scenario: An archived unreleased change owns the issue

- **WHEN** an approved issue is named by an archived change's `Fixes #<n>` and the release closeout has not
  closed it
- **THEN** the job skips it and names the pending release as the reason

#### Scenario: The automation never approves

- **WHEN** the job publishes or updates an issue
- **THEN** it never adds the approval label

### Requirement: One change pull request per change

The app SHALL open one pull request per change on an `automation/change/<name>` branch. The PR SHALL contain
only plan artifacts (proposal, design, delta specs, tasks, and `.openspec.yaml` with its `created` date), SHALL
NOT contain an archive, a version change, or code, and SHALL use `Refs #<n>` in the body. The change SHALL link
each resolved issue in `proposal.md` and SHALL pass `openspec validate <name> --strict` and a current whole-spec
review `PASS` before the PR opens.

#### Scenario: Two clusters produce two pull requests

- **WHEN** the approved issues form two non-overlapping path clusters
- **THEN** two changes and two pull requests are opened

#### Scenario: The pull request carries no archive

- **WHEN** the pull request opens
- **THEN** its change directory stays under `openspec/changes/<name>/` and no archive entry exists

#### Scenario: The pull request body does not close issues

- **WHEN** the pull request body names its issues
- **THEN** it uses `Refs #<n>` and never `Fixes #<n>`

#### Scenario: The plan carries its created date

- **WHEN** the proposal job writes the plan
- **THEN** the PR contains `.openspec.yaml` with its `created` date and the batch queue can read it

#### Scenario: A failed review opens nothing

- **WHEN** the whole-spec review does not return a current `PASS`
- **THEN** no pull request opens and the run reports the review result

### Requirement: Owner approval review

The monitor SHALL accept only an APPROVED pull-request review by the repository owner's user account whose
commit id equals the presented head SHA and whose submission follows the presentation comment. It SHALL ignore
the automation app's own reviews and comments and a review from another account, SHALL treat a
changes-requested review as a remark, and MUST NOT process a review twice. A new head SHALL invalidate the
approval.

#### Scenario: The owner approves

- **WHEN** the owner submits an APPROVED review on the presented head after the presentation comment
- **THEN** the approval path starts for that pull request

#### Scenario: The app's own review is ignored

- **WHEN** a review or comment authored by the automation app is read
- **THEN** it never counts as the owner's approval

#### Scenario: A foreign review is ignored

- **WHEN** another account submits an approval review
- **THEN** the monitor neither approves nor updates the branch from that review

#### Scenario: A changes-requested review is a remark

- **WHEN** the owner submits a changes-requested review
- **THEN** the monitor treats it as a remark and merges nothing

#### Scenario: An approval before the presentation is ignored

- **WHEN** the owner approved an earlier head and the monitor presented a newer head
- **THEN** the old approval applies to nothing and the monitor waits for a review of the newer head

#### Scenario: A new head invalidates the approval

- **WHEN** a commit moves the head after the approved review
- **THEN** the old approval no longer matches the head and a new review is required

### Requirement: Proposal approval and merge

The monitor SHALL record the head SHA it presented and the comment id that presented it. On the owner's
approval review it SHALL require the review's commit id to equal that presented SHA and the review to follow
the presentation. It SHALL verify the current whole-spec `PASS` and green checks, sign the receipt for the
current `PASS` digest (no prior receipt is required), and merge with the app's token. A later head, a red check,
or an approval before the presentation SHALL merge nothing.

#### Scenario: The presented revision is approved

- **WHEN** the owner's review approves the presented head and the current review and checks pass
- **THEN** the host signs the receipt for the current PASS digest and the app merges the pull request

#### Scenario: A later head invalidates the approval

- **WHEN** a commit moves the head after the presented SHA, even with its own PASS and green checks
- **THEN** no receipt is written and the approval applies to nothing

#### Scenario: A new plan needs a new approval

- **WHEN** the proposal is merged, the implementation carries a new plan B, and the receipt was signed for A
- **THEN** the old receipt authorizes nothing; the monitor presents B's head, the owner approves it, the host
  signs the B receipt, and the archive resumes

#### Scenario: A red check blocks the merge

- **WHEN** any check on the approved digest fails
- **THEN** the monitor merges nothing and reports the failure

#### Scenario: The first issuance needs no saved receipt

- **WHEN** the owner approves the first plan for a change
- **THEN** the host signs the receipt for the current PASS digest without a previously saved receipt

### Requirement: Automation monitor and escalation

The monitor SHALL inspect every open automation pull request, proposal or implementation, for new owner
changes-requested reviews and comments, merge conflicts, failed checks, and inactivity. It SHALL update the
branch for a remark, resolve a conflict by merging the base into the pull-request branch with a merge commit and
a normal push, merge after the owner's approval review, and escalate a stalled or twice-failed pull request
once.

#### Scenario: A remark updates the branch

- **WHEN** the owner submits a changes-requested review or a new comment
- **THEN** the monitor updates the change or implementation, re-runs its validation and review, and pushes the
  new head

#### Scenario: A conflict is resolved without force

- **WHEN** the base moved and a rebase would require a force-push
- **THEN** the monitor merges the base into the pull-request branch, pushes the fast-forward result, and
  re-runs the checks

#### Scenario: A stall escalates once

- **WHEN** the pull request has no activity for the configured window
- **THEN** the owner is told once with the pull request and the reason

#### Scenario: Repeated failures escalate

- **WHEN** checks fail on two consecutive attempts
- **THEN** the condition is escalated instead of retried again

### Requirement: Issue publication and deduplication

The Host publisher SHALL create or update issues with the configured labels, a hidden stable marker, and a
stable fingerprint, authored by the app. Before a create it SHALL read open and closed issues with the label,
and on a match SHALL add one comment instead of creating a duplicate. It SHALL keep a deterministic cap per
job, MUST NOT edit issue bodies or delete issues, and SHALL reject secrets, machine paths, session quotes, and
session identifiers in public content.

#### Scenario: A new finding creates one issue

- **WHEN** no issue carries the finding fingerprint
- **THEN** the publisher creates one app-authored issue with the configured label and marker

#### Scenario: A repeat updates the canonical issue

- **WHEN** an open issue carries the same fingerprint
- **THEN** the publisher adds one comment and creates no second issue

#### Scenario: A closed recurrence reopens

- **WHEN** the canonical issue is closed and the finding recurs
- **THEN** the publisher reopens it with one comment

#### Scenario: Private content blocks publication

- **WHEN** a draft contains a session identifier or an absolute machine path
- **THEN** no issue or comment is sent and the private report names the failed rule

### Requirement: Discovery jobs

The exploratory job SHALL run read-only, record evidence and a P0-P3 severity, and file at most the configured
number of issues labeled `exploratory testing` with a `priority:` label. The refactoring job SHALL run
read-only, rank candidate paths with their evidence and risk, and file at most the configured number of issues
labeled `refactoring`. Neither job SHALL modify code, create a change, or implement a fix; the interactive
methods' user gates remain for the fix phase.

#### Scenario: A bug becomes an issue

- **WHEN** an exploratory session reproduces a defect
- **THEN** the publisher files one issue with the reproduction, severity, and priority label

#### Scenario: A refactor candidate becomes an issue

- **WHEN** the read-only audit ranks one candidate highest
- **THEN** the publisher files one issue with the evidence, risk, and refactoring label

#### Scenario: Discovery writes no code

- **WHEN** either discovery job completes
- **THEN** the working tree and the change set are unchanged

#### Scenario: The issue cap applies

- **WHEN** findings exceed the configured cap
- **THEN** the extra findings are reported privately and create no issue

### Requirement: Retrospective job schedule

The retro job SHALL run the existing `session-retro` skill on the configured cadence with its existing window
from the previous successful cutoff to run time minus 24 hours, its labels, and its cap. It SHALL read evidence
and owner records from the main checkout and keep the publisher's progress in the main checkout's
`.dsh/session-retro`; the backlog state stays in the automation checkout. It SHALL NOT create a change or
implement a recommendation.

#### Scenario: A daily window runs

- **WHEN** the daily retro task fires
- **THEN** the run covers the window from the previous successful cutoff to run time minus 24 hours

#### Scenario: The owner's sessions are not skipped

- **WHEN** a completed session ran in the main checkout and the retro job runs in the automation checkout
- **THEN** the session is in the digest and the saved processed positions and window record cover it

#### Scenario: A recurrence updates the canonical issue

- **WHEN** a later window supports an existing retro issue
- **THEN** the publisher adds one recurrence comment and the earned label

#### Scenario: The job creates no change

- **WHEN** the retro job completes
- **THEN** it has created no OpenSpec change or draft

### Requirement: Retrospective migration

Before the first daily retro run the owner SHALL disable the old weekly task. The first run SHALL continue the
saved cutoff, processed positions, and pending window from the main checkout's `.dsh/session-retro`; a completed
window and a pending retry SHALL both resume without reopening the retained history.

#### Scenario: The old weekly task is disabled

- **WHEN** the daily retro job is activated
- **THEN** the old weekly task no longer runs and no second publisher state is created

#### Scenario: A completed window resumes

- **WHEN** the main checkout holds a completed window and the first daily run starts
- **THEN** the run starts at the saved cutoff and does not reopen the retained history

#### Scenario: A pending window resumes

- **WHEN** the main checkout holds a pending retry and the first daily run starts
- **THEN** the run reuses the pending window instead of moving the cutoff

### Requirement: Retrospective publisher

The checked publisher SHALL ship with the skill in the bundle and MUST NOT depend on a repository-local
`scripts/` file. The target repository SHALL be the checkout reported by `gh repo view`. An enabled retro job
SHALL require the `session-retro` row, skill, and Host tool and stop with that row as the remedy.

#### Scenario: The publisher ships with the bundle

- **WHEN** the automation runs in a checkout other than this repository
- **THEN** the preflight and publication call the bundled publisher and the target checkout has no required
  `scripts/session-retro.ts`

#### Scenario: The target repository is the checkout

- **WHEN** the checkout reports a repository through `gh repo view --json nameWithOwner`
- **THEN** every create and comment targets that repository and no hardcoded slug is used

#### Scenario: The retro row is disabled

- **WHEN** an enabled retro job runs without the `session-retro` row
- **THEN** the job stops and names the row the owner must enable

### Requirement: Worktree cleanup reuse

The capability SHALL NOT implement or duplicate the worktree sweep. It SHALL rely on `plugin-worktrees` for
`sweepAt`, `staleDays`, `autoRemove`, and `minIdleMinutes`, and the cleanup keeps that plugin's safe-removal,
live-agent, and report rules.

#### Scenario: No cleanup task is created

- **WHEN** the backlog bootstrap creates the job tasks
- **THEN** it creates no worktree task

#### Scenario: The existing sweep keeps running

- **WHEN** the configured local sweep time arrives
- **THEN** `plugin-worktrees` runs its existing safe sweep and the backlog jobs do not remove a worktree

#### Scenario: No force removal is introduced

- **WHEN** the owner edits the backlog configuration
- **THEN** it cannot enable a force removal that the worktree plugin refuses

### Requirement: Implementation job eligibility

The implementation job SHALL resolve the fetched remote target branch's SHA and select a change from that exact
tree only when it contains the plan at the approved digest, the plan artifacts are complete, its tasks include
unchecked work, `openspec validate <name> --strict` passes, the Host's read-only receipt check accepts the
receipt for the current whole-spec `PASS` digest, and no open implementation pull request or live claim covers
it. It SHALL report every skipped change.

#### Scenario: A complete plan becomes a candidate

- **WHEN** a merged change has complete artifacts, unchecked tasks, strict validation, a matching receipt, and
  no claim or open implementation pull request
- **THEN** the change becomes an implementation candidate

#### Scenario: A receipt without a merge is not selected

- **WHEN** the receipt was written but the proposal merge failed, and the target branch lacks the approved
  digest
- **THEN** the job does not select the change and starts no worker

#### Scenario: A receipt for another plan is skipped

- **WHEN** the receipt's signed digest differs from the current whole-spec `PASS` digest
- **THEN** the job skips the change and names the mismatched receipt as the reason

#### Scenario: An open implementation pull request blocks selection

- **WHEN** the change already has an open implementation pull request
- **THEN** the job skips it and reports the pull request number

#### Scenario: A claim is released

- **WHEN** the run ends or crashes and the claim lease expires
- **THEN** a later tick can select the change again and no claim ref blocks it

### Requirement: Implementation claims

The implementation job SHALL create a change claim through the GitHub Create Reference API with the full ref
`refs/heads/automation/claim/<change>`. The Host SHALL record the run id and lease before the create, read the
201 response back, and release the claim by deleting the ref after the lease. A second Create Reference SHALL
fail even for the same commit.

#### Scenario: The first claim creates the ref

- **WHEN** the target ref is absent and one run creates it
- **THEN** that run owns the claim and records its creator

#### Scenario: A second claim fails

- **WHEN** two runs request the same claim ref and commit
- **THEN** only the first Create Reference succeeds and the second run refuses

### Requirement: Batch composition

The implementation job SHALL cap one batch at the configured number of changes and lanes and SHALL NOT place
two changes that share a package or a capability in the same batch. When eligible plans exceed a capped slot,
the oldest plan by the `.openspec.yaml` created date SHALL win the slot and the rest SHALL wait.

#### Scenario: Shared paths are split

- **WHEN** two candidates touch the same package or the same capability
- **THEN** they are placed in different batches

#### Scenario: The oldest plan wins a capped slot

- **WHEN** two independent eligible plans have different created dates and one slot is free
- **THEN** the older plan is selected and the newer one waits

### Requirement: Lane implementation and reviews

The job SHALL implement each lane in its own worktree with one tagged worker and SHALL start each task review
explicitly with `workflows start` and wait for a current `PASS`; it MUST NOT write a review verdict or enable
global review autostart.

#### Scenario: One worker and one worktree per lane

- **WHEN** a batch runs two lanes
- **THEN** each lane has one tagged worker and one worktree and no worker writes outside its lane

#### Scenario: A review passes

- **WHEN** the task review for a lane returns a current `PASS`
- **THEN** the lane is complete and its PR content is eligible

#### Scenario: A finding stops the lane

- **WHEN** the task review returns `FINDINGS`
- **THEN** the lane stays incomplete and the run reports the verdict

#### Scenario: The job writes no verdict

- **WHEN** a review run settles
- **THEN** the verdict comes from the review engine and the job writes none

### Requirement: One implementation pull request per change

The app SHALL open one implementation pull request per change on an `automation/impl/<name>` branch, carrying
the code, regenerated files, checked tasks, and review records, with the change still under
`openspec/changes/<name>/` and not archived; the PR SHALL NOT change the shared version and SHALL use `Refs
#<n>` in the body.

#### Scenario: Two changes produce two pull requests

- **WHEN** two changes of one batch complete their implementation
- **THEN** two implementation pull requests are opened on two branches

#### Scenario: The pull request is not archived

- **WHEN** an implementation pull request opens
- **THEN** its change directory is present and no archive directory was added

#### Scenario: The pull request does not bump the version

- **WHEN** the pull request is reviewed
- **THEN** the shared version files are unchanged

#### Scenario: The body does not close issues

- **WHEN** the implementation pull request names its issues
- **THEN** it uses `Refs #<n>` and never `Fixes #<n>`

### Requirement: Implementation approval

The job SHALL require the owner's APPROVED review on the implementation head H1 as permission to archive. After
it pushes the archive commit H2, it SHALL present H2 and require the owner's APPROVED review on H2 before the
merge; the H1 approval MUST NOT authorize the H2 merge. A new head SHALL require a new review for its purpose.

#### Scenario: The owner approves the implementation head

- **WHEN** the owner's APPROVED review matches the presented implementation head
- **THEN** the job may start the archiving path for that head

#### Scenario: The archive commit waits for its own approval

- **WHEN** the archive commit is pushed and the owner has approved only the pre-archive head
- **THEN** the merge waits for an APPROVED review of the archive commit

#### Scenario: A new implementation head needs a new review

- **WHEN** a commit moves the implementation head after the approved review
- **THEN** the job archives nothing and waits for a review of the new head

### Requirement: Implementation archive and digest check

Before archiving, the job SHALL start the integration review on the final branch state and require its `PASS`.
Immediately before the archive it SHALL compare the receipt's digest with the current whole-spec `PASS` digest
and refuse a mismatch. The archive SHALL run through the agent session's standard `openspec archive` path so
the workflows gate applies. On the H1 approval it SHALL archive the change as one commit, then require the
owner's H2 approval and every check before it merges.

#### Scenario: A re-planned branch is not archived

- **WHEN** the selected plan changed and a new PASS exists while the receipt belongs to the old digest
- **THEN** the archive command does not run and the run reports the mismatch

#### Scenario: The archive gate refuses

- **WHEN** the archive gate refuses because a required step is open
- **THEN** the branch and the change directory stay unchanged and the run reports the refusal

#### Scenario: The archive lands as one commit

- **WHEN** the approval and the final checks pass
- **THEN** the job archives the change and pushes one commit to the same branch

#### Scenario: Green checks merge the pull request

- **WHEN** the archive commit's checks all pass and the owner approved the archive commit
- **THEN** the app merges the pull request

#### Scenario: A failed check blocks the merge

- **WHEN** any check on the archive commit fails
- **THEN** the job merges nothing and reports the failure

### Requirement: Implementation unarchive on a late remark

A remark after the archive commit SHALL cancel the pending merge, restore the change under
`openspec/changes/<name>/`, re-run the affected reviews, and require a new approval.

#### Scenario: A remark after the archive restores the change

- **WHEN** the owner requests a change after the archive commit and before the merge
- **THEN** the pending merge is cancelled, the change is restored, the affected reviews re-run, and a new
  approval is required

### Requirement: Batched release pull request

The implementation job SHALL open one release pull request only when at least one implementation pull request
merged after the last release and no release pull request is open, bumping the shared version and regenerating
the setup tree. A batch of fixes and documentation SHALL bump patch; a batch that adds a capability SHALL bump
minor; a major change SHALL stop for the owner. The app SHALL author the release pull request and the owner
SHALL merge it; the app MUST NOT merge it.

#### Scenario: One release pull request per batch

- **WHEN** a change merged after the last release and the quiet interval passed without a new merge
- **THEN** one release pull request is opened for the merged set

#### Scenario: A second quiet interval opens nothing

- **WHEN** the batch already released and no new implementation pull request merged
- **THEN** no second release pull request opens

#### Scenario: An open release pull request blocks another

- **WHEN** a release pull request is already open
- **THEN** the job opens no second one

#### Scenario: A fixes batch bumps patch

- **WHEN** the merged set contains only fixes and documentation
- **THEN** the release pull request bumps the patch version

#### Scenario: A new capability bumps minor

- **WHEN** the merged set contains a new capability
- **THEN** the release pull request bumps the minor version

#### Scenario: A major change stops for the owner

- **WHEN** the merged set contains a major change
- **THEN** the job stops and asks the owner for the version instead of choosing it

#### Scenario: The owner merges the release

- **WHEN** the owner merges the app-authored release pull request
- **THEN** the existing release workflow tags and publishes that version

### Requirement: Release content recomputation

On each new implementation merge the job SHALL recompute the open release pull request's merged set and version
from the current target branch and update that pull request before publication. An open patch release that
gains a capability SHALL become minor; a major addition SHALL stop for the owner.

#### Scenario: An open patch release becomes minor

- **WHEN** a patch release pull request is open and a change adding a capability merges
- **THEN** the job updates the open release pull request to the minor version before it can publish

### Requirement: Run state and safety

The Host SHALL keep a git-ignored state in the automation checkout's `.dsh/backlog/` with one lease per job,
the batch journal, the presentation comment and head, the owner's approval review id and commit, the app's and
monitor's identities, the claim record, the issue fingerprint, and the checkout lock. A claim SHALL expire and
be released; a second scheduler SHALL be refused; the monitor MUST NOT force-push or merge without the owner's
approval review.

#### Scenario: A live lease refuses a second run

- **WHEN** a second scheduler starts while a lease for the same job and checkout is live
- **THEN** it exits without touching an issue or pull request

#### Scenario: A stale lease recovers

- **WHEN** the lease owner is gone and the lease expired
- **THEN** the next run takes the lease and continues

#### Scenario: No merge without the owner's review

- **WHEN** the owner has not approved the presented head
- **THEN** the monitor merges nothing even when the checks are green

#### Scenario: No force-push

- **WHEN** the monitor must update a branch
- **THEN** it pushes an ordinary update or a merge commit and never force-pushes

### Requirement: Owner board

The Host SHALL expose one read-only board for the automation. For each change it SHALL list the proposal pull
request, the implementation pull request, the current state, and the next expected owner action, readable
without an agent session.

#### Scenario: One change shows both pull requests

- **WHEN** the owner opens the board for a change with a proposal and an implementation
- **THEN** it shows both pull requests and their current states

#### Scenario: The board names the next owner action

- **WHEN** an implementation waits for the owner's H2 approval
- **THEN** the board names that action as the next step

### Requirement: Tracker boundary

The first version SHALL use GitHub through the GitHub App installation token; the publisher boundary SHALL allow
a later OneDev adapter without changing the job protocol. A configured tracker other than GitHub SHALL stop the
run with one remedy line.

#### Scenario: GitHub is the configured tracker

- **WHEN** the configuration names `github`
- **THEN** every read and write goes through the app's token and `gh`

#### Scenario: Another tracker stops the run

- **WHEN** the configuration names a tracker without an adapter
- **THEN** the job stops and one line names the remedy
