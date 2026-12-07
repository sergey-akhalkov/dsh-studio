# Spec Delta

## MODIFIED Requirements

### Requirement: Export scheduling and failure isolation

The exporter SHALL run on the configured interval, after an idle session, and best-effort on
dispose, using one writer at a time. It MUST be asynchronous, MUST fail open without blocking or
crashing the Harness, MUST retry after a bounded failure backoff, and MUST commit only when exported
content changes. After a cycle whose outcome is `failed`, the scheduler SHALL skip the interval and
idle triggers until the cooldown expires. The cooldown SHALL start at the configured minimum and
double after each consecutive failure up to the configured maximum. A successful cycle SHALL reset
the failure count and the cooldown. A dispose trigger SHALL still start the final best-effort cycle
without waiting for the cooldown.

#### Scenario: Interval export

- **WHEN** the interval elapses, the local server is healthy, and no cooldown is active
- **THEN** every bank is exported and changed content is committed

#### Scenario: Server unavailable

- **WHEN** the local Hindsight server is unreachable
- **THEN** the export attempt fails open, the Harness session continues, and the failure is observable

#### Scenario: Failed cycle backs off

- **WHEN** a cycle fails
- **THEN** the next interval and idle triggers are skipped until the cooldown expires

#### Scenario: Consecutive failures grow the cooldown

- **WHEN** two or more cycles fail in a row
- **THEN** each failure doubles the cooldown up to the configured maximum

#### Scenario: Success resets the backoff

- **WHEN** a cycle succeeds after one or more failures
- **THEN** the failure count and the cooldown reset, and the next failure starts at the minimum

#### Scenario: Dispose bypasses the cooldown

- **WHEN** the scheduler disposes while a cooldown is active
- **THEN** it starts one final best-effort cycle

#### Scenario: Concurrent hosts

- **WHEN** two Host processes attempt an export at the same time
- **THEN** one writer holds the lock and the other skips the cycle

#### Scenario: Unchanged content

- **WHEN** an export produces the same content as the last committed snapshot
- **THEN** no new commit is created
