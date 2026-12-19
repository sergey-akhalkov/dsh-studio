# Spec Delta

## ADDED Requirements

### Requirement: Unmatched tool calls bypass workflow admission

The pre-execute gate SHALL take the workspace admission hold only when at least one installed
definition can match the observed event or a command gate needs it. An unmatched tool call SHALL NOT
wait for the workflow admission lock, startup recovery, trigger-identity seeding, or authenticated
run history, and SHALL still record its trigger evaluation rows.

#### Scenario: Unmatched tool call while admission is held

- **WHEN** another process holds the workspace admission lock and a tool call matches no installed definition
- **THEN** the pre-execute gate records the unmatched evaluation and allows the call without waiting for the lock

#### Scenario: Matching intake call while admission is held

- **WHEN** a matching intake trigger arrives while another process holds the workspace admission lock
- **THEN** the gate waits for the hold, rechecks current history, and keeps its existing fail-closed intake, archive, and authorization decisions

### Requirement: Background run recovery does not block unrelated tool calls

Run recovery MAY run eagerly when a workspace or session is observed, but an unmatched tool call
SHALL NOT await it. Matching trigger evaluation and archive authorization SHALL await recovery before
reading run evidence so stale interrupted runs never decide those checks.

#### Scenario: Large run store on startup

- **WHEN** a workspace has a large run history and the first tool call matches no definition
- **THEN** the call proceeds while recovery continues in the background

#### Scenario: Matching event during recovery

- **WHEN** a matching trigger or archive check arrives while startup recovery is still running
- **THEN** that decision awaits recovery and observes the reconciled runs

### Requirement: Bounded journal maintenance per append

Each workflow journal append SHALL remain linear in the appended record and SHALL NOT list and stat
every retained event file solely to rotate or prune on every call. Rotation at the session cap,
workspace byte cap, and retention window SHALL remain enforced.

#### Scenario: Many retained event files

- **WHEN** a workspace retains many journal event files and one pre-execute evaluation is appended
- **THEN** the append completes without listing and statting every retained file

#### Scenario: Workspace byte cap

- **WHEN** appends push the estimated workspace journal size past its cap
- **THEN** the oldest event files are pruned and the cap is restored

### Requirement: Cheap merge classification for ordinary shell commands

The pre-execute gate SHALL parse shell commands without invoking Git and SHALL query Git branch state
only when the command is merge-shaped.

#### Scenario: Ordinary shell command

- **WHEN** the pre-execute gate sees a shell command that is not a Git merge command
- **THEN** it classifies the command as ignored without spawning a Git process
