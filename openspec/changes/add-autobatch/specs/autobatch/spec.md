# Spec Delta

## Purpose

Unattended delivery of OpenSpec changes as review pull requests, one per change, with an owner
approval command, a monitored feedback loop, and a batched release pull request. A scheduled tick
implements and monitors, and the owner keeps the approval and the release merge.

## ADDED Requirements

### Requirement: Eligible change selection

The dispatcher SHALL select a change only when its plan artifacts are complete, its tasks include
unchecked work, strict validation passes, no open automation pull request covers it, and no live
claim or lease covers it. It SHALL report the reason for every skipped change.

#### Scenario: A complete plan becomes a candidate

- **WHEN** a change has its proposal, design, delta spec, and tasks, has unchecked tasks, passes
  `openspec validate --strict`, and has no claim or open pull request
- **THEN** the change becomes a batch candidate

#### Scenario: An open pull request blocks selection

- **WHEN** an open automation pull request covers a change
- **THEN** the dispatcher skips it and names that pull request

#### Scenario: A claimed change is skipped

- **WHEN** a live claim or lease covers a change
- **THEN** the dispatcher skips it without touching its branch

### Requirement: Batch composition

The dispatcher SHALL cap one batch at the configured change and lane limits and SHALL NOT place two
changes that share a package or a capability in the same batch. A change's packages are the
backticked paths in its tasks level-2 headings and its capability is its delta spec directory;
priority is the creation date in its `.openspec.yaml`, oldest first.

#### Scenario: Shared paths are split

- **WHEN** two candidates touch the same package or the same capability
- **THEN** they are placed in different batches

#### Scenario: The batch cap applies

- **WHEN** candidates exceed the configured change or lane cap
- **THEN** only the highest-priority candidates are taken and the rest wait

#### Scenario: The oldest change goes first

- **WHEN** two eligible changes share no path
- **THEN** the one with the earlier creation date is taken first

### Requirement: One pull request per change

The dispatcher SHALL open exactly one pull request per change, marked with the automation label and
an `automation/` branch prefix. The pull request SHALL contain the change's code, regenerated files,
checked tasks, and review records, with the change still under `openspec/changes/<name>/` and not
archived.

#### Scenario: Two changes produce two pull requests

- **WHEN** two changes of one batch complete their implementation
- **THEN** two pull requests are opened on two branches

#### Scenario: The pull request is not archived

- **WHEN** a pull request is opened
- **THEN** its change directory is present and no archive directory was added

### Requirement: Owner approval command

The dispatcher SHALL treat a comment line that is exactly `/approve`, authored by the repository
owner, as the approval command. It SHALL treat every other new comment from the owner as a remark,
SHALL ignore comments from other accounts, and SHALL never process its own comments or a comment
twice.

#### Scenario: The owner approves

- **WHEN** the owner comments `/approve` on an automation pull request
- **THEN** the approval path starts for that change

#### Scenario: A non-command is a remark

- **WHEN** the owner comments anything that is not an exact `/approve` line
- **THEN** the comment is treated as a remark and the branch is updated

#### Scenario: A foreign remark is ignored

- **WHEN** an account other than the repository owner comments outside the command
- **THEN** the dispatcher ignores the comment

#### Scenario: The dispatcher's own comment is ignored

- **WHEN** the dispatcher reads a comment id it posted itself
- **THEN** it treats it as neither a remark nor an approval

#### Scenario: A replayed comment is ignored

- **WHEN** a comment at or below the processed watermark is read again
- **THEN** the dispatcher takes no action

#### Scenario: A foreign author is refused

- **WHEN** a comment from an account that is not the repository owner carries `/approve`
- **THEN** the command is not accepted

### Requirement: Archive commit and merge

Through the tick session the dispatcher SHALL run `openspec archive` as a shell command so the
pre-execute archive gate applies, and SHALL start the integration review on the final branch state
and require its `PASS` first. It SHALL push the archive as one commit, wait for that commit's pull
request checks, and merge only when every check passes. After an owner adoption, a fresh `/approve`
comment SHALL re-enter the approval path.

#### Scenario: The archive lands as one commit

- **WHEN** the approval command is seen and the integration review passes
- **THEN** the dispatcher archives the change and pushes one commit to the same branch

#### Scenario: A refused gate blocks the archive

- **WHEN** the pre-execute archive gate refuses
- **THEN** no commit is pushed, the refusal reason is reported, and a missing receipt names adoption

#### Scenario: An adopted change resumes on a fresh command

- **WHEN** the owner adopts a parked change and comments `/approve` again
- **THEN** the approval path starts again for that change

#### Scenario: A remark re-runs the integration review

- **WHEN** a remark changed the branch after the last integration review
- **THEN** the review re-runs on the new state before the archive commit

#### Scenario: Green checks merge the pull request

- **WHEN** the archive commit's checks all pass
- **THEN** the dispatcher merges the pull request

#### Scenario: A failed check blocks the merge

