# Design

## Context

The implementation of `add-backlog-automation` provides the job registry, GitHub App authentication,
automation checkout, checkout lock, publisher, proposal and implementation jobs, monitor, owner board,
and the `workflows` receipt integration. The 2026-12-18 audit found gaps in sections 5, 8, 11–13, 15,
and 16; those checked tasks currently lack a current portable task-review PASS, and task 4.4's wording
was corrected in the artifact truth repair to the single-approval archive contract. See "Implementation
status" below and the task preamble for the exact remaining scope; the section 10 integrated acceptance
tasks remain open.

This revision extends that implementation with an issue-driven OpenSpec lifecycle. The owner chooses when to
explore, propose, and implement an issue through GitHub labels. The existing nightly jobs continue alongside
that lifecycle. Both entry paths share the same scheduling machine, checkout, review evidence, claims, pull
requests, monitor, and board.

The following constraints shape the revision.

- A Harness registry job currently starts a fresh session with `target: new`. The runtime also supports
  `new_once`, which opens a session on the first delivery and reuses it on subsequent deliveries. The Host
  can queue a prompt into an existing session.
- The repository is public. The owner accepts storing a `sessionId` in an issue description. Session content,
  credentials, machine paths, and other private operational state remain private.
- The nine OpenSpec workflow labels already exist in this repository. The nightly proposal job retains its
  separate `approved for work` selection label.
- The existing monitor requires approval of both the implementation head H1 and the archive commit H2. The
  owner now requires one approval of H1, followed by an archive-only commit on the same pull request and an
  automatic merge after green checks.
