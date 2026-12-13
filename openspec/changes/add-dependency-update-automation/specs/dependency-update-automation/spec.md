# Spec Delta

## Purpose

Run one daily automation job that checks every committed dependency pin, applies each supported update,
runs the repository gates, and opens one app-authored pull request that the owner approves and the existing
monitor merges.

## ADDED Requirements

### Requirement: Daily dependency job

The configuration SHALL accept one job of kind `dependency-update`. The shipped defaults SHALL include one
such job with skill `backlog-dependency-update`, `enabled: false`, cap 1, and the rrule
`DTSTART:20260101T000000Z` + `RRULE:FREQ=DAILY`. The existing bootstrap and sync SHALL create, update, or
remove its Harness task from the registry.

#### Scenario: Enabling the job creates its task

- **WHEN** the owner enables the dependency job and runs the bootstrap
- **THEN** exactly one task titled `Backlog: dependency-update` exists and no other job changes

#### Scenario: The job stays off by default

- **WHEN** the bundle is installed and the owner changes nothing
- **THEN** no dependency task exists and no dependency run starts

#### Scenario: A cadence edit is applied by sync

- **WHEN** the owner edits the job's rrule and runs the sync
- **THEN** the existing task's schedule changes and no second task is created

### Requirement: Full inventory coverage

The job SHALL check every row of `packages/plugin-dependencies/dependencies.yml` in the fetched target tree.
A failed or unreachable source SHALL make only the rows that depend on it `could-not-check`; the remaining
rows SHALL keep their own states and the run SHALL continue. A stale result MUST NOT be used as an update.

#### Scenario: Every row is checked

- **WHEN** a run starts with a readable inventory
- **THEN** every row has a checked state, an observed latest value, and either an update target or a reason

#### Scenario: One source fails

- **WHEN** one release source cannot be reached
- **THEN** only its rows report `could-not-check` and the other rows keep their results

#### Scenario: A row has no supported procedure

- **WHEN** a selected row has no Host-owned update procedure
- **THEN** the run stops and one line names the missing row and the remedy

### Requirement: One supported procedure per row

The Host SHALL own exactly one update procedure per inventory row and MUST NOT execute the inventory's
`update.command` text as a shell command. A repository-effect procedure SHALL update the owning document,
the inventory pin, the lockfile, and generated output through the documented commands. A machine-effect
procedure SHALL run its documented idempotent command on the scheduler machine and record the result; the
running DeepSeek Harness application SHALL be installed by the owner.

#### Scenario: Repository pin update

- **WHEN** a repository pin row has an admissible target
- **THEN** its owning document, the inventory row, the lockfile, and generated output carry the new value

#### Scenario: Machine tool update

- **WHEN** a machine-effect row has an admissible target
- **THEN** its documented command runs on the scheduler machine and the run report records the result

#### Scenario: Fork rebase

- **WHEN** the codex fork row has a newer upstream package version
- **THEN** the fork's documented rebase procedure runs with the fork tests and stops on any conflict

### Requirement: Admissible-only selection

The automatic batch SHALL include only a release inside the row's declared range, a stable release newer
than the pin, a commit row whose newest stable release tag is a descendant of the pin, or a fork row whose
upstream package is newer. A newer stable release outside the range, a newer major, or an ambiguous result
SHALL be reported as a decision and MUST NOT be applied or merged. A prerelease MUST NOT create an update
while a stable release exists unless the row declares the include mode.

#### Scenario: Compatible update

- **WHEN** the newest stable release satisfies the declared range and is newer than the pin
- **THEN** the row enters the automatic batch with that target

#### Scenario: Newer major

- **WHEN** only a stable release outside the declared range is newer
- **THEN** the row is reported as a decision and no update is applied

#### Scenario: Prerelease boundary

- **WHEN** a stable release at or below the pin exists and a newer prerelease is published
- **THEN** the row reports current and the prerelease creates neither an update nor a decision

### Requirement: Publication gate

Before opening a pull request the job SHALL run `pnpm gen`, `pnpm check`, `pnpm gen:check`,
`pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer`, plus each selected row's
verification command, in the automation checkout. A non-zero result SHALL stop the run, leave no pull request,
and name the failing command.

#### Scenario: All gates pass

- **WHEN** every gate exits zero
- **THEN** the pull request may open

#### Scenario: A gate fails

- **WHEN** any gate exits non-zero
- **THEN** no pull request opens and the report names the command and its first error line

#### Scenario: No update needs no pull request

- **WHEN** the batch has no admissible update
- **THEN** the run reports the result and opens nothing

### Requirement: One aggregated pull request

The job SHALL open at most one app-authored pull request at a time on `automation/dependencies/<YYYY-MM-DD>`
with the labels `automation` and `dependencies-updates`. The body SHALL list every updated row with its old
and new value and owning document, the check results, the machine actions, the skipped rows with reasons, and
the inventory risks. The pull request MUST NOT bump the shared setup version.

#### Scenario: One open pull request

