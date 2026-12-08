# Proposal

## Why

The setup already sends change reviews to the Codex route, but research and authoring of an OpenSpec
change still run on the main session model. The owner wants every change's research, proposal,
design, delta specs, and tasks produced by the configured external model, with the lead collecting
facts and writing the model's text. The behavior must ship with the setup so it applies on every PC,
not only where a local instruction file happens to exist.

## What Changes

- `@dsh-studio/plugin-openspec` gains an always-on change-delegation rule: a literal prompt section
  read from a new guidance asset and registered beside the packaged skills. The row's `alwaysOn:
  false` switch skips only the rule.
- The rule directs the lead to redact credentials and start `codex_subagent` with the request
  (otherwise verbatim), a facts-only context pack, the exact deliverable (a chat answer for research
  or artifact text plus its path for an agreed change), and the read-only boundary. The lead writes
  the returned text verbatim, adds no ideas of its own, and falls back to doing the stage itself
  when the Codex child fails. Reviews stay on workflows; a retryable failure uses the configured
  fallback and a terminal ERROR is reported, never converted into a PASS.
- The setup owner defaults pin the `dsh-studio-codex-subagent` row to `model: gpt-6.2-astra` and
  `reasoningEffort: xhigh`, so a fresh install delegates to the same model the shipped reviewers
  use. A profile patch still takes precedence.
- The setup observability map mounts the new section on the existing OpenSpec guidance row.
- Package metadata, tests, documentation, and generated setup output are updated.

Out of scope: a write route or writable Codex sandbox, a new plugin package, a new tool, code
implementation by the external model, and any change to the six packaged OpenSpec skills, the
workflows review ownership, its records, or its gates.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance`: adds the always-on change-delegation rule and its 400 estimated-token budget,
  and extends the bounded-prompt-cost list.
- `portable-setup`: the owner defaults gain the Codex route model and reasoning effort used for
  change delegation.

## Impact

- Code: `packages/plugin-openspec` (Host index, new guidance asset, package files, tests, README),
  `packages/setup/defaults.yml`, the generated setup patch and vendored tree.
- Docs: `README.md`, `docs/plugins.md`, `docs/openspec-status.md`.
- Prompt cost: at most 400 estimated tokens per session while the OpenSpec row is active. No new
  runtime service, dependency, network call, or write path.
- The six packaged skills, the change panel, the workflows review records and gates, and the Codex
  child's read-only sandbox are unchanged.