- [Issue #55](https://github.com/sergey-akhalkov/dsh-studio/issues/55) tracks defects in approval freshness,
  section review coverage, major release classification, and recognition of the installed app's pull requests.
  Their fixes and regression coverage belong to this change. The `dsh-studio-backlog` row stays disabled until
  #55 is closed.
- `workflows` owns the review verdicts, authenticated adoption receipts, and archive gate. The backlog plugin
  starts reviews and consumes their evidence.
- `plugin-session-retro` already supplies the retrospective method and its checked publisher.
  `plugin-worktrees` already supplies safe worktree cleanup.
- `add-autobatch` has been retired under `openspec/changes/archive/2026-12-12-add-autobatch/` without syncing
  its deltas. This change owns its downstream implementation and release responsibilities.

## Goals / Non-Goals

**Goals**

- Give the owner direct control over OpenSpec stages through GitHub issue labels, with entry at any stage.
- Preserve exactly one persistent DSH conversation per participating issue across exploration, proposal,
  implementation, and pull-request discussion.
- Process independent issues in parallel, allow related issues to share a change, and remove per-run limits
  on the number of changes.
- Keep the existing nightly proposal, discovery, retrospective, and implementation jobs operational alongside
  the label-driven flow.
- Publish one review-ready proposal pull request and one implementation pull request per change when both
  stages are requested.
- Require one owner approval of the implementation, then archive and merge the exact authorized result.
- Make interrupted runs recoverable without duplicate sessions, publications, changes, or pull requests.
- Resolve the defects in #55 and retain the existing checkout isolation, release, discovery, and retrospective
  safety properties.

**Non-Goals**

- A webhook receiver, continuously running external service, or additional scheduling machine.
- A separate plugin, registry, monitor, or board for the label-driven flow.
- Automation writes using the owner's GitHub credentials or approval by the automation itself.
- Changes to the interactive discovery methods' user gates, `plugin-worktrees` cleanup behavior, or the
  release workflow.
- Automatic merging of release pull requests, automatic selection of a major version, or issue closure before
  release closeout.
- A OneDev adapter in this change or review verdicts produced by backlog automation.

## Decisions

### D1. Keep one Harness task per enabled registry job

The machine-local `.dsh/backlog.json` registry remains the source of job configuration. Bootstrap creates one
Harness task per enabled registry entry, including exactly one monitor task when enabled. Every registry task
retains `target: new`, its configured recurrence rule, and the automation checkout as its working directory.

Sync updates owned tasks in place and removes or disables tasks for disabled or removed jobs. The existing
registry ownership markers distinguish these tasks from unrelated schedules and from the issue tasks in D2.

Installation and row activation create no schedules. Bootstrap remains an explicit owner action.

A single dispatcher task would wake at the shortest configured interval and couple otherwise independent
jobs. A plugin timer cannot initiate the required agent turns. Separate registry tasks preserve the existing
scheduling behavior and failure isolation.

### D2. Give each participating issue one persistent `new_once` task

The Host maintains a binding between the repository identity, issue number, Harness task id, and DSH session id.
The binding is unique in both directions. An issue has one conversation, and an issue conversation belongs to
one issue.

On the first accepted request for an issue, the Host reserves the binding and creates a dedicated task with
`target: new_once` in the automation checkout. The first delivery establishes the session. The Host records the
resulting session id before accepting further stage deliveries.

The monitor and nightly jobs deliver subsequent work to that same session. Once the binding exists, the Host
can queue a prompt through the existing session controller with a stable request id. The issue task provides
the persistent session identity, while the monitor owns GitHub polling. An idle issue does not need its own
independent GitHub polling loop.

The Host serializes deliveries within an issue and permits independent issue sessions to run concurrently.
Every delivery identifies its stage and the GitHub event or revision that prompted it. A retry reconciles the
existing task, session, and delivery record before creating or delivering anything.

A missing, archived, or inconsistent bound session stops automatic delivery for that issue and appears on the
board with a recovery action. A restart never silently creates a second conversation. Completed issues retain
their binding and can resume in the same session if reopened.

Registry sessions, tagged lane workers, and review workers remain execution contexts for their respective
jobs. They do not replace the issue conversation or receive the owner's pull-request discussion as a new
conversation.

A fresh session per stage would lose the exploration and review context. A single shared session for all
issues would mix unrelated decisions and serialize independent work. A dedicated `new_once` task preserves
both continuity and isolation.

### D3. Store the issue session id as bounded public routing metadata

The Host may maintain a dedicated machine-readable marker containing the issue's `sessionId` in the GitHub
issue description. It preserves the owner's text and unrelated markers, reads the latest description before
an update, and verifies the resulting description after publication.

The exception to the public-content sanitizer applies only to this Host-generated marker. Ordinary issue
drafts, reports, pull-request descriptions, comments, and review replies continue to reject session
identifiers, session transcripts, credentials, and machine paths.

The local binding remains authoritative. An id read from GitHub is a routing hint that must agree with the
Host's task ownership, repository, issue, session, and automation checkout. A copied, malformed, conflicting,
or unverifiable marker cannot redirect a delivery or authorize an action. Conflicts are reported privately
for recovery.

The Host reconciles the marker with its saved binding after interrupted writes. It does not replace an
existing valid binding merely because someone edited the issue description.

Keeping the id exclusively in local state would make the issue-to-session relationship harder to recover and
inspect. Trusting the public description alone would allow an issue edit to redirect the conversation. The
paired records preserve the owner's requested convenience while keeping routing authority local.

### D4. Keep one plugin responsible for both entry paths

`@dsh-studio/plugin-backlog` owns the registry, bootstrap, Host state, issue bindings, publisher, job skills,
stage dispatch, pull-request protocols, monitor, and read-only owner board. Its setup row ships disabled.

The plugin reuses the installed OpenSpec methods for exploration, proposal, and application. The backlog
skills supply the unattended GitHub protocol, scheduling context, and publication boundaries around those
methods.

`plugin-workflows` owns the review and adoption evidence. `plugin-session-retro` owns the retrospective
publisher. `plugin-worktrees` owns cleanup.

A separate label automation package would need to coordinate its own scheduler, claims, board, and GitHub
writes with the existing nightly package. Extending the current plugin gives both paths the same decisions
about ownership and recovery.

### D5. Use one dedicated automation checkout and serialize its shared Git operations

Bootstrap creates or reuses a clean, independent automation clone, defaulting to a sibling of the main
checkout. It copies the machine-local registry into that clone and creates the scheduled tasks with the
automation checkout as their working directory.

The proposal, implementation, monitor, and persistent issue sessions use this checkout. Its `.dsh` directory
holds the workspace-local whole-spec review records, signed receipts, and backlog state. The owner's main
working tree and index remain untouched.

One checkout lock protects operations that depend on the shared HEAD, branch, index, or mutable working tree.
A waiting operation verifies the expected branch and revision after acquiring the lock. An operation that
loses its lock stops before changing the checkout or publishing its result.

Independent issue analysis, GitHub reads, review discussions, and lane worktrees can proceed concurrently.
Branch-dependent work acquires the lock for the required operation. Waiting for an owner response does not
hold the checkout lock. A session resuming after another session used the checkout verifies its branch before
continuing.

The retrospective retains its existing exception. It reads completed sessions and owner records from the main
checkout and maintains its private publisher progress in the main checkout's `.dsh/session-retro`. Review
records and signed receipts bind the automation checkout as their `workflows` workspace; the main checkout is
a separate workspace for the retrospective's private progress and is never the automation receipt workspace.

Using the owner's checkout would expose concurrent work to branch switches and index changes. Giving each
issue an unrelated clone would fragment workspace-local review evidence and receipts. The shared automation
clone preserves the existing evidence model while lane worktrees provide isolated parallel writes.

### D6. Retain the job registry and make the monitor the polling entry point

The existing four job kinds remain `proposal`, `discovery`, `implementation`, and `monitor`. Issue tasks are
created dynamically from participating issues and have a separate ownership namespace. They do not expand
the configured registry with one entry per issue.

The default schedule remains as follows.

| Job | Default cadence | Publication or execution limit |
| --- | --- | --- |
| Proposal | Daily at 03:30 UTC | No change limit |
| Exploratory discovery | Daily at 02:00 UTC | Three published issues |
| Refactoring discovery | Daily at 02:30 UTC | Three published issues |
| Retrospective | Daily at 01:00 UTC, disabled | Three published issues |
| Implementation | Daily at 05:00 UTC | No change limit, bounded concurrent lanes |
| Monitor | Every 30 minutes | All relevant issues and pull requests |

The monitor recurrence rule controls the polling interval. The existing 30-minute default avoids another
schedule and can be shortened or lengthened through the registry and sync.

Each relevant run reconciles current GitHub state before acting. The monitor discovers stage requests,
resumes pending transitions, processes pull-request discussions and approvals, and confirms completed merges.
The nightly jobs use the same reconciliation rules before selecting or publishing work.

A webhook receiver would reduce latency but introduce a service the owner does not want to operate. Separate
pollers for labels and pull requests would duplicate state and create competing decisions. The existing
monitor provides one configurable polling boundary.

### D7. Treat explicit stage labels as owner requests with durable precedence

The label map extends the existing approval, automation, discovery, and priority labels with the nine OpenSpec
labels.

| Label | Resource | Meaning |
| --- | --- | --- |
| `openspec-explore` | Issue | The owner requests preliminary analysis |
| `openspec-explore-done` | Issue | The exploration report has been published and verified |
| `openspec-propose` | Issue | The owner requests a review-ready OpenSpec proposal |
| `openspec-propose-done` | Issue | The proposal pull request and issue link have been verified |
| `openspec-change-proposal` | Pull request | The pull request presents an OpenSpec plan |
| `openspec-apply-ready` | Issue | The proposal has merged and its adoption evidence is available |
| `openspec-apply` | Issue | The owner requests implementation |
| `openspec-change-applying` | Pull request | The pull request presents the implementation |
| `openspec-apply-done` | Issue | Default completion label name; implementation and archive merged |

The Host distinguishes owner-applied request labels from automation-maintained status labels. It verifies
the initiating account against the configured repository owner. A status label, a comment, or another
account's label application cannot grant owner approval or request implementation on the owner's behalf.

An explicit request takes precedence over nightly selection for its issue. The Host persists participation in
the label-driven flow across transitions, including periods when only a completion or readiness label remains.
A completed exploration does not implicitly request a proposal. A merged label-driven proposal waits for
`openspec-apply`, even if the issue still carries `approved for work` and the merged plan has a valid receipt.

The owner may start with any request label. Earlier stages are optional. When multiple requests coexist, the
Host reconciles completed work and the most advanced applicable owner request before dispatch. It never
recreates a completed stage as a prerequisite for a later one.

A label replacement adds and confirms the destination label before removing the consumed request label.
Unrelated labels are preserved. A partial replacement resumes from the observed state. Reapplying a request
after completion is distinguished from replaying the original label event.

Inferring the next stage solely from the presence of plan files or an approval label would bypass the
owner's decision to pause. Persisting the chosen entry path and reconciling live requests preserves that
decision across restarts.

### D8. Preserve nightly approved-only proposal selection

The nightly proposal job continues to select open issues carrying `approved for work`. Automation never adds
that label.

Selection excludes issues already owned by an open proposal or implementation pull request, a pending
publication, an active change's standalone `Fixes #<n>` line on the fetched target branch, or an archived
change awaiting release closeout. It also excludes issues whose explicit stage requests or recorded
label-driven waits take precedence.

The job reports every exclusion and retains the existing triage handling of duplicates and already-fixed
issues with evidence. It rechecks eligibility before preparing or publishing a change.

An explicit `openspec-propose` request supplies its own selection authority and does not require the nightly
approval label. Both proposal paths use the same plan preparation and publication protocol.

Replacing the nightly selection label would discard an existing owner workflow. Requiring both labels would
make a direct stage request depend on an unrelated nightly gate.

### D9. Allow related issues to share one change while retaining separate sessions

The Host groups compatible issues by the work they require and records the complete covered issue set before
publishing a change. Independent issues can produce independent changes in parallel.

A shared change has one stable change name, one proposal branch when a proposal is requested, one
implementation branch, and one pull request per applicable stage. Each covered issue keeps its own session,
stage history, links, and status updates.

One participating issue session coordinates the shared change. The Host records that assignment so a retry
uses the same coordinator. The other participating sessions contribute their issue-specific context and
receive the shared decisions and results. A pull-request remark is handled once in the responsible original
issue session, with relevant outcomes delivered to the other affected sessions.

Grouping respects the owner's stage choices. A deferred issue cannot be silently included in implementation
because another issue is ready. A shared proposal identifies its complete scope before approval. Its
label-driven issues must be authorized for implementation before the shared work starts. Issues with
incompatible timing remain separate or wait for the owner to resolve the scope.

A single session per change would break the issue-to-session relationship when several issues share a plan.
One change per issue would duplicate closely related work. Separate issue bindings and shared change
ownership preserve both requirements.

### D10. Publish exploration results directly on the issue

On `openspec-explore`, the Host delivers the GitHub issue URL to `openspec-explore` in the issue's persistent
session. The session reads the issue, existing discussion, and relevant repository context and performs the
preliminary analysis without creating a change or implementing a fix.

The app publishes a sanitized report as a comment on that issue and mentions the repository owner. The
report records the findings, relevant evidence, possible approaches, and unresolved questions where
applicable.

The Host records the publication intent, reads the comment back, and verifies the issue, app identity, and
report marker before replacing `openspec-explore` with `openspec-explore-done`. A failed or uncertain
publication leaves the stage pending. A retry locates the existing report before attempting another write.

A private session report would leave the owner and the later proposal stage without a durable GitHub record.
A separate report pull request would add a review surface before the owner has requested a proposal.

### D11. Prepare the OpenSpec plan directly on the proposal branch

On `openspec-propose`, the Host delivers the GitHub issue URL to `openspec-propose` in the existing issue
session. It reads the issue and all its comments, including the exploration report when present. For a shared
change it reads the corresponding material for every covered issue.

The proposal method prepares `openspec/changes/<name>/` on `automation/change/<name>` in the automation
checkout. It writes the proposal, design, delta specs, tasks, and `.openspec.yaml` with the plan's creation
date. The proposal contains one standalone `Fixes #<n>` line for every issue the change resolves.

The unattended path retains direct artifact creation because `openspec new change` initiates the interactive
intake flow. The owner reviews the resulting artifacts through GitHub, and `workflows` authenticates adoption
through the receipt protocol in D15.

The committed plan must pass `openspec validate <name> --strict` and obtain a current whole-spec review `PASS`
before publication. The selected issue set must match the plan's resolved issues. A failed or stale review
keeps the proposal unpublished.

Waiting for interactive intake would prevent unattended operation. Publishing a draft without complete
artifacts would leave the owner without a reviewable change.

### D12. Publish one linked, plan-only proposal pull request per change

The app opens one pull request from `automation/change/<name>` to the target branch with the
`openspec-change-proposal` label. The existing general `automation` label may remain alongside the stage
label.

The pull request contains only the plan artifacts. It contains no implementation, archive, or shared version
change. Its description includes a separate `Refs #<n>` line for every covered issue and no issue-closing
keyword.

The app directs outstanding questions to the repository owner in the description or in comments attached to
the relevant lines. A proposal with no unresolved questions needs no artificial question.

The Host verifies the author, repository, branch pair, head, stage label, and exact issue references from
GitHub. It confirms the association with every covered issue and repairs a missing backlink before completing
that issue's transition. It then replaces each applicable `openspec-propose` request with
`openspec-propose-done` and records the pull-request URL against every covered issue.

Proposal completion means the review-ready pull request is available. Approval and merge are subsequent
transitions.

Using `Fixes` in the pull-request description would close issues before implementation and release. A
multi-change proposal pull request would couple independent owner decisions.

### D13. Use the installed GitHub App for every automation write

The GitHub App has repository contents, issues, and pull-request write access, with the metadata and checks
read access required by the monitor. Its private key remains in a profile secret. The machine-local registry
contains the app id, installation id, and secret reference.

The Host mints short-lived installation credentials for GitHub operations and refreshes them at operation
boundaries during long runs. The app authors issues, comments, replies, labels, branches, claims, commits,
pull requests, and authorized merges. Automation never falls back to the owner's credentials.

The Host resolves the configured app's identity from the authenticated app record and uses one identity
comparison across publication, monitoring, recovery, and release selection. It recognizes the same bot
reported as `<slug>[bot]` by the GitHub API or `app/<slug>` by the GitHub CLI. A bare slug is accepted only
with independent bot identity evidence. Stable GitHub account identifiers take precedence when available.

An eligible automation pull request must also belong to the configured repository, originate from that
repository, target the expected branch, and have a recognized automation branch and change association.
A matching label or branch prefix alone grants no authority. Unknown or foreign pull requests are reported
and left untouched.

This resolves the author-filter regression in #55 while preserving the rejection of other applications,
similarly named human accounts, and foreign branches.

A shared owner account would undermine independent review. Literal login comparison would reject valid app
pull requests because the GitHub interfaces serialize bot identities differently.

### D14. Bind owner approval to a presented commit and a live review

The monitor presents a reviewable head through an app-authored comment and records the pull request,
presentation comment id, presentation time, and exact head SHA. It records the accepted review id, reviewing
account, reviewed commit, and submission time separately.

Only an `APPROVED` GitHub review by the repository owner's account on the presented commit, submitted after
its presentation, authorizes the corresponding transition. An approval from the app or any other account,
an approval comment, and a review of an earlier revision grant no authority.

The Host reads the complete live review history, including later pages, when deciding whether the approval
still stands. It checks the recorded review's identity and state and rejects a dismissed or missing review,
a superseding changes-requested review, unresolved subsequent owner remarks, or an unauthorized head change.
It does not fall back to an older approval after the accepted one is revoked.

A revised proposal or implementation receives a new presentation and requires fresh approval. The only
permitted successor to an approved implementation without another approval is the verified archive-only
commit defined in D23.

A saved approval record supports recovery and auditing. It cannot establish that the review remains valid
after GitHub state changes. A comment command would also lose the commit binding supplied by a standard
GitHub review.

### D15. Have `workflows` authenticate adoption from the approved commit tree

For an approved proposal, the monitor verifies the live owner review, the presented head, and green checks.
The `workflows` Host computes the plan digest from the approved commit's tree, checks strict validation and
the current whole-spec `PASS` for that same digest, and signs the standard adoption receipt. First issuance
requires no existing receipt.

The monitor verifies the receipt and rechecks the live approval and head before merging the proposal with
the app's token. It supplies the expected head to the merge operation and confirms the merge and adopted plan
on the fetched target branch before adding `openspec-apply-ready` to the covered issues.

For a label-driven proposal, the next owner action is `openspec-apply`. The readiness label does not
authorize implementation. A proposal originating solely from nightly selection remains eligible for the
nightly implementation path once its adoption is verified.

The same signing action supports a directly implemented plan or a revised plan presented on an implementation
pull request. In those cases the approved implementation head supplies the plan tree. A receipt for an
earlier plan cannot authorize the revised one.

The read-only receipt check verifies the Host signature, workspace, change name, plan digest, current
whole-spec evidence, and supplied commit tree without creating or replacing evidence. The archive gate
independently compares the authenticated receipt digest with the current whole-spec `PASS`.

Using only the change name would permit a receipt for plan A to authorize plan B. Computing the approval
digest from the working copy would permit a local revision to differ from the one the owner reviewed.

### D16. Reconcile all owner discussion through one monitor

The monitor processes open proposal and implementation pull requests, pending publications, and previously
tracked pull requests whose merge or closure still needs reconciliation. It reads issue conversation
comments, inline review comments and replies, submitted review bodies, review states, checks, conflicts, and
merge state.

The Host records each actionable event by its GitHub identity and revision. It walks every page and processes
all outstanding remarks. A single timestamp or the newest comment alone cannot represent several comments
submitted together.

The monitor routes each owner remark into the original issue session. That session evaluates the feedback,
updates the proposal or implementation when needed, and replies in context. Inline discussions receive
replies in their corresponding threads. General comments and submitted review feedback receive an identifiable
response on the pull request. The app records and confirms its replies before marking the remarks handled.

The monitor ignores its own messages for dispatch and approval purposes. Other accounts cannot approve work
or initiate an owner-directed revision. A changes-requested review blocks the approval path. Outstanding
owner feedback takes precedence over an otherwise valid approval.

A changed branch passes the affected validation and reviews again before presentation. A conflict is
resolved by merging the base into the branch with a merge commit and a normal push. The monitor never
force-pushes. Two consecutive failed attempts or inactivity beyond the configured window produce one
escalation per incident, with the pull request and required action.

Separate monitors would duplicate event tracking and could race on the same branch. Starting a new session
for each remark would discard the issue's accumulated context.

### D17. Keep deterministic issue publication under Host control

The existing publisher accepts proposed content from the discovery jobs. It sanitizes public content,
computes a stable finding fingerprint, and uses an app-authored marker to identify the canonical issue.

Before creating an issue it reads matching open and closed issues. A repeat adds one confirmed occurrence
comment. A closed recurrence reopens the canonical issue. The publisher preserves the configured discovery
caps, never deletes an issue, never applies an owner request or approval label, and leaves existing issue
descriptions unchanged.

The stage routing marker in D3 is a separate, narrowly scoped Host operation. It does not grant discovery
jobs general issue-body editing authority.

Every publication records its intent before the external write and its confirmed result after read-back.
An uncertain result remains pending until reconciliation finds the expected app-authored resource or
establishes that a retry is necessary. A successful command exit alone does not establish publication.

The same confirmation discipline applies to stage reports, pull requests, review replies, links, and label
transitions. Public content rejects secrets, machine paths, session quotations, and private operational
identifiers outside the routing marker exception.

Direct model-issued GitHub publication would bypass the shared sanitizer, deduplication, and recovery
journal. Reusing the retrospective publisher for all findings would impose its retrospective-specific
lifecycle on unrelated jobs.

### D18. Keep exploratory and refactoring discovery read-only

The exploratory discovery job runs the existing bounded exploration method, records evidence and P0–P3
severity, and publishes findings through the Host publisher with `exploratory testing` and the configured
`priority:` labels.

The refactoring discovery job runs the existing read-only audit, ranks candidates, and publishes findings
with the `refactoring` label, supporting evidence, risk, and proposed class.

Both jobs retain their timeboxes and publication caps. They make no working-tree edits, create no OpenSpec
change, and implement no recommendation. The interactive methods retain their user gates for subsequent fix
work.

The issue-specific `openspec-explore` stage in D10 investigates an existing request and publishes its report
on that issue. It does not consume the nightly discovery publication budget.

Running the full interactive methods unattended would bypass owner decisions. Keeping the discovery jobs
read-only allows them to replenish the issue backlog independently of the owner's stage requests.

### D19. Preserve the retrospective window and bundled publisher

The retrospective job runs the existing `session-retro` skill at its configured cadence. Its window extends
from the previous successful cutoff to run time minus 24 hours. The first run covers retained history, and a
retry resumes the pending window without advancing the cutoff.

The checked publisher ships in `plugin-session-retro` and is invoked through the bundle. The target repository
comes from the checkout reported by `gh repo view`. The existing `retro`, `retro:repeat`, and `retro:hot`
labels and publication limit remain in effect.

The job reads completed sessions and owner records from the main checkout and keeps its cutoff, processed
positions, and pending window in the existing main-checkout `.dsh/session-retro` state. The owner disables
the previous weekly task before activating the configured cadence.

Issues awaiting backlog release closeout are outside automatic quiet close. The retrospective determines
pending release from the configured completion label or a confirmed implementation merge recorded by the
backlog automation, so a non-default configured label and a confirmed merge whose label update was
interrupted both stay excluded. It does not count the issue as quiet or close it while release closeout is
pending; its closure remains part of release closeout, while ordinary retro issues still close after four
verified quiet windows. The exclusion ends once release closeout has completed: a released issue reopened
by a later recurrence returns to ordinary quiet-window accounting and closes after four new verified quiet
windows.

An enabled retrospective job preflights the row, skill, evidence tool, and publisher tool. Missing
prerequisites stop the job with the corresponding remedy.

A repository-local publisher would break portability. A new progress store would reopen previously processed
history and lose pending retries.

Each Host submission is retained in the pending journal with the position snapshot of the evidence collection
that produced it. Pending copies are folded per candidate key so a later correction of unverified content
keeps established `match`, `owningChange`, and `comment` metadata. A conflicting or rejected submission is
removed by provenance without discarding other pending additions or their snapshots. Provisional plans cover
only their own pending snapshot, while a rejected first submission leaves the collected positions available
to a corrected retry; if no safe correction can be linked, the window requires a fresh collection instead of
advancing positions from an unpublished plan.

### D20. Select merged implementations from the fetched target branch

Both an explicit apply request for a merged plan and the nightly implementation job resolve the fetched
remote target SHA and inspect that exact tree.

An eligible merged change has complete plan artifacts, unchecked tasks, successful strict validation, and
a signed receipt that the `workflows` read-only check verifies against the plan in that tree and the current
whole-spec `PASS`. An open implementation pull request, live claim, or pending implementation publication
prevents another dispatch.

The nightly job also checks the issue participation state. A label-driven change awaiting `openspec-apply`
remains deferred regardless of its receipt or readiness label. An explicit apply request for an eligible
merged plan enters the same implementation pipeline without waiting for the nightly cadence.

A receipt issued before a failed proposal merge does not qualify a plan absent from the target branch.
Selection reports each skipped change and its reason. The Host rechecks the selected target revision before
dispatch and repeats selection if it moved.

Selecting from a local branch could miss a recent merge or implement an unmerged plan. Treating a receipt as
an implementation request would bypass the owner's explicit wait.

### D21. Support direct application without a preliminary proposal pull request

When the owner applies `openspec-apply` to an issue with no earlier exploration or adopted proposal, the Host
uses the same persistent issue session and treats the request as an explicit direct-entry exception.

The session reads the issue and all its discussion, checks for existing changes, pull requests, and claims,
and prepares the complete OpenSpec plan on `automation/impl/<name>` from the fetched target revision. It
runs strict validation and obtains the current whole-spec `PASS` before implementing the plan through
`openspec-apply`.

The plan and implementation appear together in one implementation pull request. The plan carries the same
required artifacts, creation date, and standalone `Fixes #<n>` lines as a separately proposed change. The
implementation follows the same lane, review, publication, and archive rules.

The direct-entry authorization is recorded against the initiating owner request, covered issues, change,
and target revision. It permits preparation and implementation without a previously merged proposal receipt.
It grants no archive or merge permission. The owner's approval of the presented implementation head allows
`workflows` to authenticate adoption of the plan at that head before archive.

An existing proposal or implementation is reconciled first. A failed receipt check for a merged plan never
silently converts that plan into a direct-entry change. Direct entry creates no artificial exploration or
proposal completion records.

Always requiring a proposal pull request would prevent the owner's requested exception. Skipping OpenSpec
planning and review would remove the evidence the implementation and archive gates require.

### D22. Share claims and bounded lane concurrency across both paths

The Host removes the per-run change limit from proposal selection, proposal publication, implementation
selection, and batch composition. Legacy proposal and implementation `cap` values no longer restrict the
number of changes. Discovery publication caps remain effective.

The monitor and selectors enumerate all relevant pages and candidates. Page size and internal read batches
do not truncate the eligible change set. When a read cannot establish complete selection or ownership, the
affected operation stops and reports the incomplete inventory.

The implementation planner orders candidates by the `.openspec.yaml` creation date, with a stable change-name
tie-breaker. It dispatches independent work in parallel while retaining the existing bound of four concurrent
lanes. Changes touching the same package or capability occupy separate batches. A change with more lanes
than available capacity proceeds in successive groups. Remaining eligible work stays queued and advances as
capacity becomes available.

Both paths claim a change through the GitHub Create Reference API using the full
`refs/heads/automation/claim/<change>` ref. The Host records the run id, selected target SHA, and lease before
creation and verifies the successful creation response. A competing create fails even when both runs name
the same commit.

The Host renews active ownership and releases the claim after confirmed handoff to the implementation pull
request. Expired claims are recovered against the local ownership record and the remote ref. A live or
ambiguous claim blocks competing work.

A normal Git push can succeed twice for an identical ref and commit. A file lease alone cannot establish
remote exclusivity. Removing the lane bound together with the change cap would allow unrelated issues to
exhaust the execution capacity or generate overlapping writes.

### D23. Bind lane review evidence to the work actually dispatched

The implementation session prepares the shared contracts and committed plan before dispatch. Each independent
lane receives one tagged worker and one worktree based on the selected implementation revision.

The Host persists the actual dispatch assignment for each lane, including the change, section identity,
heading ordinal, worktree, assigned task ids, and starting revision. Status reads use that recorded
assignment. They do not reconstruct worktree locations from the position of a lane in a filtered list.

After the assigned work and its checks complete, the worker checks the completed tasks and explicitly starts
each due `task-review` through `workflows`. A level-2 section is one review unit over its checked tasks.
Tasks outside a section retain their individual review units. All due independent units start together.

The review wait records the `workflows` run identity and the expected task coverage for each dispatched unit.
A current section `PASS` requires all of the following.

- The assigned tasks still exist and are checked in the dispatched worktree.
- The reviewed section is the recorded section of the same change.
- The review covers the complete current checked task set, including every dispatched task.
- The settled result belongs to the review of the current assignment and matches its reviewed inputs.
- No later review or input change has invalidated that result.

`workflows` exposes the evidence needed to establish those conditions. A missing coverage set, an earlier
assignment's `PASS`, a missing worktree, a changed task set, or an unsettled run cannot complete a lane.
A current `FINDINGS` or `ERROR` stops advancement and is reported with the engine's result.

The implementation integrates the reviewed lane branches, refreshes generated files, and commits the
required task-review evidence. A subsequent change to reviewed work requires the affected review again.
Global review autostart remains disabled.

Checking only the section title or the most recent historical `PASS` allows earlier work to satisfy a new
assignment, as reported in #55. Recording dispatch identity and requiring current engine evidence prevents
that mismatch without introducing a second verdict store.

### D24. Publish one active implementation pull request per change

The app opens one pull request from `automation/impl/<name>` to the target branch with the
`openspec-change-applying` label. It may retain the general `automation` label.

The pull request contains the implementation, refreshed generated files, checked tasks, and committed review
records. The change remains under `openspec/changes/<name>/`. A direct-entry pull request also contains the
complete plan. Neither path includes an archive or a shared version bump at presentation.

The description carries a separate `Refs #<n>` line for every covered issue and no issue-closing keyword.
The Host confirms the author, repository, branch pair, head, stage label, issue links, and absence of another
implementation pull request for the change.

The app directs unresolved questions to the repository owner in the description or relevant inline
comments. The monitor presents the implementation head and handles the owner's discussion through D16.

An open implementation pull request remains the handoff point between execution and owner review. A later
nightly tick reports that pull request and starts no second worker for the same change.

Combining implementation and archive before review would hide the active plan from the owner. A shared
implementation pull request for several changes would couple their approval and archive decisions.

### D25. Authorize one archive-only successor from the approved implementation head

The owner approves the presented implementation head H1 once. That approval authorizes archiving H1 and
merging its verified archive-only successor H2 while the H1 approval remains in force. H2 receives no
independent approval request.

The Host keeps the H1 presentation and review identity throughout the archive cycle. It records H2 separately
as the result of the authorized archive. The monitor processes a recorded archive before applying its usual
new-head presentation rule.

The transition has five stages.

1. **Verify the implementation approval.** Read the live pull request and complete owner review history.
   Require the open app-authored implementation pull request, the expected branch pair, the presented H1,
   the current owner approval of H1, green implementation checks, and no outstanding owner remark. Verify or
   obtain the adoption receipt for the plan at H1.
2. **Complete the archive prerequisites.** Start the integration review on the final implementation revision
   and require its current `PASS`. Verify the committed task-review evidence and required closeout plan.
   Immediately before the archive command, recheck the H1 approval and compare the authenticated receipt
   digest with the current whole-spec `PASS` digest. Run `openspec archive <name> --yes` through the agent
   session's standard shell path so the `workflows` pre-execute gate remains authoritative.
3. **Verify and publish the archive.** Under the checkout lock, verify that the expected active change moved
   to its archive directory and that the remaining differences are precisely the main-spec synchronization
   produced by that change. Reject unrelated changes, implementation edits, version changes, or unexpected
   staged files. Create one separate commit H2 with H1 as its sole parent. Immediately before pushing,
   re-read the live pull request, its H1 head, the recorded owner review and subsequent remarks, and the
   receipt evidence for H1. Publish only while the same authorization still stands.
4. **Verify the published successor.** Confirm the remote head H2 and persist the pull request, H1, H2,
   approval review id, plan digest, and verified archive result. Recovery after an uncertain push reconstructs
   this transition from the remote commit and saved intent before attempting another publication. The
   monitor waits for all required checks on H2.
5. **Merge against the verified archive head.** Immediately before merging, re-read the open pull request,
   live reviews, owner discussion, checks, and actual head. Require the recorded H1 approval to remain valid,
   H2 to remain the exact verified archive-only child of H1, the H1 adoption evidence to remain valid, and
   the H2 checks to be green. Merge with the expected head H2 and confirm the resulting merge on GitHub.

The approval check runs at each external action boundary, including the interval after the archive command
and local commit creation. A dismissed, missing, or superseded H1 review blocks publication or merge even if
the local approval record remains. A changed implementation, an unexpected successor, or unavailable live
evidence also blocks the action.

An archive command refused by `workflows` leaves the change active. A locally prepared archive that loses
authorization remains unpublished and is reconciled before further work. The monitor never treats an
unconfirmed push as a completed archive.

After confirming the implementation merge, the Host adds the configured completion label
(`openspec-apply-done` by default) to every covered issue and removes the consumed `openspec-apply` and
`openspec-apply-ready` labels. It verifies each transition. A confirmed merge is a pending-release fact for
every covered issue even while its completion-label transition is incomplete or interrupted. Issue closure
remains part of release closeout.

The former H2 approval added a second owner decision for the archive operation. Allowing an arbitrary
successor to inherit H1 approval would permit unreviewed implementation changes. Restricting the successor
to the verified archive result preserves the single-approval policy and closes the revoked-approval
publication defect in #55.

### D26. Restore the active change when feedback invalidates a published archive

An owner remark after archive publication cancels the pending merge. A revoked H1 approval also removes
merge authority. The monitor records the interruption before scheduling more work.

When revision is required, the original issue session restores the change under
`openspec/changes/<name>/` and reverses the recorded archive commit's main-spec synchronization. The reversal
uses the recorded H1-to-H2 difference so unrelated later changes are preserved. A conflict or unverifiable
archive stops automatic restoration and identifies the required recovery.

The app publishes the restoration with an ordinary commit. The issue session addresses the feedback,
responds in context, repeats the affected reviews, and presents the revised implementation for fresh owner
approval. A new archive cycle starts only after that approval.

A base merge or any other implementation-changing commit after H1 also invalidates the authorized archive
relationship. The monitor restores and reviews the affected work before another archive cycle. It never
silently reassigns the old approval to a different implementation.

Force-pushing an earlier branch state would discard intervening work and review history. Keeping an
archived change while revising the implementation would separate the reviewed plan from the active work.

### D27. Recompute the batched release from merged change artifacts

A change pull request never bumps the shared package version. The implementation job prepares one
app-authored release pull request when at least one new implementation merge exists after the last release
and the configured release conditions are satisfied. The owner merges that pull request.

The job reads the complete merged implementation set and the corresponding proposal and delta specs from
the fetched target tree, including archived change directories. It classifies the entire unreleased set
before choosing a version.

| Merged change evidence | Release decision |
| --- | --- |
| Fixes and documentation only | Patch |
| A new capability or qualifying additive requirement | Minor |
| A removed capability or removed requirement | Stop for the owner's major-version decision |
| Incomplete or unreadable classification evidence | Stop and report the missing evidence |

A `REMOVED Requirements` section in any relevant delta spec triggers the major stop even when the proposal
does not list a removed capability. Removal takes precedence over additive changes elsewhere in the same
change or release batch. The decision applies to both initial release creation and recomputation of an
existing release pull request.

On each further implementation merge, the job recomputes the merged set and required version from the
current target branch. An open patch release gaining a capability becomes minor. A batch gaining a removal
stops automatic version preparation and identifies the existing release pull request as awaiting the owner's
decision.

Before publishing a release update, the Host verifies that the classification still covers the current
merged set. It uses the repository's existing release preparation, generation, and validation paths. The
existing release workflow tags and publishes after the owner merges the version bump.

An elapsed quiet interval without a new implementation merge creates no release pull request. The app never
merges a release pull request.

A proposal-only classifier can miss removed requirements recorded exclusively in archived delta specs, as in
#55. A version bump per implementation would create competing version changes and defeat batched releases.

### D28. Keep one durable Host journal and one read-only owner board

The automation checkout's git-ignored `.dsh/backlog/` holds the operational state required for recovery.

- Registry task ownership, job leases, issue task and session bindings, and pending deliveries.
- Issue stage requests, initiating events, participation mode, completion evidence, and covered change sets.
- Publication intents, fingerprints, confirmed GitHub resource ids, links, and label transitions.
- Change claims, selected revisions, batch membership, lane assignments, and associated review run ids.
- Pull-request presentations, accepted owner review identities, processed discussion events, and replies.
- H1 and H2 archive relationships, pending merges, release membership, and incident escalation state.
- The checkout lock, app and owner identities, and private run reports.

There is one active lease per job and one active dispatch per issue. A live lease refuses a competing run.
An expired lease permits recovery after reconciliation of the previous run's resources. The supported
deployment remains one scheduling machine per repository.

The board is available without starting an agent session. It lists each participating issue, current stage,
linked change, proposal and implementation pull requests when applicable, review or check state, and the
next owner action. It distinguishes waiting for a stage request, waiting for owner approval, waiting for
archive checks, and blocked recovery. A shared change remains visible against every covered issue.

The board never asks for approval of an archive-only H2. It shows the H1 approval, archive progress, and
the reason for any blocked merge.

The journal records the identity of `workflows` evidence and the result of consuming it. The engine's own
records remain the source of review verdicts. A public issue comment cannot provide reliable mutual
exclusion, and the workflows run store belongs to the review engine.

### D29. Reuse the existing worktree cleanup policy

`plugin-worktrees` retains its existing Host timer, local-clock `sweepAt` default of 04:00, startup catch-up,
`staleDays` default of seven, `minIdleMinutes` default of fifteen, and `autoRemove: managed`.

The existing merge, cleanliness, idle, live-agent, and reporting checks continue to apply. The owner may
choose the existing `all` policy with those safeguards. Backlog automation creates no cleanup schedule and
introduces no force-removal path.

The automation checkout remains an independent clone outside the linked-worktree sweep.

A second cleanup job would duplicate the existing safety checks and could contend with active lane workers.

### D30. Keep GitHub as the first tracker behind the existing boundary

The first implementation uses GitHub through the installed app and the existing tracker boundary. The
registry retains its tracker selection. A configured tracker without an adapter stops before publication
and reports the remedy.

GitHub-specific label events, reviews, review threads, pull-request checks, and merge evidence remain behind
the Host's GitHub operations. The issue and change lifecycle does not require a separate tracker package.

Implementing OneDev in this change would introduce another identity model, publication protocol, and
acceptance surface before the GitHub lifecycle is established.

### D31. Keep `add-autobatch` retired as history

The implementation, archive, and release behavior belongs to `backlog-automation`. The archived
`add-autobatch` artifacts remain available as history without syncing their deltas into the accepted specs.

The earlier `/approve` comment protocol stays retired. The standard owner GitHub review and the approval
binding defined here are the only automation approval protocol.

Reactivating the previous change would create competing requirements for the same implementation and release
operations.

## Risks / Trade-offs

- **Polling introduces response latency.** The default interval is 30 minutes. The owner can change the
  monitor recurrence without deploying a service or recreating issue conversations.
- **A public session id can be copied or edited.** The Host validates the local issue-to-session binding
  before every delivery. The marker contains no session content and grants no operational authority.
- **Concurrent requests can create duplicate work.** Issue reservations, durable delivery identities,
  publication reconciliation, shared claims, and the checkout lock cover different stages of ownership.
- **A shared change can couple issues with different priorities.** Grouping requires compatible owner
  requests and exposes the complete covered scope before approval and implementation.
- **Unlimited change selection can overload the machine.** Selection and publication have no change-count
  quota. Bounded lane concurrency, conflict exclusions, discovery caps, and resumable queues control resource
  use.
- **The shared automation checkout can change underneath an idle session.** Branch-dependent operations
  acquire the lock and verify their expected revision after acquisition. Independent lane worktrees retain
  their own HEAD and index.
- **An installation token can expire during a long review or implementation.** The Host renews credentials
  at operation boundaries and reconciles uncertain writes before retrying.
- **GitHub can report the app through different author formats.** The shared authenticated identity
  comparison accepts the supported bot representations and rejects unverified identities.
- **Approval can be revoked while archive work is running.** The Host checks the live H1 review before the
  archive command, immediately before publication, and immediately before merge. GitHub operations use the
  expected branch head, and uncertain results require read-back.
- **GitHub review state and Git writes are separate operations.** A review can change after the last read.
  The Host minimizes that interval, reconciles the result, and refuses further action when the authorization
  no longer stands.
- **Repository protection may dismiss H1 approval when H2 is pushed or require approval of the latest
  commit.** Activation requires compatible repository settings. The monitor reports an incompatible rule
  and never bypasses it or manufactures an approval.
- **An archive can contain more than the authorized transformation.** The Host verifies the exact parent,
  change movement, and associated main-spec synchronization before treating H2 as the permitted successor.
- **An earlier review can appear current after redispatch.** The lane wait binds the actual worktree,
  assignment, reviewed task set, current inputs, and review run identity.
- **A release classifier can miss a removal absent from the proposal.** The release decision reads the
  archived delta specs and stops on a removed requirement or incomplete evidence.
- **A partially completed GitHub write can be repeated after restart.** Durable intents and confirmed
  read-back distinguish an interrupted transition from a new request.
- **Retrospective migration can reopen processed history.** The existing main-checkout progress remains
  authoritative, and the weekly task is disabled before the new cadence starts.

## Risk posture

This change controls public GitHub writes, persistent issue conversations, review evidence, branch updates,
and automatic merges. The backlog row remains disabled until the defects in #55 are resolved and the issue
is closed.

The GitHub App is the automation writer. The repository owner is the reviewer and source of explicit stage
requests. The app's private key remains in a profile secret, and short-lived installation credentials stay
outside tracked files and public content.

The Host treats issue descriptions, comments, labels, branch names, and stored publication records as inputs
to reconciliation. An owner action, automation identity, or approval must be established through the
corresponding authenticated evidence. Missing or inconsistent evidence blocks the affected action.

`workflows` owns all review verdicts, Host-authenticated receipts, and the archive gate. The automation
cannot write a verdict, forge a receipt, bypass a refused archive, or substitute a successful command exit
for current review evidence.

The single owner approval is limited to the presented implementation and its verified archive-only
successor. Any other implementation revision requires fresh approval. The app never force-pushes, merges
an unverified pull request, or merges a release pull request.

The automation writes repository content only in its dedicated checkout and managed lane worktrees. The
main checkout retains the existing retrospective progress exception. Public issue-body editing is limited
to the optional routing marker. The owner's text and unrelated metadata are preserved.

Disabling the backlog row and removing or disabling its owned schedules stops further automated processing.
Existing issues, pull requests, branches, session bindings, review evidence, and private progress remain
available for recovery.

## Migration Plan

1. **Extend the existing change in place.** Preserve the 78 completed tasks and their review history. Add
   the revised requirements, implementation work, regression coverage, and acceptance criteria as follow-up
   work within `add-backlog-automation`. Update the remaining documentation and integration tasks to use the
   revised lifecycle.
2. **Resolve #55 before activation.** Verify revoked approval at archive publication and merge, current
   section coverage for the actual dispatch, removed requirements in archived delta specs, and recognition
   of the installed app across GitHub author representations. Keep `dsh-studio-backlog` disabled until #55
   is closed.
3. **Evolve registry and scheduling compatibility.** Retain existing job ids, recurrence rules, task
   ownership, automation checkout, and discovery caps. Accept existing registry files while removing the
   effect of legacy proposal and implementation change caps. Add the stage label defaults and separate
   ownership records for issue tasks.
4. **Upgrade the shared protocols.** Introduce persistent issue bindings, queued delivery, event
   reconciliation, grouped issue ownership, direct application, and the single-approval archive transition.
   Preserve existing signed receipts and current review evidence where they satisfy the revised checks.
5. **Reconcile existing work before resuming automation.** Discover existing app-authored pull requests,
   active changes, archived-unreleased changes, claims, and pending publications. Recover proven ownership
   and report ambiguous associations. A previous H2 approval wait can transition to the new merge path only
   when the original H1 review still stands and the exact archive-only relationship is verifiable.
6. **Update the operator documentation and skills.** Document the nine labels, owner actions, persistent
   session behavior, public routing marker, default polling interval, nightly coexistence, direct-entry
   exception, review discussion, single-approval archive, release stop conditions, and recovery procedures.
   Retain the existing retrospective and worktree guidance.
7. **Verify in an isolated acceptance environment.** Use a throwaway OpenSpec repository, automation
   checkout, Harness state, and GitHub test boundary. Exercise independent and grouped issues, entry at
   every stage, session reuse, concurrent nightly selection, interrupted publications, owner remarks through
   all supported channels, label read-back, receipt verification, archive revocation, and release
   recomputation. Verify that a second implementation tick starts no worker for an existing pull request.
   Run the repository integration gate and generated-output checks on the integrated revision.
8. **Activate explicitly after acceptance.** Install the GitHub App with the required repository access,
   configure its profile secret and machine-local registry, verify the existing labels, confirm compatible
   branch protection, and enable the required rows. Bootstrap from a normal session in the main checkout.
   Verify that registry tasks use the automation checkout and that the first issue request creates exactly
   one persistent issue task.
9. **Resume the retrospective independently.** Disable the old weekly task before enabling the configured
   retrospective cadence. Confirm that completed windows and pending retries resume from the existing
   main-checkout progress.
10. **Preserve rollback.** Disable the backlog row and its owned registry and issue tasks, retain the
    checkout and operational records, and downgrade the package version if necessary. Reconcile any
    in-progress archive against its recorded approval protocol before resuming an older version. The
    retired `add-autobatch` change remains historical throughout migration and rollback.

## Implementation status (updated 2026-12-24)

This status record scopes what is wired in production after the design→repair cycle; normative
requirements above remain the target and are not weakened by an open task.

- **Implemented and wired in this cycle.** The monitor implements D25 single-approval archiving:
  it reconciles a recorded archive before the new-head presentation rule, keeps the H1 presentation
  and live H1 review across H2, waits for green H2 checks, merges the verified archive-only H2
  without presenting or asking for H2 approval, and unarchives when the H1 approval is revoked, a
  remark arrives, or a base merge or other edit invalidates the archive relationship. Legacy H2
  approval waits convert only with proven live H1 approval and a verified exact archive-only
  successor. `backlog_issue(action: "complete-explore")` is the production host for
  `completeExploreRequest`, restricted to the issue binding's recorded session; the monitor prompt
  carries the owner event id and the completion tool name. Multi-issue proposal completion records
  the shared change on each binding and assigns the lowest-numbered participating bound session as
  coordinator through `assignSharedChange` when every covered issue has a session. A label-driven
  `openspec-apply` request records its bound change, and a confirmed implementation merge records
  the completed apply stage without duplicating a retry. The shipped backlog, implementation, and
  monitor skills and the operator approval guide no longer ask for a second H2 approval.
- **Wiring for persistent delivery is connected.** The optional public `sessionId` marker writer
  (`writeIssueSessionMarker`) is invoked by the monitor after a bound issue delivery once its
  session exists (`packages/plugin-backlog/src/host/monitor.ts`). `deliverSharedDecision` has
  production callers for confirmed shared outcomes in the monitor and through
  `deliverPublishedChange`, which the proposal and implementation publication paths use to deliver
  published results into the original persistent issue sessions (`proposal.ts`, `implementation.ts`,
  `issue-delivery.ts`). Coordinator assignment still requires every covered issue to have an
  established session, so an approved-only shared proposal without bound issue sessions receives
  no coordinator.
- **Review and acceptance status.** The change has 84 tasks: 78 checked and 6 unchecked. Of the 78
  checked tasks, 38 currently have a portable task-review `PASS` and 40 are missing one (all checked
  tasks in sections 5, 8, 11–13, 15, and 16). Orphan approval records were removed. The wording
  corrections to tasks 4.4 and 8.5 changed only continuation lines, so their taskIds are unchanged;
  task 4.4 retains its current PASS and task 8.5 remains missing. The checked tasks in sections 1–4,
  6–7, 9, 10.4, and 14 retain their current portable approvals. Integrated acceptance tasks 10.1,
  10.2, 10.3, 10.5, and 10.6 remain open, and final acceptance on the current integrated SHA has not
  been performed. The plugin row stays disabled until #55 closes, the missing task-review approvals
  are recorded, and isolated acceptance is recorded.

## Open Questions

The owner has resolved the workflow decisions, including parallel execution, issue grouping, direct entry,
public session routing, polling, and single-approval archiving. The remaining questions concern deployment.

- Which GitHub App installation and profile secret will the scheduling machine use?
- Do the repository's branch-protection and review-dismissal settings permit the approved H1 to remain
  effective for the verified archive-only H2?
- Does the default 30-minute polling interval provide acceptable response time on the scheduling machine?

Live acceptance and the repository's protection settings remain to be verified before activation. The
backlog row stays disabled until #55 is closed.