- **WHEN** a dependency pull request is already open
- **THEN** the job reports it and opens no second one

#### Scenario: Labels are applied and read back

- **WHEN** the app creates the pull request
- **THEN** the read-back shows the `automation` and `dependencies-updates` labels and the app as the author

#### Scenario: No version bump

- **WHEN** the pull request diff is inspected
- **THEN** no shared version field is changed and no release notes are added

### Requirement: Dependency approval and merge

The monitor SHALL treat `automation/dependencies/` as a third pull-request type. It SHALL record the head it
presented, accept only the owner's APPROVED review whose commit id equals that head and whose submission
follows the presentation, ignore the app's and foreign reviews, invalidate the approval on a new head, wait
for green checks, and merge with the app token. It SHALL require no whole-spec `PASS` and no receipt.

#### Scenario: Owner approval merges

- **WHEN** the owner approves the presented head and every check is green
- **THEN** the monitor merges the pull request with the app token

#### Scenario: A new head invalidates the approval

- **WHEN** a commit moves the head after the approved review
- **THEN** the monitor merges nothing and waits for a review of the new head

#### Scenario: Foreign review is ignored

- **WHEN** another account or the app submits a review
- **THEN** it never counts as the owner's approval and nothing is merged

#### Scenario: Red check blocks the merge

- **WHEN** any check on the approved head fails
- **THEN** the monitor merges nothing and reports the failure

### Requirement: Dependency remark and escalation

A dependency pull request's changes-requested review or new comment SHALL be a remark that updates the branch.
A conflict SHALL be resolved by merging the base with a normal push, never a force-push. A stalled or
twice-failed dependency pull request SHALL escalate once.

#### Scenario: A remark updates the branch

- **WHEN** the owner submits a changes-requested review or a new comment
- **THEN** the monitor updates the dependency branch and re-runs its checks

#### Scenario: A conflict is resolved without force

- **WHEN** the base moved and a rebase would require a force-push
- **THEN** the monitor merges the base into the branch and pushes the fast-forward result

#### Scenario: A stall escalates once

- **WHEN** the dependency pull request has no activity for the configured window
- **THEN** the owner is told once with the pull request and the reason

### Requirement: Release boundary

A merged dependency pull request MUST NOT by itself become a release candidate and MUST NOT trigger a release
pull request. The release planner SHALL keep counting only merged `automation/impl/<change>` branches.

#### Scenario: Dependency merge after a release

- **WHEN** a dependency pull request merges after the last release and no implementation merged
- **THEN** the release planner reports no candidate and opens no release pull request

### Requirement: Nightly schedule

The default rrule SHALL run the job at `00:00Z` daily (`03:00` Europe/Moscow), before the shipped exploratory,
refactoring, proposal, and implementation defaults. The owner SHALL be able to change the rrule in
`.dsh/backlog.json`, and the sync SHALL apply it without a second task.

#### Scenario: Default night run

- **WHEN** the job is enabled with the shipped defaults
- **THEN** its task runs once daily at `00:00Z` and does not overlap the other shipped jobs

### Requirement: State and owner board

The run SHALL keep its lease, the fetched target SHA, the selected and skipped rows, the applied edits, the
gate results, the report, and the pull-request number in the automation checkout's `.dsh/backlog/dependency/`.
The board SHALL list every open dependency pull request with its state and the next owner action. The owner's
main checkout and index MUST stay untouched.

#### Scenario: The run state survives a restart

- **WHEN** the run stops after selecting rows and starts again
- **THEN** it reads its lease and selection and does not reselect a second batch

#### Scenario: The board shows the dependency pull request

- **WHEN** a dependency pull request is open
- **THEN** the board lists it with its state and the next owner action

#### Scenario: The main checkout stays clean

- **WHEN** the job runs
- **THEN** the owner's main checkout working tree and index are unchanged

### Requirement: Preflight and label

When the job is enabled the preflight SHALL require the configured `labels.dependencies` label, a readable
target-checkout inventory, and a working GitHub App installation, and SHALL stop with one remedy line without
writing anything. The label SHALL default to `dependencies-updates`.

#### Scenario: Missing label stops the run

- **WHEN** the `dependencies-updates` label does not exist
- **THEN** the job stops and the remedy names `gh label create "dependencies-updates"`

#### Scenario: The app is not installed

- **WHEN** the GitHub App is not installed on the repository
- **THEN** the job stops and the remedy names the installation

### Requirement: Routine batches need no separate change

A routine dependency batch SHALL NOT require its own OpenSpec change, proposal, design, or archive. An update
that changes system behavior or a documented requirement SHALL keep the normal OpenSpec process and MUST NOT
be merged through the dependency pull request alone.

#### Scenario: Routine update

- **WHEN** a batch only refreshes pins, vendored assets, or machine tools within the declared ranges
- **THEN** it is published as the dependency pull request without an OpenSpec change directory

#### Scenario: Behavior-changing update

- **WHEN** an update changes a documented requirement or system behavior
- **THEN** it stops for the normal OpenSpec process instead of the automatic batch
