# Proposal

## Why

`add-root-session-spawn-authority` shipped mandatory owner-issued grants for root-session spawning, but deliberately deferred the owner-facing control surface. In practice a live session still receives `grant-required` with no supported way for the owner to grant access or revoke it, so the feature cannot be tested or used safely from the product UI. The owner chose the spawn-time consent journey from the three prototypes: the model's spawn call asks the owner for permission in the product's approval surface, and an explicit approval creates a short-lived bounded grant that the owner can inspect and revoke.

## What Changes

- Add owner consent to the `root_sessions_spawn` tool path. When the calling ordinary root session has no active spawn grant (owner, automation, or child), the Host validates the requested local/remote target through a consent-only prevalidation path that ignores inactive (revoked or expired) grant scope while still checking service availability, target reachability, and workspace registration. It then asks the owner through `userQuestions.ask` with an approval intent, localized copy, and the validated target/limits. Only an exact owner approval creates a memory-only owner grant with fixed limits (10 minutes, up to 3 total spawns, 2 active children, 3 per minute, all lifecycle operations for descendants, target-scoped PC/workspace, depth 0, no child policy) and then calls the existing spawn path. Existing active grants bypass the prompt and keep their scope/quota/expiry behavior; the owner decision has no automatic timeout.
- Refuse owner-consent requests from managed children and subagents without prompting. Add a durable managed-child registry containing only the actual session ids returned by accepted local and paired-PC spawns; it survives restart/unload and is never a grant. Pre-upgrade children are recognized by the existing deterministic spawned-session id grammar. DSH subagents are identified by persisted subagent origin/delegation depth. Corrupt, unreadable, or unwritable registry state fails owner consent closed without affecting existing active grants; ordinary sessions with no managed or subagent provenance remain eligible for a fresh owner decision and are never auto-granted.
- Add an authenticated same-origin owner-access surface using DSH's owner-wide session selection: the authenticated owner may read or revoke the matching owner-consent grant for a selected session id. The session id is a selector, not a per-session authorization boundary; the surface exposes only sanitized active owner-consent state, never exposes or mutates automation/child grants, and is not a model-callable grant mutation.
- Add a Client surface in `@dsh-studio/plugin-session-tools`: render the owner consent question as the shared approval card in the composer (warning strip, risk explanation, scope and limits, Reject/Allow actions), and show an active access chip near the composer with remaining time, usage, details, and a Revoke action. Define polling/revoke failure feedback and retry, ignore stale responses after session switching, and support localized English and Russian copy.
- Extend protocol types, error codes, package metadata/client bundle, README documentation, unit/integration tests, and real-entry end-to-end coverage for local and paired-PC targets, approval/rejection/cancellation, revocation, changed targets after revoke/expiry, restart/unload child refusal (new and legacy children), owner-wide route behavior, and non-inheritance.
- Keep the existing owner service contract and Remote agents transport intact; no model tool can mint, widen, or revoke a grant directly, and no model-supplied grant fields are accepted.

## Capabilities

### New Capabilities

- `owner-spawn-consent`: owner-approved root-session spawn consent, consent-only target prevalidation, bounded owner-consent grants, durable managed-child refusal boundaries, active access visibility and revocation, fail-closed refusal/cancel/restart behavior, and non-inheritance.

### Modified Capabilities

- None. The existing `session-spawn-authority` and `remote-agents` delta specs remain the authority for grants and remote transport; this change adds the consent surface and its managed-child refusal boundary as a separate capability.

## Impact

- Extend `packages/plugin-session-tools` Host (`owner-consent`, consent-only target prevalidation, durable managed-child registry, tool wiring, authenticated owner-access route, error codes) and Client (`src/client` composer approval card, active access dock, locale, client bundle metadata).
- Add one persistent refusal-marker file under the existing session-tools state directory (`managed-children.json`) holding spawned session ids only. Grants, lineages used for quotas/lifecycle, and grant views stay in Host memory and fail closed after restart. No data migration is required.
- Extend `packages/plugin-session-tools` tests and add cross-plugin real-entry tests with `packages/plugin-remote-agents` (test-only changes there).
- Update `packages/plugin-session-tools/README.md`, package exports/files/dependencies/client metadata, generated vendor output, and root lockfile if dependencies change.
- No changes to Remote agents production transport, board/lead behavior, grant scope/quota semantics, DSH upstream, profile data, or model tool parameters.
