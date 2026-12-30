# Spec Delta

## ADDED Requirements

### Requirement: Placement capability status

The `automationPlacement` service SHALL expose whether a Remote agents cluster is configured for placement, so consumer plugins can choose ordinary local tasks when no cluster is configured and leader-only tasks when one is configured. The query MUST NOT make ordinary tasks depend on leader-only suppression.

#### Scenario: No cluster configured

- **WHEN** a consumer asks the placement service whether placement is configured
- **THEN** the service reports that no cluster is configured and the consumer can create ordinary local tasks

#### Scenario: Cluster configured

- **WHEN** Remote agents has an active configured cluster and the placement service is published
- **THEN** the service reports that cluster placement is configured for leader-only tasks

#### Scenario: Service unavailable

- **WHEN** Remote agents is disabled or not loaded
- **THEN** no placement service is published and a configured-cluster consumer must not create a leader-only task through a guessed fallback

### Requirement: Structured placement suppression observation

When the placement gate suppresses a leader-only Schedule reminder, the service SHALL record a structured observation available to trusted consumers. It SHALL include the local task id, the observed Schedule message or occurrence identity when available, and the leader/quorum state that explains suppression, distinguishing ordinary follower suppression from absence of an active leader or quorum. Suppression observation MUST NOT add a second Schedule parser to consumers.

#### Scenario: Follower suppresses while a leader exists

- **WHEN** a follower suppresses a leader-only reminder while the cluster has an active leader elsewhere
- **THEN** the observation marks the cause as ordinary non-leader suppression, which is not an operational bug by itself

#### Scenario: No active leader or quorum

- **WHEN** a leader-only reminder is suppressed because no quorum-backed leader is active
- **THEN** the observation records the missing-leader or no-quorum cause with the task and occurrence evidence needed for escalation

#### Scenario: Observer failure does not block the step

- **WHEN** observing or delivering a suppression observation fails
- **THEN** the placement decision and agent step continue according to the existing suppression contract and no Schedule state is changed

#### Scenario: Consumers do not parse reminders

- **WHEN** a consumer needs to explain or act on a suppressed reminder
- **THEN** it reads the structured observation rather than parsing `schedule_id_json` or `reminders_json` itself

