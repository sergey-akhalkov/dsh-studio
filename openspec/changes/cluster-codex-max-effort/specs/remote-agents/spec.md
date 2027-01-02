# Spec Delta

## ADDED Requirements

### Requirement: Cluster-enforced Codex reasoning effort

While `plugin-remote-agents` is active, its Host SHALL force the top-level native Codex
settings `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` in the
config selected by `CODEX_HOME` (default `$HOME/.codex/config.toml`), overwriting any explicit
lower top-level values. It MUST apply the policy at activation and re-check it automatically
so later local edits are corrected. The policy MUST also update every existing
`$CODEX_HOME/*.config.toml` profile file and every existing `.codex/config.toml` under a
configured Remote agents workspace root, never creating new project/profile files. Detection
MUST honor TOML syntax, including quoted keys, comments, multi-line strings, arrays, and
inline tables; unrelated bytes, tables, comments, and line endings MUST be preserved. Every
write MUST hold an OS-exclusive file handle, re-read and compare the exact Node snapshot
inside that handle, and write only on match; a mismatch MUST retry up to three times or skip
with a log, and an external writer during the held section MUST fail with a sharing violation
rather than be overwritten. The previous bytes MUST be copied to
`<path>.dsh-studio-backup` before truncation; a write failure MUST attempt restoration and be
logged without stopping the cluster service; a process termination mid-write may leave that
backup and a partially written file. No installer run, owner proof, new row, or manual
per-machine action is required after the member receives the updated setup code.

#### Scenario: Explicit lower values are overwritten

- **WHEN** a member has `model_reasoning_effort = "low"` or
  `plan_mode_reasoning_effort = "high"` at the top level
- **THEN** both keys become `"max"` without changing the rest of the file

#### Scenario: Missing values are created

- **WHEN** the Codex config is absent or lacks either top-level key
- **THEN** the file is created or updated with both keys set to `"max"`

#### Scenario: Later local edit is corrected

- **WHEN** a user or tool changes a target key to a lower value after activation
- **THEN** the next automatic check restores `"max"`

#### Scenario: TOML lookalikes do not cause duplicates

- **WHEN** a key-like line appears inside a multi-line string, array, inline table, comment, or
  a quoted top-level key exists
- **THEN** only real top-level target keys are replaced and no duplicate key is created

#### Scenario: Config path and line endings

- **WHEN** `CODEX_HOME` is set or unset and the file uses mixed line endings or has no trailing
  newline
- **THEN** the selected config is updated while every unrelated byte stays intact

#### Scenario: Higher-precedence native configs

- **WHEN** an existing Codex profile file in `CODEX_HOME` or an existing project
  `.codex/config.toml` under a configured workspace root sets a lower reasoning effort
- **THEN** both target keys in those existing files are overwritten with `"max"`
- **AND** no new project or profile file is created

#### Scenario: Concurrent local edit

- **WHEN** the file changes after the Node check and before the exclusive helper opens it
- **THEN** the helper returns conflict without writing and the policy retries with the latest
  content up to three times, or skips with a log after exhaustion while preserving the edit
- **WHEN** another process tries to save while the helper holds the exclusive handle
- **THEN** that save fails with a sharing violation and the original bytes stay intact

#### Scenario: Write failure does not stop the cluster

- **WHEN** the config directory or file cannot be read or written
- **THEN** the Host logs the failure and the cluster service remains active
