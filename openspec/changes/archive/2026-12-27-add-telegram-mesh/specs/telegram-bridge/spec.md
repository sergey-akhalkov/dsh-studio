## ADDED Requirements

### Requirement: Cold-session reads use the installed session-query API

Cold root-session discovery, history import, durable admission checks and late question reads SHALL use the installed DSH 0.3.0-rc.5 `sessionQuery.readSession` contract. They SHALL NOT call an invented callback-style `inspectSession` method. A missing stored session SHALL remain terminal, while a read failure stays retryable or indeterminate as the existing flows require.

#### Scenario: Cold root is listed and imported

- **WHEN** a root session exists only in durable storage
- **THEN** `/sessions` lists it and selecting it imports eligible history through `readSession`

#### Scenario: Cold read fails transiently

- **WHEN** `readSession` rejects with a persistence error
- **THEN** the bridge warns and keeps the operation retryable/indeterminate instead of reporting the session absent

### Requirement: Retryable prompts do not block independent sessions

When a normal prompt cannot yet be admitted or flushed, the bridge SHALL defer that prompt during the current drain without blocking commands or prompts for other sessions and without blocking interactive controls. Later prompts for the same session SHALL NOT overtake the deferred earlier prompt. Durable entries and committed-offset prefix semantics SHALL remain intact.

#### Scenario: Session A is unhealthy, session B is interactive

- **WHEN** a prompt for session A returns a retryable admission or flush result
- **THEN** a `/stop` or approval answer for session B is still executed, and a later prompt for session A waits behind the first

#### Scenario: Session A recovers

- **WHEN** admission for the deferred first prompt of session A succeeds on a later drain
- **THEN** the later prompt for session A is admitted in original order

### Requirement: Start notice correlates with the created `/new` session

While `/new` waits for `sessionController.create`, a concurrent root session created elsewhere SHALL still receive its General start notice. Suppression SHALL apply only to the session identity returned for that `/new`. On definite or ambiguous failure or a missing returned id, queued announcements SHALL be released without inventing a suppressed identity.

#### Scenario: GUI creates a session during `/new`

- **WHEN** another component emits `session/created` for a different root while the `/new` create call is pending
- **THEN** that other session receives its start notice and the returned `/new` session does not
