# Proposal

## Why

`add-root-session-spawn-authority` shipped mandatory owner-issued grants for root-session spawning, but deliberately deferred the owner-facing control surface. In practice a live session still receives `grant-required` with no supported way for the owner to grant access or revoke it, so the feature cannot be tested or used safely from the product UI. The owner chose the spawn-time consent journey from the three prototypes: the model's spawn call asks the owner for permission in the product's approval surface, and an explicit approval creates a short-lived bounded grant that the owner can inspect and revoke.

## What Changes

- Add owner consent to the `root_sessions_spawn` tool path. When the calling ordinary root session has no active owner grant, the Host validates the requested local/remote target and asks the owner through `userQuestions.ask` with an approval intent and localized copy. Only an exact owner approval creates a memory-only owner grant with fixed limits (10 minutes, up to 3 total spawns, 2 active children, 3 per minute, all lifecycle operations for descendants, target-scoped PC/workspace, depth 0, no child policy) and then calls the existing spawn path.
- Refuse owner-consent requests from managed children and subagents. Reject, cancel, timeout, unavailable answerers, unknown targets, and malformed answers MUST fail closed without creating a grant or session. Existing active grants bypass the prompt and keep their existing scope/quota/expiry behavior.
- Add an authenticated same-origin owner-access route for the current session's owner-consent grant view and revocation. It exposes only sanitized owner-consent state and revokes only a matching owner-consent grant; it is not a model-callable grant mutation.
- Add a Client surface in `@dsh-studio/plugin-session-tools`: render the owner consent question as the shared approval card in the composer (warning strip, risk explanation, scope and limits, Reject/Allow actions), and show an active access chip near the composer with remaining time, usage, details, and a Revoke action. Support localized English and Russian copy.
- Extend protocol types, error codes, package metadata/client bundle, README documentation, unit/integration tests, and real-entry end-to-end coverage for local and paired-PC targets, approval/rejection/cancellation, revocation, restart fail-closed, and non-inheritance.
- Keep the existing owner service contract and Remote agents transport intact; no model tool can mint, widen, or revoke a grant directly, and no model-supplied grant fields are accepted.

## Capabilities

### New Capabilities

- `owner-spawn-consent`: owner-approved root-session spawn consent, bounded grant limits, active access visibility and revocation, fail-closed refusal/cancel/restart behavior, and non-inheritance boundaries.

### Modified Capabilities

- None. The existing `session-spawn-authority` and `remote-agents` delta specs remain the authority for grants and remote transport; this change adds the consent surface as a separate capability.

## Impact

- Extend `packages/plugin-session-tools` Host (`owner-consent`, tool wiring, authenticated owner-access route, error codes) and Client (`src/client` composer approval card, active access dock, locale, client bundle metadata).
- Extend `packages/plugin-session-tools` tests and add cross-plugin real-entry tests with `packages/plugin-remote-agents` (test-only changes there).
- Update `packages/plugin-session-tools/README.md`, package exports/files/dependencies/client metadata, generated vendor output, and root lockfile if dependencies change.
- No changes to Remote agents production transport, board/lead behavior, Session tools grant semantics, profile data, or model tool parameters.
