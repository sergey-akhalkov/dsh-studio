# Design

## Why the installer owns the default

DSH's native `@deepseek-ai/dsh-subagent-codex` provider exposes no `model`, `effort`, or
`agentOptions` override; it starts Codex app-server threads that inherit native Codex settings.
Codex reads `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), so the portable default is
applied there when the setup is installed. The setup bundle stays pure and carries no Codex row or
external config writer.

## Merge rules

Only top-level keys before the first TOML table are considered. The scanner honors bare and quoted
keys, comments, basic/literal strings and their multi-line forms, and multi-line arrays or inline
tables, so text inside a value or table is never treated as a top-level setting. A missing
`model_reasoning_effort` or `plan_mode_reasoning_effort` is inserted with value `"max"` before the
first table (or appended when the file has no tables). An existing top-level key keeps its value,
so a machine's explicit native Codex choice wins; a key inside a table is not a top-level value.
Only the new lines are inserted: every original byte, including mixed line endings and a missing
trailing newline, is preserved. Existing files are backed up into `<DshHome>/.dsh-studio-backups`
before any write, and the new text is written atomically.

## Concurrent edits

The dry-run plan may use an early snapshot, but apply re-reads the file immediately before
writing and recomputes the merge from the latest content. If the file changes while the backup is
being taken or before the atomic replace, the installer retries the merge (up to three attempts)
and aborts with a rerun message instead of overwriting a concurrent edit. A deterministic test
pauses the stub installer while the file is edited, then verifies that an explicit value written
during installation survives and only the remaining key is added.

## Isolation

`CODEX_HOME` is honored first so tests, CI, and dogfood can point the installer at a throwaway
directory. The validation harness, dogfood run, acceptance installer, and installer tests set or
clear `CODEX_HOME` so they never touch the owner's real `~/.codex/config.toml`.
