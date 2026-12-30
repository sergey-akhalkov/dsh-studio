# Spec Delta

## Purpose

Provides weekly maintenance of locally selected repositories: dependency-update pull requests with code adaptation and issues proposing maintained replacements, scheduled locally and executed only by the active cluster leader when a cluster is configured.

## ADDED Requirements

### Requirement: Local repository settings

The plugin SHALL select repositories only from local Workspaces registered in the current Host. It SHALL default to every Git repository, persist an explicit selection after the first save, exclude non-Git directories, and default frequency to weekly with visible weekday, time, and IANA time zone.

#### Scenario: Default local selection

- **WHEN** the settings page opens for the first time
- **THEN** every Git repository in local Workspaces is selected and remote-only Workspaces are absent

#### Scenario: Explicit selection survives new Workspaces

- **WHEN** the owner saves a selection and later registers a new Workspace
- **THEN** the saved selection stays in effect and the new Workspace is available to add without being enabled silently

#### Scenario: Weekly default

- **WHEN** the owner saves without changing timing
- **THEN** the task uses a weekly rule with the visible weekday, time, and IANA zone

#### Scenario: No dashboard

- **WHEN** the bundle is mounted
- **THEN** it registers no Dependencies right-sidebar tab, composer handoff, or dependency-list HTTP route

### Requirement: Placement mode selection

The plugin SHALL create ordinary local Schedule tasks when no Remote agents cluster is configured. When a cluster is configured, it SHALL create each task through `automationPlacement.createLeaderTask` and SHALL NOT fall back to an ordinary task while the placement service is unavailable.

#### Scenario: Machine without a configured cluster

- **WHEN** the plugin reconciles tasks on a machine without a configured cluster
- **THEN** it creates ordinary local Schedule tasks and performs the same maintenance work as in a cluster

#### Scenario: Configured cluster leader-only task

- **WHEN** a cluster is configured and the placement service is available
- **THEN** every selected repository task is created as leader-only through the shared placement service

#### Scenario: Configured cluster without placement service

- **WHEN** a cluster is configured but `automationPlacement` is unavailable
- **THEN** the plugin reports the unavailable state and does not create an ordinary task as a fallback

#### Scenario: Task copies are local

- **WHEN** another PC must be able to run a selected repository task after becoming leader
- **THEN** it needs its own local configured task and placement mark; no task definition or mark is assumed to replicate

### Requirement: Task ownership and lifecycle

Each owned local task SHALL use a `new` Schedule target in a local Workspace and SHALL be bound to one logical repository task. The plugin SHALL reconcile updates, pauses, and removals without duplicating tasks across restarts, and SHALL pause owned tasks when placement protection is lost.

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

### Requirement: Weekly PR and replacement-issue outputs

A scheduled run SHALL prepare real dependency-update pull requests with required code adaptation, lockfile and generated-output updates, and repository checks, and SHALL file evidence-backed issues proposing maintained replacements for bespoke implementations. It MUST NOT merge pull requests, publish releases, or create an empty update PR.

#### Scenario: Dependency update PR

- **WHEN** an admissible dependency update exists
- **THEN** the run prepares a branch and PR containing the update, compatible code adaptation, and passing repository checks

#### Scenario: Replacement issue

- **WHEN** a concrete bespoke implementation has a maintained alternative with evidence of coverage and remaining gaps
- **THEN** the run files or updates an issue with the `dependencies` label in the affected repository

#### Scenario: No update available

- **WHEN** no dependency update or replacement idea needs publishing
- **THEN** no empty PR is opened and the run records its checks

#### Scenario: No merge or release

- **WHEN** a run finishes successfully
- **THEN** it has not merged a PR, enabled auto-merge, or published a release

### Requirement: Update version policy

The plugin SHALL allow any stable update, including a major update, and SHALL allow RC versions only for DeepSeek Harness entities (`@deepseek-ai/dsh-*` packages and the DSH runtime). Other prerelease versions MUST NOT be selected automatically; explicit project constraints MAY narrow the policy.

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

