# Design

## Why the installer owns the default

DSH's native `@deepseek-ai/dsh-subagent-codex` provider exposes no `model`, `effort`, or
`agentOptions` override; it starts Codex app-server threads that inherit native Codex settings.
Codex reads `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), so the portable default is
applied there when the setup is installed. The setup bundle stays pure and carries no Codex row or
external config writer.

## Merge rules

Only top-level keys before the first TOML table are considered. A missing
`model_reasoning_effort` or `plan_mode_reasoning_effort` is inserted with value `"max"` before the
first table (or appended when the file has no tables). An existing top-level key keeps its value,
so a machine's explicit native Codex choice wins; a key inside a table is not a top-level value.
The file's line endings, comments, tables, and unrelated keys are preserved. Existing files are
backed up into `<DshHome>/.dsh-studio-backups` before any write, and the new text is written
atomically. A dry run prints the planned keys without creating or changing the file; a rerun with
both keys present writes nothing.

## Isolation

`CODEX_HOME` is honored first so tests, CI, and dogfood can point the installer at a throwaway
directory. The validation harness, dogfood run, and installer tests set or clear `CODEX_HOME` so
they never touch the owner's real `~/.codex/config.toml`.
