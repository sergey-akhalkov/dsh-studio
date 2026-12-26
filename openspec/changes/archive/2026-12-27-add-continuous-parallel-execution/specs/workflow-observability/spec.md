## ADDED Requirements

### Requirement: Managed execution progress

The existing Workflows view and timeline SHALL present bounded read-only coverage, lane and worktree ownership, repository and runtime capacity, queues, limiting dependencies, remedy outcomes and pending owner decisions for the requesting workspace.

#### Scenario: Unused capacity

- **WHEN** slots are free but dependent lanes wait
- **THEN** the view identifies the limiting dependency, affected lanes and current remedy without triggering scheduling

#### Scenario: Shared repository

- **WHEN** another workspace occupies a slot
- **THEN** only aggregate pressure is disclosed

### Requirement: Assessment and continuation visibility

The projection SHALL distinguish pending, validated, overdue and unavailable assessments, show trigger, coverage gaps, age, next check, split or constraint, actual assignment method and outstanding lead action. It MUST distinguish review admission from runtime activation and waiting from success. It SHALL show the effective quiet interval, suspension reason, assessment route and separate timer and event counts and token usage.

#### Scenario: Waiting for the owner

- **WHEN** only an authenticated owner decision remains
- **THEN** the projection shows a suspended timer, the release condition and unknown usage where unavailable without waking a worker

#### Scenario: Late split

- **WHEN** an assessment divides a running section
- **THEN** the view shows the parent, proposed handoff, accepted subsets and queued or active attempts

#### Scenario: No lead return

- **WHEN** the parent is offline or policy withholds continuation
- **THEN** the view names the unresolved action, reason and recheck condition without claiming progress or starting a turn

#### Scenario: Missing evidence

- **WHEN** an assessment expires or its observations cannot be read
- **THEN** the display reports overdue or unknown coverage and exposes no private inputs
