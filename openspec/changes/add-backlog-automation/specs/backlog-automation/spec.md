# Spec Delta

## Purpose

Run configurable backlog jobs and an owner-directed OpenSpec lifecycle through one GitHub App, one
automation checkout, and one polling monitor. Preserve one persistent DSH session per participating issue
across exploration, proposal, implementation, and review discussion. Allow related issues to share a change,
retain independent nightly discovery and selection, and merge each implementation after one owner approval
and a verified archive-only commit.

## ADDED Requirements

### Requirement: Job registry

The machine-local `.dsh/backlog.json` registry SHALL define each job by its id, kind (`proposal`, `discovery`,
`implementation`, or `monitor`), skill, enabled flag, recurrence rule, and applicable publication or execution
limits. The registry SHALL contain exactly one entry of kind `monitor`. A new job SHALL require one
configuration entry and one skill. The scheduler, publisher, and monitor MUST NOT require changes for each
new job of a supported kind.

#### Scenario: A new discovery job is a configuration entry
- **WHEN** the owner adds a discovery job with its skill, recurrence rule, and publication cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: An unknown kind is refused
- **WHEN** the configuration names a kind outside the four supported kinds
- **THEN** the loader stops with the offending key and the accepted kinds

#### Scenario: The registry requires one monitor entry
- **WHEN** a registry contains no monitor entry or more than one monitor entry
- **THEN** the loader refuses the configuration and identifies the monitor requirement


### Requirement: Job registry configuration overrides

The registry SHALL retain the existing job ids, tracker selection, GitHub App settings, label map, and
discovery publication caps. Configuration entries SHALL override the shipped defaults by job id. An omitted
job SHALL retain its defaults. A running job SHALL keep the configuration with which it started.

#### Scenario: A partial configuration overrides the defaults
- **WHEN** the owner changes the recurrence rule of an existing job and omits the other jobs
- **THEN** the configured job uses the new recurrence rule and the omitted jobs retain their defaults

#### Scenario: A disabled job creates no task and removes its old task
- **WHEN** a job is disabled before bootstrap or disabled before a sync with a task already present
- **THEN** no task runs for it and the sync removes or disables its old task


### Requirement: Job registry default schedules

The default proposal job SHALL run daily at 03:30 UTC, exploratory discovery at 02:00 UTC, refactoring
discovery at 02:30 UTC, and implementation at 05:00 UTC. The retrospective SHALL default to 01:00 UTC daily
and remain disabled until enabled by the owner. The monitor SHALL default to every 30 minutes. Each discovery
job SHALL default to a publication cap of three issues.

#### Scenario: Omitted jobs use their default schedules

- **WHEN** the configuration omits a shipped job
- **THEN** that job retains its default cadence, enabled state, and discovery publication cap


### Requirement: Legacy job registry compatibility

The registry SHALL accept existing configurations containing proposal or implementation `cap` values without
using those values to restrict the number of changes. Persistent issue tasks SHALL have separate ownership
records and MUST NOT require an entry in the configured job registry.

#### Scenario: Legacy change caps do not limit selection
- **WHEN** an existing registry sets the proposal cap to one and the implementation cap to two
- **THEN** both jobs consider every eligible change and the configured discovery publication caps remain in
  effect

#### Scenario: Issue participation does not expand the registry
- **WHEN** several issues enter the label-driven lifecycle
- **THEN** the Host creates their persistent issue tasks without adding configured jobs or additional
  monitor entries


### Requirement: Scheduled task creation

The setup SHALL ship `@dsh-studio/plugin-backlog` with the `dsh-studio-backlog` row disabled. Installation
and row activation MUST NOT create Harness tasks. Bootstrap SHALL remain an explicit owner action.

#### Scenario: Installation schedules nothing
- **WHEN** the bundle is installed and the row stays disabled
- **THEN** no task exists and no job runs

#### Scenario: Activation schedules nothing
- **WHEN** the owner enables the backlog row without running the bootstrap
- **THEN** the Host creates no schedule and starts no automation job


### Requirement: Registry task bootstrap and sync

Bootstrap SHALL create exactly one Harness task per enabled registry job, including exactly one monitor task
when the monitor is enabled. Every registry task SHALL use `target: new`, the configured recurrence rule,
and the automation checkout as its working directory. Sync SHALL update owned registry tasks in place and
remove or disable tasks belonging to disabled or removed jobs. Registry ownership markers SHALL distinguish
these tasks from persistent issue tasks and unrelated schedules.

#### Scenario: Bootstrap creates the registry tasks
- **WHEN** the owner runs the bootstrap with the proposal, discovery, implementation, and monitor jobs
  enabled
- **THEN** one task per enabled job and exactly one monitor task exist with their configured recurrence
  rules, `target: new`, and the automation checkout as their working directory

#### Scenario: A repeated bootstrap creates no duplicate
- **WHEN** the owner repeats bootstrap with the same configuration and existing owned registry tasks
- **THEN** each enabled registry job still has exactly one task

#### Scenario: A cadence edit takes effect after sync
- **WHEN** the owner edits a job interval and runs sync
- **THEN** the task's recurrence rule changes and no second task is created

#### Scenario: Disabling the monitor removes its task
- **WHEN** the monitor is disabled and sync runs
- **THEN** its task is removed or disabled and no monitor run starts

#### Scenario: Registry sync preserves issue tasks
- **WHEN** sync runs while persistent issue tasks and unrelated owner schedules exist
- **THEN** sync changes only the registry tasks it owns and preserves the issue bindings and unrelated
  schedules


### Requirement: Automation prerequisite preflight

A missing `gh`, failed GitHub authentication, unavailable GitHub App installation or installation token,
missing OpenSpec root, missing required label, unavailable review service, or missing prerequisite of an
enabled retrospective job SHALL stop the affected operation before publication and report one remedy line.

#### Scenario: A missing prerequisite stops the run
- **WHEN** `gh auth status` fails, the app is unavailable, the OpenSpec root is absent, a required label is
  missing, or an enabled retrospective lacks a required tool
- **THEN** the affected operation stops before publication and one line names the remedy


### Requirement: GitHub App identity

The automation SHALL perform GitHub writes through the installed GitHub App using short-lived installation
credentials. The app SHALL author issues, comments, review replies, labels, branches, claims, commits, pull
requests, and authorized merges. The repository owner's user account SHALL remain the reviewer and approver.
The automation MUST NOT use the owner's credentials for its writes or approve its own pull requests.

#### Scenario: The app authors the public records
- **WHEN** a job files an issue, replies to a review, creates a branch, or opens a pull request
- **THEN** the app's bot account authors the operation and the owner's account authors no automation write

#### Scenario: The owner approves with a standard review
- **WHEN** the owner submits a GitHub review on an app-authored pull request
- **THEN** the review belongs to the owner's account and the app cannot submit that approval itself


### Requirement: GitHub App credentials and permissions

The app SHALL have repository contents, issues, and pull-request write access and the metadata and checks
read access required by the monitor. The app's private key SHALL remain in a profile secret. The machine-local
registry SHALL contain the app id, installation id, and secret reference. The Host SHALL mint installation
credentials for each run and renew them at operation boundaries when necessary. Credentials MUST NOT be
tracked or retained in the checkout.

#### Scenario: The private key is outside the repository
- **WHEN** the repository and automation checkout are inspected
- **THEN** no app private key or installation token is tracked and the key is read from a profile secret

#### Scenario: The token is minted per run
- **WHEN** a scheduled session starts
- **THEN** the Host obtains a short-lived installation token and stores no long-lived installation token in
  the checkout

#### Scenario: A long-running operation renews its credentials
- **WHEN** the installation token expires during implementation or review
- **THEN** the Host renews the credentials before the next GitHub operation and reconciles any uncertain
  preceding write


### Requirement: Installed GitHub App identity resolution

The Host SHALL resolve the installed app's identity from authenticated GitHub evidence and use one identity
comparison across publication, monitoring, recovery, and release selection. Stable GitHub account identifiers
SHALL take precedence when available. The comparison SHALL recognize the installed bot represented as
`<slug>[bot]` by the GitHub API or `app/<slug>` by the GitHub CLI. A bare slug SHALL require independent
evidence of the bot identity.

#### Scenario: GitHub reports the same app through different interfaces
- **WHEN** the authenticated app record identifies a bot that the API reports as `<slug>[bot]` and the CLI
  reports as `app/<slug>`
- **THEN** publication, monitoring, recovery, and release selection recognize the same installed app

#### Scenario: A bare slug lacks bot evidence
- **WHEN** a pull-request author has the app's bare slug without independent bot identity evidence
- **THEN** the Host refuses to treat the pull request as app-authored

#### Scenario: A stable account identifier disagrees
- **WHEN** an author has a matching display login and a stable GitHub account identifier different from the
  installed bot's identifier
- **THEN** the Host refuses automation ownership


### Requirement: Automation pull request ownership

An automation pull request SHALL belong to the configured repository, originate from that repository, target
the expected branch, and have a recognized automation branch and change association. A label, branch prefix,
or unverified login alone MUST NOT establish automation ownership. The Host SHALL report unknown or foreign
pull requests and leave them untouched.

#### Scenario: A foreign pull request resembles an automation pull request
- **WHEN** a pull request carries an automation label or branch prefix but has a foreign author, source
  repository, target branch, or change association
- **THEN** the monitor reports the mismatch and performs no branch update, approval transition, or merge


### Requirement: Automation workspace

The automation SHALL run in one dedicated clean checkout shared by the registry jobs and persistent issue
sessions. Bootstrap SHALL create or reuse an independent clone, defaulting to a sibling of the main checkout,
and copy the machine-local registry into it. Bootstrap SHALL switch the creating session to the automation
checkout for task creation so the tasks capture that checkout. A first installation from the main checkout
SHALL work.

#### Scenario: Bootstrap runs from the main checkout
- **WHEN** the owner runs bootstrap on a first installation with no automation checkout
- **THEN** bootstrap creates an independent clone, copies the registry, and creates the tasks in that clone
  without changing the main checkout's working tree or index

#### Scenario: An existing automation checkout is reused
- **WHEN** a clean automation checkout for the configured repository already exists
- **THEN** bootstrap reuses it and preserves its workspace-local review evidence and backlog state

#### Scenario: Issue sessions share the automation checkout
- **WHEN** independent issue sessions prepare changes and later receive owner feedback
- **THEN** their branch-dependent operations use the automation checkout and retain access to its review
  evidence


### Requirement: Automation workspace state boundaries

The automation checkout's `.dsh` directory SHALL hold the workspace-local whole-spec review records,
authenticated receipts, and backlog state. The retrospective SHALL read the owner's evidence and maintain
its private publisher progress in the main checkout. Automation MUST NOT modify the main checkout's working
tree or index.

#### Scenario: The implementation job sees the proposal's PASS and receipt
- **WHEN** the proposal review and receipt were recorded in the automation checkout and the change merged
- **THEN** the implementation job reads the same `PASS` and receipt and can evaluate the change for
  selection

#### Scenario: The retrospective keeps the owner's state
- **WHEN** the retrospective job runs
- **THEN** its evidence and publisher progress stay in the main checkout while the backlog state stays in
  the automation checkout

#### Scenario: The main checkout stays clean
- **WHEN** any job or issue session runs
- **THEN** the main checkout's working tree and index are unchanged


### Requirement: Automation checkout lock

The Host SHALL serialize operations that depend on the shared checkout's HEAD, branch, index, or mutable
working tree through one checkout lock. The lock SHALL cover proposal, implementation, monitor, and persistent
issue sessions. A waiting or resumed operation SHALL verify its expected branch and revision after acquiring
the lock. An operation that loses ownership of the lock SHALL stop before changing the checkout or publishing
its result.

#### Scenario: The implementation waits for the shared checkout
- **WHEN** the proposal job holds the lock on `automation/change/A` and the implementation job needs the
  target branch in the same checkout
- **THEN** the implementation job waits and verifies its expected branch and revision after acquiring the
  lock

#### Scenario: A branch switch waits for the lock
- **WHEN** the proposal job holds the lock on `automation/change/A` and the monitor needs
  `automation/impl/B`
- **THEN** the monitor waits and leaves the proposal job's HEAD and index unchanged until the lock is
  released

#### Scenario: A resumed issue session finds a different branch
- **WHEN** an issue session resumes after another session used the shared checkout
- **THEN** it acquires the lock and verifies the intended branch and revision before continuing its
  branch-dependent work

#### Scenario: A lost lock stops publication
- **WHEN** an operation loses its checkout lock before the prepared result is published
- **THEN** it stops and requires reconciliation of the checkout and publication state before proceeding


### Requirement: Checkout concurrency boundaries

Independent issue analysis, GitHub reads, review discussions, and lane worktrees SHALL be able to proceed
concurrently. Waiting for an owner response MUST NOT retain the checkout lock.

#### Scenario: Lane workers are independent
- **WHEN** a lane worktree is active
- **THEN** its writes do not require the checkout lock and do not change the shared checkout's HEAD or index

#### Scenario: Owner review does not block unrelated work
- **WHEN** a proposal waits for the owner's review
- **THEN** its session releases the checkout lock and another eligible issue can use the checkout


### Requirement: OpenSpec stage labels

The Host SHALL support the following nine OpenSpec workflow labels alongside the existing approval,
automation, discovery, and priority labels.

- `openspec-explore` (Issue): The owner requests preliminary analysis
- `openspec-explore-done` (Issue): The exploration report has been published and verified
- `openspec-propose` (Issue): The owner requests a review-ready OpenSpec proposal

#### Scenario: The owner requests a stage
- **WHEN** the repository owner applies `openspec-explore`, `openspec-propose`, or `openspec-apply` to an
  issue
- **THEN** the Host records the authenticated initiating event and evaluates the corresponding stage


### Requirement: OpenSpec proposal readiness labels

The Host SHALL support these OpenSpec workflow labels:

- `openspec-propose-done` (Issue): The proposal pull request and issue link have been verified
- `openspec-change-proposal` (Pull request): The pull request presents an OpenSpec plan
- `openspec-apply-ready` (Issue): The proposal has merged and its adoption evidence is available

#### Scenario: A pull-request label describes its purpose
- **WHEN** an app-authored pull request carries `openspec-change-proposal` or `openspec-change-applying`
- **THEN** the Host verifies the corresponding pull-request protocol and requires independent ownership and
  approval evidence


