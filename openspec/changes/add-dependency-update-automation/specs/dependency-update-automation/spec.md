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
the inventory pin, the corresponding lockfile only where that row manages one, and generated output through
the documented commands. A machine-effect procedure SHALL run its documented command only when the source
and the allowed concrete target are confirmed, SHALL install exactly that researched target, and SHALL
record the result; a documentation-only row or an unconfirmed target SHALL be reported as a decision or
owner action instead of being executed. The running DeepSeek Harness application SHALL be installed by the
owner.

#### Scenario: Repository pin update

- **WHEN** a repository pin row has an admissible target
- **THEN** its owning document, the inventory row, generated output, and the lockfile when that row manages
  one carry the new value

#### Scenario: PyPI pin without a pnpm lockfile entry

- **WHEN** the `serena-agent` PyPI pin moves to an admissible target
- **THEN** its owning document, inventory row, and generated output carry the new value and `pnpm-lock.yaml`
  stays unchanged

#### Scenario: Machine tool update

- **WHEN** a machine-effect row has a confirmed source and admissible concrete target
- **THEN** its documented command installing exactly that target runs on the scheduler machine and the run
  report records the result

#### Scenario: Unconfirmed machine target

- **WHEN** a presence-only row such as `uv` or `playwright` has no confirmed allowed version target or only
  a documentation link
- **THEN** it stays a decision or owner action, no machine command runs, `latest` never executes a command,
  and missing owner tools do not block publication of independent routine rows

#### Scenario: Fork rebase

- **WHEN** the codex fork row has a newer admissible upstream package version in the same major series
- **THEN** the fork's documented rebase procedure runs with the fork tests and stops on any conflict

#### Scenario: Fork newer major

- **WHEN** the only newer upstream package version for the codex fork row changes the major version
- **THEN** the automation reports a decision without a rebase and leaves the fork unchanged, while the
  dashboard still reports the available update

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
with the configured `labels.automation` and `labels.dependencies` labels, defaulting to `automation` and
`dependencies-updates`. The body SHALL list every updated row with its old and new value and owning document,
the check results, the machine actions, the skipped rows with reasons, and the inventory risks. It MUST NOT
bump the shared setup version, add release notes, carry an issue-closing reference such as `Fixes #N` or
`Closes #N`, or publish private local paths, credentials, or session data; ordinary technical prose
containing words such as fixed or resolve is allowed.

#### Scenario: One open pull request

- **WHEN** a dependency pull request is already open
- **THEN** the job reports it and opens no second one

#### Scenario: Labels are applied and read back

- **WHEN** the app creates the pull request
- **THEN** creation and read-back use the configured labels (defaulting to `automation` and
  `dependencies-updates`) and show the configured app as the author

#### Scenario: No version bump

- **WHEN** the pull request diff is inspected
- **THEN** no shared version field is changed and no release notes are added

#### Scenario: Private local data is refused

- **WHEN** the prepared pull-request body would contain a private local path, credential, or session value
- **THEN** `open` refuses before committing and pushing, names the category without echoing the value, and
  opens no pull request

### Requirement: Dependency approval and merge

The monitor SHALL treat `automation/dependencies/` as a third pull-request type. It SHALL record the head it
presented, accept only the owner's APPROVED review whose commit id equals that head and whose submission
follows the presentation, ignore the app's and foreign reviews, invalidate the approval on a new head, wait
for green checks, and merge with the app token. A refreshed dependency head SHALL be revalidated under the
checkout lock against the intact saved procedures, assessments, and base revision and bound as the confirmed
head before it is presented or merged through a report write authorized by the writer's active lease owner
and attempt and a compare-and-set under that lease's state lock, recording the owning pair and attempt and
verifying the stored head and evidence after the write; a missing or mismatched authority is refused with
the saved report preserved. Drifted evidence requires fresh research. It SHALL require no whole-spec `PASS`
and no receipt.

#### Scenario: Owner approval merges

- **WHEN** the owner approves the presented head and every check is green
- **THEN** the monitor merges the pull request with the app token

#### Scenario: A new head invalidates the approval

- **WHEN** a commit moves the head after the approved review
- **THEN** the monitor merges nothing, rebinds the refreshed head only to intact saved evidence under its
  live lease attempt and report compare-and-set, and waits for a review of the new head

#### Scenario: Foreign review is ignored

- **WHEN** another account or the app submits a review
- **THEN** it never counts as the owner's approval and nothing is merged

#### Scenario: Red check blocks the merge

- **WHEN** any check on the approved head fails
- **THEN** the monitor merges nothing and reports the failure

### Requirement: Dependency remark and escalation

A dependency pull request's changes-requested review or comment that requires a code change SHALL be a remark
that updates the branch; a comment that only asks a question SHALL be answered in place without moving the
head, through the original issue session when the pull request carries an issue binding or through the
monitor's owner-reply confirmation for a standalone dependency pull request, which needs no issue session. A
conflict SHALL be resolved by merging the base with a normal push, never a force-push. A stalled or
twice-failed dependency pull request SHALL escalate once.

