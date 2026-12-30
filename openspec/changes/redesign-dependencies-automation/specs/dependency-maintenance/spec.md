# Spec Delta

## Purpose

Provides weekly maintenance of locally selected repositories: dependency-update pull requests with code adaptation and issues proposing maintained replacements, scheduled locally and executed only by the active cluster leader when a cluster is configured.

## ADDED Requirements

### Requirement: Local repository selection

The plugin SHALL select repositories only from local Workspaces registered in the current Host. It SHALL default to every Git repository, persist an explicit selection after the first save, and exclude or disable non-Git directories. Remote-only Workspaces MUST NOT appear.

#### Scenario: Default local selection

- **WHEN** the settings page opens for the first time
- **THEN** every Git repository in local Workspaces is selected and remote-only Workspaces are absent

#### Scenario: Explicit selection survives new Workspaces

- **WHEN** the owner saves a selection and later registers a new Workspace
- **THEN** the saved selection stays in effect and the new Workspace is available to add without being enabled silently

#### Scenario: Non-Git directory

- **WHEN** a local Workspace is not a Git repository
- **THEN** it is shown disabled and cannot be selected

### Requirement: Maintenance frequency

The plugin SHALL offer weekly (default), every two weeks, and monthly frequencies. Scheduled runs SHALL use Monday 09:00 in the local time zone of the executing PC. The settings page SHALL show the selected frequency and computed next run time without editable weekday, time, or time-zone fields.

#### Scenario: Weekly default

- **WHEN** the owner saves without changing timing
- **THEN** the task uses the weekly frequency, Monday 09:00 local PC time, and the settings page shows the computed next run time

#### Scenario: Frequency choices

- **WHEN** the owner chooses weekly, every two weeks, or monthly
- **THEN** the owned task schedule changes to that frequency while keeping Monday 09:00 local PC time, and the next run time is shown

### Requirement: No dashboard surface

The bundle SHALL NOT register a Dependencies right-sidebar tab, composer handoff, or dependency inventory list route.

#### Scenario: Bundle mounted

- **WHEN** the bundle is mounted
- **THEN** none of the removed dashboard surfaces is registered

### Requirement: Placement mode from durable status

The plugin SHALL read durable cluster setup status through the shared reader without requiring the Remote agents row to be active. For `configured` it SHALL use `automationPlacement.createLeaderTask` and MUST NOT fall back while that service is unavailable. For fresh `unconfigured` it SHALL use ordinary local Schedule tasks with the same maintenance work. For `unknown` or unconfirmed removed setup it SHALL pause owned tasks and create none.

#### Scenario: Fresh machine without a configured cluster

- **WHEN** the durable status is `unconfigured` and the machine has never been configured
- **THEN** the plugin creates ordinary local Schedule tasks and performs the same maintenance work as in a cluster

#### Scenario: Configured cluster leader-only task

- **WHEN** the durable status is `configured` and the placement service is available
- **THEN** every selected repository task is created as leader-only through the shared placement service

#### Scenario: Configured cluster without placement service

- **WHEN** the durable status is `configured` but `automationPlacement` is unavailable
- **THEN** the plugin reports the unavailable state, pauses its owned tasks, and creates no ordinary fallback task

#### Scenario: Unknown setup status

- **WHEN** the durable setup status cannot be read or validated
- **THEN** the plugin pauses owned tasks, reports the status as unknown, and creates no new task

### Requirement: Removed cluster confirmation

When the durable status is `unconfigured` and reports prior configuration, owned tasks SHALL stay paused. Ordinary local tasks SHALL be created only after the owner explicitly confirms standalone mode for that observed removal.

#### Scenario: Cluster setup removed

- **WHEN** the durable status shows that this machine was previously configured and cluster setup has been removed
- **THEN** owned tasks stay paused and ordinary local tasks are created only after the owner explicitly confirms standalone mode

#### Scenario: Confirmation does not leak to a later removal

- **WHEN** a cluster is configured again and later removed
- **THEN** the earlier standalone confirmation does not authorize ordinary tasks for the new removal

### Requirement: Local task copies

Each PC that may execute a selected repository task SHALL have its own local configured task and placement mark. No task definition, mark, or settings copy SHALL be assumed to replicate between PCs.