### Requirement: OpenSpec implementation stage labels

The Host SHALL support these OpenSpec workflow labels:

- `openspec-apply` (Issue): The owner requests implementation
- `openspec-change-applying` (Pull request): The pull request presents the implementation
- `openspec-apply-done` (Issue): The default name of the configured completion label; the implementation and archive have merged

#### Scenario: Another account applies a request label
- **WHEN** an account other than the configured repository owner applies a stage request label
- **THEN** the Host starts no stage from that event and reports the missing owner authorization


### Requirement: OpenSpec stage request authority

The Host SHALL accept `openspec-explore`, `openspec-propose`, and `openspec-apply` as explicit stage
requests only after verifying that the initiating GitHub label event belongs to the configured repository
owner. The other six labels SHALL describe automation-maintained status or pull-request purpose. A status
label, a comment, or another account's label application MUST NOT authorize a stage or grant approval.

#### Scenario: A status label grants no authority
- **WHEN** an issue carries `openspec-explore-done`, `openspec-propose-done`, `openspec-apply-ready`, or
  `openspec-apply-done` without an applicable owner request
- **THEN** the Host does not infer a new owner request or pull-request approval from that label


### Requirement: OpenSpec label transitions

The automation MUST NOT apply an owner request label or the nightly approval label itself. It SHALL preserve
unrelated labels. A replacement SHALL add and confirm the destination label before removing the consumed
request label. The Host SHALL verify the result and resume incomplete transitions from the observed GitHub
state.

#### Scenario: A label replacement preserves unrelated labels
- **WHEN** an issue with unrelated labels completes a requested stage
- **THEN** the Host confirms the destination label, removes the consumed request label, and preserves the
  unrelated labels

#### Scenario: A label replacement is interrupted
- **WHEN** the destination label was added but removal of the request label was interrupted
- **THEN** the next run verifies the completed work and finishes the replacement without repeating the
  stage

#### Scenario: The destination label cannot be confirmed
- **WHEN** GitHub does not confirm the requested completion label
- **THEN** the Host keeps the transition pending and does not remove the consumed request label


### Requirement: Stage entry and nightly coexistence

The label-driven lifecycle SHALL run alongside the existing nightly proposal, discovery, retrospective, and
implementation jobs. The owner SHALL be able to enter at exploration, proposal, or implementation without
having completed earlier optional stages.

#### Scenario: Exploration is the first requested stage
- **WHEN** the owner applies `openspec-explore` to an issue with no prior automation history
- **THEN** the issue enters exploration and waits for a further owner request after its report is published

#### Scenario: Proposal starts without exploration
- **WHEN** the owner applies `openspec-propose` to an issue that has never been explored
- **THEN** the proposal stage starts without creating an exploration report or requiring
  `openspec-explore-done`

#### Scenario: Implementation starts without earlier stages
- **WHEN** the owner applies `openspec-apply` to an issue with no earlier exploration or adopted proposal
- **THEN** the Host evaluates the direct application path without requiring an exploration or proposal pull
  request


### Requirement: Explicit request precedence and persisted state

An explicit owner request SHALL take precedence over nightly selection for its issue. The Host SHALL persist
the issue's participation mode, initiating events, completed stages, covered change, and outstanding owner
decisions across runs and restarts. A completed exploration MUST NOT implicitly request a proposal. A merged
label-driven proposal MUST wait for an explicit `openspec-apply` request.

#### Scenario: An explicit request takes precedence over nightly selection
- **WHEN** an issue carries `approved for work` and an outstanding owner-applied OpenSpec request
- **THEN** the nightly job respects the explicit stage and creates no competing change or publication

#### Scenario: Completed exploration preserves the owner's pause
- **WHEN** an issue has completed label-driven exploration and still carries `approved for work`
- **THEN** the nightly proposal job leaves it waiting for the owner's next stage request

#### Scenario: A merged label-driven proposal waits for application
- **WHEN** a label-driven proposal has merged with a valid receipt and the issue carries
  `openspec-apply-ready` and `approved for work`
- **THEN** the nightly implementation job starts no worker until the owner applies `openspec-apply`


### Requirement: Multiple requests and replay reconciliation

When multiple requests coexist, the Host SHALL reconcile previously completed work and the most advanced
applicable owner request before dispatch. It MUST NOT repeat a completed stage as a prerequisite for a later
stage. A new owner application of a request label after completion SHALL be distinguishable from a replay of
the original event.

#### Scenario: Multiple requests exist on one issue
- **WHEN** several owner request labels coexist and an earlier stage is already complete
- **THEN** the Host reconciles the completed stage and dispatches the most advanced applicable request
  without repeating completed work

#### Scenario: A new request differs from a replay
- **WHEN** the owner reapplies a request label after the previous request completed
- **THEN** the Host evaluates the new initiating event against the current issue and change state while a
  repeated delivery of the original event creates no new work


### Requirement: Shared ownership across selectors

Nightly jobs and explicit requests SHALL share issue ownership, change selection, claims, publication
records, and review evidence. Concurrent selection MUST NOT create duplicate changes, sessions, workers, or
pull requests.

#### Scenario: Nightly work continues independently
- **WHEN** one issue waits for an explicit stage request and another eligible issue belongs solely to the
  nightly flow
- **THEN** the nightly job proceeds with the independent issue and preserves the first issue's wait


### Requirement: Persistent issue sessions

The Host SHALL maintain a unique binding between the repository identity, issue number, Harness task id,
and DSH session id for every participating issue. Each issue SHALL have exactly one persistent issue
conversation. Each persistent issue conversation SHALL belong to exactly one issue.

#### Scenario: A session cannot belong to two issues
- **WHEN** a proposed binding refers to a session already bound to another issue
- **THEN** the Host refuses the binding and reports the conflict privately


### Requirement: Issue session reservation and first delivery

On the first accepted request, the Host SHALL reserve the binding and create a dedicated Harness task with
`target: new_once` in the automation checkout. The first delivery SHALL establish the session. The Host
SHALL record the resulting session id before accepting further stage deliveries for that issue.

#### Scenario: The first request creates one persistent session
- **WHEN** the first accepted request for an issue is dispatched
- **THEN** the Host reserves one binding, creates one `new_once` task, and records the session established
  by its first delivery

#### Scenario: An issue enters at a later stage
- **WHEN** an issue first participates through `openspec-propose` or `openspec-apply`
- **THEN** the first requested stage establishes its persistent session and later stages reuse that session

#### Scenario: Concurrent selectors encounter the same issue
- **WHEN** a monitor run and a nightly job both encounter an issue without a completed binding
- **THEN** only one reservation and one persistent task establish its conversation


### Requirement: Issue session delivery routing

The monitor and nightly jobs SHALL deliver subsequent stages, follow-ups, decisions, and pull-request
discussion to that same session. Once the binding exists, the Host SHALL be able to queue a prompt into the
existing session using a stable request identity. Each delivery SHALL identify the stage and the GitHub event
or revision that prompted it.

#### Scenario: All stages reuse the original session
- **WHEN** an issue proceeds from exploration through proposal, proposal review, implementation, and
  implementation review
- **THEN** every stage and owner discussion is delivered to the same recorded issue session


### Requirement: Issue delivery serialization and retry

The Host SHALL serialize deliveries within an issue and permit independent issue sessions to run in
parallel. A retry SHALL reconcile the existing task, session, and delivery record before creating or
delivering anything. An idle issue task MUST NOT run an independent GitHub polling loop.

#### Scenario: Independent issues run in parallel
- **WHEN** separate issues have accepted requests and no conflicting branch operation
- **THEN** their distinct persistent sessions can process the requests concurrently

#### Scenario: One issue has several pending deliveries
- **WHEN** several owner remarks and a stage transition become pending for one issue
- **THEN** the Host serializes their delivery to its existing session and records each delivery separately

#### Scenario: The first delivery is interrupted
- **WHEN** the issue task has established a session but recording its binding was interrupted
- **THEN** recovery reconciles the owned task and session before attempting another delivery and creates no
  second conversation


### Requirement: Registry and worker execution contexts

Registry sessions, tagged lane workers, and review workers SHALL remain execution contexts for their
respective jobs. They MUST NOT replace the issue conversation or receive the owner's pull-request discussion
as a new conversation.

#### Scenario: A registry task starts a fresh session
- **WHEN** a new monitor or nightly registry session starts
- **THEN** it coordinates work through the existing issue bindings and does not replace the issue
  conversations


### Requirement: Unavailable issue sessions and retained bindings

A missing, archived, or inconsistent bound session SHALL stop automatic delivery for that issue and produce a
private recovery action on the board. A restart MUST NOT silently create a replacement conversation. A
completed issue SHALL retain its binding for reuse if reopened.

#### Scenario: A bound session is unavailable
- **WHEN** the recorded issue session is missing, archived, or inconsistent with its task
- **THEN** the Host suspends automatic delivery for that issue and shows the recovery action without
  creating a replacement session

#### Scenario: A completed issue is reopened
- **WHEN** the owner reopens a previously completed issue and requests further work
- **THEN** the Host reconciles and reuses the original issue binding


### Requirement: Public issue session marker

The Host MAY maintain a dedicated machine-readable marker containing the issue's `sessionId` in the GitHub
issue description. The marker SHALL contain only the routing metadata required to identify the bound
session. The Host SHALL read the latest issue description before an update, preserve the owner's text and
unrelated markers, and verify the resulting description after publication.

#### Scenario: The Host publishes a routing marker
- **WHEN** a persistent session has been established and the Host records its id in the issue description
- **THEN** the description contains the dedicated marker, the owner's existing text and unrelated markers
  are preserved, and the Host verifies the published result

#### Scenario: The owner edits the description before publication
- **WHEN** the owner changes the issue description after the session is established and before the marker
  update
- **THEN** the Host reads the latest description and preserves the owner's changes while maintaining the
  marker


### Requirement: Session identifier publication boundary

The public-content sanitizer SHALL permit a session identifier only in this dedicated Host-generated
marker. Ordinary issue drafts, exploration reports, pull-request descriptions, comments, inline discussions,
review replies, and discovery publications MUST NOT contain session identifiers, session transcripts,
credentials, machine paths, or private operational data.

#### Scenario: An ordinary publication contains a session identifier
- **WHEN** an issue draft, report, pull-request description, comment, or review reply contains a session
  identifier outside the dedicated Host-generated marker
- **THEN** the sanitizer blocks publication and records the failed rule privately

#### Scenario: A discovery job attempts an issue-body edit
- **WHEN** a discovery job attempts to use the routing marker exception to change a canonical issue
  description
- **THEN** the publisher refuses the edit and leaves the description unchanged


### Requirement: Local binding authority over public markers

The local binding SHALL remain authoritative. Before delivery, the Host SHALL verify agreement between any
public marker and the locally owned task, repository, issue, session, and automation checkout. A copied,
malformed, conflicting, or unverifiable marker MUST NOT redirect a delivery, replace a valid binding, or
authorize a stage, approval, or merge. The Host SHALL report conflicts privately and reconcile interrupted
marker writes against the saved binding.

#### Scenario: A valid marker agrees with local state
- **WHEN** the public marker and the locally owned issue task identify the same session, repository, issue,
  and checkout
- **THEN** the Host can resume delivery to the verified session

#### Scenario: A marker is copied from another issue
- **WHEN** an issue description contains a `sessionId` belonging to a different issue
- **THEN** the Host refuses the redirection, preserves the existing binding, and reports the conflict
  privately

#### Scenario: A marker lacks local ownership evidence
- **WHEN** a public issue description contains a session identifier that the Host cannot verify against its
  owned task and checkout
- **THEN** the identifier grants no delivery or execution authority

#### Scenario: A marker update is interrupted
- **WHEN** the Host loses confirmation after publishing the routing marker
- **THEN** the next run reconciles the observed description with the saved binding before issuing another
  update


### Requirement: Polling and state reconciliation

The monitor SHALL be the single configurable GitHub polling entry point for the label-driven lifecycle and
pull-request processing. It SHALL use the registry recurrence rule, defaulting to every 30 minutes. The
capability MUST NOT require a webhook receiver, continuously running external service, or separate polling
schedule for each issue.

#### Scenario: The monitor discovers owner requests
- **WHEN** the configured monitor task runs after the owner has requested stages on several issues
- **THEN** it evaluates all eligible requests and dispatches them through their issue bindings without
  requiring a webhook or another service

#### Scenario: The polling interval changes
- **WHEN** the owner changes the monitor recurrence rule and runs sync
- **THEN** the existing monitor task uses the new interval and the persistent issue sessions remain
  unchanged


### Requirement: Run reconciliation before action

On each relevant run, the monitor and nightly jobs SHALL reconcile current issue labels and initiating
events, issue discussion, change ownership, linked pull requests, pending publications, reviews, review
threads, checks, conflicts, and merge or closure state before acting. The monitor SHALL resume interrupted
transitions and reconcile previously tracked pull requests whose final state is not yet confirmed.

#### Scenario: A merge occurred between polls
- **WHEN** a previously tracked pull request has merged since the last monitor run
- **THEN** the monitor verifies the merge and resumes the appropriate issue and change transitions

#### Scenario: A pull request closed without merging
- **WHEN** a tracked pull request is closed without a merge
- **THEN** the monitor records the closure, grants no merge-dependent status, and reports the required
  recovery action

#### Scenario: A nightly job encounters pending work
- **WHEN** a nightly job finds a pending publication or an existing pull request for a candidate
- **THEN** it reconciles that work before considering a new dispatch or publication


### Requirement: Complete GitHub result inventory

The Host SHALL enumerate every relevant page of GitHub results. Page sizes and internal read batches MUST NOT
truncate the eligible issue or change set. When the available evidence cannot establish complete selection,
ownership, or authorization, the affected operation SHALL stop and report the incomplete inventory.

#### Scenario: A later page contains eligible work
- **WHEN** relevant issues, pull requests, comments, or reviews extend beyond the first GitHub results page
- **THEN** the Host reads the remaining pages and includes their evidence in its decisions

#### Scenario: An inventory is incomplete
- **WHEN** a GitHub read fails before the Host can establish the complete ownership or approval evidence
- **THEN** the affected operation stops without publishing duplicate work or assuming authorization


