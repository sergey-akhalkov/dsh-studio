# Proposal

## Why

OpenSpec Explore delegates substantive research to Codex and presents its answer verbatim. The current handoff leaves the lead agent without an explicit responsibility to turn that research into an accessible visual explanation. The answer-page policy also leaves room for the lead agent to mistake its user-facing reply for an internal delegated report.

Users exploring a new feature need to understand how it would look and behave before committing to implementation. A visual report with a realistic, interactive prototype can expose misunderstandings early while preserving the original research and keeping exploration separate from implementation.

## What Changes

- Make the lead agent responsible for producing one self-contained HTML report by default for each substantive Explore investigation. Keep simple factual lookups, minor clarifications, explicit plain-text requests, and suspended answer pages in text.
- Preserve the complete Codex answer verbatim in chat beneath one line naming Codex. Apply the short-reply limit to the lead agent's accompanying explanation and clearly distinguish its interpretation and proposed design from the original answer.
- Update the existing report when a material follow-up changes the proposal.
- Include a schematic prototype when demonstrating a user-facing feature, interaction, state transition, or visible outcome helps the user evaluate the proposal. Use diagrams or explanatory text for investigations where a prototype adds little value.
- Match the prototype to the project's existing visual design and interaction patterns. Provide a manually navigable, hardcoded scenario with animated transitions, synthetic data, and a clear indication that it illustrates proposed behavior.
- Allow a bounded HTML and CSS prototype within the report when standard answer-page components cannot express the intended experience. Keep the report offline and self-contained, without arbitrary JavaScript, live services, or real feature logic.
- Require the lead agent to verify that the report opens, the demonstrated interactions work, and the result visually matches the intended design. Prefer a verified static storyboard when interactive verification is unavailable and disclose any remaining verification limits.
- Permit the lead agent to write only the temporary report artifacts under `<workspace>/.tmp/answers/` as a narrow exception to Explore's workspace-write restrictions. Keep Codex read-only and text-only, and preserve the prohibition on feature implementation and project modifications.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-skills` — Extend the Explore handoff with lead-owned visual synthesis, prototype relevance criteria, report refinement, verification, and the limited scratch-file exception. Preserve existing delegation, attribution, redaction, and fallback requirements.
- `answer-pages` — Clarify the distinction between internal delegated reports and user-facing replies, accommodate verbatim attribution alongside short report introductions, and permit bounded illustrative prototypes within the existing page delivery and offline rendering policy.

## Impact

The change affects the plugin-owned Explore guidance, the Answer Page trigger and adapter instructions, their associated tests, and the documentation for both plugins.

The existing prompt budgets, answer-page suspension controls, workspace-local delivery rules, and
the installed native answer-me-with-html bundle remain in place. No new plugin, renderer, dependency,
or mandatory design skill is required.

Interactive demonstrations depend on the capabilities of the available preview environment. The verification and fallback requirements address that limitation while keeping the proposed experience distinguishable from implemented functionality.
