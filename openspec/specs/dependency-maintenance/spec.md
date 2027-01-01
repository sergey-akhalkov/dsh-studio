# dependency-maintenance Specification

## Purpose

Provides weekly maintenance of locally selected repositories: dependency-update pull requests with code adaptation and issues proposing maintained replacements, scheduled locally and executed only by the active cluster leader when a cluster is configured.

## Requirements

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

### Requirement: Goal creation after admission

After `dependencies_admit` returns `admitted: true`, the plugin SHALL create a goal through the Goal Service for the exact invoking session only when no current goal exists or the current goal is complete. Any active, paused, blocked, `validated-stop`, or otherwise unfinished goal MUST NOT be created, replaced, edited, cleared, or completed by the plugin.

#### Scenario: Successful admission creates one occurrence goal

- **WHEN** a target-`new` Dependencies session is admitted for one repository occurrence
- **THEN** the plugin creates one active, armed goal naming that repository task and occurrence

#### Scenario: Refused admission creates no goal

- **WHEN** `dependencies_admit` returns `admitted: false` for any refusal reason
- **THEN** no goal is created, adopted, or left for the refused occurrence

#### Scenario: Foreign or owner-controlled goal is untouched

- **WHEN** the session already has an active, paused, blocked, or validated-stop goal before admission succeeds
- **THEN** admission and maintenance do not replace, edit, clear, or complete that goal
- **AND** no second goal is created

### Requirement: Occurrence goal objective and bootstrap marker

A newly created occurrence goal objective SHALL identify the repository task and admitted occurrence (`repository`, `occurrenceKey`, and scheduled instant), require following returned admission instructions, and require a truthful `dependencies_finish` outcome before completion. The packaged bootstrap prompt SHALL retain only the bootstrap instruction, preserve existing ownership framing, and include `<!-- dsh-studio:goal-deferred -->`.

#### Scenario: Goal objective names the admitted work

- **WHEN** admission succeeds for one occurrence
- **THEN** the created goal objective names the repository task and occurrence
- **AND** it requires a truthful `dependencies_finish` outcome before the goal is complete

#### Scenario: Bootstrap prompt reconciles to the deferred marker

- **WHEN** an existing Dependencies-owned Schedule task is reconciled after upgrade
- **THEN** its stored prompt updates to the packaged bootstrap prompt carrying `<!-- dsh-studio:goal-deferred -->`

### Requirement: Admission and goal failure containment

A refused admission SHALL leave no goal for the refused occurrence. A Goal Service or exact-session lookup failure after `admitted: true` SHALL be logged without revoking admission, and the maintenance instructions SHALL still be returned.

#### Scenario: Goal service failure does not revoke admission

- **WHEN** the Goal Service or exact session lookup is unavailable or goal creation throws after admission recorded `started`
- **THEN** the failure is logged, admission remains successful, and the maintenance instructions are still returned

#### Scenario: Replayed admission creates no goal or second start

- **WHEN** an already recorded occurrence is presented for admission again
- **THEN** admission is refused and no goal is created for the replay

### Requirement: Occurrence survives continuable goal turns

A `started` occurrence SHALL remain `started` across a normal or technical `turn/end` while its matching goal remains recoverable under goal-loop's durable continuation classification, or while the goal is blocked at `validated-stop` waiting for the user. Recoverable technical pauses and retryable `queue-failed`/`prompt-rejected` blocks count as continuation. A foreign goal MUST NOT be treated as the matching goal.

#### Scenario: Normal turn end preserves an active occurrence

- **WHEN** an admitted occurrence has a matching active goal and its first turn ends normally
- **THEN** the occurrence remains `started` and the standard goal round can continue it

#### Scenario: Technical stop preserves continuation

- **WHEN** the turn ends from `max-tokens`, provider error, or a technical abort while the matching goal remains recoverable
- **THEN** the occurrence remains `started` and goal-loop recovery continues the same occurrence

#### Scenario: Technical pause and retryable block preserve continuation

- **WHEN** the stock driver pauses a cancelled goal round or blocks it with `queue-failed` or `prompt-rejected`
- **THEN** the occurrence remains `started` while the matching goal is classified recoverable
- **AND** resumed goal rounds can still record `dependencies_finish`

#### Scenario: Validated stop waits without losing the occurrence

- **WHEN** the matching goal becomes `blocked` with `validated-stop` while the occurrence is started
- **THEN** the occurrence stays `started` while the goal waits for the user
- **AND** an owner resume that leads to `dependencies_finish` can record the same occurrence

### Requirement: Terminal stop interrupts occurrence

An owner Stop, owner pause, clear, terminal round limit, or matching-goal completion without a recorded `dependencies_finish` SHALL transition a still-started occurrence to `unknown` with reason `interrupted`. A later Schedule delivery MUST NOT resume, replace, or clear an owner-stopped goal or rerun the interrupted occurrence.

#### Scenario: Owner Stop or pause interrupts without a finish