### Requirement: Approved-only change selection

The nightly proposal job SHALL select only open issues carrying the configured approval label
(`approved for work` by default). It SHALL exclude issues owned by an open proposal or implementation pull
request, a pending publication, an active change's standalone `Fixes #<n>` line on the fetched target branch,
or an archived change awaiting release closeout. It SHALL also exclude issues whose explicit stage requests
or recorded label-driven waits take precedence.

#### Scenario: An approved issue becomes a candidate
- **WHEN** an open issue carries `approved for work` and no active change, open pull request, pending
  publication, archived-unreleased change, or explicit stage wait owns it
- **THEN** the issue enters the nightly triage candidate set

#### Scenario: An unapproved issue waits
- **WHEN** an open issue lacks the approval label and has no explicit stage request
- **THEN** the nightly job creates no change for it and reports that it waits for the owner

#### Scenario: An active change owns the issue
- **WHEN** the issue is named by an active change's standalone `Fixes #<n>` line on the fetched target
  branch
- **THEN** the job skips it and names the active change as the reason

#### Scenario: A live proposal is skipped
- **WHEN** an approved issue is already named by an open proposal pull request
- **THEN** the job skips it without opening a second pull request

#### Scenario: An implementation already owns the issue
- **WHEN** an approved issue has an open implementation pull request or a pending implementation
  publication
- **THEN** the proposal job reports the existing work and prepares no competing change

#### Scenario: An archived unreleased change owns the issue
- **WHEN** an approved issue is named by an archived change's standalone `Fixes #<n>` line and release
  closeout has not closed it
- **THEN** the job skips it and names the pending release as the reason


### Requirement: Nightly triage and eligibility recheck

The job SHALL retain the existing triage handling of duplicates and already-fixed issues with supporting
evidence. It SHALL report every skipped approved issue and recheck eligibility before preparing or publishing
a change. It MUST NOT set the approval label itself or impose a per-run change limit.

#### Scenario: A duplicate or already-fixed issue is identified
- **WHEN** triage establishes that an approved issue duplicates existing work or is already fixed
- **THEN** the job records the disposition and supporting evidence without creating a redundant change

#### Scenario: Eligibility changes before publication
- **WHEN** another run establishes ownership after an issue was selected
- **THEN** the job rechecks eligibility and reports the existing work without publishing a duplicate

#### Scenario: Every eligible cluster is considered
- **WHEN** the nightly job finds several independent eligible issue clusters
- **THEN** it considers all of them without truncating the change set at a configured or implicit change cap

#### Scenario: The automation never approves an issue
- **WHEN** the automation publishes or updates an issue
- **THEN** it never adds `approved for work` or an owner request label


### Requirement: Explicit proposal selection authority

An authenticated `openspec-propose` request SHALL supply its own selection authority without requiring
`approved for work`. Both proposal paths SHALL use the same plan preparation, review, deduplication, and
publication protocol.

#### Scenario: An explicit proposal request needs no nightly approval label
- **WHEN** the owner applies `openspec-propose` to an otherwise eligible issue without `approved for work`
- **THEN** the proposal stage can proceed under the authenticated owner request


### Requirement: Shared changes and separate issue conversations

The Host SHALL allow compatible issues to share one OpenSpec change and SHALL record the complete covered
issue set before publishing that change. A shared change SHALL have one stable change name, one proposal
branch when a proposal is requested, one implementation branch, and one pull request per applicable stage.
Every covered issue SHALL retain its own persistent session, stage history, links, and status transitions.

#### Scenario: Related issues share one change
- **WHEN** several compatible issues require the same OpenSpec change
- **THEN** the Host records all covered issues and prepares one change with one pull request per applicable
  stage

#### Scenario: Independent issues retain independent changes
- **WHEN** issues require unrelated work
- **THEN** they can proceed in parallel through separate changes and separate issue sessions

#### Scenario: A shared change preserves the session bijection
- **WHEN** two issues are grouped into one change
- **THEN** each issue keeps its own session and both bindings reference the shared change

#### Scenario: Shared status is recorded per issue
- **WHEN** a shared pull request is published or merged
- **THEN** the Host verifies and records the appropriate link and status transition independently for every
  covered issue


### Requirement: Shared change coordinator and remark routing

The Host SHALL assign one participating issue session to coordinate the shared change and persist that
assignment for recovery. Other participating sessions SHALL contribute their issue-specific context and
receive the shared decisions and results. Each pull-request remark SHALL be handled once in the responsible
original issue session, with relevant outcomes delivered to the other affected sessions.

#### Scenario: A shared change resumes after interruption
- **WHEN** a run stops after assigning a coordinating session and before publishing the shared proposal
- **THEN** the next run recovers the same covered issue set and coordinator without opening competing
  branches or pull requests

#### Scenario: A shared pull request receives a remark
- **WHEN** the owner leaves a remark relevant to several covered issues
- **THEN** the responsible original issue session handles it once, the app publishes one contextual reply,
  and the other affected sessions receive the outcome


### Requirement: Shared scope and owner authorization

Grouping SHALL respect the owner's stage choices. The complete shared scope SHALL be visible before
approval. Every label-driven issue included in a shared implementation SHALL have the required owner
authorization before implementation starts. Issues with incompatible timing SHALL remain separate or wait
for the owner to resolve the scope.

#### Scenario: A covered issue remains deferred
- **WHEN** the owner requests implementation for one label-driven issue in a shared proposal and another
  covered label-driven issue is still waiting
- **THEN** the Host does not silently implement the deferred issue and reports the unresolved scope or
  authorization


### Requirement: Issue exploration

On an authenticated `openspec-explore` request, the Host SHALL deliver `openspec-explore` with the GitHub
issue URL to the issue's persistent session. The session SHALL read the issue, existing discussion, and
relevant repository context and perform preliminary analysis without creating an OpenSpec change or
implementing a fix.

#### Scenario: An exploration request starts preliminary analysis
- **WHEN** the owner applies `openspec-explore` to an issue
- **THEN** the issue session receives `openspec-explore` with that issue's GitHub URL and reads its
  discussion and relevant repository context


### Requirement: Exploration report publication

The app SHALL publish the sanitized exploration report as a comment on that issue and mention the repository
owner. The report SHALL include the findings, relevant evidence, possible approaches, and unresolved
questions where applicable.

#### Scenario: Exploration publishes its report on the issue
- **WHEN** preliminary analysis completes
- **THEN** the app posts the findings, evidence, possible approaches, and applicable questions as a
  sanitized comment on the issue and mentions the repository owner


### Requirement: Exploration publication confirmation and recovery

The Host SHALL record the publication intent and verify the published comment's issue, app identity, and
report marker before replacing `openspec-explore` with `openspec-explore-done`. A failed or uncertain
publication SHALL leave the stage pending. Recovery SHALL locate the existing report before attempting
another publication. Issue-specific exploration MUST NOT consume a nightly discovery publication cap.

#### Scenario: Confirmed publication completes exploration
- **WHEN** the Host reads back the expected app-authored exploration report on the correct issue
- **THEN** it adds and confirms `openspec-explore-done`, removes `openspec-explore`, and records the
  completed stage

#### Scenario: An uncertain report publication is retried safely
- **WHEN** the report may have been published but the original run failed before confirmation
- **THEN** the next run locates and verifies the existing report before attempting another comment and
  publishes no duplicate

#### Scenario: A failed report leaves exploration pending
- **WHEN** the report cannot be published or verified
- **THEN** the Host does not grant `openspec-explore-done` and retains the pending request for recovery

#### Scenario: Exploration creates no implementation
- **WHEN** the exploration stage completes
- **THEN** it has created no OpenSpec change, implementation, or pull request and has consumed no nightly
  discovery publication allowance


### Requirement: Proposal preparation

On an authenticated `openspec-propose` request, the Host SHALL deliver `openspec-propose` with the GitHub
issue URL to the issue's persistent session. The proposal session SHALL read the issue and all its comments,
including any exploration report. A shared proposal SHALL include the corresponding material from every
covered issue.

#### Scenario: Proposal reads the exploration report
- **WHEN** the owner requests a proposal after an exploration report and further issue comments were
  published
- **THEN** the original issue session reads the issue, the report, and all subsequent comments before
  preparing the plan

#### Scenario: Proposal reads every discussion page
- **WHEN** an issue's comments extend across multiple GitHub pages
- **THEN** the proposal session considers the complete discussion before preparing the plan

#### Scenario: A shared proposal reads every covered issue
- **WHEN** related issues are assigned to a shared proposal
- **THEN** the coordinating session receives the issue-specific context and complete discussion for each
  covered issue


### Requirement: Unattended proposal artifacts

The proposal method SHALL prepare the complete OpenSpec plan directly under `openspec/changes/<name>/` on
`automation/change/<name>` in the automation checkout. The unattended path SHALL create the artifacts
without initiating interactive change intake. The plan SHALL contain `proposal.md`, `design.md`, delta
specs, `tasks.md`, and `.openspec.yaml` with its `created` date. Each resolved issue SHALL have one
standalone `Fixes #<n>` line in `proposal.md`.

#### Scenario: The unattended proposal creates complete artifacts
- **WHEN** a candidate enters proposal preparation
- **THEN** its proposal branch contains the complete OpenSpec plan and creation date without waiting for
  interactive change intake

#### Scenario: The proposal identifies every resolved issue
- **WHEN** a plan resolves several issues
- **THEN** `proposal.md` contains one standalone `Fixes #<n>` line per resolved issue and the resolved set
  matches the selected scope

#### Scenario: A mismatched issue set blocks publication
- **WHEN** the plan omits a selected issue or claims an unselected resolved issue
- **THEN** the Host reports the mismatch and opens no proposal pull request


### Requirement: Proposal validation and review

The selected issue set SHALL match the plan's resolved issues. Before publication, the committed plan SHALL
pass `openspec validate <name> --strict` and obtain a current whole-spec review `PASS` from `workflows` for
the same plan. A failed, missing, or stale review SHALL keep the proposal unpublished.

#### Scenario: Strict validation fails
- **WHEN** `openspec validate <name> --strict` fails for the committed plan
- **THEN** the proposal stays unpublished and the run reports the validation failure

#### Scenario: A stale review cannot authorize publication
- **WHEN** the plan changes after its whole-spec review passed
- **THEN** the earlier `PASS` cannot authorize publication of the changed plan and a current review is
  required


### Requirement: One change pull request per change

The app SHALL open one review-ready proposal pull request per change from `automation/change/<name>` to the
configured target branch with the `openspec-change-proposal` label. The general `automation` label MAY remain
alongside the stage label.

#### Scenario: Two clusters produce two pull requests
- **WHEN** the selected issues form two independent changes
- **THEN** the app opens two proposal pull requests on separate change branches

#### Scenario: Several issues share one proposal pull request
- **WHEN** one change resolves several compatible issues
- **THEN** the app opens one proposal pull request with a separate `Refs #<n>` line for each covered issue

#### Scenario: The proposal pull request is labeled
- **WHEN** the proposal pull request is published
- **THEN** GitHub confirms the `openspec-change-proposal` label on the expected app-authored pull request


### Requirement: Proposal pull request content

The pull request SHALL contain only the committed plan artifacts and MUST NOT contain implementation code,
an archive, or a shared version change. Its body SHALL contain one separate `Refs #<n>` line for every
covered issue and MUST NOT contain an issue-closing keyword. The app SHALL direct outstanding questions to
the repository owner in the description or in comments attached to the relevant lines. It MUST NOT invent
questions when none remain.

#### Scenario: The pull request carries only the plan
- **WHEN** the proposal pull request opens
- **THEN** its change directory stays under `openspec/changes/<name>/` and the pull request contains no
  implementation, archive entry, or shared version change

#### Scenario: The pull request body does not close issues
- **WHEN** the proposal pull request body names its covered issues
- **THEN** it uses `Refs #<n>` for each issue and contains no issue-closing keyword

#### Scenario: The plan carries its creation date
- **WHEN** the proposal job writes the plan
- **THEN** the pull request contains `.openspec.yaml` with its `created` date and the implementation queue
  can read it

#### Scenario: A failed review opens nothing
- **WHEN** the whole-spec review does not return a current `PASS`
- **THEN** no proposal pull request opens and the run reports the review result

#### Scenario: An unresolved question is addressed to the owner
- **WHEN** the proposal has an outstanding question about a specific requirement
- **THEN** the app addresses the repository owner in the pull-request description or a comment on the
  relevant lines

#### Scenario: No question remains
- **WHEN** the proposal is complete and has no unresolved question
- **THEN** the app publishes the review-ready proposal without adding an artificial question


### Requirement: Proposal pull request verification and completion

The Host SHALL verify the app author, repository, source and target branches, head, stage label, and exact
issue references through GitHub. It SHALL confirm the association with every covered issue, repair a missing
backlink, and record the pull-request URL against each issue. Only after confirming the pull request and its
issue association SHALL the Host replace each applicable `openspec-propose` request with
`openspec-propose-done`.

#### Scenario: A missing issue backlink is repaired
- **WHEN** GitHub confirms the proposal pull request but a covered issue lacks its association
- **THEN** the Host repairs and verifies the association before completing that issue's proposal stage

#### Scenario: An interrupted proposal publication resumes
- **WHEN** a proposal pull request exists but the stage label, association, or issue transition was not
  confirmed
- **THEN** the Host reconciles the existing pull request and completes the missing steps without creating
  another pull request


### Requirement: Proposal completion boundary

Proposal completion SHALL mean that the review-ready pull request is available. It MUST NOT imply owner
approval, adoption, or merge.

#### Scenario: Verified publication completes the proposal stage
- **WHEN** the app-authored pull request, stage label, exact issue references, and issue associations are
  confirmed
- **THEN** the Host records the pull-request URL, replaces each applicable `openspec-propose` request with
  `openspec-propose-done`, and waits for owner review


### Requirement: Owner approval review

The monitor SHALL present a reviewable proposal or implementation head through an app-authored comment and
record the pull request, presentation comment id, presentation time, and exact head SHA. It SHALL record the
accepted review id, reviewing account, reviewed commit, and submission time separately.

