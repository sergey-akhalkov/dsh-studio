# Spec Delta

## ADDED Requirements

### Requirement: Shipped Codex reasoning effort default

The one-command installer SHALL ensure top-level `model_reasoning_effort = "max"` and
`plan_mode_reasoning_effort = "max"` in `$CODEX_HOME/config.toml` (default
`$HOME/.codex/config.toml`). Top-level detection MUST honor TOML syntax, including bare and quoted
keys, comments, basic/literal strings and their multi-line forms, and multi-line arrays or inline
tables. Existing top-level values, comments, tables, unrelated keys, and every original byte
(including mixed line endings and a missing trailing newline) MUST be preserved; only missing
top-level keys are inserted. Existing files are backed up before a change, dry runs write nothing,
and a configured file stays unchanged on rerun.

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

#### Scenario: Quoted keys and multi-line values

- **WHEN** a target key appears quoted at the top level or a key-like line appears inside a
  multi-line string, comment, array, or inline table
- **THEN** it is recognized according to TOML syntax and no duplicate top-level key is created
- **AND** the original value text is preserved byte-for-byte

#### Scenario: Mixed line endings and no trailing newline

- **WHEN** the existing file mixes LF and CRLF lines or lacks a final newline
- **THEN** every original byte stays intact and only the new key lines are inserted with the
  detected newline style

#### Scenario: Dry run and rerun

- **WHEN** the installer runs with `-DryRun`
- **THEN** it reports the planned Codex keys and writes no file
- **WHEN** the installer runs again with both keys present
- **THEN** the file stays byte-for-byte unchanged and no new backup is created

#### Scenario: Concurrent local edit

- **WHEN** the Codex config changes after the installer starts but before it writes the default
- **THEN** the installer re-reads the latest content and re-merges from it, preserving the
  concurrent explicit value, or aborts without overwriting if the file keeps changing