- **WHEN** the owner stops the run or pauses or clears the goal before `dependencies_finish` records an outcome
- **THEN** the still-started occurrence becomes `unknown` with reason `interrupted`
- **AND** a later Schedule delivery does not resume that goal or rerun the occurrence

#### Scenario: Owner Stop during the initial admitted turn survives restart

- **WHEN** the owner abort occurs before any goal-round attempt, the host restarts with the durable goal phase still active, and the occurrence interruption was not yet persisted
- **THEN** durable owner-stop provenance prevents goal continuation, the occurrence becomes `unknown` with reason `interrupted`, and no resumed round runs maintenance

#### Scenario: Completion without finish is interrupted

- **WHEN** the matching goal becomes `complete` or is cleared while the occurrence is still `started`
- **THEN** the occurrence becomes `unknown` with reason `interrupted` and no success is fabricated

### Requirement: Restart recovery keeps the same occurrence

On Host startup or reconciliation, a `started` occurrence from a previous Host process whose session has a persisted matching goal classified recoverable by goal-loop SHALL remain `started`. The resumed standard goal round SHALL record `dependencies_finish` for that same occurrence once, without a second admission or start.

#### Scenario: Restart during admitted work resumes and finishes

- **WHEN** the Host restarts after admission and before `dependencies_finish` while the session retains the matching active goal
- **THEN** reconciliation keeps the occurrence `started`
- **AND** the resumed goal round records one truthful `dependencies_finish` outcome for the same occurrence

#### Scenario: Restart after technical pause or retryable block resumes

- **WHEN** the matching goal was technically paused or blocked by `queue-failed`/`prompt-rejected` before restart and is classified recoverable
- **THEN** reconciliation keeps the occurrence `started` and the recovered goal round can record the outcome

#### Scenario: No second admission on recovery

- **WHEN** restart recovery resumes the occurrence goal
- **THEN** `dependencies_admit` refuses a replay and no second start or duplicate maintenance work begins

### Requirement: Restart interruption without recoverable goal

Owner-stopped, owner-paused, cleared, complete, round-limited, or otherwise non-recoverable matching goals and started occurrences without a matching goal SHALL become `unknown` with reason `interrupted` on Host restart reconciliation. Recoverable technical pauses are excluded.

#### Scenario: Restart after terminal owner stop stays interrupted

- **WHEN** the Host restarts with a started occurrence whose goal is owner-paused, cleared, complete, or otherwise not recoverable
- **THEN** reconciliation records the occurrence `unknown` with reason `interrupted`

### Requirement: Recorded outcome satisfies occurrence goal

`dependencies_finish` SHALL keep its outcome contract for `completed`, `failed`, `blocked`, and `skipped`, including links, summary, and blocker. Any recorded outcome satisfies the occurrence objective; the standard next goal round closes the goal after verifying that recorded outcome.

#### Scenario: Recorded non-success outcome satisfies the occurrence goal

- **WHEN** `dependencies_finish` records `failed`, `blocked`, or `skipped` with its details
- **THEN** the next standard goal round may complete the goal because the occurrence has a truthful recorded outcome

### Requirement: Already-finished finish returns persisted outcome

A repeated finish SHALL return `recorded: false` with reason `already-finished` and the persisted occurrence outcome only when the matching occurrence has a recorded terminal finish (`completed`, `failed`, `blocked`, or `skipped`). An `unknown` or `interrupted` occurrence MUST NOT be reported as already finished or provide completion evidence.

#### Scenario: Crash after persistence before tool result recovers

- **WHEN** the journal persisted a terminal outcome but the Host crashed before delivering the `dependencies_finish` result, and a resumed agent calls finish again
- **THEN** finish returns `recorded: false` with reason `already-finished` and the authoritative persisted occurrence outcome
- **AND** the standard goal round may complete without repeating work

#### Scenario: Interrupted occurrence is not finish evidence

- **WHEN** the matching occurrence is `unknown` with reason `interrupted` and the resumed agent calls `dependencies_finish`
- **THEN** finish returns `recorded: false` with reason `interrupted` and without recorded outcome evidence
- **AND** the standard goal round MUST NOT complete from that replay

### Requirement: Unsuccessful finish leaves work open

Other unsuccessful finish writes or a still-started occurrence MUST leave the occurrence and goal open for repair or an explicit stop and MUST NOT fabricate success.

#### Scenario: Unsuccessful finish leaves work open

- **WHEN** `dependencies_finish` fails with `invalid-outcome`, `session-unavailable`, or `no-started-occurrence`
- **THEN** the occurrence and goal remain open for repair or an explicit stop; no success is fabricated

### Requirement: No completion shortcut in Dependencies

The plugin MUST NOT call Goal Service `complete` or `clear` as a completion shortcut and MUST NOT close a foreign goal. Completion remains a standard goal-round action after the recorded outcome and turn end.

#### Scenario: Finish does not bypass goal authority

- **WHEN** the model calls `dependencies_finish` during the initial schedule turn
- **THEN** the plugin records the outcome but does not complete or clear the goal directly
- **AND** completion remains a standard goal-round action after the turn ends