#### Scenario: The owner approves
- **WHEN** the owner submits an `APPROVED` review on the presented head after the presentation comment
- **THEN** the monitor records the review identity and starts the approval path for that pull request

#### Scenario: A review is encountered again
- **WHEN** a later monitor run encounters the same processed review and unchanged revision
- **THEN** it reconciles the current authorization without repeating the completed review action


### Requirement: Qualifying owner approval

Only a standard GitHub `APPROVED` review by the repository owner's user account on the presented commit,
submitted after its presentation, SHALL authorize the corresponding transition. An approval from the app
or another account, an approval comment, a review predating presentation, or a review of another commit MUST
NOT grant authority. The monitor MUST NOT process a review twice.

#### Scenario: The app's own review is ignored
- **WHEN** a review or comment authored by the automation app is read
- **THEN** it never counts as the owner's approval or initiates an owner-directed revision

#### Scenario: A foreign review is ignored
- **WHEN** another account submits an approval review
- **THEN** the monitor neither approves nor updates the branch from that review

#### Scenario: An approval comment grants no authority
- **WHEN** the owner writes an approval comment or `/approve` without submitting a standard GitHub
  `APPROVED` review
- **THEN** the monitor grants no approval authority from that comment

#### Scenario: A changes-requested review is a remark
- **WHEN** the owner submits a changes-requested review
- **THEN** the monitor processes its feedback and blocks the approval path

#### Scenario: An approval before presentation is ignored
- **WHEN** the owner submitted an approval before the app presented the corresponding head
- **THEN** the approval grants no authority and the monitor waits for a qualifying review

#### Scenario: A review of another commit is ignored
- **WHEN** the owner approves a commit different from the presented revision
- **THEN** the monitor rejects the review for the current presentation


### Requirement: Live approval history and revocation

The Host SHALL read the complete live review history and owner discussion when determining whether the
accepted approval still stands. It SHALL reject a dismissed or missing review, a superseding
changes-requested review, unresolved subsequent owner feedback, an unauthorized head change, or unavailable
approval evidence. It MUST NOT fall back to an older approval after the accepted review is revoked.

#### Scenario: A later review page revokes approval
- **WHEN** an accepted approval appears on an earlier page and a superseding changes-requested review
  appears on a later page
- **THEN** the monitor reads both pages and refuses the approval-dependent action

#### Scenario: A dismissed review cannot fall back to an earlier approval
- **WHEN** the accepted review is dismissed and an older `APPROVED` review remains visible
- **THEN** the monitor refuses the transition until a fresh qualifying approval is established

#### Scenario: Approval evidence becomes unavailable
- **WHEN** the Host cannot verify the recorded review against the complete live GitHub state
- **THEN** the saved approval record alone authorizes no archive publication or merge


### Requirement: Revised head requires fresh approval

A revised proposal or implementation SHALL receive a new presentation and require fresh approval. The only
successor permitted to rely on an earlier implementation approval SHALL be the verified archive-only commit
authorized by that approval.

#### Scenario: A new implementation or proposal head invalidates approval
- **WHEN** a commit changes the reviewed proposal or implementation after approval
- **THEN** the old approval no longer authorizes that work and the revised head requires a new presentation
  and approval


### Requirement: Approval receipts and plan identity

The automation SHALL obtain adoption evidence from the `workflows` Host. The Host SHALL compute the plan
digest from the approved commit's tree and require the live owner approval, successful strict validation,
green required checks, and a current whole-spec `PASS` for that same plan before signing the standard
adoption receipt. First issuance SHALL require no existing receipt.

#### Scenario: The first issuance needs no saved receipt
- **WHEN** the owner approves the first plan for a change and the validation, whole-spec review, and checks
  are current
- **THEN** the `workflows` Host signs the receipt for the approved commit's plan digest without requiring
  a previously saved receipt

#### Scenario: The working copy differs from the approved commit
- **WHEN** the local working copy has a current `PASS` for a plan different from the approved commit's tree
- **THEN** the Host signs no receipt for the unapproved working-copy plan


### Requirement: Receipt signing scope and plan binding

The signing protocol SHALL support an approved proposal head and an approved implementation head carrying
a directly introduced or revised plan. A receipt SHALL bind the workspace, change name, and authenticated
plan digest. A receipt for an earlier plan MUST NOT authorize a different plan under the same change name.

#### Scenario: A direct implementation receives adoption evidence
- **WHEN** the owner approves an implementation head that contains a directly prepared plan and the required
  plan evidence and checks are current
- **THEN** the Host can authenticate adoption from that implementation head before archive

#### Scenario: A revised plan requires its own receipt
- **WHEN** a merged proposal carried plan A and the implementation presents a revised plan B
- **THEN** the receipt for A grants no authority over B and the Host requires approval and current evidence
  for B before issuing its receipt


### Requirement: Read-only receipt verification boundary

The automation SHALL use the `workflows` read-only verification of the receipt signature, workspace, change
name, plan digest, current whole-spec evidence, and supplied commit tree. Verification MUST NOT create or
replace evidence. Backlog automation MUST NOT generate review verdicts, sign receipts itself, or substitute
a working-copy digest for the approved commit's tree.

#### Scenario: A bad signature cannot authorize work
- **WHEN** the stored receipt has the expected plan digest and an invalid Host signature
- **THEN** verification returns no authorization and the affected operation stops

#### Scenario: Verification is read-only
- **WHEN** the automation verifies a saved receipt against a selected commit tree
- **THEN** the verification leaves receipt and review evidence unchanged


### Requirement: Proposal approval and merge

After a qualifying proposal approval, the monitor SHALL verify the presented head, current plan, live owner
review, strict validation, current whole-spec `PASS`, and green required checks. It SHALL obtain and verify
the authenticated adoption receipt for the approved plan. Immediately before merging, it SHALL recheck the
live authorization and actual pull-request head.

#### Scenario: The presented revision is approved
- **WHEN** the owner's review approves the presented proposal head and the validation, review evidence, and
  checks pass
- **THEN** the Host obtains the authenticated receipt for that plan and the app merges the pull request
  against the expected head

#### Scenario: A later head invalidates the approval
- **WHEN** a commit moves the proposal head after presentation and approval, even with its own `PASS` and
  green checks
- **THEN** the old approval authorizes no receipt for the new head and the monitor merges nothing

#### Scenario: A red check blocks the merge
- **WHEN** a required check on the approved proposal fails
- **THEN** the monitor merges nothing and reports the failure

#### Scenario: Approval is revoked after receipt issuance
- **WHEN** the Host has obtained the receipt but the accepted owner review is dismissed before the merge
- **THEN** the monitor refuses the merge and grants no implementation readiness


### Requirement: Proposal merge confirmation and readiness

The app SHALL merge the proposal using the expected approved head and confirm the merge and adopted plan on
the fetched target branch. Only after that confirmation SHALL the Host add and verify `openspec-apply-ready`
on every covered issue.

#### Scenario: A proposal merge is confirmed
- **WHEN** GitHub confirms the expected merge and the fetched target branch contains the adopted plan
- **THEN** the Host adds and verifies `openspec-apply-ready` on every covered issue and records the merge

#### Scenario: A receipt exists after a failed merge
- **WHEN** the proposal receipt was issued but the proposal did not merge into the target branch
- **THEN** the Host grants no `openspec-apply-ready` status and the implementation job starts no worker for
  that receipt

#### Scenario: A readiness update is interrupted
- **WHEN** a shared proposal has merged and only some covered issues received their readiness label
- **THEN** the next run confirms the merge and completes the remaining issue transitions without repeating
  the merge


### Requirement: Proposal implementation readiness wait

A label-driven proposal SHALL wait for the owner's explicit `openspec-apply` request after merge. A proposal
originating solely from nightly selection SHALL remain eligible for nightly implementation once its adoption
and other eligibility conditions are verified.

#### Scenario: A label-driven proposal waits for the owner
- **WHEN** a label-driven proposal has merged and its readiness label is confirmed
- **THEN** the board identifies `openspec-apply` as the next owner action and no implementation starts
  automatically

#### Scenario: A nightly proposal remains eligible
- **WHEN** a proposal originated solely from nightly selection and the merged plan has verified adoption
  evidence
- **THEN** the nightly implementation job can select it without requiring a label-driven request


### Requirement: Owner discussion in the original issue session

The monitor SHALL process owner feedback on proposal and implementation pull requests through the original
persistent issue sessions. It SHALL read conversation comments, inline review comments and replies, submitted
review bodies, and review states across all pages. It SHALL identify each actionable event by its GitHub
identity and revision and process every outstanding remark.

#### Scenario: A proposal comment returns to the exploration session
- **WHEN** the owner comments on a proposal pull request for an issue previously explored in a persistent
  session
- **THEN** the Host delivers the comment to that same session for evaluation and response

#### Scenario: Several comments share a timestamp
- **WHEN** the owner submits several comments with the same timestamp
- **THEN** the monitor identifies every comment by its GitHub identity and processes each one


### Requirement: Contextual replies to owner remarks

The responsible issue session SHALL evaluate each owner remark, revise the proposal or implementation when
needed, and respond in context. Inline discussions SHALL receive replies in their corresponding threads.
General comments and submitted review feedback SHALL receive identifiable responses on the pull request.
The app SHALL confirm each reply before the Host marks the corresponding remark handled.

#### Scenario: Inline feedback receives a threaded reply
- **WHEN** the owner leaves a remark on specific lines of a proposal or implementation
- **THEN** the issue session evaluates the remark and the app replies in the corresponding review thread

#### Scenario: A submitted review contains feedback
- **WHEN** the owner submits a review containing a review body and several inline remarks
- **THEN** the monitor routes the review body and every outstanding inline remark and confirms an
  identifiable response to each

#### Scenario: A question requires no branch change
- **WHEN** an owner remark can be resolved through an explanation
- **THEN** the app replies in context and the session retains the current branch revision

#### Scenario: A reply is published before a restart
- **WHEN** the app published a reply but the Host stopped before marking the remark handled
- **THEN** the next run verifies the existing reply and records the event without posting it twice


### Requirement: Remark revisions, identity, and precedence

An edited remark SHALL be reconciled as a new revision of the same event. The monitor SHALL ignore its own
messages for dispatch and approval purposes. Other accounts MUST NOT initiate an owner-directed revision.
Outstanding owner feedback SHALL take precedence over an otherwise valid approval.

#### Scenario: An owner edits a processed remark
- **WHEN** an owner comment changes after its previous revision was handled
- **THEN** the monitor evaluates the changed revision without repeating the response to the earlier revision

#### Scenario: The app's own message is observed
- **WHEN** the monitor reads an app-authored presentation, reply, or question
- **THEN** that message starts no new owner-directed delivery or approval

#### Scenario: Feedback accompanies an approval
- **WHEN** a qualifying approval exists alongside outstanding owner feedback
- **THEN** the monitor processes the feedback and withholds the approval-dependent action until the
  outstanding feedback is resolved and authorization is current


### Requirement: No new conversation for pull-request feedback

The monitor MUST NOT create a fresh issue conversation for a comment, review, revision, or follow-up
question. A shared change SHALL route each remark once through the responsible original issue session.

#### Scenario: An implementation remark returns to the proposal session
- **WHEN** the owner comments on an implementation pull request after reviewing the proposal
- **THEN** the Host delivers the remark to the original issue session with the relevant implementation
  revision


### Requirement: Automation monitor and escalation

The monitor SHALL inspect every eligible open automation proposal and implementation pull request and its
pending transitions for owner feedback, review state, merge conflicts, failed checks, inactivity, and merge
or closure state. It SHALL update the branch through the responsible issue session when a remark requires
a revision. A changed branch SHALL pass the affected validation and reviews again before presentation.

#### Scenario: A remark updates the branch
- **WHEN** the owner submits a changes-requested review or a comment requiring a revision
- **THEN** the original issue session updates the change or implementation, repeats the affected validation
  and reviews, and presents the revised head for approval


### Requirement: Conflict resolution without force-push

The monitor SHALL resolve a base conflict by merging the base into the pull-request branch with a merge
commit and a normal push. It MUST NOT force-push. A changed proposal or implementation revision SHALL follow
the applicable presentation and approval requirements.

#### Scenario: A conflict is resolved without force
- **WHEN** the base moved and the pull-request branch requires reconciliation
- **THEN** the monitor merges the base into the pull-request branch, pushes the merge commit normally, and
  reruns the affected checks

#### Scenario: A base merge changes an approved implementation
- **WHEN** a base merge changes the implementation after owner approval
- **THEN** the monitor invalidates the previous implementation authorization and requires a fresh
  presentation and approval before another archive cycle


### Requirement: Stall and repeated failure escalation

Two consecutive failed attempts or inactivity beyond the configured window SHALL produce one escalation
per incident identifying the pull request, reason, and required action. A repeated poll of the same
unresolved incident MUST NOT repeat the escalation.

#### Scenario: A stall escalates once
- **WHEN** the pull request has no activity for the configured window
- **THEN** the owner is told once with the pull request, the reason, and the required action

#### Scenario: Repeated failures escalate
- **WHEN** checks fail on two consecutive attempts
- **THEN** the condition is escalated once instead of being retried indefinitely

#### Scenario: A persistent incident is polled again
- **WHEN** the monitor revisits an already escalated incident with no material change
- **THEN** it preserves the incident state and sends no duplicate escalation


### Requirement: Issue publication and deduplication

The Host publisher SHALL create or update issues with the configured labels, a hidden stable marker, and a
stable finding fingerprint, authored by the app. Before creating an issue it SHALL read matching open and
closed issues and verify the canonical app-authored marker. A repeat SHALL add one confirmed occurrence
comment. A closed recurrence SHALL reopen the canonical issue.

#### Scenario: A new finding creates one issue
- **WHEN** no matching open or closed issue carries the finding fingerprint and verified app marker
- **THEN** the publisher creates one app-authored issue with the configured label and marker and confirms
  the resulting issue

#### Scenario: A repeat updates the canonical issue
- **WHEN** an open canonical issue carries the same fingerprint
- **THEN** the publisher adds one confirmed occurrence comment and creates no second issue

#### Scenario: A closed recurrence reopens
- **WHEN** the canonical issue is closed and the finding recurs
- **THEN** the publisher reopens it with one confirmed occurrence comment

