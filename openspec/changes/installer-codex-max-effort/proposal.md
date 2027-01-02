# Proposal

## Why

The owner wants every Codex agent to think at maximum reasoning effort. The native DSH Codex
provider has no effort option and inherits native Codex settings from `~/.codex/config.toml`, so
the shipped default belongs in that file rather than in a DSH profile row.

## What Changes

- Make the one-command installer ensure the top-level Codex settings
  `model_reasoning_effort = "max"` and `plan_mode_reasoning_effort = "max"` in
  `$CODEX_HOME/config.toml` (or `$HOME/.codex/config.toml` when `CODEX_HOME` is unset).
- Add only missing top-level keys; preserve existing values, comments, tables, line endings, and
  the rest of the file. Back up an existing file before changing it into the setup backup
  directory and report the planned change in a dry run without writing.
- Isolate `CODEX_HOME` in installer validation, dogfood, and installer tests so runs never modify
  the owner's real Codex configuration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `portable-setup`: adds the shipped Codex reasoning effort default applied by the installer.

## Impact

- `install.ps1`, `scripts/validate-installer.ts`, `scripts/dogfood.ts`.
- Tests: `scripts/test/installer-codex-effort.test.ts`,
  `scripts/test/installer-hindsight-removal.test.ts`, `scripts/affected-tests.ts`.
- Specs: `openspec/specs/portable-setup/spec.md` via the change delta.