#### Scenario: Candidate leader has no local task

- **WHEN** another PC becomes leader without its own local task for a selected repository
- **THEN** it does not infer or copy another PC's task, mark, or settings

### Requirement: Task ownership and reconciliation

Each owned local task SHALL use a `new` Schedule target in a local Workspace and a logical repository key that is stable across PCs while the local Schedule id stays local. The plugin SHALL reconcile updates, pauses, and removals without duplicating tasks across restarts, and SHALL pause owned tasks when placement protection is lost.

#### Scenario: Fresh session per run

- **WHEN** an owned task fires
- **THEN** its target is `new` with the configured local Workspace id

#### Scenario: Restart does not duplicate

- **WHEN** the Host restarts with an existing owned task
- **THEN** the plugin updates or reuses that task by its stored binding and creates no second task

#### Scenario: Deselect removes the task

- **WHEN** the owner deselects a repository
- **THEN** the plugin removes its owned local task without deleting repository files or session history

#### Scenario: Placement loss pauses work

- **WHEN** the owned task exists in a configured cluster and the placement service or Remote agents row becomes unavailable
- **THEN** the plugin pauses its owned task and reports that automatic leader gating is unavailable

### Requirement: Disable and removal cleanup

On plugin disable or removal the plugin SHALL pause or remove every task it owns and stop future maintenance deliveries. It MUST NOT modify user-owned tasks, session history, or repository files.

#### Scenario: Disable or removal stops owned deliveries

- **WHEN** the owner disables or removes the redesigned plugin
- **THEN** every task it owns is paused or removed, queued bootstrap deliveries cannot start maintenance, and user-owned tasks and data are not modified

### Requirement: Weekly PR and replacement-issue outputs

A scheduled run SHALL prepare real dependency-update pull requests with required code adaptation, lockfile and generated-output updates, and repository checks. In every maintenance run it SHALL conduct a dedicated replacement review of the repository's own code, not only dependency manifests, for concrete bespoke implementations replaceable by an external third-party library, framework, or tool; it SHALL consider only mature, living alternatives with current dated evidence: development and releases within the last 12 months, active contributions from multiple people, recent issue/PR activity and responsiveness, documented APIs with tests and a release/security policy, and established real-world adoption. Stars alone are a weak signal and MUST NOT substitute for maintenance or adoption evidence; archived, dormant, unmaintained, single-maintainer hobby, or years-stale projects MUST NOT be proposed. It SHALL file or update evidence-backed issues with the `dependencies` label proposing credible replacements and record the review conclusion when none is found, without opening an empty issue. It MUST NOT merge pull requests, publish releases, or create an empty update PR.

#### Scenario: Dependency update PR

- **WHEN** an admissible dependency update exists
- **THEN** the run prepares a branch and PR containing the update, compatible code adaptation, and passing repository checks

#### Scenario: Replacement issue

- **WHEN** a concrete bespoke implementation has a mature, living third-party alternative with dated maintenance/adoption evidence, coverage, and remaining gaps
- **THEN** the run files or updates an issue with the `dependencies` label in the affected repository

#### Scenario: Dormant or stale alternative is rejected

- **WHEN** a candidate is archived, dormant, unmaintained, single-maintainer with no active contributions, or has no development/releases within the last 12 months
- **THEN** the run does not file a replacement issue for that candidate and records its rejection; it reports that no credible candidate exists only when no eligible alternative remains

#### Scenario: Replacement review runs every time

- **WHEN** any maintenance run finishes dependency updates
- **THEN** it performs the dedicated replacement review of the repository's own code and records the findings; when a credible candidate exists it files or updates the issue, otherwise it records the no-candidate conclusion without an empty issue

#### Scenario: No update available

- **WHEN** no dependency update or credible replacement candidate needs publishing
- **THEN** no empty PR or issue is opened and the run records its checks and replacement review conclusion

#### Scenario: No merge or release

- **WHEN** a run finishes successfully
- **THEN** it has not merged a PR, enabled auto-merge, or published a release

### Requirement: Update version policy

The plugin SHALL allow any stable update, including a major update, and SHALL allow RC versions only for DeepSeek Harness entities (`@deepseek-ai/dsh-*` packages and the DSH runtime). Other prerelease versions MUST NOT be selected automatically. Explicit project constraints MAY only narrow the policy.