#### Scenario: A replay creates no second occurrence
- **WHEN** the same finding occurrence is delivered again after its comment was confirmed
- **THEN** the publisher recognizes the completed occurrence and creates no additional comment


### Requirement: Publication caps and content boundaries

The publisher SHALL enforce the configured deterministic publication cap per discovery job. It MUST NOT
delete an issue, edit an existing issue description, apply an owner request or approval label, or publish
secrets, machine paths, session quotations, session identifiers, or private operational data. The dedicated
Host operation for the public issue session marker SHALL remain the sole exception for a session identifier
and issue-body maintenance.

#### Scenario: A canonical issue description is preserved
- **WHEN** a discovery finding recurs on an issue whose description the owner has edited
- **THEN** the publisher preserves the description and records the occurrence through a comment

#### Scenario: Private content blocks publication
- **WHEN** a draft contains a secret, session identifier, session quotation, or absolute machine path
- **THEN** no issue or comment is sent and the private report names the failed rule


### Requirement: Publication intent and confirmation

The Host SHALL record a publication intent before an external write and record its confirmed result after
read-back. An uncertain publication SHALL remain pending until reconciliation finds the expected
app-authored resource or establishes that a retry is necessary. A successful command exit alone MUST NOT
establish publication. The same confirmation discipline SHALL apply to reports, pull requests, review
replies, links, and label transitions.

#### Scenario: A publication result is uncertain
- **WHEN** the GitHub operation returns without sufficient evidence of the resulting issue or comment
- **THEN** the Host leaves the intent pending and reconciles the expected resource before retrying

#### Scenario: A command succeeds without the expected resource
- **WHEN** a publication command exits successfully but read-back cannot establish the expected author,
  marker, or resource association
- **THEN** the Host does not record a confirmed publication


### Requirement: Discovery jobs

The exploratory discovery job SHALL run the existing bounded exploration method read-only, record
reproduction evidence and a P0-P3 severity, and file at most the configured number of issues labeled
`exploratory testing` with a configured `priority:` label.
The refactoring discovery job SHALL run the existing read-only audit, rank candidate paths with their
evidence, risk, and proposed class, and file at most the configured number of issues labeled `refactoring`.

#### Scenario: A bug becomes an issue
- **WHEN** an exploratory session reproduces a defect
- **THEN** the publisher files one issue with the reproduction, severity, exploratory label, and priority
  label

#### Scenario: A refactoring candidate becomes an issue
- **WHEN** the read-only audit ranks one candidate highest
- **THEN** the publisher files one issue with the evidence, risk, proposed class, and refactoring label


### Requirement: Discovery safety and timeboxes

Both jobs SHALL retain their timeboxes and publish through the Host publisher. Neither job SHALL modify
the working tree, create an OpenSpec change, or implement a fix. The interactive methods' user gates SHALL
remain in effect for the fix phase.

#### Scenario: Discovery writes no code
- **WHEN** either discovery job completes
- **THEN** the working tree and the OpenSpec change set are unchanged

#### Scenario: The issue cap applies
- **WHEN** findings exceed the configured discovery publication cap
- **THEN** the extra findings are reported privately and create no issue

#### Scenario: Issue-specific exploration has a separate purpose
- **WHEN** several owner-requested explorations run alongside nightly exploratory discovery
- **THEN** their reports appear on the existing issues and the nightly discovery cap remains available
  for its own findings


### Requirement: Retrospective job schedule

The retrospective job SHALL run the existing `session-retro` skill on the configured cadence with its
existing window from the previous successful cutoff to run time minus 24 hours, its `retro`, `retro:repeat`,
and `retro:hot` labels, and its publication cap. The first run without prior progress SHALL cover retained
history. A retry SHALL resume the pending window without advancing the cutoff.

#### Scenario: A daily window runs
- **WHEN** the daily retrospective task fires
- **THEN** the run covers the window from the previous successful cutoff to run time minus 24 hours

#### Scenario: The first run covers retained history
- **WHEN** a retrospective runs without a saved cutoff or pending window
- **THEN** the run considers the retained completed history up to run time minus 24 hours

#### Scenario: A failed window is retried
- **WHEN** retrospective publication stops before the window is complete
- **THEN** the next run resumes the pending window without advancing the successful cutoff


### Requirement: Retrospective state and closure boundary

The job SHALL read completed sessions and owner records from the main checkout and keep the publisher's
cutoff, processed positions, and pending window in the main checkout's `.dsh/session-retro`. Backlog state
SHALL stay in the automation checkout. The job MUST NOT create an OpenSpec change or draft or implement a
recommendation.

#### Scenario: The owner's sessions are included
- **WHEN** a completed session ran in the main checkout and the retrospective job runs in the automation
  checkout
- **THEN** the session is included in the applicable digest and the saved processed positions and window
  record cover it

#### Scenario: A recurrence updates the canonical issue
- **WHEN** a later window supports an existing retrospective issue
- **THEN** the publisher adds one recurrence comment and the earned retrospective label

#### Scenario: The job creates no change
- **WHEN** the retrospective job completes
- **THEN** it has created no OpenSpec change or draft and implemented no recommendation


### Requirement: Retrospective release-closeout exclusion

An open issue awaiting backlog release closeout MUST NOT be closed or counted as quiet by the retrospective. The retrospective SHALL identify pending release from the configured completion label or a confirmed implementation merge recorded by backlog automation, including an interrupted label update, never from a fixed label literal alone. The exclusion SHALL end once release closeout completes, so a released issue reopened by a recurrence returns to quiet-window accounting.

#### Scenario: An implemented issue awaits release closeout

- **WHEN** an open `retro` issue awaits backlog release closeout through four consecutive fully observed quiet windows before release closeout completes, whether identified by the configured completion label or by a confirmed implementation merge whose label update was interrupted
- **THEN** the retrospective adds no `retro:one-off` comment, does not close it, and leaves closure to release closeout

#### Scenario: A released issue returns to quiet accounting

- **WHEN** release closeout closes an implemented `retro` issue and a later recurrence reopens the same issue
- **THEN** the issue is no longer awaiting release and closes after four consecutive fully observed quiet windows without recurrence


### Requirement: Retrospective migration

Before activating the configured retrospective cadence, the owner SHALL disable the old weekly task. The
first scheduled run SHALL continue the saved cutoff, processed positions, and pending window from the main
checkout's `.dsh/session-retro`. A completed window and a pending retry SHALL both resume without reopening
previously processed history. The automation MUST NOT create a second publisher progress store.

#### Scenario: The old weekly task is disabled
- **WHEN** the configured retrospective cadence is activated
- **THEN** the old weekly task no longer runs and no second publisher state is created

#### Scenario: A completed window resumes
- **WHEN** the main checkout holds a completed window and the first scheduled run starts
- **THEN** the run starts at the saved cutoff and does not reopen previously processed history

#### Scenario: A pending window resumes
- **WHEN** the main checkout holds a pending retry and the first scheduled run starts
- **THEN** the run reuses the pending window and saved positions without moving the cutoff


### Requirement: Retrospective publisher

The checked retrospective publisher SHALL ship with the skill in `plugin-session-retro` and MUST NOT depend
on a repository-local `scripts/` file. The target repository SHALL be the repository reported by
`gh repo view` for the checkout.

An enabled retrospective job SHALL preflight the `session-retro` row, skill, evidence tool, and bundled
publisher tool. A missing prerequisite SHALL stop the job before publication and identify the required row
or tool and its remedy.

#### Scenario: The publisher ships with the bundle
- **WHEN** the automation runs in a checkout other than this repository
- **THEN** preflight and publication use the bundled publisher and the target checkout requires no
  `scripts/session-retro.ts`

#### Scenario: The target repository is the checkout
- **WHEN** the checkout reports a repository through `gh repo view --json nameWithOwner`
- **THEN** every retrospective create and comment targets that repository and no hardcoded repository slug
  is used

#### Scenario: The retrospective row is disabled
- **WHEN** an enabled retrospective job runs without the `session-retro` row
- **THEN** the job stops before publication and names the row the owner must enable

#### Scenario: A required retrospective tool is missing
- **WHEN** the row is enabled but the skill, evidence tool, or bundled publisher tool is unavailable
- **THEN** the job identifies the missing prerequisite and makes no publication


### Requirement: Worktree cleanup reuse

The capability MUST NOT implement or duplicate the worktree sweep. It SHALL rely on `plugin-worktrees` for
the existing Host timer, startup catch-up, `sweepAt`, `staleDays`, `autoRemove`, and `minIdleMinutes`
settings. The existing defaults SHALL remain 04:00 local time, seven stale days, fifteen idle minutes, and
`autoRemove: managed`.

#### Scenario: No cleanup task is created
- **WHEN** backlog bootstrap creates the job tasks
- **THEN** it creates no worktree cleanup task

#### Scenario: The existing sweep keeps running
- **WHEN** the configured local sweep time arrives
- **THEN** `plugin-worktrees` runs its existing safe sweep and the backlog jobs do not remove a worktree


### Requirement: Worktree cleanup safeguards

The existing merge, cleanliness, idle, live-agent, and reporting safeguards SHALL remain in effect. The
owner MAY choose the existing `all` policy with those safeguards. Backlog automation MUST NOT introduce a
force-removal path. The independent automation clone SHALL remain outside the linked-worktree sweep.

#### Scenario: An active lane is protected
- **WHEN** a lane worktree is dirty, unmerged, insufficiently idle, or associated with a live agent
- **THEN** the existing cleanup safeguards continue to protect it

#### Scenario: The owner selects the existing all policy
- **WHEN** the owner configures `autoRemove: all` through `plugin-worktrees`
- **THEN** the existing safe-removal checks still apply

#### Scenario: No force removal is introduced
- **WHEN** the owner edits the backlog configuration
- **THEN** it cannot enable a force removal that the worktree plugin refuses

#### Scenario: The automation clone survives the sweep
- **WHEN** the linked-worktree cleanup runs
- **THEN** the independent automation checkout remains available with its review evidence and backlog
  state


### Requirement: Implementation job eligibility

The nightly implementation job and explicit application of a merged plan SHALL resolve the fetched remote
target branch's SHA and inspect that exact tree. A merged change SHALL be eligible only when the tree
contains the complete plan at the approved digest, its tasks include unchecked work,
`openspec validate <name> --strict` passes, and the `workflows` read-only receipt check accepts the
authenticated receipt against that tree and the current whole-spec `PASS`.

#### Scenario: A complete plan becomes a candidate
- **WHEN** a merged change has complete artifacts, unchecked tasks, strict validation, a matching receipt,
  the required participation authority, and no competing claim or publication
- **THEN** the change becomes an implementation candidate

#### Scenario: A receipt without a merge is not selected
- **WHEN** the receipt was written but the proposal merge failed and the target branch lacks the approved
  digest
- **THEN** the job does not select the change and starts no worker

#### Scenario: A receipt for another plan is skipped
- **WHEN** the receipt's signed digest differs from the current whole-spec `PASS` or the selected target
  tree's plan digest
- **THEN** the job skips the change and names the mismatched receipt as the reason

#### Scenario: A stale local branch does not determine eligibility
- **WHEN** the local target branch is behind the fetched remote target branch
- **THEN** selection uses the fetched remote SHA and the plan evidence from that exact tree

#### Scenario: A plan has no unchecked work
- **WHEN** a merged plan has no unchecked task
- **THEN** the job reports the absence of remaining implementation work and starts no worker


### Requirement: Implementation dispatch ownership and entry

An open implementation pull request, pending implementation publication, live claim, or unresolved ownership
conflict SHALL prevent another dispatch. The nightly job SHALL respect the recorded participation mode and
defer a label-driven change awaiting `openspec-apply`. An authenticated application request for an eligible
merged plan SHALL enter the same implementation pipeline without waiting for the nightly cadence.

#### Scenario: An explicit application starts without waiting for the nightly job
- **WHEN** the owner applies `openspec-apply` to an eligible adopted proposal
- **THEN** the issue session receives `openspec-apply` for the selected change through the shared
  implementation pipeline

#### Scenario: A label-driven change is deferred
- **WHEN** a merged label-driven change has valid adoption evidence and no authenticated application request
- **THEN** the nightly job reports the owner wait and starts no worker

#### Scenario: An open implementation pull request blocks selection
- **WHEN** the change already has an open implementation pull request
- **THEN** the job skips it and reports the pull request number

#### Scenario: A second implementation tick starts no worker
- **WHEN** one implementation tick published a pull request that is still awaiting owner review and another
  tick starts
- **THEN** the second tick reports the existing pull request and starts no additional worker for the change

#### Scenario: A pending publication blocks a competing dispatch
- **WHEN** an implementation publication was initiated but its outcome has not been confirmed
- **THEN** the Host reconciles that publication before permitting another implementation dispatch

#### Scenario: An expired claim is reconciled
- **WHEN** an earlier run has stopped and its claim lease has expired
- **THEN** the Host reconciles the remote claim and previous publication state before making the change
  eligible again


### Requirement: Implementation target recheck and reporting

The Host SHALL report every skipped change and its reason. It SHALL recheck the selected target revision
before dispatch and repeat selection if the target moved. A local branch, unmerged proposal, or receipt
without the approved plan on the target branch MUST NOT establish merged-plan eligibility.

#### Scenario: The target moves before dispatch
- **WHEN** the target branch advances after selection and before the worker starts
- **THEN** the Host repeats selection against the new target revision before dispatch


### Requirement: Direct application

An authenticated `openspec-apply` request for an issue without an adopted proposal SHALL support direct
entry into implementation. The Host SHALL use the issue's persistent session and record the direct-entry
authorization against the initiating owner event, covered issues, change name, and selected target revision.

#### Scenario: The owner requests implementation immediately
- **WHEN** the owner applies `openspec-apply` to an issue with no previous exploration, proposal, or
  implementation
- **THEN** the Host establishes or reuses its issue session and prepares the complete plan and
  implementation on one implementation branch without opening a preliminary proposal pull request


### Requirement: Direct-entry plan preparation

The issue session SHALL read the issue and all its discussion, reconcile existing changes, pull requests,
pending publications, and claims, and prepare the complete OpenSpec plan on `automation/impl/<name>` from
the fetched target revision. The plan SHALL contain the same required artifacts, creation date, and
standalone `Fixes #<n>` lines as a separately proposed change.