#### Scenario: A remark updates the branch

- **WHEN** the owner submits a changes-requested review or a comment that requires a code change
- **THEN** the monitor updates the dependency branch and re-runs its checks

#### Scenario: A question keeps the head

- **WHEN** the owner asks a question that a reply answers without changing the branch
- **THEN** the monitor keeps the current head and the existing approval stays valid for that head
- **AND** a standalone dependency pull request needs no issue session and confirms its reply in place

#### Scenario: A conflict is resolved without force

- **WHEN** the base moved and a rebase would require a force-push
- **THEN** the monitor merges the base into the branch and pushes the fast-forward result

#### Scenario: A stall escalates once

- **WHEN** the dependency pull request has no activity for the configured window
- **THEN** the owner is told once with the pull request and the reason

### Requirement: Release boundary

A merged dependency pull request MUST NOT by itself trigger an implementation release request or open a managed release pull request. The shared release planner SHALL include merged compatible dependency updates in the unreleased window as compatible maintenance classified as a patch, together with implementation commits; an enabled scheduled or daily release job MAY prepare that patch from the shared plan.

#### Scenario: Dependency merge after a release

- **WHEN** a dependency pull request merges after the last release and no implementation merged
- **THEN** the shared planner includes the dependency maintenance and classifies a patch candidate
- **AND** it opens no managed implementation release pull request solely for the dependency merge
- **AND** an enabled daily release job may prepare the patch release

### Requirement: Nightly schedule

The default rrule SHALL run the job at `00:00Z` daily (`03:00` Europe/Moscow), ahead of the shipped nightly
exploratory, refactoring, proposal, implementation, and release defaults. The periodic monitor also ticks at
`00:00Z`; the existing checkout lock SHALL serialize a coincident dependency run and monitor tick, and neither
job changes the other's registry entry. The owner SHALL be able to change the rrule in `.dsh/backlog.json`, and
the sync SHALL apply it without a second task.

#### Scenario: Default night run

- **WHEN** the job is enabled with the shipped defaults
- **THEN** its task runs once daily at `00:00Z` without overlapping the other shipped nightly jobs, and a
  coincident monitor tick waits on the checkout lock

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

### Requirement: Automation checkout boundary and single-owner run

Every `backlog_dependency` action SHALL verify that the working root is the automation checkout recorded by
the `backlog_admin` bootstrap before taking a lease, minting a token, or writing any file. The owner's main
checkout and index MUST stay untouched. One dependency lease SHALL cover the `check`, `prepare`, and `open`
actions of a batch. A competing run SHALL be refused while that lease is live, and an expired lease SHALL be
reconciled and its handoff journaled before a new owner writes. The report SHALL record the owning job and
run id plus the acquisition attempt that wrote it. Every report write, including the monitor's confirmed-head
binding, MUST hold the writer's active lease ownership check and a compare-and-set on the stored report in
the same exclusive state operation, record the writing owner and attempt, and verify the stored head and
intact evidence before reporting success, so a stale attempt never writes after a takeover and a newer
owner's report is never lost.

#### Scenario: A non-automation root is refused before writing

- **WHEN** `check`, `prepare`, or `open` runs in a root without the recorded automation checkout binding
- **THEN** the action is refused before taking a lease, minting a token, or writing a file

#### Scenario: A competing run cannot take over a live batch

- **WHEN** another run invokes an action while a run holds the live dependency lease
- **THEN** the other run is refused and the report and working tree are unchanged

#### Scenario: Takeover waits for an in-flight report write

- **WHEN** an attempt's lease expires while its report write is in progress
- **THEN** a new acquisition waits for that write to finish, and the next report write carries the new owner
  and attempt after the journaled handoff

#### Scenario: A newer owner's report is never lost

- **WHEN** a newer attempt acquired the lease and stored its report before an earlier write could commit
- **THEN** the earlier write is refused and the stored report remains the new attempt's record

#### Scenario: Open binds a handed-off prepared batch

- **WHEN** a new run takes over an expired prepared batch and runs `open`
- **THEN** its report writes carry the new owner and attempt, and the previous owner's batch is journaled
  expired before the new owner's first write

#### Scenario: A head rebind without authority is refused

- **WHEN** a dependency head confirmation has no active matching writer lease attempt
- **THEN** the binding is refused and the saved report, head, and intact evidence remain unchanged

#### Scenario: A head rebind carries its writer identity

- **WHEN** the monitor confirms a refreshed dependency head under its live lease attempt
- **THEN** the stored report records the monitor's owner pair and attempt, clears stale gates, and still
  carries its intact applied procedures and assessments

### Requirement: Re-check continuity

