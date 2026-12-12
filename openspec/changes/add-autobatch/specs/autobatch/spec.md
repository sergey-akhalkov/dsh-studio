# Spec Delta

## Purpose

Unattended delivery of OpenSpec changes as review pull requests, one per change, with an owner
approval command, a monitored feedback loop, and a batched release pull request. A scheduled tick
implements and monitors, and the owner keeps the approval and the release merge.

## ADDED Requirements

### Requirement: Eligible change selection

The dispatcher SHALL select a change only when its plan artifacts are complete, its tasks include
unchecked work, strict validation passes, it holds an authenticated intake or adoption receipt, and
no live claim or lease covers it. It SHALL report the reason for every skipped change.

#### Scenario: A complete plan becomes a candidate

- **WHEN** a change has its proposal, design, delta spec, and tasks, has unchecked tasks, passes
  `openspec validate --strict`, holds an intake receipt, and has no claim
- **THEN** the change becomes a batch candidate

#### Scenario: A complete plan without intake evidence is skipped

- **WHEN** a complete plan holds no authenticated intake or adoption receipt
- **THEN** the dispatcher skips it and names adoption as the remedy

#### Scenario: An incomplete plan is skipped

- **WHEN** a change lacks an artifact or fails strict validation
- **THEN** the dispatcher skips it and reports that reason

#### Scenario: A claimed change is skipped

- **WHEN** a live claim or lease covers a change
- **THEN** the dispatcher skips it without touching its branch

### Requirement: Batch composition

The dispatcher SHALL cap one batch at the configured number of changes and lanes, and SHALL NOT place
two changes that share a package or a capability in the same batch.

#### Scenario: Shared paths are split

- **WHEN** two candidates touch the same package or the same capability
- **THEN** they are placed in different batches

#### Scenario: The batch cap applies

- **WHEN** candidates exceed the configured change or lane cap
- **THEN** only the highest-priority candidates are taken and the rest wait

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
owner, as the approval command. It SHALL treat every other new comment as a remark, and SHALL NOT
process a comment twice.

#### Scenario: The owner approves

- **WHEN** the owner comments `/approve` on an automation pull request
- **THEN** the approval path starts for that change

#### Scenario: A non-command is a remark

- **WHEN** the owner comments anything that is not an exact `/approve` line
- **THEN** the comment is treated as a remark and the branch is updated

#### Scenario: A replayed comment is ignored

- **WHEN** a comment at or below the processed watermark is read again
- **THEN** the dispatcher takes no action

#### Scenario: A foreign author is refused

- **WHEN** a comment from an account that is not the repository owner carries `/approve`
- **THEN** the command is not accepted

### Requirement: Archive commit and merge

Before the archive the dispatcher SHALL start the integration review on the final branch state and
SHALL require its PASS. On the approval command it SHALL archive the change as one separate commit
in the same branch, wait for that commit's pull request checks, and merge only when every check
passes.

#### Scenario: The archive lands as one commit

- **WHEN** the approval command is seen
- **THEN** the dispatcher archives the change and pushes one commit to the same branch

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

A change pull request SHALL NOT change the shared version. After the configured quiet interval
without a merge, the dispatcher SHALL open one release pull request that bumps the shared version and
regenerates the setup tree.

#### Scenario: One release pull request per batch

- **WHEN** one or more change pull requests merged and the quiet interval passed without a new merge
- **THEN** one release pull request is opened for the merged set

#### Scenario: The release merge publishes

- **WHEN** the release pull request merges
- **THEN** the existing release workflow tags and publishes that version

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

- **WHEN** `gh` or the OpenSpec CLI is unavailable
- **THEN** the run stops and one line names the remedy

### Requirement: No scheduled work at install

Installing the bundle SHALL create no timer, scheduled task, or background scan. The bootstrap
command SHALL print the exact Harness task for the owner to create.

#### Scenario: Installation schedules nothing

- **WHEN** the bundle is installed and its row stays disabled
- **THEN** no tick runs and no scheduled task exists

#### Scenario: The bootstrap prints the task

- **WHEN** the owner runs the bootstrap command
- **THEN** it prints one Harness task with the checkout directory and the tick prompt

### Requirement: Claim release and reclaim

The dispatcher SHALL release a claim when its work ends or fails, and SHALL reclaim a claim whose
board lease has expired when no open automation pull request covers it. The manual release is
`git push origin :refs/heads/automation/claim/<change>`.

#### Scenario: A finished claim is released

- **WHEN** the work for a claimed change ends or fails
- **THEN** the claim ref is deleted

#### Scenario: An abandoned claim is reclaimed

- **WHEN** a claim's board lease expired and no open automation pull request covers the change
- **THEN** the dispatcher reclaims the claim and selects the change again

#### Scenario: An open pull request blocks reclaim

- **WHEN** a claim's lease expired but an open automation pull request covers the change
- **THEN** the claim is not reclaimed