#### Scenario: Direct entry follows exploration
- **WHEN** the owner requests application after exploration without requesting a proposal pull request
- **THEN** the original issue session considers the exploration report and prepares the direct-entry plan
  and implementation


### Requirement: Direct-entry validation before implementation

The session SHALL obtain successful strict
validation and a current whole-spec `PASS` before implementing the plan through `openspec-apply`.

#### Scenario: Direct entry retains plan review
- **WHEN** a direct-entry plan has been prepared
- **THEN** implementation waits for successful strict validation and a current whole-spec `PASS`


### Requirement: Direct-entry adoption and review parity

Direct entry SHALL permit plan preparation and implementation without a previously merged proposal receipt.
It MUST NOT grant permission to archive or merge. The plan and implementation SHALL appear together in one
implementation pull request and follow the same lane, review, publication, owner approval, and archive
requirements as an adopted proposal. The approved implementation head SHALL supply the plan tree for
authenticated adoption.

#### Scenario: Direct entry retains implementation review
- **WHEN** a direct-entry change is ready for publication
- **THEN** its implementation pull request contains the complete plan, implementation, generated files,
  checked tasks, and required review records

#### Scenario: A direct request grants no merge authority
- **WHEN** the owner has requested direct application and has not approved the presented implementation
  head
- **THEN** the automation archives and merges nothing


### Requirement: Direct-entry reconciliation boundary

The Host SHALL reconcile an existing proposal or implementation before deciding whether direct entry
applies. A failed receipt check for a merged plan MUST NOT silently convert that plan into a direct-entry
change. Direct entry MUST NOT create artificial exploration or proposal completion records.

#### Scenario: Existing work is reconciled first
- **WHEN** an application request refers to an issue already associated with a proposal, implementation,
  pending publication, or claim
- **THEN** the Host reconciles the existing work before deciding the next action and creates no duplicate
  change

#### Scenario: A failed receipt cannot be bypassed
- **WHEN** a merged plan exists and its receipt verification fails
- **THEN** the Host reports the failed adoption evidence and does not treat the plan as a direct-entry
  exception

#### Scenario: Skipped stages remain absent
- **WHEN** a direct-entry implementation is published without exploration or a proposal pull request
- **THEN** the Host creates no artificial `openspec-explore-done`, `openspec-propose-done`, or
  `openspec-apply-ready` transition


### Requirement: Implementation claims

Both implementation entry paths SHALL claim a change through the GitHub Create Reference API using the
full ref `refs/heads/automation/claim/<change>`. The Host SHALL record the run id, selected target SHA, and
lease before creating the ref and verify the actual successful 201 response. A competing Create Reference
operation SHALL fail even when both runs name the same commit.

#### Scenario: The first claim creates the ref
- **WHEN** the claim ref is absent and one run creates it
- **THEN** that run verifies the successful creation response and records its ownership and selected
  revision

#### Scenario: A second claim fails
- **WHEN** two runs request the same claim ref and commit
- **THEN** only the first Create Reference succeeds and the second run refuses to start competing work

#### Scenario: Explicit and nightly requests compete
- **WHEN** the monitor and nightly implementation job attempt to claim the same change
- **THEN** they use the same remote claim and only the verified owner dispatches implementation


### Requirement: Claim renewal, release, and recovery

The Host SHALL renew active ownership and release the claim by deleting the claim ref after confirmed
handoff to the implementation pull request. An expired claim SHALL be reconciled against the local ownership
record, remote ref, and publication state before release or recovery. A live or ambiguous claim SHALL block
competing work.

#### Scenario: Long-running implementation retains ownership
- **WHEN** implementation remains active beyond the original lease interval
- **THEN** the Host renews the active lease and competing work remains blocked

#### Scenario: Confirmed handoff releases the claim
- **WHEN** the implementation pull request and its association are confirmed
- **THEN** the Host releases the claim ref and the open pull request prevents another dispatch

#### Scenario: An expired claim is recovered
- **WHEN** a run has stopped, its lease has expired, and the local and remote evidence establishes
  recoverable ownership
- **THEN** the next run reconciles or releases the stale claim and continues the outstanding work without
  duplicating a publication

#### Scenario: An ambiguous claim blocks work
- **WHEN** the remote claim ref and local ownership evidence disagree
- **THEN** the Host starts no competing implementation and reports the required recovery


### Requirement: Batch composition

Proposal selection, proposal publication, implementation selection, and implementation batch composition
MUST NOT impose a per-run or per-batch change-count limit. The Host SHALL consider every eligible change
and retain remaining work in a resumable queue.

#### Scenario: A large eligible set is retained
- **WHEN** more changes are eligible than can execute concurrently
- **THEN** the Host retains the complete eligible set and advances queued changes as conflicts and lane
  capacity permit

#### Scenario: A legacy change cap is present
- **WHEN** the registry contains a legacy implementation change cap smaller than the eligible set
- **THEN** that value does not exclude changes from the queue or limit the number of changes in a batch


### Requirement: Implementation planner ordering and lane limits

The implementation planner SHALL order candidates by the `created` date in `.openspec.yaml`, with a stable
change-name tie-breaker. It SHALL dispatch independent work in parallel while retaining a maximum of four
concurrent lanes. Changes sharing a package or capability MUST NOT occupy the same implementation batch.
A change requiring more lanes than the available capacity SHALL proceed in successive groups. Remaining
eligible work SHALL advance as capacity becomes available.

#### Scenario: Shared paths are split
- **WHEN** two candidates touch the same package or the same capability
- **THEN** they are placed in different batches

#### Scenario: Independent changes proceed concurrently
- **WHEN** several eligible changes have disjoint packages and capabilities and lane capacity is available
- **THEN** the planner can dispatch their independent lanes in parallel

#### Scenario: The oldest plan wins an available lane slot
- **WHEN** two independent eligible plans have different creation dates and one lane slot is free
- **THEN** the older plan is selected and the newer plan stays queued

#### Scenario: Equal dates have stable ordering
- **WHEN** eligible plans have the same creation date
- **THEN** the planner uses the stable change-name order to resolve the tie

#### Scenario: A change exceeds the available lane capacity
- **WHEN** one change has more than four independent lanes
- **THEN** the planner executes successive groups without running more than four lanes concurrently or
  discarding the remaining assignments


### Requirement: Lane implementation and reviews

The implementation session SHALL prepare and commit the shared contracts and plan before dispatch. Each
independent lane SHALL receive one tagged worker and one worktree based on the selected implementation
revision. Each worker SHALL stay within its assigned paths and tasks.

#### Scenario: Shared contracts are available to workers
- **WHEN** independent lanes depend on a shared contract
- **THEN** the implementation session commits the contract and plan before dispatch and each worker's
  starting revision contains its required inputs

#### Scenario: One worker and one worktree per lane
- **WHEN** a batch runs two independent lanes
- **THEN** each lane has one tagged worker and one worktree and no worker writes outside its assignment


### Requirement: Persisted lane dispatch assignments

The Host SHALL persist the actual dispatch assignment for each lane, including the change, section identity,
heading ordinal, worktree, assigned task ids, and starting revision. Status reads SHALL use that recorded
assignment. The Host MUST NOT reconstruct the worktree or assignment from a lane's position in a filtered
list.

#### Scenario: A filtered lane list changes positions
- **WHEN** some earlier lanes are omitted from a later status query
- **THEN** the Host reads each remaining lane's recorded worktree and assignment without deriving either
  from its new list position


### Requirement: Due lane review dispatch

After the assigned work and its checks complete, the worker SHALL check the completed tasks and explicitly
start each due `task-review` through `workflows`. A level-2 section SHALL form one review unit over its
checked tasks. A task outside a section SHALL retain its individual review unit. All due independent review
units SHALL start together.

#### Scenario: All due section reviews start together
- **WHEN** several independent level-2 sections have checked tasks requiring review
- **THEN** the workers explicitly start one `workflows` review per due section over its checked tasks
  without waiting for another independent section to settle

#### Scenario: A task outside a section receives its own review
- **WHEN** a checked task outside a level-2 section lacks a current review
- **THEN** the implementation starts an individual task-review unit for it


### Requirement: Lane completion requires current section review

The Host SHALL record the review run identity and expected task coverage for each dispatched unit. A section
`PASS` SHALL complete a lane only when the assigned tasks still exist and are checked in the dispatched
worktree, the reviewed section belongs to the recorded change and section, the review covers the complete
current checked task set including every dispatched task, and the settled result belongs to the current
assignment and matches its reviewed inputs.

#### Scenario: A current review completes a lane
- **WHEN** the recorded review run settles with `PASS` for the dispatched worktree, section, complete
  current checked task set, and matching reviewed inputs
- **THEN** the lane is complete and its reviewed content is eligible for integration

#### Scenario: An earlier assignment has a PASS for the same section
- **WHEN** a section has an earlier `PASS` and a later dispatch assigns additional tasks in that section
- **THEN** the earlier result cannot complete the new assignment and the Host waits for current evidence
  covering the dispatched tasks

#### Scenario: A dispatched task remains unchecked
- **WHEN** a section has a `PASS` for its previously checked tasks and a task assigned to the current
  worker remains unchecked
- **THEN** the Host refuses to complete the lane

#### Scenario: Review coverage omits a dispatched task
- **WHEN** a settled section review excludes an assigned task or lacks the evidence needed to establish
  its coverage
- **THEN** the Host refuses the result for that assignment and reports the missing coverage

#### Scenario: The checked task set changes after review
- **WHEN** the checked task set changes after a section review settles
- **THEN** the old result cannot complete the current lane and the affected review is required again


### Requirement: Lane review invalidation boundary

A section PASS SHALL complete a lane only when no later review or input change has invalidated that result.

#### Scenario: A later review is unsettled
- **WHEN** an earlier review passed and a later review for the current assignment is still running
- **THEN** the Host waits for the current review and does not complete the lane from the earlier result


### Requirement: Lane review blockers

A missing coverage set, earlier assignment's `PASS`, missing worktree, changed task set, or unsettled
review MUST NOT complete a lane. A current `FINDINGS` or `ERROR` SHALL stop advancement and be reported
with the engine's result.

#### Scenario: The dispatched worktree is missing
- **WHEN** the worktree recorded for a dispatched lane cannot be inspected
- **THEN** the Host reports the missing worktree and does not accept a historical `PASS` from another
  location

#### Scenario: A finding stops the lane
- **WHEN** the current task review returns `FINDINGS`
- **THEN** the lane stays incomplete and the run reports the engine's verdict

#### Scenario: A review error stops advancement
- **WHEN** the current review returns `ERROR`
- **THEN** the Host reports the error and does not advance the affected work


### Requirement: Lane integration and verdict boundary

The implementation session SHALL integrate reviewed lane branches, refresh generated files, and commit the
required task-review evidence. A subsequent change to reviewed work SHALL require the affected review
again. Backlog automation MUST NOT write a review verdict or enable global review autostart.

#### Scenario: Integration changes reviewed work
- **WHEN** integration modifies inputs covered by an earlier lane review
- **THEN** the implementation session repeats the affected review before publishing the integrated result

#### Scenario: The job writes no verdict
- **WHEN** a review run settles
- **THEN** the verdict comes from `workflows`, the automation consumes its evidence, and global review
  autostart remains disabled


### Requirement: One implementation pull request per change

The app SHALL open one implementation pull request per change from `automation/impl/<name>` to the
configured target branch with the `openspec-change-applying` label. The general `automation` label MAY
remain alongside the stage label.

#### Scenario: Two changes produce two pull requests
- **WHEN** two changes of one batch complete their implementation
- **THEN** two implementation pull requests are opened on two branches

#### Scenario: A shared implementation produces one pull request
- **WHEN** one implemented change covers several authorized issues
- **THEN** the app opens one implementation pull request and verifies its association with every covered
  issue

#### Scenario: The implementation pull request is labeled
- **WHEN** the implementation pull request is published
- **THEN** GitHub confirms the `openspec-change-applying` label on the expected app-authored pull request


### Requirement: Implementation pull request content

At presentation the pull request SHALL contain the implementation, refreshed generated files, checked
tasks, and committed review records. The change SHALL remain active under `openspec/changes/<name>/`.
A direct-entry pull request SHALL also contain the complete plan. Neither entry path SHALL include an
archive or a shared version bump at presentation.

#### Scenario: The pull request presents an active change
- **WHEN** an implementation pull request opens
- **THEN** its active change directory is present and the pull request contains no archive commit

#### Scenario: The pull request carries the implementation evidence
- **WHEN** the owner reviews the presented implementation head
- **THEN** the implementation, refreshed generated files, checked tasks, and committed task-review records
  are available for inspection

#### Scenario: Direct entry includes the plan
- **WHEN** the implementation was requested without a preliminary proposal pull request
- **THEN** the implementation pull request presents the complete OpenSpec plan and its implementation
  together

#### Scenario: The pull request does not bump the version
- **WHEN** the implementation pull request is reviewed
- **THEN** the shared package version remains unchanged


### Requirement: Implementation pull request description

The description SHALL contain one separate `Refs #<n>` line for each covered issue and no issue-closing
keyword. The app SHALL direct unresolved questions to the repository owner in the description or relevant
inline comments.

#### Scenario: The body does not close issues
- **WHEN** the implementation pull request names its covered issues
- **THEN** it uses separate `Refs #<n>` lines and contains no issue-closing keyword

#### Scenario: Implementation questions reach the owner
- **WHEN** the implementation has unresolved questions
- **THEN** the app directs them to the repository owner in the description or on the relevant pull-request
  lines


### Requirement: Implementation pull request verification

The Host SHALL confirm the app author, repository, branch pair, head, stage label, issue associations, and
absence of another implementation pull request for the change. It SHALL record the confirmed pull request
against each covered issue and hand it to the monitor for presentation and owner discussion.

#### Scenario: An existing implementation pull request is recovered
- **WHEN** the pull request was created before the publishing run stopped
- **THEN** recovery verifies and records the existing pull request and opens no second implementation pull
  request for the change


### Requirement: Implementation approval

The automation SHALL require one qualifying owner `APPROVED` review of the presented implementation head
H1. That approval SHALL authorize archiving the reviewed implementation and merging its verified archive-only
successor H2 while the H1 approval remains valid. The automation MUST NOT require or request a second owner
approval of H2.

