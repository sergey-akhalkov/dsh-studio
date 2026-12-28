# Proposal

## Why

The OpenSpec delivery guidance requires a fresh independent reviewer for spec, lane and integration
reviews, but it never names which available reviewer tool the agent must use. On a profile where
Codex is installed, the generic local `subagent` can therefore run a review that was meant to use
Codex or Claude. The OpenSpec plugin settings page currently only describes the rules; it cannot
select the reviewer for each review kind.

## What Changes

- Add three reviewer preferences to the OpenSpec plugin configuration: `spec`, `lane` and
  `integration`, under `reviewers`. Each accepts `codex`, `claude` or `subagent` and defaults to
  `codex`. A preference selects the reviewer tool, not the LLM model inside that tool.
- Resolve the reviewer for a review kind in this order: the saved preference when its tool is
  available, then `codex`, `claude`, `subagent`. Keep the saved preference when its tool is
  temporarily unavailable. Record the preferred and actual reviewer, with the fallback reason.
- Add a read-only Host view of currently available reviewer backends and the effective routing.
  Codex and Claude are available through their registered tools; the native Subagent backend is
  available when its tool or its `spawn` provider is registered, since its tool is normally
  preset-scoped. Offer only available backends for selection in the existing OpenSpec plugin
  settings page. Keep a saved but unavailable preference visible as unavailable, show the
  effective fallback, and save only reviewer fields through the Host configuration form.
- Generate an explicit reviewer-routing block into the delivery guidance delivered with
  `openspec-propose`, `openspec-update-change` and `openspec-apply-change`. Name the concrete tool
  for each review kind, keep the author/reviewer independence rules, require secret redaction before
  every reviewer call including fallback and repeated rounds, and direct the agent to use the next
  available fallback on unavailability or technical failure. A reviewer finding never justifies
  changing the reviewer to seek PASS. Keep the generated block within 2,048 UTF-8 bytes measured on
  the block alone.
- Add setup-wide defaults that select `codex` for all three review kinds and expose the settings,
  fallback, limits and tool-route semantics through the config schema, settings copy, rulebook,
  generated guidance and tests (the repository's code-first docs convention). The read-only rulebook
  and runtime summary remain available.

Out of scope: hard technical enforcement of the reviewer's read-only boundary, pinning the fallback
to one specific DeepSeek model, live rewriting of an already loaded skill, and a new review engine.
The delivered guidance remains an instruction to the agent, not a scheduler or an approval gate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-skills`: adds configurable reviewer preferences, a Host-backed availability and
  effective-routing view, generated reviewer routing in delivered delivery guidance, fallback
  disclosure, and editable reviewer settings while retaining the read-only rulebook.

## Impact

- Changes `@dsh-studio/plugin-openspec`: config schema and defaults, skill provider, delivery
  guidance asset, rulebook route, client settings page, package metadata and tests.
- Adds the `@deepseek-ai/schemastery` dependency to the plugin for the exposed config schema.
- Updates `packages/setup/defaults.yml`, the generated setup patch and vendored plugin copy.
- Does not add a dependency on the Codex or Claude provider bundles, change Explore guidance,
  modify upstream OpenSpec skill bytes, or introduce a new Host service or review engine.
