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
inline tables; unrelated bytes, tables, comments, and line endings MUST be preserved. Policy
checks MUST be serialized by a per-file lock. Updating existing target keys MUST write only
the target value byte spans so a concurrent unrelated edit is preserved even after the last
check; whole-file insertion/rewrite MUST re-read and compare immediately before atomic
replace, retrying or skipping on change. A write failure MUST be logged without stopping the
cluster service. No installer run, owner proof, new row, or manual per-machine action is
required after the member receives the updated setup code.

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

- **WHEN** an unrelated setting is saved after the last check but before an existing-target-key
  update writes
- **THEN** the targeted write preserves that edit
- **WHEN** the destination changes during a whole-file insertion/rewrite before replacement
- **THEN** the policy re-reads and retries up to three times, or skips with a log after
  exhaustion while leaving the concurrent edit intact

#### Scenario: Write failure does not stop the cluster

- **WHEN** the config directory or file cannot be read or written
- **THEN** the Host logs the failure and the cluster service remains active