#### Scenario: The owner approves the implementation head
- **WHEN** the owner's qualifying `APPROVED` review matches the presented H1 and all implementation
  prerequisites are current
- **THEN** the Host records the review identity and may start the archive path for that implementation

#### Scenario: The implementation has no approval
- **WHEN** the implementation checks are green and the owner has not approved the presented H1
- **THEN** the automation starts no archive and performs no merge

#### Scenario: The archive commit needs no second approval
- **WHEN** the verified archive-only H2 is published as the sole child of the approved H1
- **THEN** the monitor retains the H1 approval evidence and waits for H2 checks without requesting a
  second owner approval


### Requirement: Archive transition reconciliation

The Host SHALL retain the H1 presentation and accepted review identity throughout the archive cycle and
record H2 separately as the authorized archive result. The monitor SHALL reconcile a recorded archive
transition before applying its ordinary new-head presentation rule.

#### Scenario: The monitor resumes an archive transition
- **WHEN** a monitor run finds a recorded H1 approval and a verified published H2
- **THEN** it reconciles the archive operation before considering a new presentation and does not request
  approval of H2


### Requirement: Archive path prerequisites

Before starting the archive path, the Host SHALL require the open app-authored implementation pull request,
the expected branch pair, the presented H1, the current owner approval of H1, green implementation checks,
no outstanding owner remark, and verified or newly authenticated adoption evidence for the plan at H1.

#### Scenario: Archive prerequisites are incomplete

- **WHEN** the open app-authored pull request, expected H1, live H1 approval, green checks, no outstanding feedback, or adoption evidence is missing
- **THEN** the Host starts no archive path for the implementation


### Requirement: Invalid implementation approval

Any implementation change, unexpected successor, dismissed or missing approval, superseding
changes-requested review, or unavailable live evidence SHALL block the affected approval-dependent action.
The saved approval record MUST NOT substitute for a live review check.

#### Scenario: A new implementation head needs a new review
- **WHEN** a commit changes the implementation after H1 was approved
- **THEN** the automation does not transfer the approval to the new implementation and requires a fresh
  presentation and owner review

#### Scenario: An arbitrary successor cannot inherit approval
- **WHEN** the remote head following H1 contains an implementation edit, an unrelated change, or an
  unexpected parent
- **THEN** the monitor refuses to treat it as the authorized archive result and merges nothing

#### Scenario: A repository rule invalidates the single approval
- **WHEN** repository protection dismisses the H1 approval after H2 is pushed or requires an incompatible
  latest-head approval
- **THEN** the monitor reports the incompatible repository rule and neither bypasses it nor manufactures
  an approval


### Requirement: Implementation archive and digest check

After qualifying H1 approval, the implementation session SHALL start the integration review on the final
implementation revision and require a current `PASS`. It SHALL verify the committed task-review evidence
and required issue closeout plan before archiving.

#### Scenario: The integration review follows owner approval
- **WHEN** the owner approves the final implementation head H1
- **THEN** the implementation session starts the integration review for that revision and requires its
  current `PASS` before archive

#### Scenario: A stale integration review blocks archive
- **WHEN** the integration evidence belongs to an earlier implementation revision
- **THEN** the automation obtains current integration evidence before running the archive command

#### Scenario: Required closeout or task evidence is missing
- **WHEN** a checked task lacks required committed review evidence or the required issue closeout plan is
  incomplete
- **THEN** the automation reports the missing evidence and leaves the change active


### Requirement: Archive authorization and digest check

Immediately before the archive command, the Host SHALL recheck the live H1 approval and verify the
authenticated receipt against the plan at H1 and the current whole-spec `PASS` digest. The archive SHALL
run through the agent session's standard shell invocation of `openspec archive <name> --yes` so the
`workflows` pre-execute gate remains authoritative. The automation MUST NOT bypass a refusal or substitute
a direct archive move.

#### Scenario: A re-planned branch is not archived
- **WHEN** the selected plan changed and a new whole-spec `PASS` exists while the receipt belongs to the
  old digest
- **THEN** the archive command does not run and the Host reports the mismatch

#### Scenario: A revised plan receives fresh adoption
- **WHEN** the owner approves the presented implementation revision containing the revised plan and the
  Host verifies its current plan evidence
- **THEN** `workflows` can issue the matching receipt and the archive path can resume after the remaining
  prerequisites pass

#### Scenario: Approval is revoked before the archive command
- **WHEN** the accepted H1 approval is dismissed after integration review and before the archive command
- **THEN** the Host refuses the archive and leaves the active change unchanged

#### Scenario: The archive gate refuses
- **WHEN** the `workflows` archive gate refuses because a required step remains open
- **THEN** the branch and active change directory stay unchanged and the run reports the refusal


### Requirement: Verified archive-only commit

Under the checkout lock, the Host SHALL verify that the expected active change moved to its archive
directory and that the remaining differences are precisely the main-spec synchronization produced by that
change. It SHALL reject unrelated changes, implementation edits, version changes, and unexpected staged
files. The verified archive SHALL form one separate commit H2 whose sole parent is H1.

#### Scenario: The archive lands as one separate commit
- **WHEN** all archive prerequisites pass and the verified archive transformation is complete
- **THEN** the automation creates one archive commit H2 on the same implementation branch with H1 as its
  sole parent

#### Scenario: The archive contains an unrelated edit
- **WHEN** the proposed archive commit includes a code change, version change, unrelated staged file, or
  main-spec change outside the authorized synchronization
- **THEN** the Host refuses publication and reports the unexpected difference

#### Scenario: The archive has an unexpected parent
- **WHEN** the prepared archive commit has a parent different from H1 or more than one parent
- **THEN** the Host refuses to publish it under the H1 approval


### Requirement: Pre-publication authorization recheck

Immediately before publishing H2, including after the archive command and local commit creation, the Host
SHALL re-read the live pull request, its actual H1 head, the recorded owner review and subsequent remarks,
and the receipt evidence for H1. Publication SHALL proceed only while the same authorization still stands.
A locally prepared archive that loses authorization SHALL remain unpublished pending reconciliation.

#### Scenario: Approval is revoked during archive preparation
- **WHEN** the H1 approval was valid before the archive command and is dismissed while the archive or local
  commit is being prepared
- **THEN** the Host detects the revocation immediately before publication and pushes no archive commit

#### Scenario: Owner feedback arrives before archive publication
- **WHEN** the owner leaves a new unresolved remark after local archive preparation and before the push
- **THEN** the Host withholds publication and routes the remark to the original issue session

#### Scenario: The remote head moves before publication
- **WHEN** the actual pull-request head no longer equals the approved H1 immediately before the archive push
- **THEN** the Host publishes nothing under the old authorization and reconciles the changed branch

#### Scenario: Receipt evidence becomes unavailable before publication
- **WHEN** the Host cannot verify the H1 adoption evidence after local archive creation
- **THEN** the prepared archive remains unpublished and the run reports the missing evidence


### Requirement: Archive publication confirmation and recovery

The Host SHALL confirm the published remote head H2 and persist the pull request, H1, H2, approval review
id, plan digest, and verified archive result. Recovery after an uncertain push SHALL reconstruct the
transition from the saved intent and remote commit before attempting another publication.

#### Scenario: An archive push is confirmed
- **WHEN** GitHub confirms the expected H2 on the implementation pull request
- **THEN** the Host records the verified H1-to-H2 relationship, accepted review identity, and plan digest
  and begins waiting for the archive checks

#### Scenario: An archive push has an uncertain result
- **WHEN** the push may have succeeded but the Host stopped before confirming H2
- **THEN** recovery inspects the actual remote commit and saved publication intent before another push and
  creates no duplicate archive commit


### Requirement: Implementation merge and issue completion

The monitor SHALL wait for all required checks on the verified archive-only H2. Immediately before merging,
it SHALL re-read the open pull request, complete live review history, owner discussion, required checks, and
actual head.

#### Scenario: A pending check delays the merge
- **WHEN** the verified archive head has an unfinished required check
- **THEN** the monitor waits for the check and does not request approval of the archive commit


### Requirement: Merge authorization and conditions

The Host SHALL require the recorded H1 approval to remain valid, the H1 adoption evidence to remain valid,
H2 to remain the exact verified archive-only child of H1, all required H2 checks to be green, and no
outstanding owner feedback. The app SHALL merge using H2 as the expected head and confirm the resulting
merge on GitHub. It MUST NOT require an independent H2 approval.

#### Scenario: Green archive checks permit the merge
- **WHEN** H2 is the verified archive-only child of H1, the H1 approval and adoption evidence remain valid,
  all H2 checks pass, and no owner feedback remains outstanding
- **THEN** the app merges the implementation pull request against H2 without requesting another approval

#### Scenario: A failed check blocks the merge
- **WHEN** any required check on H2 fails
- **THEN** the monitor merges nothing and reports the failure

#### Scenario: Approval is revoked after archive publication
- **WHEN** the recorded H1 approval is dismissed after H2 is published and before the merge
- **THEN** the monitor refuses the merge even if every H2 check is green

#### Scenario: Approval is superseded before the merge
- **WHEN** a later owner review requests changes after H2 was published
- **THEN** the monitor cancels the pending merge and initiates the applicable recovery and feedback path

#### Scenario: The archive relationship changes
- **WHEN** the remote head differs from the recorded H2 or its verified relationship to H1 cannot be
  established
- **THEN** the monitor merges nothing and reports the unexpected branch state


### Requirement: Issue completion after confirmed merge

Only after confirming the implementation merge SHALL the Host add and verify the configured completion
label (`openspec-apply-done` by default) on every covered issue and remove the consumed `openspec-apply` and
`openspec-apply-ready` labels where present. Issue closure SHALL remain part of release closeout. A confirmed
merge SHALL count as a pending-release fact for every covered issue even while its completion-label update is
incomplete or interrupted.

#### Scenario: The merge result is uncertain
- **WHEN** the merge operation returns without confirmation of the resulting GitHub merge
- **THEN** the Host leaves completion pending and reconciles the pull request before updating issue
  completion labels or retrying the merge

#### Scenario: A confirmed merge completes application
- **WHEN** GitHub confirms the implementation merge of the expected archive head
- **THEN** the Host adds and verifies the configured completion label, removes the consumed `openspec-apply` and
  `openspec-apply-ready` labels where present, and preserves unrelated labels

#### Scenario: A shared implementation completes several issues
- **WHEN** a shared implementation pull request merges
- **THEN** the Host verifies the completion transition independently for every covered issue

#### Scenario: A completion transition is interrupted
- **WHEN** the implementation merge is confirmed and only some covered issues received their completion
  labels
- **THEN** the next run resumes the remaining issue transitions without repeating the merge or
  implementation, and every covered issue remains in the pending-release period until release closeout

#### Scenario: Implementation completion does not close an issue
- **WHEN** an issue receives the configured completion label or is covered by a confirmed implementation merge
- **THEN** it remains available for release closeout and the automation does not close it merely because
  the implementation merged


### Requirement: Implementation unarchive on a late remark

An owner remark after archive publication and before merge SHALL cancel the pending merge. A revoked H1
approval SHALL remove merge authority. The monitor SHALL record the interruption before scheduling
additional work.

#### Scenario: A remark after the archive restores the change
- **WHEN** the owner requests a revision after the archive commit and before the merge
- **THEN** the monitor cancels the pending merge and the original issue session restores the active change
  before revising the implementation


### Requirement: Verified restoration of the archived change

When revision is required, the original issue session SHALL restore the active change under
`openspec/changes/<name>/` and reverse the recorded archive commit's main-spec synchronization using the
verified H1-to-H2 difference. The restoration SHALL preserve unrelated later changes. A conflict or
unverifiable archive SHALL stop automatic restoration and identify the required recovery action.

#### Scenario: Restoration reverses the archive synchronization
- **WHEN** the recorded archive commit moved the change and synchronized its main specs
- **THEN** restoration reverses the recorded H1-to-H2 archive differences and preserves unrelated later
  changes

#### Scenario: Restoration cannot be verified
- **WHEN** the recorded archive relationship is incomplete or reversing it would conflict with unrelated
  work
- **THEN** automatic restoration stops and the board identifies the required recovery action


### Requirement: Revision after restoration

The app SHALL publish the restoration with an ordinary commit. The issue session SHALL address the feedback,
reply in context, repeat the affected reviews, and present the revised implementation for fresh owner
approval. A new archive cycle SHALL start only after that approval. A base merge or other
implementation-changing commit after H1 SHALL invalidate the previous archive authorization.

#### Scenario: The revised implementation requires fresh approval
- **WHEN** the issue session has restored the change, addressed the owner's remarks, and repeated affected
  reviews
- **THEN** the app presents the revised implementation head and waits for fresh approval before another
  archive cycle

#### Scenario: A base merge invalidates the archive relationship
- **WHEN** a base merge changes the implementation after H1 approval and archive publication
- **THEN** the Host cancels the authorized archive transition and restores and reviews the affected work
  before another archive cycle

#### Scenario: Recovery preserves review history
- **WHEN** the app publishes the restoration and subsequent implementation revisions
- **THEN** it uses ordinary commits and normal pushes without force-pushing the branch to its earlier state


### Requirement: Batched release pull request

The implementation job SHALL prepare one app-authored release pull request only when at least one new
implementation pull request has merged after the last release, the configured release conditions are
satisfied, and no release pull request is already open. The repository owner SHALL merge the release pull
request. The app MUST NOT merge it.

#### Scenario: One release pull request per batch
- **WHEN** an implementation merged after the last release and the configured quiet interval passed
  without another merge
- **THEN** the job prepares one release pull request for the complete unreleased merged set

#### Scenario: A second quiet interval opens nothing
- **WHEN** the previous batch has released and no new implementation pull request merged
- **THEN** another quiet interval opens no release pull request

#### Scenario: An open release pull request blocks another
- **WHEN** a release pull request is already open
- **THEN** the job opens no second release pull request

#### Scenario: The app cannot merge the release
- **WHEN** all release pull-request checks pass
- **THEN** the app leaves the release pull request for the owner to merge


### Requirement: Release set inventory and classification

The job SHALL read the complete merged implementation set and the corresponding proposals and delta specs
from the fetched target tree, including archived change directories. It SHALL classify the entire unreleased
set before choosing a version.