The plugin SHALL reuse open update PRs while preserving human changes. For a closed unmerged PR, it SHALL read the closure discussion and reviews: absent a stated reason it SHALL retry on the next weekly pass; with a stated reason it SHALL adjust the next attempt accordingly; a failed read MUST NOT be treated as no reason.

#### Scenario: Closed without a reason

- **WHEN** an update PR was closed without an explanation and the update is still relevant
- **THEN** the next weekly pass retries with a new PR linked to the previous one, even without a newer version

#### Scenario: Closed with a reason

- **WHEN** the closure states a constraint or expected change
- **THEN** the next attempt applies that constraint or adaptation and keeps the decision scoped to the affected update

#### Scenario: Open PR has human changes

- **WHEN** an open update PR contains changes made by a person
- **THEN** the run updates or reports it without discarding those changes

#### Scenario: Discussion read fails

- **WHEN** the run cannot read the closed PR discussion
- **THEN** it records the uncertainty and does not classify the PR as closed without a reason

### Requirement: Checkout preparation

When a selected repository task exists on the new leader but its checkout is missing, the leader MAY prepare it by cloning or fetching the canonical repository and target branch into an allowed local directory, using an isolated worktree for changes and checking the session working directory. A dirty existing checkout MUST NOT be overwritten.

#### Scenario: Missing checkout on new leader

- **WHEN** the task's canonical repository is missing locally and local credentials allow access
- **THEN** the leader prepares a clean checkout and isolated working copy for the run

#### Scenario: Dirty checkout exists

- **WHEN** the selected local checkout has uncommitted changes
- **THEN** the run preserves it and performs work in an isolated worktree or reports a conflict without overwriting it

#### Scenario: Checkout cannot be prepared

- **WHEN** credentials, repository access, or an allowed local path are unavailable
- **THEN** the run reports a specific blocked reason for that repository

### Requirement: Run acceptance and missed occurrences

The plugin SHALL key a run by repository, schedule revision, and scheduled UTC instant. A late Schedule delivery outside the allowed window SHALL close that occurrence as skipped without running maintenance. Missed occurrences MUST NOT be caught up after recovery; the journal SHALL record the reason, distinguishing normal follower suppression from an occurrence that no active leader executed.

#### Scenario: Late delivery is not caught up

- **WHEN** Schedule delivers an occurrence after the allowed start window, including after a restart
- **THEN** the occurrence is recorded as skipped and no maintenance session runs for it

#### Scenario: No active leader or quorum

- **WHEN** the scheduled occurrence passes without an active leader able to execute it
- **THEN** the journal records a missed occurrence with the observed reason and it is not run after recovery

#### Scenario: Normal follower suppression

- **WHEN** a follower suppresses its leader-only reminder while another active leader is available
- **THEN** the journal does not treat that local suppression as a missed cluster occurrence by itself

#### Scenario: All Hosts were off

- **WHEN** every machine was unavailable at the scheduled time and no observation exists
- **THEN** the journal records the reason as unknown instead of inventing a no-quorum cause

### Requirement: Missed-run escalation

A missed occurrence SHALL create a durable bug-escalation record. When forge access is available, the plugin SHALL publish at most one operational bug per incident, using the `bug` label in `dsh-studio` for plugin/runtime failures; publishing SHALL be idempotent and retry only the escalation, never the missed maintenance run.

#### Scenario: Escalate missed occurrence once

- **WHEN** a missed occurrence with a known cause is reconciled after access returns
- **THEN** one bug issue is published or updated with the incident key, occurrence, and reason, and its URL is stored

#### Scenario: Repeated observation of one incident

- **WHEN** several local observations describe the same missed occurrence
- **THEN** they converge on one escalation record and one bug issue rather than creating duplicates

#### Scenario: Escalation retry is not a rerun

- **WHEN** bug publication fails and is retried later
- **THEN** only the bug publication is retried and the missed maintenance run is not started

### Requirement: Publication idempotency and repository independence

The plugin SHALL use stable repair keys and search existing open and closed PRs and issues before publication, preserve a publication intent before an external write, and reconcile the forge after an ambiguous result instead of blindly retrying. It SHALL perform updates through the user's local git and available forge tools without requiring a GitHub App, CI workflow, secret, or repository-specific GitHub configuration.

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
