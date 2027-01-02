# Spec Delta

## ADDED Requirements

### Requirement: Shipped Codex reasoning effort default

The one-command installer SHALL ensure top-level `model_reasoning_effort = "max"` and
`plan_mode_reasoning_effort = "max"` in `$CODEX_HOME/config.toml` (default
`$HOME/.codex/config.toml`). Existing top-level values, comments, tables, unrelated keys, and line
endings MUST be preserved; only missing top-level keys are added. Existing files are backed up
before a change, dry runs write nothing, and a configured file stays unchanged on rerun.

#### Scenario: Missing Codex effort defaults

- **WHEN** the installer runs on a machine whose Codex config has neither top-level key
- **THEN** both keys are written with value `"max"`
- **AND** a new file is created without a backup when no Codex config existed

#### Scenario: Existing local Codex override

- **WHEN** the file already sets a top-level `model_reasoning_effort` and a different value via
  `CODEX_HOME` or the native Codex config directory
- **THEN** that value and the rest of the file are preserved

#### Scenario: Partial keys and table scope

- **WHEN** one top-level key exists and the other appears only inside a TOML table
- **THEN** only the missing top-level key is added with value `"max"`
- **AND** the table entry is unchanged

#### Scenario: Dry run and rerun

- **WHEN** the installer runs with `-DryRun`
- **THEN** it reports the planned Codex keys and writes no file
- **WHEN** the installer runs again with both keys present
- **THEN** the file stays byte-for-byte unchanged and no new backup is created
