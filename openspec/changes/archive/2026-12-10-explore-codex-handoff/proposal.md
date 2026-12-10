# Proposal

## Why

`/openspec-explore` currently invites the selected model to recommend a direction before Codex sees the request. Giving Codex the user’s own words and verifiable evidence lets it develop a preliminary solution independently, while the selected model handles workspace research.

## What Changes

- For the first substantive explore answer, the selected model gathers evidence, then starts a read-only `codex_subagent`. It passes the user’s request verbatim in its original language, subject to the existing secret-redaction rule, and asks Codex for a chat answer in the user’s language. The selected model may answer a pure fact lookup directly.
- Give the handoff three sections. `Facts` contains one claim per line, anchored to a `path:line-line` reference, a command paired with its observable output, or a quote. `Constraints` names the source of each constraint. `Open questions` contains questions only. Exclude claims that cannot be rechecked from the workspace, along with analysis, recommendations, preferences, rankings, option comparisons, and proposed designs.
- Present the returned answer verbatim beneath a single line naming Codex. Continue follow-up questions with the same child through `send_message` so Codex retains the discussion context.
- Load plugin-owned handoff guidance only with `openspec-explore`, after the vendored body and before the adapter note. For the handoff, it explicitly overrides “The Stance” and “Planning a Change.” All other explore guardrails apply, including the prohibition on implementation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-skills` — Extend the release-pinned runtime guidance contract to permit an explore-specific addendum and define its evidence, delegation, attribution, and follow-up requirements.

## Impact

`@dsh-studio/plugin-openspec` and the setup bundle will ship the guidance as an on-demand asset. This keeps it outside the pinned `assets/openspec/**` tree, `openspec.lock.json`, and the always-on `dsh-studio:change-delegation` section. The user-facing workflow documentation will describe when to expect a Codex answer and when a lookup can be answered directly. Delegation uses the existing Codex route and tool interfaces.