#### Scenario: Stable major update

- **WHEN** only a newer stable major version is admissible and no project constraint excludes it
- **THEN** the run treats it as an allowed update and adapts the code

#### Scenario: DSH release candidate

- **WHEN** a newer RC exists for a DSH package or runtime
- **THEN** the run may select it alongside stable candidates

#### Scenario: Other prerelease excluded

- **WHEN** a non-DSH dependency publishes only a newer alpha, beta, nightly, or RC version
- **THEN** the run does not select that prerelease automatically

#### Scenario: Project constraint wins

- **WHEN** repository policy explicitly excludes a major or a package
- **THEN** the run respects that narrower constraint

### Requirement: Existing and closed PR handling

The plugin SHALL reuse open update PRs while preserving human changes. For a closed unmerged PR it SHALL read the closure discussion and reviews. Absent a stated reason it SHALL retry on the next weekly pass even without a newer version; a stated reason SHALL adjust the next attempt; a failed read MUST NOT be treated as no reason. Closure constraints SHALL persist under a stable repository and update key across leader changes.

#### Scenario: Closed without a reason

- **WHEN** an update PR was closed without an explanation and the update is still relevant
- **THEN** the next weekly pass retries with a new PR linked to the previous one, even without a newer version

#### Scenario: Closed with a reason

- **WHEN** the closure states a constraint or expected change
- **THEN** the next attempt applies that constraint or adaptation and keeps the decision scoped to the affected update on any future leader

#### Scenario: Open PR has human changes

- **WHEN** an open update PR contains changes made by a person
- **THEN** the run updates or reports it without discarding those changes

#### Scenario: Discussion read fails

- **WHEN** the run cannot read the closed PR discussion
- **THEN** it records the uncertainty and does not classify the PR as closed without a reason

### Requirement: Checkout preparation

When a selected repository task exists on the new leader but its checkout is missing, the leader MAY clone or fetch the canonical repository and target branch into an allowed local directory using local credentials. Changes SHALL use an isolated worktree, and a dirty existing checkout MUST NOT be overwritten.

#### Scenario: Missing checkout on new leader

- **WHEN** the task's canonical repository is missing locally and local credentials allow access
- **THEN** the leader prepares a clean checkout and isolated working copy for the run

#### Scenario: Dirty checkout exists

- **WHEN** the selected local checkout has uncommitted changes
- **THEN** the run preserves it and performs work in an isolated worktree or reports a conflict without overwriting it

#### Scenario: Checkout cannot be prepared

- **WHEN** credentials, repository access, or an allowed local path are unavailable
- **THEN** the run reports a specific blocked reason for that repository

### Requirement: Bootstrap and admission

The owned task prompt SHALL contain only a packaged bootstrap instruction to call `dependencies_admit`; full maintenance instructions SHALL be returned only after admission succeeds. The Host SHALL derive the logical task and scheduled occurrence from its stored binding, schedule rule, and authoritative session metadata, not from model-supplied occurrence values.

#### Scenario: Admitted occurrence returns instructions

- **WHEN** a scheduled occurrence inside its acceptance window is admitted on its authorized PC
- **THEN** the Host records it as started and returns the full maintenance instructions for that repository task

#### Scenario: Unidentifiable delivery

- **WHEN** the Host cannot identify exactly one owned task occurrence for the tool invocation
- **THEN** admission is refused without returning maintenance instructions

### Requirement: Occurrence journal

The journal SHALL key an occurrence by the logical repository task and scheduled UTC instant, recording the schedule revision as context. It SHALL atomically record expected, started, completed, skipped, failed, and outcome-unknown states. Admission SHALL record started before returning instructions, and `dependencies_finish` SHALL record the final outcome, links, and blockers.

#### Scenario: Finished run records its outcome

- **WHEN** maintenance finishes through `dependencies_finish`
- **THEN** the journal records the completion, failure, or blocked outcome with its external links and blocker details

### Requirement: Single start per occurrence