- **WHEN** any check on the archive commit fails
- **THEN** the dispatcher merges nothing and reports the failure

### Requirement: Batched release pull request

A change pull request SHALL NOT change the shared version. After the configured quiet interval the
dispatcher SHALL open one release pull request only when at least one change pull request merged
since the last released version and no release pull request is open, bumping the shared version and
regenerating the setup tree.

#### Scenario: One release pull request per batch

- **WHEN** one or more change pull requests merged since the last release and the quiet interval
  passed without a new merge
- **THEN** one release pull request is opened for the merged set

#### Scenario: A released set opens nothing

- **WHEN** the quiet interval passes again after a release and no change pull request merged since it
- **THEN** no release pull request is opened

#### Scenario: A quiet repository opens nothing

- **WHEN** no change pull request merged since the last release
- **THEN** no release pull request is opened

#### Scenario: The release merge publishes

- **WHEN** the release pull request merges
- **THEN** the existing release workflow tags and publishes that version

### Requirement: Release bump rule

The automatic bump SHALL be patch for fixes and documentation and minor for a new capability. A major
bump SHALL NOT be automatic.

#### Scenario: Fixes bump the patch

- **WHEN** a batch contains only fixes and documentation
- **THEN** the release pull request bumps the patch version

#### Scenario: A new capability bumps the minor

- **WHEN** a batch adds a capability
- **THEN** the release pull request bumps the minor version

#### Scenario: A breaking change waits for the owner

- **WHEN** a batch needs a major bump
- **THEN** the dispatcher opens no release pull request and asks the owner

### Requirement: Monitor and escalation

The monitor SHALL inspect every open automation pull request for new remarks, merge conflicts, failed
checks, and inactivity. It SHALL update the branch for remarks and conflicts, and SHALL escalate an
unresolved condition to the owner.

#### Scenario: A remark updates the branch

- **WHEN** a new owner remark is not a command
- **THEN** the branch is updated and the pull request reports the fix

#### Scenario: A conflict is rebased

- **WHEN** a pull request is not mergeable
- **THEN** the monitor rebases it and pushes the result

#### Scenario: A stalled pull request reaches the owner

- **WHEN** no activity is seen on a pull request for the configured window
- **THEN** the owner is told once, with the pull request and the reason

#### Scenario: Repeated check failures escalate

- **WHEN** checks fail on two consecutive attempts
- **THEN** the condition is escalated instead of retried again

### Requirement: Configuration and portability

The dispatcher SHALL read its limits, approval command, and release settings from a repository
configuration file with machine-local overrides, and SHALL operate in any OpenSpec repository on
GitHub with `gh`.

#### Scenario: Another repository uses the same protocol

- **WHEN** the configuration names different limits or commands
- **THEN** the same protocol applies them without code changes

#### Scenario: A missing prerequisite stops the run

- **WHEN** `gh`, the OpenSpec CLI, or the Git remote is unavailable
- **THEN** the run stops and one line names the remedy

### Requirement: Clean checkout precondition

The dispatcher SHALL run the tick in a clean checkout of the workspace that holds the engine's
records and SHALL stop with a named remedy when that checkout holds uncommitted changes or another
session's files.

#### Scenario: A dirty checkout stops the tick

- **WHEN** the checkout holds uncommitted changes
- **THEN** the tick stops before any branch switch and names the remedy

#### Scenario: Lane worktrees stay lane-scoped

- **WHEN** the tick dispatches lane workers
- **THEN** each worker gets its own worktree and the tick itself runs in the owner's checkout

### Requirement: No scheduled work at install

Installing the bundle SHALL create no timer, scheduled task, or background scan. The bootstrap
command SHALL print one Harness task whose prompt names the checkout for the owner to create.

#### Scenario: Installation schedules nothing

- **WHEN** the bundle is installed and its row stays disabled
- **THEN** no tick runs and no scheduled task exists

#### Scenario: The bootstrap prints the task

- **WHEN** the owner runs the bootstrap command
- **THEN** it prints one Harness task whose prompt names the checkout and the tick prompt

### Requirement: Claim release and reclaim

The dispatcher SHALL keep a claim until its pull request merges or closes and SHALL release it on
failure. The claim SHALL record its deadline so any machine can decide, and it SHALL be reclaimed
only after that deadline passed and no open automation pull request covers the change.

#### Scenario: A merged pull request releases the claim

- **WHEN** the pull request merges or closes
- **THEN** the claim ref is deleted

#### Scenario: A failure releases the claim

- **WHEN** the work fails before a pull request exists
- **THEN** the claim ref is deleted and the change becomes selectable again

#### Scenario: An abandoned claim is reclaimed

- **WHEN** a claim's recorded deadline passed and no open automation pull request covers the change
- **THEN** the dispatcher reclaims the claim and selects the change again

#### Scenario: An open pull request blocks reclaim

- **WHEN** a claim's deadline passed but an open automation pull request covers the change
- **THEN** the claim is not reclaimed