#### Scenario: Classification evidence is incomplete
- **WHEN** the job cannot read the proposal or relevant delta specs of a merged implementation
- **THEN** it reports the missing evidence and prepares no automatic version bump


### Requirement: Release version classification

A batch containing only fixes and documentation SHALL bump patch. A new capability or qualifying additive
requirement SHALL bump minor. A removed capability or removed requirement SHALL stop automatic version
selection for the owner's major-version decision.

#### Scenario: A fixes batch bumps patch
- **WHEN** the merged set contains only fixes and documentation
- **THEN** the release pull request bumps the patch version

#### Scenario: A new capability bumps minor
- **WHEN** the merged set contains a new capability and no removal
- **THEN** the release pull request bumps the minor version

#### Scenario: An additive requirement bumps minor
- **WHEN** the merged set contains a qualifying additive requirement without a removed capability or
  requirement
- **THEN** the release pull request uses the minor version increment

#### Scenario: A removed capability stops for the owner
- **WHEN** a merged proposal removes a capability
- **THEN** the job stops and asks the owner for the major-version decision without choosing the version


### Requirement: Removal precedence and incomplete classification evidence

A `REMOVED Requirements` section in any relevant delta spec
SHALL trigger that stop even when the proposal lists no removed capability. Removal SHALL take precedence
over additions elsewhere in the change or batch. Missing or unreadable classification evidence SHALL stop
automatic version preparation and identify the missing evidence.

#### Scenario: An archived delta removes a requirement
- **WHEN** an archived change's delta spec contains `REMOVED Requirements` and its proposal lists no
  removed capability
- **THEN** the job stops for the owner's major-version decision and prepares no automatic patch or minor
  bump

#### Scenario: A removal takes precedence over additions
- **WHEN** one unreleased change adds a capability and another removes a requirement
- **THEN** the job stops for the owner's major-version decision regardless of the additive change

#### Scenario: A single change adds and removes requirements
- **WHEN** the same change contains both additive requirements and a removed requirement
- **THEN** the removal determines the release stop and the job does not select a minor version


### Requirement: Release preparation path and owner merge

The job SHALL use the existing release preparation, generation, and validation paths to update the shared
version and regenerate the setup tree. The existing release workflow SHALL tag and publish after the owner
merges the version bump.

#### Scenario: The release uses the existing preparation path
- **WHEN** the complete merged set qualifies for an automatic patch or minor release
- **THEN** the job updates the shared version, regenerates the setup tree, validates the result, and
  publishes the app-authored release pull request

#### Scenario: The owner merges the release
- **WHEN** the owner merges the app-authored release pull request
- **THEN** the existing release workflow tags and publishes that version


### Requirement: Release content recomputation

On each further implementation merge, the implementation job SHALL recompute the open release pull
request's complete merged set and required version from the current fetched target branch. Before publishing
a release update, the Host SHALL verify that its classification still covers the current merged set.

#### Scenario: A further fix joins an open release
- **WHEN** an additional fixes-only implementation merges while a patch release pull request is open
- **THEN** the job includes the new implementation in the existing release pull request and retains the
  applicable patch classification

#### Scenario: The target moves during release preparation
- **WHEN** another implementation merges after classification and before the release update is published
- **THEN** the Host recomputes the merged set and version before publishing the update


### Requirement: Release reclassification and removal stop

An open patch release gaining a capability or qualifying additive requirement SHALL become minor. A batch
gaining a removed capability or removed requirement SHALL stop automatic version preparation and identify
the existing release pull request as awaiting the owner's decision. Incomplete classification evidence SHALL
also stop the update. The job MUST NOT publish a stale version decision for an earlier merged set.

#### Scenario: An open patch release becomes minor
- **WHEN** a patch release pull request is open and a change adding a capability merges
- **THEN** the job recomputes the complete merged set and updates the existing release pull request to the
  minor version

#### Scenario: A removed requirement stops an existing release update
- **WHEN** an open patch or minor release gains a merged change whose archived delta spec removes a
  requirement
- **THEN** the job stops automatic version preparation and marks the existing release pull request as
  awaiting the owner's major-version decision

#### Scenario: A recomputation lacks evidence
- **WHEN** the current merged set includes a change whose classification artifacts cannot be read
- **THEN** the job reports the missing evidence and publishes no stale release update


### Requirement: Run state and safety

The Host SHALL maintain one durable git-ignored journal under the automation checkout's `.dsh/backlog/`.
It SHALL retain registry task ownership, job leases, issue task and session bindings, pending deliveries,
stage requests and initiating events, participation mode, change and issue associations, publication
intents, fingerprints, confirmed GitHub resource identities, links, and label transitions.

#### Scenario: Operational state is private
- **WHEN** the Host records issue bindings, review associations, claims, or pending publications
- **THEN** the records remain in the automation checkout's git-ignored state and are absent from tracked
  repository content


### Requirement: Journal records for lanes, reviews, and releases

The journal SHALL also retain change claims, selected revisions, batch membership, actual lane assignments,
review run identities, pull-request presentations, accepted owner review identities, processed discussion
events, confirmed replies, H1 and H2 archive relationships, pending merges, release membership, incident
escalation state, the checkout lock, app and owner identities, monitor identity, and private run reports.

#### Scenario: A restart preserves progress
- **WHEN** the scheduling machine restarts with pending issue deliveries, published pull requests, or
  archive operations
- **THEN** the Host reconciles the saved identities against live resources and resumes without duplicating
  completed work


### Requirement: Journal evidence boundary

The journal SHALL record the identity and consumption of `workflows` evidence. The review engine's own
records SHALL remain authoritative for verdicts and authenticated receipts.

#### Scenario: A journal entry cannot create a verdict
- **WHEN** the journal refers to a review result that the `workflows` engine cannot verify as current
- **THEN** the journal entry grants no review authority and the affected transition stops


### Requirement: Leases and single active dispatch

The supported deployment SHALL use one scheduling machine per repository, one active lease per job, and
one active dispatch per issue. A live lease SHALL refuse a competing run. An expired lease SHALL permit
recovery only after reconciliation of the previous run's resources and pending operations.

#### Scenario: A live lease refuses a second run
- **WHEN** a second scheduler starts while a lease for the same job and checkout is live
- **THEN** it exits without touching an issue, branch, or pull request

#### Scenario: Independent jobs can run concurrently
- **WHEN** separate enabled jobs have distinct leases and no conflicting issue dispatch or checkout
  operation
- **THEN** they may proceed concurrently while respecting shared ownership and checkout locking

#### Scenario: A stale lease recovers
- **WHEN** the lease owner is gone and the lease has expired
- **THEN** the next run reconciles previous claims, deliveries, and publications before resuming the job

#### Scenario: An issue has an active dispatch
- **WHEN** another operation attempts to dispatch work to an issue whose previous delivery is active
- **THEN** the Host preserves the single active dispatch and queues or reconciles the additional work


### Requirement: Safety prohibitions

The automation MUST NOT force-push, merge an unverified pull request, merge without the applicable live
owner approval, or use public issue content as a substitute for local ownership or mutual exclusion.

#### Scenario: No merge without the owner's review
- **WHEN** the owner has not approved the applicable presented proposal or implementation head
- **THEN** the monitor merges nothing even when the checks are green

#### Scenario: No force-push
- **WHEN** the monitor must update a branch
- **THEN** it pushes an ordinary update or a merge commit and never force-pushes


### Requirement: Owner board

The Host SHALL expose one read-only owner board for both entry paths, readable without starting an agent
session. For each participating issue, it SHALL show the current stage, linked change, proposal and
implementation pull requests when applicable, review or check state, and the next expected owner action.

#### Scenario: One change shows both pull requests
- **WHEN** the owner opens the board for a change with a proposal and an implementation
- **THEN** it shows both pull requests and their current states

#### Scenario: An explored issue waits for the next request
- **WHEN** an issue has a confirmed exploration report and no further owner request
- **THEN** the board shows exploration completion and the outstanding owner stage decision

#### Scenario: A merged proposal names the next owner action
- **WHEN** a label-driven proposal has merged and the issue is ready for application
- **THEN** the board identifies `openspec-apply` as the next owner action

#### Scenario: An implementation waits for approval
- **WHEN** the app has presented the implementation head H1 and no qualifying owner review exists
- **THEN** the board identifies approval of the implementation as the next owner action

#### Scenario: The board is read-only
- **WHEN** the owner opens or refreshes the board without an agent session
- **THEN** the board reads the available state without starting work or changing a GitHub resource


### Requirement: Board states and blocked recovery

The board SHALL distinguish waiting for a stage request, waiting for owner approval, waiting for archive
checks, and blocked recovery. A shared change SHALL remain visible against every covered issue. The board
SHALL show the H1 approval, archive progress, and reason for a blocked merge. It MUST NOT request approval
of an archive-only H2.

#### Scenario: An archive waits for checks
- **WHEN** the owner approved H1 and the verified archive-only H2 is awaiting checks
- **THEN** the board shows the accepted implementation approval and pending archive checks without asking
  the owner to approve H2

#### Scenario: A blocked merge explains its cause
- **WHEN** a recorded approval is revoked, archive verification fails, or repository protection blocks
  the expected merge
- **THEN** the board identifies the blocked transition, its reason, and the required recovery action

#### Scenario: A missing session is visible
- **WHEN** a participating issue's bound session cannot be reconciled
- **THEN** the board identifies the affected issue and the recovery action without exposing session
  content publicly

#### Scenario: A shared change appears against each issue
- **WHEN** several issues share one change
- **THEN** each issue remains visible with its own stage and owner action and the shared pull-request
  links


### Requirement: Tracker boundary

The first implementation SHALL use GitHub through the installed GitHub App and the existing tracker
boundary. The registry SHALL retain its tracker selection. GitHub-specific label events, reviews, review
threads, checks, and merge evidence SHALL remain behind the Host's GitHub operations.

#### Scenario: GitHub is the configured tracker
- **WHEN** the configuration names `github`
- **THEN** the Host performs the authenticated repository operations through the installed app and the
  supported GitHub interfaces


### Requirement: Tracker adapter boundary

The publisher and tracker boundary SHALL permit a later OneDev adapter without changing the job protocol.
A configured tracker without an adapter SHALL stop the affected run before publication and report one
remedy line.

#### Scenario: Another tracker stops the run
- **WHEN** the configuration names a tracker without an adapter
- **THEN** the job stops before publication and one line names the remedy


### Requirement: Migration and activation safety

The revised capability SHALL preserve existing completed implementation tasks and their review history,
supported registry configurations, owned schedules, automation checkout, discovery publication caps, and
valid review and adoption evidence.

#### Scenario: Existing configuration remains usable
- **WHEN** the owner upgrades a scheduling machine with the existing registry, automation checkout, and
  discovery caps
- **THEN** the Host retains the existing job ownership and schedules, preserves discovery limits, and
  removes the effect of legacy change-count caps

#### Scenario: Existing valid review history survives migration
- **WHEN** an existing change has completed tasks, committed review records, and authenticated evidence
  satisfying the current requirements
- **THEN** migration preserves the completed work and uses the valid evidence without resetting the
  tasks


### Requirement: Existing automation work reconciliation

Before resuming existing automation work, the Host SHALL reconcile app-authored pull requests, active
changes, archived-unreleased changes, claims, pending publications, and recorded issue associations. It
SHALL recover proven ownership and report ambiguous associations. A previous transition waiting for H2
approval SHALL enter the single-approval merge path only when the original H1 review remains valid and the
exact archive-only H1-to-H2 relationship is verifiable.

#### Scenario: Existing automation work is reconciled
- **WHEN** the upgraded Host finds an existing app-authored pull request, claim, or interrupted publication
- **THEN** it verifies ownership and resumes the established work before considering a new publication

#### Scenario: An old archive wait can resume
- **WHEN** an existing implementation pull request was waiting for H2 approval and the Host verifies its
  original live H1 approval and exact archive-only successor
- **THEN** the monitor can resume the archive checks and merge path without requesting another approval

#### Scenario: An old archive cannot be authenticated
- **WHEN** an existing archive commit lacks the provable H1 relationship or the original approval no longer
  stands
- **THEN** the Host reports blocked recovery and performs no automatic merge


### Requirement: Activation hold for critical defects

The `dsh-studio-backlog` row SHALL remain disabled until the approval freshness, dispatched review
coverage, removed-requirement classification, and app identity defects tracked in issue #55 are resolved
and that issue is closed. Activation SHALL require explicit owner action after acceptance and verification
of compatible repository protection.

#### Scenario: Outstanding critical defects prevent activation
- **WHEN** issue #55 remains open or its required regression coverage has not established the corrected
  behavior
- **THEN** the backlog row remains disabled and the setup starts no automation


### Requirement: Rollback preservation

Disabling the backlog row and removing or disabling its owned registry and issue tasks SHALL stop further
automated processing while preserving existing issues, pull requests, branches, session bindings, review
evidence, and private progress for recovery. A rollback SHALL reconcile any in-progress archive against
its recorded approval protocol before resuming automated processing.

#### Scenario: Rollback preserves recoverable work
- **WHEN** the owner disables the backlog row and its owned schedules
- **THEN** automated processing stops and the existing GitHub resources, issue bindings, checkout, review
  evidence, and private progress remain available for recovery


### Requirement: Retired automation protocol

The `backlog-automation` capability SHALL own the implementation, archive, and release responsibilities
previously described by `add-autobatch`. The archived `add-autobatch` artifacts SHALL remain historical
without synchronizing their deltas into the accepted specifications.

#### Scenario: The retired change remains historical
- **WHEN** the accepted `backlog-automation` requirements are synchronized or the automation is upgraded
- **THEN** the archived `add-autobatch` artifacts remain available as history and their deltas introduce no
  competing active requirements


### Requirement: Retired approval command refusal

The retired `/approve` comment protocol MUST NOT become an alternative approval mechanism. The standard
owner GitHub review and the approval binding defined by this capability SHALL remain the sole automation
approval protocol.

#### Scenario: A retired approval command is encountered
- **WHEN** a pull-request discussion contains `/approve` without a qualifying standard owner review
- **THEN** the monitor grants no approval, publishes no archive under that command, and performs no merge