The plugin SHALL guarantee at most one admitted start per occurrence within one PC's local journal. Across PCs the guarantee is best-effort: placement cannot stop an already started step or revoke a losing leader, so two PCs may start the same occurrence after a leader change or partition. Each local start SHALL be recorded; duplicate external effects are reconciled through publication keys and forge search without a cluster-wide single-start claim.

#### Scenario: Duplicate or replayed admission

- **WHEN** an already started or completed occurrence is presented for admission again
- **THEN** admission is refused without starting a second maintenance run

#### Scenario: Interrupted run is outcome-unknown

- **WHEN** a session stops after admission was recorded as started but before `dependencies_finish` records an outcome
- **THEN** the local occurrence stays outcome-unknown and is not rerun as a catch-up on that PC

#### Scenario: Cross-PC concurrent start is best-effort

- **WHEN** a leader loses authority after starting and another PC admits the same occurrence
- **THEN** both local journals record their own starts and later publication uses stable keys and forge reconciliation without claiming a single cluster-wide start

### Requirement: Acceptance window

A scheduled occurrence SHALL be admitted only within a bounded window after its scheduled instant. A late delivery outside the window, including after a restart, SHALL be recorded skipped with its reason and MUST return no maintenance instructions. An explicit manual Run now SHALL be admitted as a separate manual occurrence with its own journal key and maintenance instructions when placement authorization and single-start checks pass; it MUST NOT consume or move the next scheduled occurrence, count as a scheduled miss, or become catch-up.

#### Scenario: Late delivery is not caught up

- **WHEN** Schedule delivers an occurrence after the allowed start window, including after a restart
- **THEN** the Host records the occurrence as skipped and returns no maintenance instructions

#### Scenario: Manual run starts maintenance

- **WHEN** an owner triggers Run now outside a scheduled occurrence window
- **THEN** the Host admits a manual occurrence, records it separately with trigger `manual`, returns maintenance instructions, and leaves the next scheduled occurrence unchanged

#### Scenario: Manual run is not a scheduled miss

- **WHEN** a manual occurrence starts or finishes
- **THEN** it does not satisfy, skip, or escalate any scheduled occurrence

### Requirement: Standalone missed occurrences

In fresh or owner-confirmed standalone mode this PC is the sole executor, so a due occurrence is a proven local miss when the Host was running and its acceptance window passed without an admission start. That miss SHALL queue bug escalation. When the Host was not running for the whole window it SHALL be recorded skipped with reason `host-offline` and no bug escalation; when runtime evidence is insufficient it SHALL be recorded unknown without automatic escalation.

#### Scenario: Standalone Host running without a start

- **WHEN** standalone mode is active, the Host is running, and a scheduled occurrence passes its acceptance window without an admission start
- **THEN** the journal records a proven missed occurrence and queues bug escalation reachable without a later maintenance run

#### Scenario: Standalone Host was offline

- **WHEN** the sole standalone Host was not running for the whole acceptance window
- **THEN** the occurrence is recorded skipped with reason `host-offline` and no plugin bug escalation is queued

#### Scenario: Standalone runtime evidence insufficient

- **WHEN** the journal cannot establish whether the standalone Host was running during the window
- **THEN** the occurrence is recorded unknown and not escalated automatically

### Requirement: Cluster local miss evidence

In a configured cluster local observations MUST NOT automatically prove a global miss: no-leader/no-quorum suppression, a PC's window passing without a local start, and follower suppression are local evidence only. They SHALL be recorded as local suppression or unknown with the observed cause, retained and visible, and SHALL NOT queue an automatic bug claiming a global miss.

#### Scenario: No active leader or no quorum observed locally

- **WHEN** a node observes no active leader or no quorum for a task occurrence
- **THEN** the journal records local non-execution as unknown with the observed cause and queues no automatic bug escalation

#### Scenario: Isolated node while another PC executes

- **WHEN** a partitioned node observes no quorum while the majority-side leader executes the occurrence
- **THEN** the isolated node records local unknown evidence and does not report a global miss or create a bug

#### Scenario: Leader changes before the window ends

- **WHEN** PC A observed leadership at the scheduled instant, lost it, and PC B started before the window ended
- **THEN** PC A's missing local start is not treated as a proven miss and no automatic bug is queued

#### Scenario: Quorum restored inside the window

