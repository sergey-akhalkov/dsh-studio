## ADDED Requirements

### Requirement: Managed execution observations

For a managed root turn the checkpoint request SHALL use available Host-confirmed assignments, progress and blocker observations within its existing bounds. These observations MUST NOT replace the authenticated checkpoint call or independently satisfy a remedy.

#### Scenario: Live worker before a checkpoint

- **WHEN** the scheduler confirms an assigned worker before the root records a worker_start remedy
- **THEN** the request reflects the live worker but the earlier assignment cannot prove that later remedy

#### Scenario: Pending assignment

- **WHEN** capacity is reserved for a worker with no confirmed start
- **THEN** the request reports no successful start for that reservation

### Requirement: Bounded managed checkpoint coverage

A managed checkpoint SHALL retain the eight-entry inline lane bound. The Host SHALL bind queue and live overflow counts and digests to the authenticated checkpoint and resolve exact membership from the matching private snapshot. A queued lane MUST NOT displace a required live entry or count as a worker. Queue membership remains unfinished work.

#### Scenario: Eight live lanes and a queue

- **WHEN** all eight inline entries cover live workers and a ninth lane waits for capacity
- **THEN** the Host records the queue reference outside the lane array, verifies the ninth lane against its snapshot and preserves the eight live identities

#### Scenario: More live lanes than inline entries

- **WHEN** the verified live set itself exceeds eight lanes
- **THEN** the Host verifies each deterministic overflow identity and assignment through the bound snapshot and refuses any missing or relabelled required worker

#### Scenario: Changed snapshot

- **WHEN** the referenced membership changes before close
- **THEN** the Host re-evaluates coverage and requires a fresh checkpoint if the authenticated projection no longer matches

### Requirement: Standalone assignment continuity

The checkpoint gate SHALL match a pre-checkpoint standalone assignment by authenticated execution, revision, owner session, live child, lane ID and fingerprint. The first genuine checkpoint MUST include that live lane. The binding MUST NOT create a checkpoint or count as an executed remedy.

#### Scenario: First checkpoint adopts a live assignment

- **WHEN** the model records a matching standalone lane after its confirmed start
- **THEN** the existing worker satisfies the lane check without a second launch and any later worker remedy still requires its own subsequent evidence

#### Scenario: Changed standalone lane

- **WHEN** the owner, mode or scope changes, the child exits or the execution revision changes
- **THEN** the previous binding no longer covers the lane

## MODIFIED Requirements

### Requirement: Lane plan

The checkpoint SHALL carry lanes with an id, owner, nonempty scope, state of `running`, `blocked` or `done`, and optional `blockedBy` lane ids. It MUST reject duplicate ids, unknown dependencies, empty scopes and excess inline entries. Remaining work SHALL include every unfinished inline lane and verified managed queue or overflow member. Only the Host may supply the coverage reference.

#### Scenario: Lane plan recorded

- **WHEN** a `continue` checkpoint carries two lanes with owners, scopes, and states
- **THEN** the record stores both lanes and the derived remaining work

#### Scenario: Remaining derived

- **WHEN** one lane is `done` and another is `running` with no managed queue or overflow
- **THEN** the derived remaining work lists only the running lane

#### Scenario: Unknown blockedBy

- **WHEN** a lane is blocked by an id no lane defines
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Duplicate lane id

- **WHEN** two lanes share one id
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Empty scope

- **WHEN** a lane carries no scope entry
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Lane bound

- **WHEN** the inline plan carries more lanes than the configured bound
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Queued work prevents completion

- **WHEN** an execution still has verified queued work and the model attempts a `done` checkpoint
- **THEN** the checkpoint cannot establish completion and the pending lane remains visible
