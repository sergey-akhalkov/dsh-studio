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
in place, keeping the current head. A pull request with an issue binding SHALL route the question through its
original issue session; a standalone dependency pull request with no issue binding SHALL answer it through the
monitor's existing app owner-reply confirmation, without requiring an issue session.

#### Scenario: A remark updates the branch

- **WHEN** the owner submits a changes-requested review or a comment that requires a change
- **THEN** the monitor updates the change or implementation, re-runs its validation and review, and pushes the
  new head

#### Scenario: A question keeps the head

- **WHEN** the owner submits a comment that asks a question answerable without changing the branch
- **THEN** the current revision is kept and the question is answered in place through the original issue
  session when the pull request carries an issue binding

#### Scenario: A standalone dependency question needs no issue session

- **WHEN** an owner comment on a dependency pull request without any issue binding asks an answerable question
- **THEN** the monitor confirms the app's in-place reply, keeps the current head, and preserves the existing
  approval for that head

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

The Host SHALL expose one read-only owner board for both entry paths, readable without starting an agent
session. For each participating issue, it SHALL show the current stage, linked change, proposal and
implementation pull requests when applicable, review or check state, and the next expected owner action. It
SHALL also list every open dependency update pull request with its state and next owner action, readable
without an agent session.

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

#### Scenario: The board never asks for archived H2 approval

- **WHEN** an implementation pull request carries a verified archive-only H2 with the standing H1 approval
- **THEN** the board continues the archive checks and never asks the owner for a second approval of H2

#### Scenario: The board lists a dependency pull request

- **WHEN** a dependency update pull request is open
- **THEN** the board lists it outside the change rows with its state and next owner action