- **WHEN** quorum was lost at the scheduled instant and restored within the acceptance window so a new leader starts maintenance
- **THEN** the occurrence is admitted once by the new leader and earlier local no-quorum observations do not create automatic escalations

### Requirement: Owner-confirmed cluster miss

The owner MAY review retained local observations and confirm a missed cluster occurrence through `dependencies_incidents`. A confirmed occurrence SHALL enter the durable escalation queue keyed by the incident key.

#### Scenario: Owner confirms a cluster miss

- **WHEN** the owner reviews retained local observations and confirms through `dependencies_incidents` that a cluster occurrence was missed
- **THEN** the occurrence enters the durable escalation queue keyed by the incident key

### Requirement: Unknown miss evidence

In a configured cluster, absence of a local result, an unreadable external result, or every machine being off SHALL NOT prove a global miss. Those cases SHALL be recorded as unknown with the best available reason, retained and visible, and MUST NOT be escalated automatically as a proven miss.

#### Scenario: Absence of local evidence

- **WHEN** a local occurrence deadline passed with no local result and no positive miss observation exists
- **THEN** the journal records the outcome as unknown and does not escalate it as a proven miss

#### Scenario: All cluster Hosts were off

- **WHEN** every machine was unavailable at the scheduled time and no observation exists
- **THEN** the journal records the reason as unknown instead of inventing a no-quorum cause

### Requirement: Durable escalation delivery

A proven missed occurrence SHALL create a durable escalation record and pending publication intent before any external write. Escalation SHALL be reachable from any session through the `dependencies_incidents` Host tool and shown in settings, not only from a later maintenance run. A session with local forge access SHALL publish the packaged escalation as a `bug`-labeled issue in `dsh-studio`; retries MUST deliver only the escalation, never the missed occurrence.

#### Scenario: Escalate proven missed occurrence

- **WHEN** a proven missed occurrence is reconciled after forge access returns
- **THEN** an issue is published or updated with the incident key, occurrence, and reason, and its URL is stored in the escalation record

#### Scenario: Escalation is reachable without another maintenance run

- **WHEN** no maintenance run has happened since the miss was recorded
- **THEN** any session can list and handle the pending escalation through `dependencies_incidents` and the settings surface shows it as pending

#### Scenario: Escalation retry is not a rerun

- **WHEN** bug publication fails and is retried later
- **THEN** only the bug publication is retried and the missed maintenance run is not started

### Requirement: Best-effort escalation deduplication

Escalation publication SHALL be best-effort and MUST NOT claim strict uniqueness under concurrent publishers. Local observations SHALL converge on one escalation record by the incident key, and reconciliation SHALL search that key and reuse or update an existing issue.

#### Scenario: Repeated observation of one incident

- **WHEN** several local observations describe the same logical task occurrence
- **THEN** they converge on one escalation record by the incident key rather than creating separate records

#### Scenario: Concurrent or uncertain publication

- **WHEN** two publishers create an issue for the same incident key or a publication result is uncertain
- **THEN** the next reconciliation searches by the key, reuses or updates the existing issue, and makes no claim of strict uniqueness

### Requirement: Publication idempotency and repository independence

The plugin SHALL use stable repair keys, search existing open and closed PRs and issues before publication, preserve a publication intent before an external write, and reconcile the forge after an ambiguous result. It SHALL use the user's local git and available forge tools without requiring a GitHub App, CI workflow, secret, or repository-specific GitHub configuration. Publication SHALL be best-effort without a strict uniqueness claim under concurrent attempts.

#### Scenario: Ambiguous PR creation result

- **WHEN** PR creation returns an uncertain result
- **THEN** the next check looks up the existing branch and PR before any retry creates another

#### Scenario: Duplicate replacement idea

- **WHEN** an open or closed issue already records the same repository capability and proposed replacement
- **THEN** the run reuses or comments on the existing record only as allowed and creates no duplicate issue

#### Scenario: Runtime uses existing user access

- **WHEN** a user has local git and an available forge CLI or credentials for their repository host
- **THEN** Dependencies can prepare and publish results without any Dependencies-specific GitHub App or CI setup

#### Scenario: Missing forge access

- **WHEN** the user's environment lacks access to create the requested PR or issue
- **THEN** the run keeps its local result and reports the access blocker without claiming publication
