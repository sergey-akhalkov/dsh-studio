# Spec Delta

## ADDED Requirements

### Requirement: Durable cluster setup status

Remote agents SHALL maintain a durable setup status of `configured`, `unconfigured`, or `unknown`, distinguishing a fresh machine from one previously configured. The record SHALL use a documented profile-level schema in the Remote agents cluster `stateDir` (default `<DSH_HOME>/remote-agents`). Configure, disable, and reset SHALL update it atomically and retain prior-configuration evidence after removal.

#### Scenario: Configured cluster recorded

- **WHEN** cluster setup is configured
- **THEN** the durable record reports `configured` and can be read while Remote agents is disabled or unloaded

#### Scenario: Fresh machine without cluster setup

- **WHEN** the durable record shows a machine that has never joined a cluster
- **THEN** the reader reports fresh `unconfigured`

#### Scenario: Cluster setup removed

- **WHEN** cluster setup is disabled or reset after having been configured
- **THEN** the durable record reports `unconfigured` with prior configuration retained

### Requirement: Shared setup status reader

A shared `@dsh-studio/mesh-core` reader SHALL read and validate the durable record without activating the Remote agents row. When the record is absent it SHALL derive `configured` from valid cluster configuration and identity, fresh `unconfigured` from missing cluster state, and `unknown` from corrupt or inconsistent state.

#### Scenario: Existing configured machines before the record exists

- **WHEN** valid cluster configuration and identity exist without the new record
- **THEN** the shared reader derives `configured`; missing cluster state derives fresh `unconfigured`; corrupt or inconsistent state derives `unknown`

#### Scenario: Unreadable or corrupt status

- **WHEN** the durable status cannot be read or validated
- **THEN** the reader reports `unknown`

### Requirement: Consumer placement from setup status

Consumers SHALL choose leader-only tasks for `configured`, ordinary local tasks for fresh `unconfigured`, and SHALL fail closed for `unknown`, a configured cluster whose placement service is unavailable, or a previously configured `unconfigured` machine until its owner explicitly confirms standalone mode.

#### Scenario: Configured cluster with service active

- **WHEN** durable setup status is `configured` and the placement service is available
- **THEN** a consumer may create leader-only tasks and a fresh unconfigured path is not used

#### Scenario: Configured cluster with Remote agents disabled or unloaded

- **WHEN** durable setup status is `configured` but Remote agents or the placement service is not active
- **THEN** the shared reader still reports `configured`, the consumer reports provider-unavailable, pauses owned tasks, and creates no ordinary fallback task

#### Scenario: Removed cluster requires confirmation

- **WHEN** durable status is `unconfigured` with prior configuration
- **THEN** consumers keep owned tasks paused and create ordinary local tasks only after explicit owner confirmation

### Requirement: Structured placement suppression observation

When the placement gate suppresses a leader-only Schedule reminder, the service SHALL record a durable structured observation for trusted consumers. It SHALL include the local task id, Schedule message or occurrence identity when available, and the leadership/quorum snapshot that distinguishes ordinary follower suppression with an active leader from missing leader or quorum. Consumers MUST NOT need to parse Schedule framing.

#### Scenario: Follower suppresses while a leader exists

- **WHEN** a follower suppresses a leader-only reminder while the observation shows an active leader exists
- **THEN** the observation marks ordinary non-leader suppression with the leadership snapshot

#### Scenario: No active leader or quorum

- **WHEN** a leader-only reminder is suppressed because no quorum-backed leader is active
- **THEN** the observation records the missing-leader or no-quorum cause with the task and occurrence evidence needed for escalation

#### Scenario: Consumers do not parse reminders

- **WHEN** a consumer needs to explain or act on a suppressed reminder
- **THEN** it reads the structured observation rather than parsing `schedule_id_json` or `reminders_json` itself

### Requirement: Observation retention and replay

Suppression observations SHALL be retained across restart until acknowledged, replayable to a consumer after restart, and acknowledgement SHALL not lose an unacknowledged record. Observer failure MUST NOT alter the placement decision or Schedule state.

#### Scenario: Observation survives restart and is replayable

- **WHEN** a suppression observation was recorded and the Host restarts before a consumer reads it
- **THEN** the trusted consumer can replay the retained observation and acknowledge it after handling

#### Scenario: Observer failure does not block the step

- **WHEN** observing or delivering a suppression observation fails
- **THEN** the placement decision and agent step continue according to the existing suppression contract and no Schedule state is changed
