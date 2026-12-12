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