A repeated `check` SHALL reconcile the previous report against the fetched tree rather than discard its
state. An applied procedure SHALL survive only while its recorded literals and file digests remain in the
working tree; its assessment SHALL survive only while it still binds the fetched SHA, row, current value,
and target; a deferred retirement SHALL survive while its inventory row exists; and gate, machine-action,
and owner-action records SHALL survive only under the same revision with intact applied procedures. Tree or
pin drift MUST invalidate the affected procedure and evidence and block `prepare` and `open` until
reconciled. A fresh assessment MUST NOT re-decide an already applied row. `open` MUST refuse a row recorded
as both applied and deferred, a failed or missing gate result, and stale or missing evidence.

#### Scenario: A failed prepare survives a re-check

- **WHEN** a `prepare` applies a row and then fails a gate, and the next `check` sees the applied pin
- **THEN** the applied procedure, assessment, and failed gate remain recorded and `open` refuses until the
  batch passes again

#### Scenario: A deferred retirement survives a re-check

- **WHEN** a row was deferred for its migration and a later `check` sees the same batch
- **THEN** the deferred record and evidence remain, and a `no-overlap` assessment does not apply that row

#### Scenario: Pin drift invalidates evidence without moving HEAD

- **WHEN** an applied pin changes in the working tree while the fetched SHA stays the same
- **THEN** the affected procedure and assessment are invalidated and both `prepare` and `open` refuse

#### Scenario: Re-deciding an applied row is refused

- **WHEN** a prepared row is re-assessed with a different decision such as `retire`
- **THEN** `prepare` refuses, the applied update stays recorded, and no row appears as both applied and
  deferred

#### Scenario: An open pull request is found after a label change

- **WHEN** an open pull request targets an `automation/dependencies/` branch and `labels.dependencies` changed
- **THEN** `open` reports the existing pull request instead of opening another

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

### Requirement: Upstream replacement review

Before any row procedure, the job SHALL compare each selected target with shipped plugins. The dependency
report SHALL record evidence and either `no-overlap` or one decision per finding. Covered behavior SHALL be
retired through OpenSpec (`retire`). Keeping local code (`retain`) SHALL require a demonstrated gap.
Missing, stale or incomplete assessments MUST block preparation, publication, merge and successful
completion, even without a pull request.

#### Scenario: Research precedes every row procedure

- **WHEN** `check` selects a target
- **THEN** `backlog-dependency-update` reviews upstream release notes, changelogs, documentation or source
  changes from the current value through that target and compares them with the fetched setup's plugins,
  adapters and local patches across supported configurations
- **AND** before any procedure runs, the Host records the sources and comparison for the fetched SHA,
  row id, current value and target in the dependency report

#### Scenario: Research finds no overlap

- **WHEN** the comparison finds no equivalent local capability
- **THEN** the report explicitly records `no-overlap` for the row

#### Scenario: Upstream covers a required capability

- **WHEN** upstream can replace a local capability in all required workflows
- **THEN** the report records `retire`, the plugin, replacement, rationale and a separate migration item
- **AND** the affected update cannot close until the migration removes the duplicate and verifies the
  replacement workflows through the normal OpenSpec process

#### Scenario: A target replaces a plugin owned elsewhere

- **WHEN** a selected DSH target supplies Computer Use for the required Nuphus workflows and
  `remove-nuphus-mcp-plugin` already covers the migration
- **THEN** the `dsh-engine` report records the evidence, `retire` for `@dsh-studio/plugin-nuphus-mcp`,
  the replacement and the existing change
- **AND** the routine batch neither applies the affected update nor removes the plugin

#### Scenario: Upstream covers only part of a plugin

- **WHEN** the target replaces one capability but lacks a required workflow for another
- **THEN** the report records `retire` for the covered capability and `retain` only for the residual
  behavior with the requirement and evidence of the gap

#### Scenario: The local implementation is still required

- **WHEN** the only overlap lacks a required workflow on a supported platform
- **THEN** a `retain` decision identifies the plugin, missing workflow and supporting evidence
- **AND** the row may proceed if it otherwise qualifies as routine

#### Scenario: One finding has no justified decision

- **WHEN** one of several findings has no decision or a `retain` decision without a demonstrated gap
- **THEN** the Host names the row and finding, runs no row procedure and refuses to publish, merge or
  mark the update complete even if all command checks pass

#### Scenario: Evidence is unavailable or stale

- **WHEN** research is inconclusive or the recorded SHA, row id, current value or target differs
  from the selection
- **THEN** the Host requires fresh evidence and never infers `no-overlap`
- **AND** a machine-only run cannot install the target or report success

#### Scenario: A routine batch has a separate retirement item

- **WHEN** independent routine rows are ready and a fully assessed row requires retirement
- **THEN** the job defers that update and dependent rows and lists each retirement separately in the
  report and pull request with the affected plugin, replacement, next action and links to the OpenSpec
  change and implementation pull request when available
- **AND** merging the routine pull request does not complete the deferred update
