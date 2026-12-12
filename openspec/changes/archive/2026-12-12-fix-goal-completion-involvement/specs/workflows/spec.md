## ADDED Requirements

### Requirement: Goal completion is gated only on the session's involved changes

When `task-review` is installed, the goal-completion guard SHALL refuse `update_goal` with `action: "complete"` if and only if the session's involvement cannot be resolved, or an active change attributed to the calling session under `Session change involvement` has an unreadable `tasks.md` or a checked task without a portable task-review `PASS`. An unresolved-involvement refusal SHALL leave the goal active and allow a retry to re-attempt the lookup.

#### Scenario: The involvement record cannot be read

- **WHEN** a session requests goal completion and its persisted involvement record exists but cannot be read
- **THEN** the guard refuses completion, keeps the goal active, reports that the involvement could not be read, and a retry re-attempts the lookup

#### Scenario: The active-change set cannot be read

- **WHEN** a session requests goal completion and the active-change directory exists but cannot be enumerated
- **THEN** the guard refuses completion instead of treating the session as uninvolved, keeps the goal active, and a retry re-attempts the lookup

#### Scenario: A missing involvement record is a confirmed empty set

- **WHEN** a session requests goal completion, it has never written an involvement record, no current turn attributed a change to it, and the active-change directory was read successfully
- **THEN** the guard treats the session as uninvolved and allows the call to proceed

#### Scenario: An unrelated change is awaiting review

- **WHEN** a session requests goal completion, its involved plans are readable and have no checked tasks, and an unrelated active change has a checked task without a portable task-review `PASS`
- **THEN** the guard allows the call to proceed

#### Scenario: Both an involved change and an unrelated change are awaiting review

- **WHEN** a session requests goal completion and both changes have a checked task without a portable task-review `PASS`
- **THEN** the guard refuses completion, keeps the goal active, and reports the approval gap and review remedy for the involved change only

#### Scenario: The involved task receives portable approval

- **WHEN** the session retries completion after its involved task receives a portable task-review `PASS` and the only remaining approval gap is in an unrelated change
- **THEN** the guard allows the call to proceed

#### Scenario: The session has no involved changes

- **WHEN** a session with no involvement in any active change requests goal completion while another session has checked tasks awaiting review
- **THEN** the guard allows the call to proceed

#### Scenario: An unrelated plan is unreadable

- **WHEN** a session requests goal completion, all its involved plans are readable and approval-complete, and an unrelated active change has no readable `tasks.md`
- **THEN** the guard allows the call to proceed

#### Scenario: An involved plan is unreadable

- **WHEN** a session requests goal completion and an active change it is involved in has no readable `tasks.md`
- **THEN** the guard refuses completion, identifies that change and its unreadable plan, and keeps the goal active

#### Scenario: The goal update uses another action

- **WHEN** a session calls `update_goal` with an action other than `complete`
- **THEN** the goal-completion guard passes the call through without resolving involvement

#### Scenario: Task review is not installed

- **WHEN** a session requests goal completion and the `task-review` definition is absent
- **THEN** the goal-completion guard passes the call through without resolving involvement
