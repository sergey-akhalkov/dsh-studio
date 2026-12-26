# Spec Delta

## MODIFIED Requirements

### Requirement: Opt-in weekly execution

The capability SHALL run only on invocation. It SHALL support an owner-created Harness task at a configured
cadence (default one run per night, every 24 hours) that starts a fresh session in the target repository.
Installation and registration MUST NOT schedule work, scan sessions, or publish to GitHub.

#### Scenario: An installed setup remains idle

- **WHEN** the setup starts without a retro invocation
- **THEN** it starts no retrospective and makes no retro GitHub write

#### Scenario: A daily task runs one window

- **WHEN** the owner-created task fires on its configured daily cadence
- **THEN** one retrospective window runs in a fresh session and publishes at most three issues

### Requirement: Writes stay within the retrospective

The run SHALL publish only retro issues and their comments, issue labels, and open or closed state in the
repository reported by `gh repo view --json nameWithOwner` for the checkout. The checked publisher SHALL ship
with the skill in the bundle and MUST NOT depend on a repository-local `scripts/` file. It MUST NOT create an
OpenSpec change or draft, implement a recommendation, publish a report elsewhere, or maintain a local or
Hindsight idea backlog. Private operational progress SHALL contain only data needed to resume and account for
windows.

#### Scenario: No idea qualifies

- **WHEN** a run completes with no actionable candidate and no lifecycle action due
- **THEN** it records window completion privately and makes no public or tracked repository change

#### Scenario: The target repository is the checkout

- **WHEN** the checkout reports a repository through `gh repo view --json nameWithOwner`
- **THEN** every create and comment targets that repository and no hardcoded slug is used

#### Scenario: The publisher ships with the bundle

- **WHEN** the skill runs in a checkout other than this repository
- **THEN** the publication entry point loads from the bundle and no repository-local script is required

### Requirement: Quiet issues close and returning ideas reopen

After four consecutive fully evaluated windows without recurrence, the run SHALL close an open retro issue with one `retro:one-off` comment. A missed, failed, or insufficiently observed window MUST NOT count as a quiet observation. An open retro issue awaiting backlog release closeout MUST NOT be closed or counted as a quiet observation by the retrospective; its closure remains part of release closeout. Pending release SHALL be determined from the issue's backlog pending-release facts, namely the configured completion label or a confirmed implementation merge recorded by the backlog automation, including when the completion-label transition is incomplete or interrupted; it MUST NOT rely on a fixed label string alone. The exclusion SHALL end once release closeout has completed, so a released issue reopened for a recurrence returns to ordinary quiet-window accounting. A later recurrence SHALL reopen the canonical issue with one marked evidence comment and apply its earned priority labels.

#### Scenario: A quiet idea returns

- **WHEN** four verified quiet windows close an issue and a later window independently supports it again
- **THEN** the same issue reopens with one new comment, and replaying that window preserves its comment count

#### Scenario: An implemented issue awaits release closeout

- **WHEN** an open `retro` issue awaits backlog release closeout through four consecutive fully observed quiet windows before the release closes it, including through a configured non-default completion label or a confirmed implementation merge whose completion-label update was interrupted
- **THEN** the retrospective adds no `retro:one-off` comment, does not close it, and leaves closure to release closeout

#### Scenario: A released issue returns and closes quietly

- **WHEN** release closeout closed an implemented `retro` issue and a later recurrence reopens the canonical issue
- **THEN** the issue is no longer excluded as awaiting release and closes after four consecutive fully observed quiet windows without recurrence
