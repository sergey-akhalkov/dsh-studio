# Spec Delta

## ADDED Requirements

### Requirement: Observational event fast lane

A recorded DSH event whose definition event kind has no matching active definition SHALL be
evaluated from cached definitions and triggers and journaled without acquiring the workspace
admission lock, reading authenticated run history, awaiting startup recovery, seeding trigger
identities, loading the host auth key, running Git, or scanning due review state. Write/edit tool
results SHALL still update session involvement before the gate that depends on it runs.

#### Scenario: Unmatched tool result while admission is held

- **WHEN** another process holds the workspace admission lock and a `tools/result` event matches no active definition
- **THEN** the result record is evaluated and journaled promptly without waiting for the lock or reading the run store

#### Scenario: Active tool-result definition keeps serialization

- **WHEN** an installed active definition declares a `tool.result` trigger
- **THEN** the event takes the existing serialized path with recovery, history verification and admission

#### Scenario: Large run history does not delay ordinary results

- **WHEN** the workspace has thousands of runs and an ordinary `Read` result is recorded
- **THEN** the result path performs no run-store verification and its duration does not grow with the number of runs

### Requirement: Workflows self-repair isolation

Workflows changes SHALL be developable, testable and reviewable while the live Workflows plugin is
disabled, using repository tests and an isolated harness. A session freeze caused by Workflows SHALL
be treated as a blocking P0 and SHALL NOT be closed by a hotfix unless the original full lifecycle
symptom is reproduced and re-verified under multi-session load.

#### Scenario: Fixing Workflows with Workflows disabled

- **WHEN** an engineer fixes a Workflows hang while the live plugin is off
- **THEN** the change is proposed, implemented, reviewed and verified through repository tests and isolated fixtures without requiring Workflows gates in the live profile

#### Scenario: Hotfix acceptance

- **WHEN** a hotfix claims to fix a session freeze
- **THEN** evidence includes the full tool lifecycle (pre-step, tool, result, next step, turn close) with multiple sessions, a large run history and a held admission lock before release
