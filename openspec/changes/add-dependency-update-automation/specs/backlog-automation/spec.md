# Spec Delta

## MODIFIED Requirements

### Requirement: Job registry

The configuration SHALL define every job by a kind (`proposal`, `discovery`, `implementation`,
`dependency-update`, `monitor`, or `release`), an enabled flag, a cadence, and its caps. The monitor SHALL be
one registry entry of kind `monitor`; the daily release job keeps kind `release`. A new job SHALL require one
configuration entry and one skill; the scheduler, publisher, and monitor MUST NOT change per job.

#### Scenario: A new discovery job is a configuration entry

- **WHEN** the owner adds a discovery job with its skill and cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: A dependency job is a configuration entry

- **WHEN** the owner enables the dependency update job with its skill and cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: The shipped registry includes release and dependency jobs

- **WHEN** the shipped defaults are loaded and both the daily release job and the dependency job are enabled
- **THEN** the registry accepts every entry, including `release` and `dependency-update`, and creates both
  tasks

#### Scenario: An unknown kind is refused

- **WHEN** the configuration names a kind outside the accepted kinds
- **THEN** the loader stops with the key and the accepted kinds

#### Scenario: A disabled job creates no task and removes its old task

- **WHEN** a job is disabled before the bootstrap, or disabled before a sync with a task already present
- **THEN** no task runs for it and the sync removes or disables its old task

### Requirement: Automation monitor and escalation

The monitor SHALL inspect every open automation pull request, proposal, implementation, or dependency update,
for new owner changes-requested reviews and comments, merge conflicts, failed checks, and inactivity. It SHALL
update the branch when a remark requires a change, resolve a conflict by merging the base into the pull-request
branch with a merge commit and a normal push, merge after the owner's approval review, and escalate a stalled or
twice-failed pull request once. A comment that only asks a question and needs no branch change SHALL be answered
in place while the original issue session handles it, keeping the current head.

#### Scenario: A remark updates the branch

- **WHEN** the owner submits a changes-requested review or a comment that requires a change
- **THEN** the monitor updates the change or implementation, re-runs its validation and review, and pushes the
  new head

#### Scenario: A question keeps the head

- **WHEN** the owner submits a comment that asks a question answerable without changing the branch
- **THEN** the current revision is kept and the original issue session handles the question

#### Scenario: A dependency pull request is inspected

- **WHEN** an open pull request's head names `automation/dependencies/<date>`
- **THEN** the monitor records its presented head and applies the owner approval and green-check rule without
  a receipt or a whole-spec PASS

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

### Requirement: Owner board

The Host SHALL expose one read-only board for the automation. For each change it SHALL list the proposal pull
request, the implementation pull request, the current state, and the next expected owner action; it SHALL also
list every open dependency update pull request with its state and next owner action, readable without an agent
session.

#### Scenario: One change shows both pull requests

- **WHEN** the owner opens the board for a change with a proposal and an implementation
- **THEN** it shows both pull requests and their current states

#### Scenario: The board names the next owner action

- **WHEN** an implementation waits for the owner's H1 approval
- **THEN** the board names that approval as the next step

#### Scenario: The board never asks for archived H2 approval

- **WHEN** an implementation pull request carries a verified archive-only H2 with the standing H1 approval
- **THEN** the board continues the archive checks and never asks the owner for a second approval of H2

#### Scenario: The board lists a dependency pull request

- **WHEN** a dependency update pull request is open
- **THEN** the board lists it outside the change rows with its state and next owner action
